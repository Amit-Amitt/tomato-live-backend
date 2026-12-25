import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import { authenticate, authorizeRoles } from '../auth/auth.middleware';
import type { TokenConfig } from '../auth/auth.service';
import { createRiderLocationService } from '../riders/rider.location.service';
import { EtaService } from '../tracking/eta.service';
import { TrackingService } from '../tracking/tracking.service';
import type { EtaConfig } from '../tracking/tracking.types';
import { OpenAiProvider, type AiConfig } from './ai.provider';
import { DelayClassifierService } from './delay-classifier.service';
import { SupportTools } from './support.tools';
import { SupportService } from './support.service';
import { SupportController } from './support.controller';
import type { AiProvider, DelayThresholds } from './support.types';

export function supportRouter(
  prisma: PrismaClient,
  redis: Redis,
  tokens: TokenConfig,
  ai: AiConfig,
  maxIterations: number,
  eta: EtaConfig,
  thresholds: DelayThresholds,
  offlineSeconds: number,
  provider: AiProvider = new OpenAiProvider(ai),
): Router {
  const locations = createRiderLocationService(redis, prisma, offlineSeconds);
  const classifier = new DelayClassifierService(prisma, locations, thresholds);
  const tracking = new TrackingService(prisma, locations, new EtaService(eta));
  const controller = new SupportController(
    new SupportService(new SupportTools(prisma, tracking, classifier), provider, maxIterations),
    classifier,
  );
  const router = Router();
  const auth = authenticate(prisma, tokens);
  router.post('/api/support/ask', auth, controller.ask);
  router.get(
    '/api/support/orders/:orderId/delay',
    auth,
    authorizeRoles('ADMIN', 'RESTAURANT'),
    controller.classify,
  );
  return router;
}
