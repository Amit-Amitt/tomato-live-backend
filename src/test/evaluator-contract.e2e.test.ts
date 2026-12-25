import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import request from 'supertest';
import Redis from 'ioredis';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../app';
import { createLogger } from '../infrastructure/logger';
import { issueAccessToken, verifyAccessToken } from '../modules/auth/auth.service';
import {
  createDispatchQueue,
  createDispatchWorker,
  DISPATCH_JOB,
  EXPIRE_JOB,
} from '../modules/dispatch/dispatch.queue';
import { DispatchService } from '../modules/dispatch/dispatch.service';
import { OutboxPublisher } from '../modules/dispatch/outbox.publisher';
import { createRiderLocationService } from '../modules/riders/rider.location.service';
import { signPaymentWebhook } from '../modules/payments/payment.signature';
import { auditInvariants } from './invariants';
import type { AiProvider, AiResponse } from '../modules/support/support.types';
import type { SseManager } from '../modules/tracking/sse.manager';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379/1', {
  maxRetriesPerRequest: null,
});
const producer = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379/1');
const prefix = `phase11_${randomUUID()}`;
const queue = createDispatchQueue(producer, prefix);
const logger = createLogger({ LOG_LEVEL: 'silent' });
const tokens = { secret: 'phase11-e2e-secret-at-least-32-characters', expiresInSeconds: 3600 };
const webhookSecret = 'whsec_aiopen_r2_test';
const complete = jest.fn<Promise<AiResponse>, Parameters<AiProvider['complete']>>();
const provider: AiProvider = { complete };
const app = createApp({ postgres: async () => 1, redis: async () => 'PONG' }, logger, {
  prisma,
  redis,
  tokens,
  evalMode: true,
  webhook: { secret: webhookSecret, toleranceSeconds: 300 },
  aiProvider: provider,
  sse: { heartbeatIntervalMs: 1000, snapshotRefreshIntervalMs: 1000 },
});
const dispatch = new DispatchService(prisma, createRiderLocationService(redis, prisma), queue, {
  radiusKm: 5,
  offerTimeoutSeconds: 30,
  retryDelayMs: 2000,
  workerConcurrency: 4,
  outboxPollIntervalMs: 100,
  recoveryIntervalMs: 1000,
});
const publisher = new OutboxPublisher(prisma, queue, producer, logger);
const actorIds = { users: [] as string[], riders: [] as string[], restaurants: [] as string[] };
const orderIds: string[] = [];
let worker: ReturnType<typeof createDispatchWorker>;
let server: Server;
let baseUrl: string;
let restartedApp: ReturnType<typeof createApp> | null = null;

type Actor = { id: string; token: string; capacity?: number };
async function waitFor<T>(check: () => Promise<T | null>, timeoutMs = 10000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for worker result');
}

beforeAll(async () => {
  await Promise.all([prisma.$connect(), redis.ping(), producer.ping()]);
  worker = createDispatchWorker(
    redis,
    4,
    async (job) => {
      if (job.name === DISPATCH_JOB) await dispatch.dispatchOrder(job.data.orderId);
      else if (job.name === EXPIRE_JOB) await dispatch.expireOffer(job.data.offerId);
    },
    prefix,
  );
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await (app.locals.sseManager as SseManager).closeAll();
  if (restartedApp) await (restartedApp.locals.sseManager as SseManager).closeAll();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await worker.close();
  await queue.obliterate({ force: true });
  await queue.close();
  await prisma.assignment.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.dispatchOffer.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.webhookEvent.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.payment.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.idempotencyKey.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: orderIds } } });
  await prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.rider.deleteMany({ where: { id: { in: actorIds.riders } } });
  await prisma.restaurant.deleteMany({ where: { id: { in: actorIds.restaurants } } });
  await prisma.user.deleteMany({ where: { id: { in: actorIds.users } } });
  const locations = createRiderLocationService(redis, prisma);
  await locations.removeRiderLocations(actorIds.riders);
  await Promise.all([prisma.$disconnect(), redis.quit(), producer.quit()]);
});

