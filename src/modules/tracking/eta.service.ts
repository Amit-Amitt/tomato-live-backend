import type { Coordinate, EtaConfig } from './tracking.types';

function validate(point: Coordinate): void {
  if (
    !Number.isFinite(point.lat) ||
    !Number.isFinite(point.lng) ||
    Math.abs(point.lat) > 90 ||
    Math.abs(point.lng) > 180
  )
    throw new RangeError('Invalid coordinates');
}

export function haversineKm(a: Coordinate, b: Coordinate): number {
  validate(a);
  validate(b);
  const radians = Math.PI / 180;
  const dLat = (b.lat - a.lat) * radians;
  const dLng = (b.lng - a.lng) * radians;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, x))));
}

export class EtaService {
  constructor(private readonly config: EtaConfig) {
    if (
      !Number.isFinite(config.averageSpeedKmh) ||
      config.averageSpeedKmh <= 0 ||
      !Number.isFinite(config.roadDistanceMultiplier) ||
      config.roadDistanceMultiplier < 1 ||
      !Number.isFinite(config.pickupBufferSeconds) ||
      config.pickupBufferSeconds < 0
    )
      throw new RangeError('Invalid ETA configuration');
  }

  calculate(
    status: string,
    rider: Coordinate | null,
    restaurant: Coordinate,
    delivery: Coordinate,
    now = new Date(),
  ): { etaSeconds: number | null; arrivalAt: string | null; calculatedAt: string } {
    const calculatedAt = now.toISOString();
    if (status === 'DELIVERED') return { etaSeconds: 0, arrivalAt: calculatedAt, calculatedAt };
    if (status === 'CANCELLED' || !rider || !['READY', 'PICKED_UP'].includes(status))
      return { etaSeconds: null, arrivalAt: null, calculatedAt };
    const distanceKm =
      status === 'PICKED_UP'
        ? haversineKm(rider, delivery)
        : haversineKm(rider, restaurant) + haversineKm(restaurant, delivery);
    const travelMinutes =
      ((distanceKm * this.config.roadDistanceMultiplier) / this.config.averageSpeedKmh) * 60;
    const seconds = Math.max(
      0,
      Math.ceil(
        travelMinutes * 60 + (status === 'PICKED_UP' ? 0 : this.config.pickupBufferSeconds),
      ),
    );
    return {
      etaSeconds: seconds,
      arrivalAt: new Date(now.getTime() + seconds * 1000).toISOString(),
      calculatedAt,
    };
  }
}
