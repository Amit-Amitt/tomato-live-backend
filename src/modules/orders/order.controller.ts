import type { RequestHandler } from 'express';
import { AppError } from '../../shared/errors';
import type { AuthenticatedRequest } from '../auth/auth.middleware';
import {
  createOrderSchema,
  idempotencyKeySchema,
  orderIdSchema,
  statusSchema,
} from './order.schema';
import { OrderService } from './order.service';

export class OrderController {
  constructor(private readonly service: OrderService) {}

  create: RequestHandler = async (req, res) => {
    const rawKey = req.header('Idempotency-Key');
    if (!rawKey)
      throw new AppError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header required');
    const key = idempotencyKeySchema.parse(rawKey);
    const input = createOrderSchema.parse(req.body);
    const response = await this.service.create(input, key, (req as AuthenticatedRequest).auth);
    res.status(201).json(response);
  };

  get: RequestHandler = async (req, res) => {
    const id = orderIdSchema.parse(req.params.id);
    res.json(await this.service.get(id, (req as AuthenticatedRequest).auth));
  };

  changeStatus: RequestHandler = async (req, res) => {
    const id = orderIdSchema.parse(req.params.id);
    const input = statusSchema.parse(req.body);
    res.json(await this.service.changeStatus(id, input.status, (req as AuthenticatedRequest).auth));
  };
}
