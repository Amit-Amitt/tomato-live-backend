import { randomUUID } from 'node:crypto';
import request from 'supertest';
import Redis from 'ioredis';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../app';
import { createLogger } from '../../infrastructure/logger';
import { issueAccessToken } from '../auth/auth.service';
import { PaymentRepository } from './payment.repository';
import { signPaymentWebhook } from './payment.signature';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const secret = 'integration-webhook-secret';
const tokens = { secret: 'integration-jwt-secret-at-least-32-characters', expiresInSeconds: 3600 };
const app = createApp(
  { postgres: async () => 1, redis: async () => 'PONG' },
  createLogger({ LOG_LEVEL: 'silent' }),
  { prisma, redis, tokens, evalMode: false, webhook: { secret, toleranceSeconds: 300 } },
);
let customer: { id: string; token: string };
let restaurant: { id: string; token: string };
const userIds: string[] = [];

type Event = { id: string; type: string; data: { order_id: string; amount: number } };
const event = (orderId: string, eventId = `evt_${randomUUID()}`, amount = 500): Event => ({
  id: eventId,
  type: 'payment.succeeded',
  data: { order_id: orderId, amount },
});
const signature = (body: string, timestamp = Math.floor(Date.now() / 1000)) =>
  `t=${timestamp},v1=${signPaymentWebhook(Buffer.from(body), timestamp, secret)}`;
