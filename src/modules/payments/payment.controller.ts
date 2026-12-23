import type { RequestHandler } from 'express';
import { AppError } from '../../shared/errors';
import { paymentEventSchema } from './payment.schema';
import { verifyPaymentSignature } from './payment.signature';
import { PaymentService } from './payment.service';
import type { WebhookConfig } from './payment.types';

export class PaymentController {
  constructor(
    private readonly service: PaymentService,
    private readonly config: WebhookConfig,
  ) {}

  webhook: RequestHandler = async (req, res) => {
    if (!req.is('application/json'))
      throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'JSON content type required');
    if (!Buffer.isBuffer(req.body))
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid request body');
    verifyPaymentSignature(req.body, req.header('X-Signature'), this.config);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(req.body));
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid JSON');
    }
    const event = paymentEventSchema.parse(parsed);
    res.status(200).json(await this.service.process(event));
  };
}
