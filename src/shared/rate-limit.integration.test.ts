import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import Redis from 'ioredis';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../app';
import { createLogger } from '../infrastructure/logger';
import { issueAccessToken, verifyAccessToken } from '../modules/auth/auth.service';
import { signPaymentWebhook } from '../modules/payments/payment.signature';
import { removeRiderLocations } from '../modules/riders/rider.location.service';
import type { SseManager } from '../modules/tracking/sse.manager';
import type { RateLimitConfig } from './rate-limit';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379/1');
const tokens = { secret: 'rate-limit-test-secret-at-least-32-characters', expiresInSeconds: 3600 };
const logger = createLogger({ LOG_LEVEL: 'silent' });
const checks = { postgres: async () => 1, redis: async () => 'PONG' };
const users: string[] = [];
const apps: Express[] = [];
const config = (values: Partial<RateLimitConfig> = {}): RateLimitConfig => ({
  enabled: true,
  windowSeconds: 1,
  authLimit: 2,
  generalLimit: 2,
  aiLimit: 1,
  namespace: `tomato:rate:test:${randomUUID()}`,
  ...values,
});
function appWith(
  rate: RateLimitConfig,
  options: { proxy?: number; client?: Redis; evalMode?: boolean; webhook?: boolean } = {},
) {
  const app = createApp(checks, logger, {
    prisma,
    redis: options.client ?? redis,
    tokens,
    evalMode: options.evalMode ?? false,
    trustProxyHops: options.proxy ?? 0,
    rateLimit: rate,
    ...(options.webhook
      ? { webhook: { secret: 'whsec_aiopen_r2_test', toleranceSeconds: 300 } }
      : {}),
  });
  apps.push(app);
  return app;
}
async function customer() {
  const user = await prisma.user.create({
    data: { email: `${randomUUID()}@rate.test`, role: 'CUSTOMER' },
  });
  users.push(user.id);
  return {
    id: user.id,
    token: issueAccessToken({ userId: user.id, actorId: user.id, role: 'CUSTOMER' }, tokens),
  };
}
const bearer = (token: string) => `Bearer ${token}`;

beforeAll(async () => {
  await Promise.all([prisma.$connect(), redis.ping()]);
});
afterAll(async () => {
  for (const app of apps) await (app.locals.sseManager as SseManager).closeAll();
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await Promise.all([prisma.$disconnect(), redis.quit()]);
});

