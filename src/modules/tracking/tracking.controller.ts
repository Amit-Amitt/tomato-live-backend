import type { RequestHandler } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.middleware';
import { orderIdSchema } from '../orders/order.schema';
import { AppError } from '../../shared/errors';
import { SseManager } from './sse.manager';
import { TrackingService } from './tracking.service';

export class TrackingController {
  constructor(
    private readonly service: TrackingService,
    private readonly streams: SseManager,
  ) {}

  track: RequestHandler = async (req, res) => {
    const id = orderIdSchema.parse(req.params.id);
    const auth = (req as AuthenticatedRequest).auth;
    const snapshot = await this.service.snapshot(id, auth);
    if (auth.expiresAt && auth.expiresAt <= Date.now())
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token');
    if (res.destroyed) return;
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.socket?.setNoDelay(true);
    await this.streams.attach(res, snapshot, auth.expiresAt);
  };
}
