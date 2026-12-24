import { randomUUID } from 'node:crypto';
import request from 'supertest';
import Redis from 'ioredis';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../app';
import { createLogger } from '../../infrastructure/logger';
import { issueAccessToken } from '../auth/auth.service';
import { OrderRepository } from './order.repository';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const tokens = {
  secret: 'order-integration-test-secret-at-least-32-characters',
  expiresInSeconds: 3600,
};
const app = createApp(
  { postgres: async () => 1, redis: async () => 'PONG' },
  createLogger({ LOG_LEVEL: 'silent' }),
  { prisma, redis, tokens, evalMode: false },
);
const users: string[] = [];
let customer: { id: string; token: string };
let otherCustomer: { id: string; token: string };
let restaurant: { id: string; token: string };
let otherRestaurant: { id: string; token: string };
let rider: { id: string; token: string };
let otherRider: { id: string; token: string };
let admin: { id: string; token: string };

async function actor(role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN') {
  const user = await prisma.user.create({ data: { email: `${randomUUID()}@order.test`, role } });
  users.push(user.id);
  const profile =
    role === 'RESTAURANT'
      ? await prisma.restaurant.create({
          data: { userId: user.id, name: 'Kitchen', latitude: 22.3039, longitude: 70.8022 },
        })
      : role === 'RIDER'
        ? await prisma.rider.create({ data: { userId: user.id, capacity: 2 } })
        : null;
  const id = profile?.id ?? user.id;
  return { id, token: issueAccessToken({ userId: user.id, actorId: id, role }, tokens) };
}

const input = () => ({
  restaurant_id: restaurant.id,
  items: [
    { name: 'Meal', quantity: 2, unit_price: 125 },
    { name: 'Drink', quantity: 1, unit_price: 50 },
  ],
  delivery_lat: 22.31,
  delivery_lng: 70.81,
});
const auth = (token: string) => `Bearer ${token}`;
async function createOrder(token = customer.token, key: string = randomUUID(), body = input()) {
  return request(app)
    .post('/api/orders')
    .set('Authorization', auth(token))
    .set('Idempotency-Key', key)
    .send(body);
}
async function status(id: string, next: string, token: string) {
  return request(app)
    .post(`/api/orders/${id}/status`)
    .set('Authorization', auth(token))
    .send({ status: next });
}
async function pay(id: string) {
  await prisma.payment.updateMany({ where: { orderId: id }, data: { status: 'SUCCEEDED' } });
}
async function accepted() {
  const created = await createOrder();
  expect(created.status).toBe(201);
  await pay(created.body.id);
  const changed = await status(created.body.id, 'ACCEPTED', restaurant.token);
  expect(changed.status).toBe(200);
  return created.body.id as string;
}
async function ready() {
  const id = await accepted();
  expect((await status(id, 'READY', restaurant.token)).status).toBe(200);
  return id;
}
async function assigned() {
  const id = await ready();
  await prisma.$transaction(async (tx) => {
    const offer = await tx.dispatchOffer.create({
      data: { orderId: id, riderId: rider.id, attempt: 1, expiresAt: new Date(Date.now() + 30000) },
    });
    await tx.dispatchOffer.update({ where: { id: offer.id }, data: { status: 'ACCEPTED' } });
    await tx.assignment.create({ data: { orderId: id, riderId: rider.id, offerId: offer.id } });
  });
  return id;
}

beforeAll(async () => {
  await prisma.$connect();
  customer = await actor('CUSTOMER');
  otherCustomer = await actor('CUSTOMER');
  restaurant = await actor('RESTAURANT');
  otherRestaurant = await actor('RESTAURANT');
  rider = await actor('RIDER');
  otherRider = await actor('RIDER');
  admin = await actor('ADMIN');
});
afterAll(async () => {
  const orders = await prisma.order.findMany({
    where: { customerId: { in: users } },
    select: { id: true },
  });
  const ids = orders.map((order) => order.id);
  await prisma.assignment.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.dispatchOffer.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.webhookEvent.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.payment.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.idempotencyKey.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.orderItem.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: ids } } });
  await prisma.order.deleteMany({ where: { id: { in: ids } } });
  await prisma.rider.deleteMany({ where: { userId: { in: users } } });
  await prisma.restaurant.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
  await redis.quit();
});

