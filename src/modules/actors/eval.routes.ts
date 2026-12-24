import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import { z } from 'zod';
import { createEvaluationActors } from './eval.service';
import type { TokenConfig } from '../auth/auth.service';
import { AppError } from '../../shared/errors';

const body = z.strictObject({
  riders: z.number().int().min(0).max(1000),
  restaurants: z.number().int().min(0).max(1000),
  customers: z.number().int().min(0).max(1000),
  near: z.strictObject({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(100),
});

export function evaluationRouter(
  prisma: PrismaClient,
  redis: Redis,
  config: TokenConfig,
  enabled: boolean,
  offlineSeconds = 60,
): Router {
  const router = Router();
  router.post('/api/eval/actors', async (req, res) => {
    if (!enabled) throw new AppError(404, 'NOT_FOUND', 'Route not found');
    res.json(
      await createEvaluationActors(prisma, redis, body.parse(req.body), config, offlineSeconds),
    );
  });
  return router;
}
