import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { authenticate, type AuthenticatedRequest } from './auth.middleware';
import { login, registerCustomer, type TokenConfig } from './auth.service';

const credentials = z.strictObject({
  email: z
    .email()
    .max(254)
    .transform((s) => s.toLowerCase()),
  password: z.string().min(12).max(128),
});
const loginBody = z.strictObject({
  email: z
    .email()
    .max(254)
    .transform((s) => s.toLowerCase()),
  password: z.string(),
});

export function authRouter(prisma: PrismaClient, config: TokenConfig): Router {
  const router = Router();
  router.post('/api/auth/register', async (req, res) => {
    const data = credentials.parse(req.body);
    const user = await registerCustomer(prisma, data.email, data.password);
    res.status(201).json({ user });
  });
  router.post('/api/auth/login', async (req, res) => {
    const data = loginBody.parse(req.body);
    res.json(await login(prisma, data.email, data.password, config));
  });
  router.get('/api/auth/me', authenticate(prisma, config), (req, res) => {
    const { actorId: id, role } = (req as AuthenticatedRequest).auth;
    res.json({ id, role });
  });
  return router;
}