describe('orders with isolated PostgreSQL', () => {
  it('creates an order, items, pending payment, and initial history atomically', async () => {
    const result = await createOrder();
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ status: 'PLACED', total: 300, payment_status: 'PENDING' });
    expect(result.body.items).toHaveLength(2);
    expect(
      await prisma.orderStatusHistory.count({
        where: { orderId: result.body.id, toStatus: 'PLACED' },
      }),
    ).toBe(1);
    expect(
      await prisma.payment.count({ where: { orderId: result.body.id, status: 'PENDING' } }),
    ).toBe(1);
  });
  it('requires a valid idempotency key', async () => {
    await request(app)
      .post('/api/orders')
      .set('Authorization', auth(customer.token))
      .send(input())
      .expect(400);
    const result = await createOrder(customer.token, 'bad key');
    expect(result.status).toBe(400);
  });
  it('rejects an invalid restaurant', async () => {
    const result = await createOrder(customer.token, randomUUID(), {
      ...input(),
      restaurant_id: randomUUID(),
    });
    expect(result.status).toBe(404);
    expect(result.body.error.code).toBe('RESTAURANT_NOT_FOUND');
  });
  it('rejects invalid items and coordinates', async () => {
    expect(
      (
        await createOrder(customer.token, randomUUID(), {
          ...input(),
          items: [{ name: 'Meal', quantity: 0, unit_price: 1 }],
        })
      ).status,
    ).toBe(400);
    expect(
      (await createOrder(customer.token, randomUUID(), { ...input(), delivery_lat: 91 })).status,
    ).toBe(400);
  });
  it('calculates total on the server and rejects client total', async () => {
    const result = await createOrder(customer.token, randomUUID(), {
      ...input(),
      total: 1,
    } as ReturnType<typeof input>);
    expect(result.status).toBe(400);
    expect((await createOrder()).body.total).toBe(300);
  });
  it('returns the stored response for a duplicate key and payload', async () => {
    const key = randomUUID();
    const first = await createOrder(customer.token, key);
    const second = await createOrder(customer.token, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(await prisma.order.count({ where: { id: first.body.id } })).toBe(1);
  });
  it('rejects key reuse with a different payload', async () => {
    const key = randomUUID();
    await createOrder(customer.token, key);
    const second = await createOrder(customer.token, key, { ...input(), delivery_lat: 22.32 });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });
  it('scopes the same key to each customer', async () => {
    const key = randomUUID();
    const first = await createOrder(customer.token, key);
    const second = await createOrder(otherCustomer.token, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
  });
  it('creates exactly one order under 20 concurrent identical requests', async () => {
    const key = randomUUID();
    const before = await prisma.order.count({ where: { customerId: customer.id } });
    const results = await Promise.all(
      Array.from({ length: 20 }, () => createOrder(customer.token, key)),
    );
    expect(results.map((result) => result.status)).toEqual(Array(20).fill(201));
    expect(new Set(results.map((result) => result.body.id)).size).toBe(1);
    expect(await prisma.idempotencyKey.count({ where: { customerId: customer.id, key } })).toBe(1);
    expect(await prisma.order.count({ where: { customerId: customer.id } })).toBe(before + 1);
  }, 60000);
  it('rolls back order and payment when the idempotency write fails', async () => {
    const key = randomUUID();
    const before = await prisma.order.count({ where: { customerId: customer.id } });
    const spy = jest
      .spyOn(OrderRepository.prototype, 'recordCreation')
      .mockRejectedValueOnce(new Error('forced test failure'));
    try {
      expect((await createOrder(customer.token, key)).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(await prisma.order.count({ where: { customerId: customer.id } })).toBe(before);
    expect(await prisma.idempotencyKey.count({ where: { customerId: customer.id, key } })).toBe(0);
  });
  it('retrieves a detailed order for its customer, restaurant, and admin', async () => {
    const created = await createOrder();
    const id = created.body.id;
    for (const token of [customer.token, restaurant.token, admin.token]) {
      const response = await request(app)
        .get(`/api/orders/${id}`)
        .set('Authorization', auth(token))
        .expect(200);
      expect(response.body).toMatchObject({
        id,
        status: 'PLACED',
        total: 300,
        payment_status: 'PENDING',
      });
      expect(response.body.restaurant.id).toBe(restaurant.id);
    }
  });
  it('blocks unrelated customers, restaurants, and unassigned riders', async () => {
    const id = (await createOrder()).body.id;
    for (const token of [otherCustomer.token, otherRestaurant.token, rider.token])
      await request(app).get(`/api/orders/${id}`).set('Authorization', auth(token)).expect(403);
    await request(app).get(`/api/orders/${id}`).expect(401);
  });
  it('returns 404 for an unknown order', async () => {
    await request(app)
      .get(`/api/orders/${randomUUID()}`)
      .set('Authorization', auth(customer.token))
      .expect(404);
  });
  it('requires a customer role to create', async () => {
    expect((await createOrder(restaurant.token)).status).toBe(403);
  });
  it('rejects unpaid ACCEPTED and allows paid restaurant acceptance', async () => {
    const id = (await createOrder()).body.id;
    const unpaid = await status(id, 'ACCEPTED', restaurant.token);
    expect(unpaid.status).toBe(409);
    expect(unpaid.body.error.code).toBe('PAYMENT_REQUIRED');
    await pay(id);
    expect((await status(id, 'ACCEPTED', restaurant.token)).body.status).toBe('ACCEPTED');
  });
  it('enforces restaurant ownership and forbids admin acceptance', async () => {
    const id = (await createOrder()).body.id;
    await pay(id);
    expect((await status(id, 'ACCEPTED', otherRestaurant.token)).status).toBe(403);
    expect((await status(id, 'ACCEPTED', admin.token)).status).toBe(403);
    expect((await status(id, 'ACCEPTED', restaurant.token)).status).toBe(200);
    expect((await status(id, 'READY', otherRestaurant.token)).status).toBe(403);
  });
  it('rejects illegal and terminal transitions', async () => {
    const id = (await createOrder()).body.id;
    expect((await status(id, 'READY', restaurant.token)).status).toBe(409);
    expect((await status(id, 'PLACED', restaurant.token)).status).toBe(403);
    await status(id, 'CANCELLED', customer.token);
    expect((await status(id, 'ACCEPTED', restaurant.token)).status).toBe(409);
  });
  it('moves through the legal chain with an assigned rider', async () => {
    const id = await assigned();
    expect((await status(id, 'PICKED_UP', rider.token)).body.status).toBe('PICKED_UP');
    expect((await status(id, 'DELIVERED', rider.token)).body.status).toBe('DELIVERED');
    expect((await status(id, 'DELIVERED', rider.token)).body.status).toBe('DELIVERED');
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id } })).toBe(5);
    expect(
      (await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } })).assignedCapacity,
    ).toBe(0);
  });
  it('enforces the assigned rider for pickup and delivery', async () => {
    const id = await assigned();
    expect((await status(id, 'PICKED_UP', otherRider.token)).status).toBe(403);
    expect((await status(id, 'PICKED_UP', customer.token)).status).toBe(403);
    await status(id, 'PICKED_UP', rider.token);
    expect((await status(id, 'DELIVERED', otherRider.token)).status).toBe(403);
  });
  it('allows customer cancellation only before READY', async () => {
    const id = await accepted();
    expect((await status(id, 'CANCELLED', customer.token)).status).toBe(200);
    const readyId = await ready();
    expect((await status(readyId, 'CANCELLED', customer.token)).status).toBe(403);
  });
  it('allows restaurant and admin cancellation before pickup, but not rider cancellation', async () => {
    const id = await ready();
    expect((await status(id, 'CANCELLED', rider.token)).status).toBe(403);
    expect((await status(id, 'CANCELLED', admin.token)).status).toBe(200);
    expect((await status(id, 'CANCELLED', admin.token)).status).toBe(200);
    const second = await ready();
    expect((await status(second, 'CANCELLED', restaurant.token)).status).toBe(200);
  });
  it('serializes concurrent conflicting transitions', async () => {
    const id = await accepted();
    const [readyResult, cancelResult] = await Promise.all([
      status(id, 'READY', restaurant.token),
      status(id, 'CANCELLED', customer.token),
    ]);
    expect([readyResult.status, cancelResult.status].filter((code) => code === 200)).toHaveLength(
      1,
    );
    expect(['READY', 'CANCELLED']).toContain(
      (await prisma.order.findUniqueOrThrow({ where: { id } })).status,
    );
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id } })).toBe(3);
  });
  it('records one READY outbox event and one history row on repeated requests', async () => {
    const id = await accepted();
    await status(id, 'READY', restaurant.token);
    await status(id, 'READY', restaurant.token);
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: id, eventType: 'dispatch_requested' },
      }),
    ).toBe(1);
    expect(
      await prisma.orderStatusHistory.count({ where: { orderId: id, toStatus: 'READY' } }),
    ).toBe(1);
  });
  it('rolls back READY and history when its outbox insert fails', async () => {
    const id = await accepted();
    const outboxBefore = await prisma.outboxEvent.count({ where: { aggregateId: id } });
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION test_reject_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."eventType" = 'dispatch_requested' THEN RAISE EXCEPTION 'test rejection'; END IF; RETURN NEW; END; $$`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_reject_dispatch BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION test_reject_dispatch()`,
    );
    try {
      expect((await status(id, 'READY', restaurant.token)).status).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER test_reject_dispatch ON outbox_events`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION test_reject_dispatch()`);
    }
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('ACCEPTED');
    expect(
      await prisma.orderStatusHistory.count({ where: { orderId: id, toStatus: 'READY' } }),
    ).toBe(0);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: id } })).toBe(outboxBefore);
  });
});
