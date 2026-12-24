import { Router } from 'express';
import type Redis from 'ioredis';
import type { PrismaClient } from '@prisma/client';
import { authenticate, authorizeRoles } from '../auth/auth.middleware';
import type { TokenConfig } from '../auth/auth.service';
import { RiderController } from './rider.controller';
import { RiderService } from './rider.service';
import { createRiderLocationService } from './rider.location.service';

export function riderRouter(
  prisma: PrismaClient,
  redis: Redis,
  tokens: TokenConfig,
  offlineSeconds = 60,
  radiusKm = 5,
): Router {
  const router = Router();
  const controller = new RiderController(
    new RiderService(createRiderLocationService(redis, prisma, offlineSeconds, radiusKm)),
  );
  router.post(
    '/api/riders/:id/location',
    authenticate(prisma, tokens),
    authorizeRoles('RIDER'),
    controller.updateLocation,
  );
  return router;
}