const signed = (body: string, header = signature(body)) =>
  request(app)
    .post('/api/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('X-Signature', header)
    .send(body);
async function createOrder() {
  const response = await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customer.token}`)
    .set('Idempotency-Key', randomUUID())
    .send({
      restaurant_id: restaurant.id,
      items: [{ name: 'Meal', quantity: 2, unit_price: 250 }],
      delivery_lat: 22.31,
      delivery_lng: 70.81,
    });
  expect(response.status).toBe(201);
  return response.body.id as string;
}
async function status(id: string, value: string, token: string) {
  return request(app)
    .post(`/api/orders/${id}/status`)
    .set('Authorization', `Bearer ${token}`)
    .send({ status: value });
}

beforeAll(async () => {
  await prisma.$connect();
  const customerUser = await prisma.user.create({
    data: { email: `${randomUUID()}@payment.test`, role: 'CUSTOMER' },
  });
  const restaurantUser = await prisma.user.create({
    data: { email: `${randomUUID()}@payment.test`, role: 'RESTAURANT' },
  });
  userIds.push(customerUser.id, restaurantUser.id);
  const restaurantProfile = await prisma.restaurant.create({
    data: { userId: restaurantUser.id, name: 'Kitchen', latitude: 22.3039, longitude: 70.8022 },
  });
  customer = {
    id: customerUser.id,
    token: issueAccessToken(
      { userId: customerUser.id, actorId: customerUser.id, role: 'CUSTOMER' },
      tokens,
    ),
  };
  restaurant = {
    id: restaurantProfile.id,
    token: issueAccessToken(
      { userId: restaurantUser.id, actorId: restaurantProfile.id, role: 'RESTAURANT' },
      tokens,
    ),
  };
});
afterAll(async () => {
  const orders = await prisma.order.findMany({
    where: { customerId: { in: userIds } },
    select: { id: true },
  });
  const ids = orders.map((order) => order.id);
  await prisma.webhookEvent.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.payment.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.idempotencyKey.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.orderItem.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.order.deleteMany({ where: { id: { in: ids } } });
  await prisma.restaurant.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
  await redis.quit();
});

describe('signed payment webhook with isolated PostgreSQL', () => {
  it('verifies differently formatted raw JSON without a JWT', async () => {
    const id = await createOrder();
    const raw = ` {\n  "id" : "evt_${randomUUID()}", "type" : "payment.succeeded",\n  "data" : { "order_id" : "${id}", "amount" : 500 }\n } `;
    await signed(raw).expect(200, { received: true });
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: id } })).status).toBe(
      'SUCCEEDED',
    );
  });
  it('rejects missing signature', async () => {
    const id = await createOrder();
    const response = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(event(id)));
    expect(response.status).toBe(401);
  });
  it('rejects invalid and malformed signature headers', async () => {
    const raw = JSON.stringify(event(await createOrder()));
    expect(
      (await signed(raw, `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`)).status,
    ).toBe(401);
    expect((await signed(raw, 't=bad,v1=abc')).status).toBe(401);
  });
  it('rejects expired and future timestamps', async () => {
    const raw = JSON.stringify(event(await createOrder()));
    const now = Math.floor(Date.now() / 1000);
    expect((await signed(raw, signature(raw, now - 301))).status).toBe(401);
    expect((await signed(raw, signature(raw, now + 301))).status).toBe(401);
  });
  it('rejects tampered raw body', async () => {
    const raw = JSON.stringify(event(await createOrder()));
    expect((await signed(`${raw} `, signature(raw))).status).toBe(401);
  });
  it('rejects malformed JSON after valid signature and oversized bodies', async () => {
    expect((await signed('{bad-json')).status).toBe(400);
    const huge = JSON.stringify({
      id: 'evt_huge',
      type: 'payment.succeeded',
      padding: 'x'.repeat(70000),
    });
    expect((await signed(huge)).status).toBe(413);
  });
  it('rejects incorrect amount without mutating payment', async () => {
    const id = await createOrder();
    const result = await signed(JSON.stringify(event(id, `evt_${randomUUID()}`, 499)));
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe('AMOUNT_MISMATCH');
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: id } })).status).toBe(
      'PENDING',
    );
  });
  it('rejects invalid or unknown order IDs', async () => {
    expect((await signed(JSON.stringify(event('not-a-uuid')))).status).toBe(400);
    expect((await signed(JSON.stringify(event(randomUUID())))).status).toBe(404);
  });
  it('rejects unsupported event types', async () => {
    const raw = JSON.stringify({ ...event(await createOrder()), type: 'payment.failed' });
    expect((await signed(raw)).status).toBe(400);
  });
  it('marks the pending payment successful with timestamp and event metadata', async () => {
    const id = await createOrder();
    const payload = event(id);
    await signed(JSON.stringify(payload)).expect(200, { received: true });
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: id } });
    const stored = await prisma.webhookEvent.findUniqueOrThrow({ where: { eventId: payload.id } });
    expect(payment).toMatchObject({ status: 'SUCCEEDED', providerPaymentId: payload.id });
    expect(payment.succeededAt).not.toBeNull();
    expect(stored.processedAt).not.toBeNull();
    expect(stored.paymentId).toBe(payment.id);
    expect(stored.fingerprint).toHaveLength(64);
  });
  it('acknowledges duplicate events without changing the payment timestamp', async () => {
    const id = await createOrder();
    const raw = JSON.stringify(event(id));
    await signed(raw).expect(200);
    const before = await prisma.payment.findFirstOrThrow({ where: { orderId: id } });
    await signed(raw).expect(200, { received: true });
    await signed(JSON.stringify(JSON.parse(raw), null, 2)).expect(200, { received: true });
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: id } })).succeededAt).toEqual(
      before.succeededAt,
    );
    expect(await prisma.webhookEvent.count({ where: { orderId: id } })).toBe(1);
  });
  it('rejects conflicting reuse of an event ID', async () => {
    const first = await createOrder();
    const second = await createOrder();
    const eventId = `evt_${randomUUID()}`;
    await signed(JSON.stringify(event(first, eventId))).expect(200);
    const result = await signed(JSON.stringify(event(second, eventId)));
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe('WEBHOOK_EVENT_CONFLICT');
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: second } })).status).toBe(
      'PENDING',
    );
  });
  it('handles 20 concurrent duplicate requests with one success side effect', async () => {
    const id = await createOrder();
    const raw = JSON.stringify(event(id));
    const results = await Promise.all(Array.from({ length: 20 }, () => signed(raw)));
    expect(results.every((result) => result.status === 200)).toBe(true);
    expect(await prisma.webhookEvent.count({ where: { orderId: id } })).toBe(1);
    expect(await prisma.payment.count({ where: { orderId: id, status: 'SUCCEEDED' } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('PLACED');
  }, 60000);
  it('records new event IDs for an already-paid order without processing again', async () => {
    const id = await createOrder();
    await signed(JSON.stringify(event(id))).expect(200);
    const before = await prisma.payment.findFirstOrThrow({ where: { orderId: id } });
    await signed(JSON.stringify(event(id))).expect(200);
    const after = await prisma.payment.findFirstOrThrow({ where: { orderId: id } });
    expect(after.succeededAt).toEqual(before.succeededAt);
    expect(await prisma.payment.count({ where: { orderId: id, status: 'SUCCEEDED' } })).toBe(1);
    expect(await prisma.webhookEvent.count({ where: { orderId: id } })).toBe(2);
  });
  it('rolls back payment success when event insertion fails, then permits retry', async () => {
    const id = await createOrder();
    const raw = JSON.stringify(event(id));
    const spy = jest
      .spyOn(PaymentRepository.prototype, 'createEvent')
      .mockRejectedValueOnce(new Error('forced test failure'));
    try {
      expect((await signed(raw)).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: id } })).status).toBe(
      'PENDING',
    );
    expect(await prisma.webhookEvent.count({ where: { orderId: id } })).toBe(0);
    await signed(raw).expect(200);
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: id } })).status).toBe(
      'SUCCEEDED',
    );
  });
  it('keeps unpaid orders PLACED and allows restaurant acceptance only after webhook', async () => {
    const id = await createOrder();
    expect((await status(id, 'ACCEPTED', restaurant.token)).body.error.code).toBe(
      'PAYMENT_REQUIRED',
    );
    await signed(JSON.stringify(event(id))).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('PLACED');
    expect((await status(id, 'ACCEPTED', restaurant.token)).body.status).toBe('ACCEPTED');
  });
  it('does not reset order state on a duplicate webhook', async () => {
    const id = await createOrder();
    const raw = JSON.stringify(event(id));
    await signed(raw).expect(200);
    await status(id, 'ACCEPTED', restaurant.token);
    await signed(raw).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('ACCEPTED');
  });
  it('records cancelled-order payments for reconciliation without accepting them', async () => {
    const id = await createOrder();
    await status(id, 'CANCELLED', customer.token);
    const payload = event(id);
    await signed(JSON.stringify(payload)).expect(200);
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: id } });
    const stored = await prisma.webhookEvent.findUniqueOrThrow({ where: { eventId: payload.id } });
    expect(payment.status).toBe('PENDING');
    expect(stored.processedAt).toBeNull();
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('CANCELLED');
  });
  it('serializes payment and cancellation races without accepting the order', async () => {
    const id = await createOrder();
    const [paid, cancelled] = await Promise.all([
      signed(JSON.stringify(event(id))),
      status(id, 'CANCELLED', customer.token),
    ]);
    expect(paid.status).toBe(200);
    expect(cancelled.status).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('CANCELLED');
    expect(
      await prisma.payment.count({ where: { orderId: id, status: 'SUCCEEDED' } }),
    ).toBeLessThanOrEqual(1);
  });
});
