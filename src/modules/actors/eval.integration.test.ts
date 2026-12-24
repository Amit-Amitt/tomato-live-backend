import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { createApp } from '../../app';
import { createLogger } from '../../infrastructure/logger';
import { RIDER_GEO_KEY, riderHeartbeatKey } from '../../infrastructure/location';
import { RIDER_LAST_SEEN_KEY } from '../riders/rider.location.service';
import { verifyAccessToken } from '../auth/auth.service';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const tokens = { secret: 'evaluation-test-secret-at-least-32-characters', expiresInSeconds: 3600 };
const logger = createLogger({ LOG_LEVEL: 'silent' });
const checks = { postgres: async () => 1, redis: async () => 'PONG' };
const enabled = createApp(checks, logger, { prisma, redis, tokens, evalMode: true });
const disabled = createApp(checks, logger, { prisma, redis, tokens, evalMode: false });
const created = { users: [] as string[], riders: [] as string[], restaurants: [] as string[] };

const body = {
  riders: 2,
  restaurants: 1,
  customers: 3,
  near: { lat: 22.3039, lng: 70.8022 },
  rider_capacity: 3,
};

beforeAll(async () => prisma.$connect());
afterAll(async () => {
  if (created.riders.length) {
    await redis.zrem(RIDER_GEO_KEY, ...created.riders);
    await redis.zrem(RIDER_LAST_SEEN_KEY, ...created.riders);
    await redis.del(...created.riders.map(riderHeartbeatKey));
  }
  await prisma.rider.deleteMany({ where: { id: { in: created.riders } } });
  await prisma.restaurant.deleteMany({ where: { id: { in: created.restaurants } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  await prisma.$disconnect();
  await redis.quit();
});

function track(result: {
  riders: { id: string; token: string }[];
  restaurants: { id: string; token: string }[];
  customers: { id: string; token: string }[];
}) {
  created.riders.push(...result.riders.map((r) => r.id));
  created.restaurants.push(...result.restaurants.map((r) => r.id));
  created.users.push(
    ...[...result.riders, ...result.restaurants, ...result.customers].map(
      (a) => verifyAccessToken(a.token, tokens).userId,
    ),
  );
}

describe('evaluation actors contract', () => {
  it('returns 404 when disabled and validates all input when enabled', async () => {
    await request(disabled)
      .post('/api/eval/actors')
      .send(body)
      .expect(404, { error: { code: 'NOT_FOUND', message: 'Route not found' } });
    await request(enabled)
      .post('/api/eval/actors')
      .send({ ...body, near: { lat: 91, lng: 70 } })
      .expect(400);
    await request(enabled)
      .post('/api/eval/actors')
      .send({ ...body, rider_capacity: 0 })
      .expect(400);
    await request(enabled)
      .post('/api/eval/actors')
      .send({ ...body, admin: 1 })
      .expect(400);
  });

  it('returns exact actor shapes, usable tokens, capacity, locations, and unique IDs on repeat', async () => {
    const first = await request(enabled).post('/api/eval/actors').send(body).expect(200);
    const second = await request(enabled).post('/api/eval/actors').send(body).expect(200);
    track(first.body);
    track(second.body);
    expect(Object.keys(first.body).sort()).toEqual(['customers', 'restaurants', 'riders']);
    expect(first.body.riders).toHaveLength(2);
    expect(first.body.restaurants).toHaveLength(1);
    expect(first.body.customers).toHaveLength(3);
    expect(Object.keys(first.body.riders[0]).sort()).toEqual(['capacity', 'id', 'token']);
    expect(Object.keys(first.body.restaurants[0]).sort()).toEqual(['id', 'token']);
    expect(Object.keys(first.body.customers[0]).sort()).toEqual(['id', 'token']);
    expect(first.body.riders[0].capacity).toBe(3);
    const rider = await prisma.rider.findUniqueOrThrow({ where: { id: first.body.riders[0].id } });
    expect(rider.capacity).toBe(3);
    expect(verifyAccessToken(first.body.riders[0].token, tokens)).toMatchObject({
      actorId: rider.id,
      role: 'RIDER',
    });
    expect(await redis.geopos(RIDER_GEO_KEY, rider.id)).toHaveLength(1);
    expect(await redis.exists(riderHeartbeatKey(rider.id))).toBe(1);
    expect(
      await prisma.restaurant.findUnique({ where: { id: first.body.restaurants[0].id } }),
    ).not.toBeNull();
    await request(enabled)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${first.body.customers[0].token}`)
      .expect(200, { id: first.body.customers[0].id, role: 'CUSTOMER' });
    expect(new Set([...first.body.riders, ...second.body.riders].map((a) => a.id)).size).toBe(4);
  });

  it('creates 100 riders and 300 customers in bulk', async () => {
    const result = await request(enabled)
      .post('/api/eval/actors')
      .send({ ...body, riders: 100, restaurants: 10, customers: 300, rider_capacity: 2 })
      .expect(200);
    track(result.body);
    expect(result.body.riders).toHaveLength(100);
    expect(result.body.restaurants).toHaveLength(10);
    expect(result.body.customers).toHaveLength(300);
    expect(
      await prisma.rider.count({
        where: { id: { in: result.body.riders.map((r: { id: string }) => r.id) }, capacity: 2 },
      }),
    ).toBe(100);
    expect(verifyAccessToken(result.body.customers[299].token, tokens)).toMatchObject({
      actorId: result.body.customers[299].id,
      role: 'CUSTOMER',
    });
  });
});
