import type { RequestHandler } from 'express';
import { AppError } from '../../shared/errors';
import type { AuthenticatedRequest } from '../auth/auth.middleware';
import { riderIdSchema } from '../riders/rider.schema';
import { OfferService } from './offer.service';

export class OfferController {
  constructor(private readonly offers: OfferService) {}

  private owner(id: string, actorId: string) {
    if (id !== actorId) throw new AppError(403, 'FORBIDDEN', 'Resource access denied');
  }

  list: RequestHandler = async (req, res) => {
    const id = riderIdSchema.parse(req.params.id);
    this.owner(id, (req as AuthenticatedRequest).auth.actorId);
    res.json(await this.offers.list(id));
  };

  accept: RequestHandler = async (req, res) => {
    const id = riderIdSchema.parse(req.params.id);
    const offerId = riderIdSchema.parse(req.params.offerId);
    this.owner(id, (req as AuthenticatedRequest).auth.actorId);
    res.json(await this.offers.accept(id, offerId));
  };
}
