import request from 'supertest';
import { Router } from 'express';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { createApp } from '../../app';
import { createLogger } from '../../infrastructure/logger';
import { authenticate, authorizeRoles, requireOwnership } from './auth.middleware';
import { issueAccessToken, verifyAccessToken } from './auth.service';
import { errorHandler } from '../../shared/errors';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const tokens = {
  secret: 'unit-and-integration-secret-at-least-32-characters',
  expiresInSeconds: 3600,
};
const logger = createLogger({ LOG_LEVEL: 'silent' });
const checks = { postgres: async () => 1, redis: async () => 'PONG' };
const app = createApp(checks, logger, { prisma, redis, tokens, evalMode: false });

beforeAll(async () => prisma.$connect());
afterAll(async () => {
  await prisma.$disconnect();
  await redis.quit();
});

describe('JWT and authentication', () => {
  it('signs and verifies valid claims, rejecting tampered, expired, and wrong-algorithm tokens', () => {
    const principal = { userId: 'user-id', actorId: 'actor-id', role: 'RIDER' as const };
    const token = issueAccessToken(principal, tokens);
    expect(verifyAccessToken(token, tokens)).toMatchObject(principal);
    expect(verifyAccessToken(token, tokens).expiresAt).toBeGreaterThan(Date.now());
    expect(() => verifyAccessToken(`${token.slice(0, -2)}xx`, tokens)).toThrow(
      'Invalid or expired token',
    );
    const expired = issueAccessToken(principal, { ...tokens, expiresInSeconds: -1 });
    expect(() => verifyAccessToken(expired, tokens)).toThrow('Invalid or expired token');
    const [header, payload] = token.split('.');
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    expect(() => verifyAccessToken(`${none}.${payload}.`, tokens)).toThrow(
      'Invalid or expired token',
    );
    expect(header).toBeTruthy();
  });

  it('registers only customers, hashes passwords, and authenticates without leaking hashes', async () => {
    const email = `auth-${randomUUID()}@example.test`;
    const password = 'a-secure-password-123';
    try {
      const registered = await request(app)
        .post('/api/auth/register')
        .send({ email, password })
        .expect(201);
      expect(registered.body.user).toMatchObject({ email, role: 'CUSTOMER' });
      expect(registered.text).not.toContain(password);
      const stored = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(stored.passwordHash).not.toBe(password);
      expect(stored.passwordHash).toMatch(/^\$2/);
      await request(app)
        .post('/api/auth/register')
        .send({ email: `admin-${email}`, password, role: 'ADMIN' })
        .expect(400);
      await request(app).post('/api/auth/login').send({ email, password: 'wrong' }).expect(401);
      const logged = await request(app)
        .post('/api/auth/login')
        .send({ email, password })
        .expect(200);
      expect(logged.body.user).toMatchObject({ role: 'CUSTOMER' });
      expect(logged.text).not.toContain(stored.passwordHash);
      await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${logged.body.token}`)
        .expect(200, { id: stored.id, role: 'CUSTOMER' });
    } finally {
      await prisma.user.deleteMany({ where: { email } });
    }
  });

  it('returns consistent 401 errors for missing, invalid, expired, and tampered tokens', async () => {
    await request(app)
      .get('/api/auth/me')
      .expect(401, { error: { code: 'UNAUTHORIZED', message: 'Missing bearer token' } });
    for (const token of [
      'garbage',
      issueAccessToken(
        { userId: 'x', actorId: 'x', role: 'CUSTOMER' },
        { ...tokens, expiresInSeconds: -1 },
      ),
    ]) {
      await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token' } });
    }
  });

  it('enforces roles and resource ownership', async () => {
    const email = `owner-${randomUUID()}@example.test`;
    const user = await prisma.user.create({ data: { email, role: 'CUSTOMER' } });
    const token = issueAccessToken({ userId: user.id, actorId: user.id, role: 'CUSTOMER' }, tokens);
    const router = Router();
    router.get('/roles', authenticate(prisma, tokens), authorizeRoles('RIDER'), (_req, res) =>
      res.json({ ok: true }),
    );
    router.get(
      '/owner/:id',
      authenticate(prisma, tokens),
      requireOwnership((req) => (typeof req.params.id === 'string' ? req.params.id : null)),
      (_req, res) => res.json({ ok: true }),
    );
    const guardApp = express();
    guardApp.use(router, errorHandler(logger));
    try {
      await request(guardApp)
        .get('/roles')
        .set('Authorization', `Bearer ${token}`)
        .expect(403, { error: { code: 'FORBIDDEN', message: 'Insufficient permissions' } });
      await request(guardApp)
        .get(`/owner/${randomUUID()}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(403, { error: { code: 'FORBIDDEN', message: 'Resource access denied' } });
      await request(guardApp)
        .get(`/owner/${user.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