describe('distributed Redis rate limiting', () => {
  it('allows requests, then returns the common 429 envelope and Retry-After', async () => {
    const app = appWith(config());
    const actor = await customer();
    await request(app).get('/api/auth/me').set('Authorization', bearer(actor.token)).expect(200);
    await request(app).get('/api/auth/me').set('Authorization', bearer(actor.token)).expect(200);
    const limited = await request(app)
      .get('/api/auth/me')
      .set('Authorization', bearer(actor.token))
      .expect(429);
    expect(limited.body).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });

  it('shares counters across app instances and can be disabled', async () => {
    const shared = config({ generalLimit: 1 });
    const first = appWith(shared);
    const second = appWith(shared);
    const actor = await customer();
    await request(first).get('/api/auth/me').set('Authorization', bearer(actor.token)).expect(200);
    await request(second).get('/api/auth/me').set('Authorization', bearer(actor.token)).expect(429);
    const disabled = appWith({ ...shared, enabled: false });
    await request(disabled)
      .get('/api/auth/me')
      .set('Authorization', bearer(actor.token))
      .expect(200);
  });

  it('expires counters and isolates actor identities', async () => {
    const app = appWith(config({ generalLimit: 1 }));
    const first = await customer();
    const second = await customer();
    await request(app).get('/api/auth/me').set('Authorization', bearer(first.token)).expect(200);
    await request(app).get('/api/auth/me').set('Authorization', bearer(second.token)).expect(200);
    await request(app).get('/api/auth/me').set('Authorization', bearer(first.token)).expect(429);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await request(app).get('/api/auth/me').set('Authorization', bearer(first.token)).expect(200);
  });

  it('uses IP for anonymous auth and trusts only configured proxy hops', async () => {
    const body = { email: 'missing@rate.test', password: 'wrong' };
    const direct = appWith(config({ authLimit: 1 }));
    await request(direct)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '192.0.2.1')
      .send(body)
      .expect(401);
    await request(direct)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '192.0.2.2')
      .send(body)
      .expect(429);
    const proxied = appWith(config({ authLimit: 1 }), { proxy: 1 });
    await request(proxied)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '192.0.2.1')
      .send(body)
      .expect(401);
    await request(proxied)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '192.0.2.2')
      .send(body)
      .expect(401);
  });

  it('counts Express case and trailing-slash variants in the same auth and AI buckets', async () => {
    const app = appWith(config({ authLimit: 1, aiLimit: 1, generalLimit: 10 }));
    const body = { email: 'missing@rate.test', password: 'wrong' };
    await request(app).post('/api/auth/login').send(body).expect(401);
    await request(app).post('/API/AUTH/LOGIN/').send(body).expect(429);
    const actor = await customer();
    await request(app)
      .post('/api/support/ask')
      .set('Authorization', bearer(actor.token))
      .send({})
      .expect(400);
    await request(app)
      .post('/API/SUPPORT/ASK/')
      .set('Authorization', bearer(actor.token))
      .send({})
      .expect(429);
  });

  it('applies the stricter AI bucket independently of the general bucket', async () => {
    const app = appWith(config({ generalLimit: 1, aiLimit: 1 }));
    const actor = await customer();
    await request(app)
      .post('/api/support/ask')
      .set('Authorization', bearer(actor.token))
      .send({})
      .expect(400);
    await request(app)
      .post('/api/support/ask')
      .set('Authorization', bearer(actor.token))
      .send({})
      .expect(429);
    await request(app).get('/api/auth/me').set('Authorization', bearer(actor.token)).expect(200);
  });

  it('fails closed for auth and AI, while core authenticated reads remain available if Redis fails', async () => {
    const app = appWith(config());
    const actor = await customer();
    const unavailable = jest.spyOn(redis, 'eval').mockRejectedValue(new Error('Redis unavailable'));
    try {
      const auth = await request(app)
        .post('/api/auth/login')
        .send({ email: 'missing@rate.test', password: 'wrong' })
        .expect(503);
      expect(auth.body.error.code).toBe('RATE_LIMIT_UNAVAILABLE');
      await request(app)
        .post('/api/support/ask')
        .set('Authorization', bearer(actor.token))
        .send({})
        .expect(503);
      await request(app).get('/api/auth/me').set('Authorization', bearer(actor.token)).expect(200);
    } finally {
      unavailable.mockRestore();
    }
  });

  it('exempts evaluator generation, GPS, offer polling, webhook retries and SSE setup', async () => {
    const app = appWith(config({ authLimit: 1, generalLimit: 1, aiLimit: 1 }), {
      evalMode: true,
      webhook: true,
    });
    const body = {
      riders: 1,
      restaurants: 1,
      customers: 1,
      near: { lat: 22.3039, lng: 70.8022 },
      rider_capacity: 2,
    };
    const actors = (await request(app).post('/api/eval/actors').send(body).expect(200)).body as {
      riders: { id: string; token: string }[];
      restaurants: { id: string; token: string }[];
      customers: { id: string; token: string }[];
    };
    const rider = actors.riders[0]!;
    const restaurant = actors.restaurants[0]!;
    const buyer = actors.customers[0]!;
    users.push(
      ...[rider, restaurant, buyer].map((actor) => verifyAccessToken(actor.token, tokens).userId),
    );
    let orderId: string | null = null;
    try {
      await request(app)
        .post('/api/eval/actors')
        .send({ ...body, riders: 0, restaurants: 0, customers: 0 })
        .expect(200);
      for (let index = 0; index < 5; index++) {
        await request(app)
          .post(`/api/riders/${rider.id}/location`)
          .set('Authorization', bearer(rider.token))
          .send({ lat: 22.304, lng: 70.802 })
          .expect(200);
        await request(app)
          .get(`/api/riders/${rider.id}/offers`)
          .set('Authorization', bearer(rider.token))
          .expect(200, { offers: [] });
      }
      const created = await request(app)
        .post('/api/orders')
        .set('Authorization', bearer(buyer.token))
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurant_id: restaurant.id,
          items: [{ name: 'Meal', quantity: 1, unit_price: 500 }],
          delivery_lat: 22.31,
          delivery_lng: 70.81,
        })
        .expect(201);
      orderId = created.body.id as string;
      const raw = JSON.stringify({
        id: `evt_${randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: 500 },
      });
      const timestamp = Math.floor(Date.now() / 1000);
      for (let index = 0; index < 3; index++)
        await request(app)
          .post('/api/payments/webhook')
          .set('Content-Type', 'application/json')
          .set(
            'X-Signature',
            `t=${timestamp},v1=${signPaymentWebhook(Buffer.from(raw), timestamp, 'whsec_aiopen_r2_test')}`,
          )
          .send(raw)
          .expect(200);
      for (let index = 0; index < 3; index++)
        await request(app)
          .get(`/api/orders/${randomUUID()}/track`)
          .set('Authorization', bearer(buyer.token))
          .expect(404);
    } finally {
      if (orderId) {
        await prisma.webhookEvent.deleteMany({ where: { orderId } });
        await prisma.payment.deleteMany({ where: { orderId } });
        await prisma.idempotencyKey.deleteMany({ where: { orderId } });
        await prisma.orderStatusHistory.deleteMany({ where: { orderId } });
        await prisma.orderItem.deleteMany({ where: { orderId } });
        await prisma.order.deleteMany({ where: { id: orderId } });
      }
      await removeRiderLocations(redis, [rider.id]);
      await prisma.rider.deleteMany({ where: { id: rider.id } });
      await prisma.restaurant.deleteMany({ where: { id: restaurant.id } });
    }
  });
});
