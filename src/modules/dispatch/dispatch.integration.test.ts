import { randomUUID } from 'node:crypto';
import request from 'supertest';
import Redis from 'ioredis';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../app';
import { createLogger } from '../../infrastructure/logger';
import { issueAccessToken } from '../auth/auth.service';
import { OrderService } from '../orders/order.service';
import {
  createRiderLocationService,
  RIDER_GEO_KEY,
  RIDER_LAST_SEEN_KEY,
  riderHeartbeatKey,
} from '../riders/rider.location.service';
import {
  createDispatchQueue,
  createDispatchWorker,
  DISPATCH_JOB,
  EXPIRE_JOB,
  dispatchJobId,
} from './dispatch.queue';
import { DispatchService } from './dispatch.service';
import { OfferService } from './offer.service';
import { OutboxPublisher } from './outbox.publisher';
import { DispatchRecovery } from './dispatch.recovery';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
});
const producer = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const prefix = `phase8_${randomUUID()}`;
const queue = createDispatchQueue(producer, prefix);
const tokens = {
  secret: 'dispatch-integration-secret-at-least-32-characters',
  expiresInSeconds: 3600,
};
const logger = createLogger({ LOG_LEVEL: 'silent' });
const app = createApp({ postgres: async () => 1, redis: async () => 'PONG' }, logger, {
  prisma,
  redis,
  tokens,
  evalMode: false,
});
const locations = createRiderLocationService(redis, prisma, 60, 5);
const config = {
  radiusKm: 5,
  offerTimeoutSeconds: 30,
  retryDelayMs: 200,
  workerConcurrency: 8,
  outboxPollIntervalMs: 100,
  recoveryIntervalMs: 200,
};
const dispatch = new DispatchService(prisma, locations, queue, config);
const offers = new OfferService(prisma);
const publisher = new OutboxPublisher(prisma, queue, producer, logger);
const recovery = new DispatchRecovery(prisma, queue, dispatch, logger, 200);
const users: string[] = [];
const riders: string[] = [];
const restaurants: string[] = [];
const orders: string[] = [];
let worker: ReturnType<typeof createDispatchWorker>;
let counter = 0;

async function actor(role: 'RIDER' | 'CUSTOMER' | 'RESTAURANT', capacity = 1, lat = 20, lng = 70) {
  const user = await prisma.user.create({ data: { email: `${randomUUID()}@dispatch.test`, role } });
  users.push(user.id);
  const profile =
    role === 'RIDER'
      ? await prisma.rider.create({ data: { userId: user.id, capacity } })
      : role === 'RESTAURANT'
        ? await prisma.restaurant.create({
            data: { userId: user.id, name: 'Kitchen', latitude: lat, longitude: lng },
          })
        : null;
  if (role === 'RIDER' && profile) riders.push(profile.id);
  if (role === 'RESTAURANT' && profile) restaurants.push(profile.id);
  const id = profile?.id ?? user.id;
  return {
    id,
    userId: user.id,
    token: issueAccessToken({ userId: user.id, actorId: id, role }, tokens),
  };
}

async function fixture(riderCount = 2, capacity = 1) {
  const lat = 20 + counter++ * 0.12;
  const lng = 70;
  const customer = await actor('CUSTOMER');
  const restaurant = await actor('RESTAURANT', 1, lat, lng);
  const nearby = [];
  for (let i = 0; i < riderCount; i++) {
    const rider = await actor('RIDER', capacity);
    nearby.push(rider);
    await locations.updateRiderLocation(rider.id, { lat: lat + i * 0.001, lng });
  }
  const order = await prisma.order.create({
    data: {
      customerId: customer.id,
      restaurantId: restaurant.id,
      status: 'READY',
      totalMinor: 100n,
      deliveryLatitude: lat,
      deliveryLongitude: lng,
    },
  });
  orders.push(order.id);
  return { lat, lng, customer, restaurant, nearby, order };
}

async function waitFor<T>(read: () => Promise<T | null | undefined>, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await read();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for dispatch');
}

