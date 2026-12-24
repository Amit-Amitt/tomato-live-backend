import { AppError } from '../../shared/errors';
import type { Coordinates } from './rider.types';
import { RiderLocationService } from './rider.location.service';

export class RiderService {
  constructor(private readonly locations: RiderLocationService) {}

  async updateLocation(id: string, actorId: string, location: Coordinates) {
    if (id !== actorId) throw new AppError(403, 'FORBIDDEN', 'Resource access denied');
    const saved = await this.locations.updateRiderLocation(id, location);
    return { riderId: saved.riderId, timestamp: saved.timestamp };
  }
}
