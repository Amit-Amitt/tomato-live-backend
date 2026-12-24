import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import type { TokenConfig } from '../auth/auth.service';
import { authenticate } from '../auth/auth.middleware';
import { createRiderLocationService } from '../riders/rider.location.service';
import { EtaService } from './eta.service';
import { TrackingService } from './tracking.service';
import { SseManager } from './sse.manager';
import { TrackingController } from './tracking.controller';
import type { EtaConfig, SseConfig } from './tracking.types';

export function trackingRouter(
  prisma: PrismaClient,
  redis: Redis,
  tokens: TokenConfig,
  logger: Logger,
  etaConfig: EtaConfig,
  sseConfig: SseConfig,
): { router: Router; manager: SseManager } {
  const service = new TrackingService(
    prisma,
    createRiderLocationService(redis, prisma),
    new EtaService(etaConfig),
  );
  const manager = new SseManager(redis, service, sseConfig, logger);
  const controller = new TrackingController(service, manager);
  const router = Router();
  router.get('/api/orders/:id/track', authenticate(prisma, tokens), controller.track);
  return { router, manager };
}