async function assertInvariants() {
  await prisma.$transaction(
    async (tx) => {
      const profiles = await tx.rider.findMany({ where: { id: { in: riders } } });
      const [reservedRows, assignedRows, assignmentRows, pendingRows] = await Promise.all([
        tx.dispatchOffer.groupBy({
          by: ['riderId'],
          where: { riderId: { in: riders }, status: 'PENDING' },
          _count: true,
        }),
        tx.assignment.groupBy({
          by: ['riderId'],
          where: { riderId: { in: riders }, releasedAt: null },
          _count: true,
        }),
        tx.assignment.groupBy({
          by: ['orderId'],
          where: { orderId: { in: orders } },
          _count: true,
        }),
        tx.dispatchOffer.groupBy({
          by: ['orderId'],
          where: { orderId: { in: orders }, status: 'PENDING' },
          _count: true,
        }),
      ]);
      const reserved = new Map(reservedRows.map((row) => [row.riderId, row._count]));
      const assigned = new Map(assignedRows.map((row) => [row.riderId, row._count]));
      for (const rider of profiles) {
        const held = reserved.get(rider.id) ?? 0;
        const carrying = assigned.get(rider.id) ?? 0;
        expect(rider.reservedCapacity).toBe(held);
        expect(rider.assignedCapacity).toBe(carrying);
        expect(held).toBeGreaterThanOrEqual(0);
        expect(carrying).toBeGreaterThanOrEqual(0);
        expect(held + carrying).toBeLessThanOrEqual(rider.capacity);
      }
      for (const row of [...assignmentRows, ...pendingRows])
        expect(row._count).toBeLessThanOrEqual(1);
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

beforeAll(async () => {
  await Promise.all([prisma.$connect(), redis.ping(), producer.ping()]);
  worker = createDispatchWorker(
    redis,
    8,
    async (job) => {
      if (job.name === DISPATCH_JOB) await dispatch.dispatchOrder(job.data.orderId);
      else if (job.name === EXPIRE_JOB) await dispatch.expireOffer(job.data.offerId);
    },
    prefix,
  );
});
afterAll(async () => {
  await worker?.close();
  await queue.obliterate({ force: true });
  await queue.close();
  await prisma.assignment.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.dispatchOffer.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.payment.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.idempotencyKey.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.orderItem.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: orders } } });
  await prisma.order.deleteMany({ where: { id: { in: orders } } });
  if (riders.length) {
    await redis.zrem(RIDER_GEO_KEY, ...riders);
    await redis.zrem(RIDER_LAST_SEEN_KEY, ...riders);
    await redis.del(...riders.map(riderHeartbeatKey));
  }
  await prisma.rider.deleteMany({ where: { id: { in: riders } } });
  await prisma.restaurant.deleteMany({ where: { id: { in: restaurants } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await Promise.all([prisma.$disconnect(), redis.quit(), producer.quit()]);
});

describe('asynchronous dispatch with PostgreSQL, Redis and BullMQ', () => {
  it('publishes a READY outbox event once and dispatches the nearest rider', async () => {
    const f = await fixture();
    const event = await prisma.outboxEvent.create({
      data: {
        aggregateType: 'order',
        aggregateId: f.order.id,
        eventType: 'dispatch_requested',
        payload: { orderId: f.order.id },
      },
    });
    expect(await publisher.publishBatch()).toBeGreaterThanOrEqual(1);
    const job = await queue.getJob(dispatchJobId(event.id));
    expect(job?.data.orderId).toBe(f.order.id);
    await publisher.publishBatch();
    const offer = await waitFor(() =>
      prisma.dispatchOffer.findFirst({ where: { orderId: f.order.id, status: 'PENDING' } }),
    );
    expect(offer.riderId).toBe(f.nearby[0]?.id);
    expect(
      (await prisma.rider.findUniqueOrThrow({ where: { id: offer.riderId } })).reservedCapacity,
    ).toBe(1);
    await assertInvariants();
  });

  it('writes the dispatch intent on the real READY state transition', async () => {
    const f = await fixture(1);
    const order = await prisma.order.create({
      data: {
        customerId: f.customer.id,
        restaurantId: f.restaurant.id,
        status: 'PLACED',
        totalMinor: 100n,
        deliveryLatitude: f.lat,
        deliveryLongitude: f.lng,
      },
    });
    orders.push(order.id);
    await prisma.payment.create({
      data: { orderId: order.id, provider: 'mock', status: 'SUCCEEDED', amountMinor: 100n },
    });
    const route = `/api/orders/${order.id}/status`;
    await request(app)
      .post(route)
      .set('Authorization', `Bearer ${f.restaurant.token}`)
      .send({ status: 'ACCEPTED' })
      .expect(200);
    await request(app)
      .post(route)
      .set('Authorization', `Bearer ${f.restaurant.token}`)
      .send({ status: 'READY' })
      .expect(200);
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: {
        aggregateId: order.id,
        eventType: 'dispatch_requested',
      },
    });
    await publisher.publishBatch();
    expect((await queue.getJob(dispatchJobId(event.id)))?.data.orderId).toBe(order.id);
    await waitFor(() =>
      prisma.dispatchOffer.findFirst({ where: { orderId: order.id, status: 'PENDING' } }),
    );
    await assertInvariants();
  });

  it('publishes one deterministic job under parallel outbox publishers', async () => {
    const f = await fixture(1);
    const event = await prisma.outboxEvent.create({
      data: {
        aggregateType: 'order',
        aggregateId: f.order.id,
        eventType: 'dispatch_requested',
        payload: { orderId: f.order.id },
      },
    });
    // Simulates queue insertion followed by publisher crash before marking the row.
    await queue.add(DISPATCH_JOB, { orderId: f.order.id }, { jobId: dispatchJobId(event.id) });
    const otherPublisher = new OutboxPublisher(prisma, queue, producer, logger);
    await Promise.all([publisher.publishBatch(), otherPublisher.publishBatch()]);
    expect(
      (await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).publishedAt,
    ).not.toBeNull();
    expect((await queue.getJob(dispatchJobId(event.id)))?.data.orderId).toBe(f.order.id);
    expect(
      await prisma.dispatchOffer.count({ where: { orderId: f.order.id, status: 'PENDING' } }),
    ).toBeLessThanOrEqual(1);
    await assertInvariants();
  });

  it('retries a failed outbox insertion after bounded backoff', async () => {
    for (let batch = 0; batch < 5; batch++) {
      if ((await publisher.publishBatch()) === 0) break;
    }
    const f = await fixture(1);
    const event = await prisma.outboxEvent.create({
      data: {
        aggregateType: 'order',
        aggregateId: f.order.id,
        eventType: 'dispatch_requested',
        payload: { orderId: f.order.id },
      },
    });
    const originalAdd = queue.add.bind(queue);
    let failed = false;
    const failure = jest.spyOn(queue, 'add').mockImplementation(async (name, data, options) => {
      if (!failed && (data as { orderId?: string }).orderId === f.order.id) {
        failed = true;
        throw new Error('simulated queue outage');
      }
      return originalAdd(name, data, options);
    });
    try {
      await publisher.publishBatch();
    } finally {
      failure.mockRestore();
    }
    expect(failed).toBe(true);
    expect(await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      attempts: 1,
      publishedAt: null,
    });
    await publisher.publishBatch();
    expect(
      (await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).publishedAt,
    ).toBeNull();
    await prisma.outboxEvent.update({
      where: { id: event.id },
      data: {
        updatedAt: new Date(Date.now() - 5000),
      },
    });
    await publisher.publishBatch();
    expect(
      (await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).publishedAt,
    ).not.toBeNull();
    await waitFor(() =>
      prisma.dispatchOffer.findFirst({ where: { orderId: f.order.id, status: 'PENDING' } }),
    );
    await assertInvariants();
  });

  it('returns exact offers shape and enforces rider ownership and pending expiry', async () => {
    const f = await fixture();
    await dispatch.dispatchOrder(f.order.id);
    const offer = await prisma.dispatchOffer.findFirstOrThrow({
      where: { orderId: f.order.id, status: 'PENDING' },
    });
    const first = f.nearby[0]!;
    const second = f.nearby[1]!;
    await request(app).get(`/api/riders/${first.id}/offers`).expect(401);
    await request(app)
      .get(`/api/riders/${second.id}/offers`)
      .set('Authorization', `Bearer ${first.token}`)
      .expect(403);
    await request(app)
      .post(`/api/riders/${second.id}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${second.token}`)
      .expect(403);
    const listed = await request(app)
      .get(`/api/riders/${first.id}/offers`)
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    expect(listed.body).toEqual({ offers: [{ offer_id: offer.id, order_id: f.order.id }] });
    const accepted = await request(app)
      .post(`/api/riders/${first.id}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    expect(accepted.body).toMatchObject({ order_id: f.order.id, rider_id: first.id });
    expect(
      (
        await request(app)
          .get(`/api/riders/${first.id}/offers`)
          .set('Authorization', `Bearer ${first.token}`)
      ).body,
    ).toEqual({ offers: [] });
    const replay = await request(app)
      .post(`/api/riders/${first.id}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${first.token}`)
      .expect(200);
    expect(replay.body).toEqual(accepted.body);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: f.order.id } })).status).toBe(
      'READY',
    );
    await assertInvariants();
  });

  it('expires an offer, releases capacity and moves to the next rider', async () => {
    const f = await fixture();
    const shortDispatch = new DispatchService(prisma, locations, queue, {
      ...config,
      offerTimeoutSeconds: 1,
    });
    await shortDispatch.dispatchOrder(f.order.id);
    const first = await prisma.dispatchOffer.findFirstOrThrow({ where: { orderId: f.order.id } });
    await waitFor(
      async () =>
        (await prisma.dispatchOffer.findUnique({ where: { id: first.id } }))?.status === 'EXPIRED'
          ? true
          : null,
      3000,
    );
    await Promise.all([dispatch.expireOffer(first.id), dispatch.expireOffer(first.id)]);
    const second = await waitFor(() =>
      prisma.dispatchOffer.findFirst({
        where: {
          orderId: f.order.id,
          status: 'PENDING',
          attempt: 2,
        },
      }),
    );
    expect(second.riderId).toBe(f.nearby[1]!.id);
    await request(app)
      .post(`/api/riders/${f.nearby[0]!.id}/offers/${first.id}/accept`)
      .set('Authorization', `Bearer ${f.nearby[0]!.token}`)
      .expect(409);
    await assertInvariants();
  });

  it('rejects a late offer before the expiry job and rejects cancelled offers', async () => {
    const f = await fixture();
    const offer = await prisma.dispatchOffer.create({
      data: {
        orderId: f.order.id,
        riderId: f.nearby[0]!.id,
        attempt: 1,
        expiresAt: new Date(Date.now() + 1000),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await request(app)
      .post(`/api/riders/${f.nearby[0]!.id}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${f.nearby[0]!.token}`)
      .expect(409);
    expect((await offers.list(f.nearby[0]!.id)).offers).toEqual([]);
    await dispatch.expireOffer(offer.id);
    await dispatch.expireOffer(offer.id);
    const next = await waitFor(() =>
      prisma.dispatchOffer.findFirst({
        where: {
          orderId: f.order.id,
          status: 'PENDING',
          attempt: 2,
        },
      }),
    );
    await request(app)
      .post(`/api/orders/${f.order.id}/status`)
      .set('Authorization', `Bearer ${f.restaurant.token}`)
      .send({ status: 'CANCELLED' })
      .expect(200);
    await request(app)
      .post(`/api/riders/${f.nearby[1]!.id}/offers/${next.id}/accept`)
      .set('Authorization', `Bearer ${f.nearby[1]!.token}`)
      .expect(409);
    expect(
      (await prisma.rider.findUniqueOrThrow({ where: { id: next.riderId } })).reservedCapacity,
    ).toBe(0);
    await assertInvariants();
  });

  it('serializes acceptance against cancellation and releases delivery capacity once', async () => {
    const f = await fixture();
    await dispatch.dispatchOrder(f.order.id);
    const offer = await prisma.dispatchOffer.findFirstOrThrow({ where: { orderId: f.order.id } });
    const rider = f.nearby[0]!;
    const [accepted, cancelled] = await Promise.all([
      request(app)
        .post(`/api/riders/${rider.id}/offers/${offer.id}/accept`)
        .set('Authorization', `Bearer ${rider.token}`),
      request(app)
        .post(`/api/orders/${f.order.id}/status`)
        .set('Authorization', `Bearer ${f.restaurant.token}`)
        .send({ status: 'CANCELLED' }),
    ]);
    expect([200, 409]).toContain(accepted.status);
    expect(cancelled.status).toBe(200);
    await assertInvariants();

    const second = await fixture(1);
    await dispatch.dispatchOrder(second.order.id);
    const secondOffer = await prisma.dispatchOffer.findFirstOrThrow({
      where: { orderId: second.order.id },
    });
    const assignedRider = second.nearby[0]!;
    await offers.accept(assignedRider.id, secondOffer.id);
    for (const status of ['PICKED_UP', 'DELIVERED', 'DELIVERED'])
      await request(app)
        .post(`/api/orders/${second.order.id}/status`)
        .set('Authorization', `Bearer ${assignedRider.token}`)
        .send({ status })
        .expect(200);
    expect(
      (await prisma.rider.findUniqueOrThrow({ where: { id: assignedRider.id } })).assignedCapacity,
    ).toBe(0);
    await assertInvariants();
  });

  it('serializes acceptance against expiration and dispatch against cancellation', async () => {
    const f = await fixture();
    const offer = await prisma.dispatchOffer.create({
      data: {
        orderId: f.order.id,
        riderId: f.nearby[0]!.id,
        attempt: 1,
        expiresAt: new Date(Date.now() + 1000),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 950));
    const outcomes = await Promise.allSettled([
      offers.accept(f.nearby[0]!.id, offer.id),
      dispatch.expireOffer(offer.id),
    ]);
    expect(outcomes.some((outcome) => outcome.status === 'fulfilled')).toBe(true);
    await assertInvariants();
    const other = await fixture();
    await Promise.all([
      dispatch.dispatchOrder(other.order.id),
      request(app)
        .post(`/api/orders/${other.order.id}/status`)
        .set('Authorization', `Bearer ${other.restaurant.token}`)
        .send({ status: 'CANCELLED' }),
    ]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: other.order.id } })).status).toBe(
      'CANCELLED',
    );
    expect(
      await prisma.dispatchOffer.count({ where: { orderId: other.order.id, status: 'PENDING' } }),
    ).toBe(0);
    await assertInvariants();
  });

  it('releases rider capacity once under concurrent duplicate delivery requests', async () => {
    const f = await fixture(1);
    await dispatch.dispatchOrder(f.order.id);
    const offer = await prisma.dispatchOffer.findFirstOrThrow({
      where: { orderId: f.order.id, status: 'PENDING' },
    });
    const assignedRider = f.nearby[0]!;
    await offers.accept(assignedRider.id, offer.id);
    await request(app)
      .post(`/api/orders/${f.order.id}/status`)
      .set('Authorization', `Bearer ${assignedRider.token}`)
      .send({ status: 'PICKED_UP' })
      .expect(200);
    const delivered = await Promise.all(
      Array.from({ length: 12 }, () =>
        request(app)
          .post(`/api/orders/${f.order.id}/status`)
          .set('Authorization', `Bearer ${assignedRider.token}`)
          .send({ status: 'DELIVERED' }),
      ),
    );
    expect(delivered.map((result) => result.status)).toEqual(Array(12).fill(200));
    expect(
      await prisma.orderStatusHistory.count({
        where: { orderId: f.order.id, toStatus: 'DELIVERED' },
      }),
    ).toBe(1);
    expect(
      (await prisma.rider.findUniqueOrThrow({ where: { id: assignedRider.id } })).assignedCapacity,
    ).toBe(0);
    await assertInvariants();
  });

  it('keeps one assignment and capacity under concurrent accepts and dispatch jobs', async () => {
    const f = await fixture(3);
    await Promise.all(Array.from({ length: 12 }, () => dispatch.dispatchOrder(f.order.id)));
    const offer = await prisma.dispatchOffer.findFirstOrThrow({
      where: { orderId: f.order.id, status: 'PENDING' },
    });
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => offers.accept(offer.riderId, offer.id)),
    );
    expect(new Set(responses.map((r) => r.assignment_id)).size).toBe(1);
    expect(await prisma.assignment.count({ where: { orderId: f.order.id } })).toBe(1);
    await assertInvariants();
  });

  it('recovers READY orders with no job and excludes offline and full riders', async () => {
    const f = await fixture(3);
    await redis.del(riderHeartbeatKey(f.nearby[0]!.id));
    await prisma.rider.update({ where: { id: f.nearby[1]!.id }, data: { available: false } });
    await recovery.reconcile();
    const offer = await waitFor(() =>
      prisma.dispatchOffer.findFirst({ where: { orderId: f.order.id, status: 'PENDING' } }),
    );
    expect(offer.riderId).toBe(f.nearby[2]!.id);
    await assertInvariants();
  });

  it('retries after no riders are available and discovers a rider who comes online', async () => {
    const f = await fixture(0);
    await dispatch.dispatchOrder(f.order.id);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: f.order.id } })).dispatchNextAttemptAt,
    ).not.toBeNull();
    const rider = await actor('RIDER');
    await locations.updateRiderLocation(rider.id, { lat: f.lat, lng: f.lng });
    const offer = await waitFor(() =>
      prisma.dispatchOffer.findFirst({ where: { orderId: f.order.id, status: 'PENDING' } }),
    );
    expect(offer.riderId).toBe(rider.id);
    await assertInvariants();
  });

  it('recovers an expired offer whose delayed job is missing', async () => {
    const f = await fixture();
    const offer = await prisma.dispatchOffer.create({
      data: {
        orderId: f.order.id,
        riderId: f.nearby[0]!.id,
        attempt: 1,
        expiresAt: new Date(Date.now() + 1000),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await recovery.reconcile();
    expect((await prisma.dispatchOffer.findUniqueOrThrow({ where: { id: offer.id } })).status).toBe(
      'EXPIRED',
    );
    await waitFor(() =>
      prisma.dispatchOffer.findFirst({ where: { orderId: f.order.id, attempt: 2 } }),
    );
    await assertInvariants();
  });

  it('reissues a missing delayed job for a live pending offer', async () => {
    const f = await fixture(1);
    const offer = await prisma.dispatchOffer.create({
      data: {
        orderId: f.order.id,
        riderId: f.nearby[0]!.id,
        attempt: 1,
        expiresAt: new Date(Date.now() + 30000),
      },
    });
    await recovery.reconcile();
    const delayed = await queue.getJobs(['delayed'], 0, 1000);
    expect(delayed.some((job) => job.name === EXPIRE_JOB && job.data.offerId === offer.id)).toBe(
      true,
    );
    await assertInvariants();
  });

  it('rolls back a failed offer insert without reserving capacity', async () => {
    const f = await fixture(1);
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION test_reject_phase8_offer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."orderId" = '${f.order.id}'::uuid THEN RAISE EXCEPTION 'test offer rejection'; END IF; RETURN NEW; END; $$`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_reject_phase8_offer BEFORE INSERT ON dispatch_offers FOR EACH ROW EXECUTE FUNCTION test_reject_phase8_offer()`,
    );
    try {
      await expect(dispatch.dispatchOrder(f.order.id)).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER test_reject_phase8_offer ON dispatch_offers`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION test_reject_phase8_offer()`);
    }
    expect(await prisma.dispatchOffer.count({ where: { orderId: f.order.id } })).toBe(0);
    expect(
      (await prisma.rider.findUniqueOrThrow({ where: { id: f.nearby[0]!.id } })).reservedCapacity,
    ).toBe(0);
    await assertInvariants();
  });

  it('preserves invariants with parallel orders competing for rider capacity', async () => {
    const f = await fixture(5, 2);
    const orderIds = [f.order.id];
    for (let i = 0; i < 20; i++) {
      const order = await prisma.order.create({
        data: {
          customerId: f.customer.id,
          restaurantId: f.restaurant.id,
          status: 'READY',
          totalMinor: 100n,
          deliveryLatitude: f.lat,
          deliveryLongitude: f.lng,
        },
      });
      orders.push(order.id);
      orderIds.push(order.id);
    }
    await Promise.all(orderIds.map((id) => dispatch.dispatchOrder(id)));
    await assertInvariants();
    const pending = await prisma.dispatchOffer.count({
      where: { orderId: { in: orderIds }, status: 'PENDING' },
    });
    expect(pending).toBeLessThanOrEqual(10);
  }, 30000);

  it('recovers a READY order after a worker restart', async () => {
    await worker.close();
    const f = await fixture(1);
    await recovery.reconcile();
    worker = createDispatchWorker(
      redis,
      8,
      async (job) => {
        if (job.name === DISPATCH_JOB) await dispatch.dispatchOrder(job.data.orderId);
        else if (job.name === EXPIRE_JOB) await dispatch.expireOffer(job.data.offerId);
      },
      prefix,
    );
    await waitFor(() =>
      prisma.dispatchOffer.findFirst({ where: { orderId: f.order.id, status: 'PENDING' } }),
    );
    await assertInvariants();
  });

  it('keeps capacity and uniqueness under 100 riders and 300 parallel READY orders', async () => {
    const started = performance.now();
    const lat = 20 + counter++ * 0.12;
    const customer = await actor('CUSTOMER');
    const restaurant = await actor('RESTAURANT', 1, lat, 70);
    const profiles = Array.from({ length: 100 }, () => ({
      userId: randomUUID(),
      id: randomUUID(),
    }));
    users.push(...profiles.map((profile) => profile.userId));
    riders.push(...profiles.map((profile) => profile.id));
    await prisma.user.createMany({
      data: profiles.map((profile) => ({
        id: profile.userId,
        email: `${profile.id}@dispatch.test`,
        role: 'RIDER',
      })),
    });
    await prisma.rider.createMany({
      data: profiles.map((profile) => ({
        id: profile.id,
        userId: profile.userId,
        capacity: 2,
      })),
    });
    await locations.initializeRiderLocations(
      profiles.map((profile, index) => ({
        id: profile.id,
        lat: lat + (index % 10) * 0.0002,
        lng: 70 + Math.floor(index / 10) * 0.0002,
      })),
    );
    const ids = Array.from({ length: 300 }, () => randomUUID());
    orders.push(...ids);
    await prisma.order.createMany({
      data: ids.map((id) => ({
        id,
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: 'READY',
        totalMinor: 100n,
        deliveryLatitude: lat,
        deliveryLongitude: 70,
      })),
    });
    await queue.addBulk(
      ids.map((id) => ({
        name: DISPATCH_JOB,
        data: { orderId: id },
        opts: { jobId: `stress_${id}` },
      })),
    );
    await waitFor(async () => {
      const [offered, deferred] = await Promise.all([
        prisma.dispatchOffer.count({ where: { orderId: { in: ids }, status: 'PENDING' } }),
        prisma.order.count({ where: { id: { in: ids }, dispatchNextAttemptAt: { not: null } } }),
      ]);
      return offered + deferred === 300 ? true : null;
    }, 90000);
    await assertInvariants();
    const offered = await prisma.dispatchOffer.count({
      where: { orderId: { in: ids }, status: 'PENDING' },
    });
    const pending = await prisma.dispatchOffer.findMany({
      where: { orderId: { in: ids }, status: 'PENDING' },
      select: { id: true, riderId: true },
    });
    for (let start = 0; start < pending.length; start += 20)
      await Promise.all(
        pending.slice(start, start + 20).map((offer) => offers.accept(offer.riderId, offer.id)),
      );
    await assertInvariants();
    const firstAssignments = await prisma.assignment.findMany({
      where: { orderId: { in: ids } },
      orderBy: { id: 'asc' },
      take: 100,
      select: { orderId: true, riderId: true },
    });
    const riderUsers = new Map<string, string>(
      profiles.map((profile) => [profile.id, profile.userId]),
    );
    const orderService = new OrderService(prisma);
    for (let start = 0; start < firstAssignments.length; start += 20)
      await Promise.all(
        firstAssignments.slice(start, start + 20).map(async (assignment) => {
          const principal = {
            userId: riderUsers.get(assignment.riderId)!,
            actorId: assignment.riderId,
            role: 'RIDER' as const,
          };
          await orderService.changeStatus(assignment.orderId, 'PICKED_UP', principal);
          await orderService.changeStatus(assignment.orderId, 'DELIVERED', principal);
        }),
      );
    await waitFor(async () => {
      const count = await prisma.dispatchOffer.count({
        where: { orderId: { in: ids }, status: 'PENDING' },
      });
      return count === 100 ? true : null;
    }, 90000);
    const resumed = await prisma.dispatchOffer.findMany({
      where: { orderId: { in: ids }, status: 'PENDING' },
      select: { id: true, riderId: true },
    });
    for (let start = 0; start < resumed.length; start += 20)
      await Promise.all(
        resumed.slice(start, start + 20).map((offer) => offers.accept(offer.riderId, offer.id)),
      );
    await assertInvariants();
    const assigned = await prisma.assignment.count({ where: { orderId: { in: ids } } });
    const elapsedMs = Math.round(performance.now() - started);
    console.info(
      JSON.stringify({
        stressRiders: 100,
        stressOrders: 300,
        initialOffers: offered,
        assigned,
        delivered: firstAssignments.length,
        elapsedMs,
      }),
    );
    expect(offered).toBe(200);
    expect(assigned).toBe(300);
  }, 120000);
});
