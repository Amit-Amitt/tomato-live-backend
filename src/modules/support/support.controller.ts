import type { RequestHandler } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.middleware';
import { supportAskSchema, supportOrderIdSchema } from './support.schema';
import { SupportService } from './support.service';
import { DelayClassifierService } from './delay-classifier.service';

export class SupportController {
  constructor(
    private readonly support: SupportService,
    private readonly classifier: DelayClassifierService,
  ) {}
  ask: RequestHandler = async (req, res) => {
    const input = supportAskSchema.parse(req.body);
    res.json(await this.support.ask(input, (req as AuthenticatedRequest).auth));
  };
  classify: RequestHandler = async (req, res) => {
    const orderId = supportOrderIdSchema.parse(req.params.orderId);
    res.json(await this.classifier.classify(orderId, (req as AuthenticatedRequest).auth));
  };
}
