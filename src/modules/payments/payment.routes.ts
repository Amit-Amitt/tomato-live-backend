import express, { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import type { WebhookConfig } from './payment.types';

export function paymentRouter(prisma: PrismaClient, config: WebhookConfig): Router {
  const router = Router();
  const controller = new PaymentController(new PaymentService(prisma), config);
  router.post('/', express.raw({ type: () => true, limit: '64kb' }), controller.webhook);
  return router;
}
