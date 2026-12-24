import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { TokenConfig } from '../auth/auth.service';
import { authenticate, authorizeRoles } from '../auth/auth.middleware';
import { OfferController } from './offer.controller';
import { OfferService } from './offer.service';

export function offerRouter(prisma: PrismaClient, tokens: TokenConfig): Router {
  const router = Router();
  const controller = new OfferController(new OfferService(prisma));
  const auth = authenticate(prisma, tokens);
  router.get('/api/riders/:id/offers', auth, authorizeRoles('RIDER'), controller.list);
  router.post(
    '/api/riders/:id/offers/:offerId/accept',
    auth,
    authorizeRoles('RIDER'),
    controller.accept,
  );
  return router;
}