it('follows every evaluator API contract through a complete paid, dispatched and tracked delivery', async () => {
  const actorsResponse = await request(app)
    .post('/api/eval/actors')
    .send({
      riders: 1,
      restaurants: 1,
      customers: 2,
      near: { lat: 22.3039, lng: 70.8022 },
      rider_capacity: 2,
    })
    .expect(200);
  expect(Object.keys(actorsResponse.body).sort()).toEqual(['customers', 'restaurants', 'riders']);
  const rider = actorsResponse.body.riders[0] as Actor;
  const restaurant = actorsResponse.body.restaurants[0] as Actor;
  const customer = actorsResponse.body.customers[0] as Actor;
  const other = actorsResponse.body.customers[1] as Actor;
  expect(Object.keys(rider).sort()).toEqual(['capacity', 'id', 'token']);
  expect(Object.keys(restaurant).sort()).toEqual(['id', 'token']);
  expect(Object.keys(customer).sort()).toEqual(['id', 'token']);
  for (const actor of [rider, restaurant, customer, other])
    actorIds.users.push(verifyAccessToken(actor.token, tokens).userId);
  actorIds.riders.push(rider.id);
  actorIds.restaurants.push(restaurant.id);
  const as = (actor: Actor) => `Bearer ${actor.token}`;
  await request(app)
    .post(`/api/riders/${rider.id}/location`)
    .set('Authorization', as(rider))
    .send({ lat: 22.304, lng: 70.802 })
    .expect(200);
  await request(app)
    .post(`/api/riders/${rider.id}/location`)
    .set('Authorization', as(other))
    .send({ lat: 22.304, lng: 70.802 })
    .expect(403);
  const createBody = {
    restaurant_id: restaurant.id,
    items: [{ name: 'Meal', quantity: 2, unit_price: 250 }],
    delivery_lat: 22.31,
    delivery_lng: 70.81,
  };
  await request(app)
    .post('/api/orders')
    .set('Authorization', as(customer))
    .send(createBody)
    .expect(400);
  const created = await request(app)
    .post('/api/orders')
    .set('Authorization', as(customer))
    .set('Idempotency-Key', randomUUID())
    .send(createBody)
    .expect(201);
  const orderId = created.body.id as string;
  orderIds.push(orderId);
  expect(created.body).toMatchObject({
    id: orderId,
    status: 'PLACED',
    total: 500,
    payment_status: 'PENDING',
  });
  await request(app).get(`/api/orders/${orderId}`).set('Authorization', as(other)).expect(403);
  await request(app).get(`/api/orders/${orderId}`).set('Authorization', as(customer)).expect(200);
  await request(app)
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', as(restaurant))
    .send({ status: 'ACCEPTED' })
    .expect(409);
  const event = JSON.stringify({
    id: `evt_${randomUUID()}`,
    type: 'payment.succeeded',
    data: { order_id: orderId, amount: 500 },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  await request(app)
    .post('/api/payments/webhook')
    .set('Content-Type', 'application/json')
    .set(
      'X-Signature',
      `t=${timestamp},v1=${signPaymentWebhook(Buffer.from(event), timestamp, webhookSecret)}`,
    )
    .send(event)
    .expect(200, { received: true });
  expect(
    (await request(app).get(`/api/orders/${orderId}`).set('Authorization', as(customer))).body,
  ).toMatchObject({ status: 'PLACED', payment_status: 'SUCCEEDED' });
  await request(app)
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', as(restaurant))
    .send({ status: 'ACCEPTED' })
    .expect(200);
  await request(app)
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', as(restaurant))
    .send({ status: 'READY' })
    .expect(200);
  expect(await prisma.assignment.count({ where: { orderId } })).toBe(0);
  expect(
    await prisma.outboxEvent.count({
      where: { aggregateId: orderId, eventType: 'dispatch_requested' },
    }),
  ).toBe(1);
  await publisher.publishBatch();
  const offer = await waitFor(async () =>
    prisma.dispatchOffer.findFirst({ where: { orderId, status: 'PENDING' } }),
  );
  const listed = await request(app)
    .get(`/api/riders/${rider.id}/offers`)
    .set('Authorization', as(rider))
    .expect(200);
  expect(listed.body).toEqual({ offers: [{ offer_id: offer.id, order_id: orderId }] });
  await request(app)
    .get(`/api/riders/${rider.id}/offers`)
    .set('Authorization', as(other))
    .expect(403);
  const accepted = await request(app)
    .post(`/api/riders/${rider.id}/offers/${offer.id}/accept`)
    .set('Authorization', as(rider))
    .expect(200);
  expect(accepted.body).toMatchObject({ order_id: orderId, rider_id: rider.id });
  expect(await prisma.assignment.count({ where: { orderId } })).toBe(1);
  await publisher.publishBatch();
  const stream = new AbortController();
  const sse = await fetch(`${baseUrl}/api/orders/${orderId}/track`, {
    headers: { authorization: as(customer) },
    signal: stream.signal,
  });
  expect(sse.status).toBe(200);
  expect(sse.headers.get('content-type')).toContain('text/event-stream');
  const reader = sse.body!.getReader();
  let buffer = '';
  const nextFrame = async (name: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.startsWith(`event: ${name}\n`))
          return JSON.parse(frame.match(/^data: (.+)$/m)?.[1] ?? '{}') as Record<string, unknown>;
      }
      const result = await new Promise<Awaited<ReturnType<typeof reader.read>>>(
        (resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('SSE timeout')), 5000);
          void reader.read().then(
            (value) => {
              clearTimeout(timeout);
              resolve(value);
            },
            (error: unknown) => {
              clearTimeout(timeout);
              reject(error);
            },
          );
        },
      );
      if (result.done) throw new Error('SSE closed');
      buffer += new TextDecoder().decode(result.value);
    }
    throw new Error(`Missing ${name}`);
  };
  try {
    expect(await nextFrame('order.snapshot')).toMatchObject({
      order_id: orderId,
      status: 'READY',
      rider_id: rider.id,
    });
    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', as(rider))
      .send({ status: 'PICKED_UP' })
      .expect(200);
    await publisher.publishBatch();
    expect(await nextFrame('order.status.updated')).toMatchObject({ status: 'PICKED_UP' });
    await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set('Authorization', as(rider))
      .send({ lat: 22.307, lng: 70.806 })
      .expect(200);
    expect(await nextFrame('rider.location.updated')).toMatchObject({ rider_id: rider.id });
    expect(Number((await nextFrame('eta.updated')).eta_seconds)).toBeGreaterThan(0);
    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', as(rider))
      .send({ status: 'DELIVERED' })
      .expect(200);
    await publisher.publishBatch();
    expect(await nextFrame('order.delivered')).toMatchObject({ status: 'DELIVERED' });
  } finally {
    stream.abort();
    await reader.cancel().catch(() => undefined);
  }
  expect((await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } })).assignedCapacity).toBe(
    0,
  );
  const finalOrder = await request(app)
    .get(`/api/orders/${orderId}`)
    .set('Authorization', as(customer))
    .expect(200);
  expect(finalOrder.body).toMatchObject({ status: 'DELIVERED', total: 500 });
  complete
    .mockResolvedValueOnce({
      content: null,
      toolCalls: [
        {
          id: 'status_1',
          name: 'get_order_status',
          arguments: JSON.stringify({ order_id: orderId }),
        },
      ],
    })
    .mockResolvedValueOnce({ content: 'The order is READY', toolCalls: [] });
  const support = await request(app)
    .post('/api/support/ask')
    .set('Authorization', as(customer))
    .send({ order_id: orderId, question: 'Where is my order?' })
    .expect(200);
  expect(support.body).toMatchObject({
    order_id: orderId,
    status: 'DELIVERED',
    mode: 'tool_grounded',
  });
  expect(support.body.answer).toContain('DELIVERED');
  const docs = await request(app).get('/docs/').expect(200);
  expect(docs.text).toContain('Swagger UI');
  const audit = await auditInvariants(prisma, [orderId], [rider.id]);
  expect(audit.violations).toEqual([]);
}, 30000);

it('serves committed order state after an API application restart', async () => {
  const orderId = orderIds[0]!;
  await (app.locals.sseManager as SseManager).closeAll();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  restartedApp = createApp({ postgres: async () => 1, redis: async () => 'PONG' }, logger, {
    prisma,
    redis,
    tokens,
    evalMode: true,
    webhook: { secret: webhookSecret, toleranceSeconds: 300 },
    aiProvider: provider,
  });
  server = createServer(restartedApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const principalToken = issueAccessToken(
    { userId: order.customerId, actorId: order.customerId, role: 'CUSTOMER' },
    tokens,
  );
  await request(restartedApp)
    .get(`/api/orders/${orderId}`)
    .set('Authorization', `Bearer ${principalToken}`)
    .expect(200)
    .expect((response) => {
      expect(response.body.status).toBe('DELIVERED');
    });
});
