import { randomUUID } from 'node:crypto';
import request from 'supertest';
import Redis from 'ioredis';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../app';
import { createLogger } from '../../infrastructure/logger';
import { issueAccessToken } from '../auth/auth.service';
import {
  createRiderLocationService,
  RIDER_GEO_KEY,
  RIDER_LAST_SEEN_KEY,
  riderHeartbeatKey,
  riderLocationChannel,
} from './rider.location.service';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const tokens = {
  secret: 'rider-integration-test-secret-at-least-32-characters',
  expiresInSeconds: 3600,
};
const app = createApp(
  { postgres: async () => 1, redis: async () => 'PONG' },
  createLogger({ LOG_LEVEL: 'silent' }),
  { prisma, redis, tokens, evalMode: true },
);
const locations = createRiderLocationService(redis, prisma, 1, 5);
const users: string[] = [];
const riderIds: string[] = [];
const orderIds: string[] = [];

async function actor(role: 'RIDER' | 'CUSTOMER', capacity = 2) {
  const user = await prisma.user.create({ data: { email: `${randomUUID()}@rider.test`, role } });
  users.push(user.id);
  const rider =
    role === 'RIDER' ? await prisma.rider.create({ data: { userId: user.id, capacity } }) : null;
  if (rider) riderIds.push(rider.id);
  const id = rider?.id ?? user.id;
  return { id, token: issueAccessToken({ userId: user.id, actorId: id, role }, tokens) };
}

const ping = (id: string, token: string, body: object = { lat: 22.3039, lng: 70.8022 }) =>
  request(app)
    .post(`/api/riders/${id}/location`)
    .set('Authorization', `Bearer ${token}`)
    .send(body);

