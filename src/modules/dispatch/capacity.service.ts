import { AppError } from '../../shared/errors';

export function assertAvailableCapacity(rider: {
  available: boolean;
  capacity: number;
  reservedCapacity: number;
  assignedCapacity: number;
}): void {
  if (!rider.available || rider.reservedCapacity + rider.assignedCapacity >= rider.capacity)
    throw new AppError(409, 'RIDER_UNAVAILABLE', 'Rider has no available capacity');
}
