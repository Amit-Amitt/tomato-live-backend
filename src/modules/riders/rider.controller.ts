import type { RequestHandler } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.middleware';
import { locationSchema, riderIdSchema } from './rider.schema';
import { RiderService } from './rider.service';

export class RiderController {
  constructor(private readonly service: RiderService) {}

  updateLocation: RequestHandler = async (req, res) => {
    const id = riderIdSchema.parse(req.params.id);
    const location = locationSchema.parse(req.body);
    res.json(
      await this.service.updateLocation(id, (req as AuthenticatedRequest).auth.actorId, location),
    );
  };
}
