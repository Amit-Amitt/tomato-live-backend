import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { authenticate, authorizeRoles } from '../auth/auth.middleware';
import type { TokenConfig } from '../auth/auth.service';
import { OrderController } from './order.controller';
import { OrderService } from './order.service';

export function orderRouter(prisma: PrismaClient, tokens: TokenConfig): Router {
  const router = Router();
  const controller = new OrderController(new OrderService(prisma));
  const auth = authenticate(prisma, tokens);
  router.post('/api/orders', auth, authorizeRoles('CUSTOMER'), controller.create);
  router.get('/api/orders/:id', auth, controller.get);
  router.post(
    '/api/orders/:id/status',
    auth,
    authorizeRoles('CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN'),
    controller.changeStatus,
  );
  return router;
}