beforeAll(async () => prisma.$connect());
afterAll(async () => {
  await prisma.assignment.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.dispatchOffer.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.restaurant.deleteMany({ where: { userId: { in: users } } });
  if (riderIds.length) {
    await redis.zrem(RIDER_GEO_KEY, ...riderIds);
    await redis.zrem(RIDER_LAST_SEEN_KEY, ...riderIds);
    await redis.del(...riderIds.map(riderHeartbeatKey));
  }
  await prisma.rider.deleteMany({ where: { id: { in: riderIds } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
  await redis.quit();
});

describe('rider locations with PostgreSQL and Redis', () => {
  it('authenticates, checks role and ownership, and validates coordinates', async () => {
    const rider = await actor('RIDER');
    const other = await actor('RIDER');
    const customer = await actor('CUSTOMER');
    await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .send({ lat: 1, lng: 2 })
      .expect(401);
    await ping(rider.id, 'invalid').expect(401);
    await ping(rider.id, customer.token).expect(403);
    await ping(other.id, rider.token).expect(403);
    await ping(randomUUID(), rider.token).expect(403);
    for (const body of [
      { lat: 90, lng: 1 },
      { lat: -85.051129, lng: 1 },
      { lat: 1, lng: 181 },
      { lat: '1', lng: 2 },
      { lat: 1, lng: null },
      { lat: 1, lng: 2, timestamp: 'fake' },
    ])
      await ping(rider.id, rider.token, body).expect(400);
    await expect(locations.updateRiderLocation(rider.id, { lat: NaN, lng: 1 })).rejects.toThrow();
    await expect(
      locations.updateRiderLocation(rider.id, { lat: 1, lng: Infinity }),
    ).rejects.toThrow();
    await ping(rider.id, rider.token, { lat: 22.3039, lng: 70.8022 }).expect(200);
  });

  it('stores GEO longitude first, refreshes heartbeat, and reconnects', async () => {
    const rider = await actor('RIDER');
    const result = await ping(rider.id, rider.token, { lat: 22.3039, lng: 70.8022 }).expect(200);
    expect(Object.keys(result.body).sort()).toEqual(['riderId', 'timestamp']);
    const position = (await redis.geopos(RIDER_GEO_KEY, rider.id))[0];
    expect(Number(position?.[0])).toBeCloseTo(70.8022, 4);
    expect(Number(position?.[1])).toBeCloseTo(22.3039, 4);
    expect(await redis.ttl(riderHeartbeatKey(rider.id))).toBeGreaterThan(0);
    expect(await redis.zscore(RIDER_LAST_SEEN_KEY, rider.id)).not.toBeNull();
    await ping(rider.id, rider.token, { lat: 22.304, lng: 70.803 }).expect(200);
    expect((await locations.getRiderLocation(rider.id))?.lng).toBeCloseTo(70.803, 4);
    await redis.del(riderHeartbeatKey(rider.id));
    expect(await locations.isRiderOnline(rider.id)).toBe(false);
    await ping(rider.id, rider.token).expect(200);
    expect(await locations.isRiderOnline(rider.id)).toBe(true);
  });

  it('sorts eligible riders, filters radius, offline and disabled riders, and does not truncate early', async () => {
    const first = await actor('RIDER', 1);
    const second = await actor('RIDER', 2);
    const third = await actor('RIDER', 2);
    await ping(first.id, first.token, { lat: 10, lng: 20 });
    await ping(second.id, second.token, { lat: 10.001, lng: 20 });
    await ping(third.id, third.token, { lat: 10.006, lng: 20 });
    await prisma.rider.update({ where: { id: first.id }, data: { available: false } });
    expect((await locations.findNearbyRiders(10, 20, 1, 1))[0]?.riderId).toBe(second.id);
    expect((await locations.findNearbyRiders(10, 20, 0.05)).map((r) => r.riderId)).not.toContain(
      third.id,
    );
    await redis.del(riderHeartbeatKey(second.id));
    expect((await locations.findNearbyRiders(10, 20, 1)).map((r) => r.riderId)).not.toContain(
      second.id,
    );
    expect(await locations.findNearbyRiders(0, 0, 1)).toEqual([]);
  });

  it('cleans stale members but preserves a fresh heartbeat during cleanup', async () => {
    const stale = await actor('RIDER');
    const fresh = await actor('RIDER');
    await locations.updateRiderLocation(stale.id, { lat: 22.3, lng: 70.8 });
    await locations.updateRiderLocation(fresh.id, { lat: 22.3, lng: 70.8 });
    await redis.del(riderHeartbeatKey(stale.id));
    await redis.zadd(RIDER_LAST_SEEN_KEY, Date.now() - 5000, stale.id);
    await redis.zadd(RIDER_LAST_SEEN_KEY, Date.now() - 5000, fresh.id);
    for (let batch = 0; batch < 10; batch++) {
      await locations.removeStaleRiders();
      if (!(await redis.zscore(RIDER_LAST_SEEN_KEY, stale.id))) break;
    }
    expect((await redis.geopos(RIDER_GEO_KEY, stale.id))[0]).toBeNull();
    expect((await redis.geopos(RIDER_GEO_KEY, fresh.id))[0]).not.toBeNull();
  });

  it('excludes reserved and assigned riders at capacity using PostgreSQL counters', async () => {
    const reserved = await actor('RIDER', 1);
    const assigned = await actor('RIDER', 1);
    const customer = await actor('CUSTOMER');
    const owner = await actor('CUSTOMER');
    const kitchen = await prisma.restaurant.create({
      data: { userId: owner.id, name: 'Test kitchen', latitude: 10, longitude: 20 },
    });
    for (const [index, rider] of [reserved, assigned].entries()) {
      const order = await prisma.order.create({
        data: {
          customerId: customer.id,
          restaurantId: kitchen.id,
          status: 'READY',
          totalMinor: 100n,
          deliveryLatitude: 10,
          deliveryLongitude: 20,
        },
      });
      orderIds.push(order.id);
      const offer = await prisma.dispatchOffer.create({
        data: {
          orderId: order.id,
          riderId: rider.id,
          attempt: 1,
          expiresAt: new Date(Date.now() + 30000),
        },
      });
      if (index === 1) {
        await prisma.dispatchOffer.update({
          where: { id: offer.id },
          data: { status: 'ACCEPTED' },
        });
        await prisma.assignment.create({
          data: { orderId: order.id, riderId: rider.id, offerId: offer.id },
        });
      }
      await ping(rider.id, rider.token, { lat: 10, lng: 20 }).expect(200);
    }
    const candidates = await locations.findNearbyRiders(10, 20, 1);
    expect(candidates.map((r) => r.riderId)).not.toContain(reserved.id);
    expect(candidates.map((r) => r.riderId)).not.toContain(assigned.id);
  });

  it('expires a short heartbeat and accepts the next location ping', async () => {
    const rider = await actor('RIDER');
    await locations.updateRiderLocation(rider.id, { lat: 22.3, lng: 70.8 });
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(await locations.isRiderOnline(rider.id)).toBe(false);
    expect((await locations.findNearbyRiders(22.3, 70.8, 1)).map((r) => r.riderId)).not.toContain(
      rider.id,
    );
    await locations.updateRiderLocation(rider.id, { lat: 22.3, lng: 70.8 });
    expect(await locations.isRiderOnline(rider.id)).toBe(true);
  });

  it('publishes events and serializes concurrent updates', async () => {
    const rider = await actor('RIDER');
    const subscriber = redis.duplicate();
    await subscriber.subscribe(riderLocationChannel(rider.id));
    const event = new Promise<string>((resolve) =>
      subscriber.once('message', (_channel, payload) => resolve(payload)),
    );
    await Promise.all(
      Array.from({ length: 20 }, (_, n) =>
        ping(rider.id, rider.token, { lat: 22.3 + n / 10000, lng: 70.8 + n / 10000 }).then((r) =>
          expect(r.status).toBe(200),
        ),
      ),
    );
    expect(JSON.parse(await event)).toMatchObject({
      type: 'rider.location.updated',
      riderId: rider.id,
    });
    expect(await locations.isRiderOnline(rider.id)).toBe(true);
    expect((await redis.geopos(RIDER_GEO_KEY, rider.id))[0]).not.toBeNull();
    await subscriber.quit();
  });

  it('returns a consistent 503 when Redis rejects a location write', async () => {
    const rider = await actor('RIDER');
    const failure = jest.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('simulated outage'));
    try {
      const response = await ping(rider.id, rider.token).expect(503);
      expect(response.body.error.code).toBe('LOCATION_UNAVAILABLE');
    } finally {
      failure.mockRestore();
    }
  });

  it('initializes 100 evaluation actors through the shared service', async () => {
    const result = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 100,
        restaurants: 0,
        customers: 0,
        near: { lat: 22.3039, lng: 70.8022 },
        rider_capacity: 3,
      })
      .expect(200);
    const ids = result.body.riders.map((r: { id: string }) => r.id);
    riderIds.push(...ids);
    const records = await prisma.rider.findMany({
      where: { id: { in: ids } },
      select: { userId: true },
    });
    users.push(...records.map((r) => r.userId));
    expect(result.body.riders).toHaveLength(100);
    expect(await redis.exists(riderHeartbeatKey(ids[99]))).toBe(1);
    expect(await prisma.rider.count({ where: { id: { in: ids }, capacity: 3 } })).toBe(100);
    for (let start = 0; start < 100; start += 20) {
      const results = await Promise.all(
        result.body.riders
          .slice(start, start + 20)
          .map((r: { id: string; token: string }, index: number) =>
            ping(r.id, r.token, { lat: 22.3039 + (start + index) / 100000, lng: 70.8022 }),
          ),
      );
      expect(results.every((response) => response.status === 200)).toBe(true);
    }
  });
});
