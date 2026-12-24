import { EtaService, haversineKm } from './eta.service';

const eta = new EtaService({
  averageSpeedKmh: 20,
  roadDistanceMultiplier: 1.3,
  pickupBufferSeconds: 120,
});
const restaurant = { lat: 22.3039, lng: 70.8022 };
const delivery = { lat: 22.3139, lng: 70.8022 };
const rider = { lat: 22.2939, lng: 70.8022 };
const now = new Date('2026-12-25T10:00:00.000Z');

describe('Haversine and deterministic ETA', () => {
  it('measures identical, small, and one-degree distances', () => {
    expect(haversineKm(restaurant, restaurant)).toBe(0);
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 0.000001, lng: 0 })).toBeGreaterThan(0);
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.195, 2);
  });

  it('rejects invalid and nonfinite coordinates', () => {
    expect(() => haversineKm({ lat: 91, lng: 0 }, restaurant)).toThrow(RangeError);
    expect(() => haversineKm({ lat: NaN, lng: 0 }, restaurant)).toThrow(RangeError);
    expect(() => haversineKm({ lat: 0, lng: Infinity }, restaurant)).toThrow(RangeError);
  });

  it('adds restaurant travel and pickup buffer before pickup', () => {
    const result = eta.calculate('READY', rider, restaurant, delivery, now);
    const distance = haversineKm(rider, restaurant) + haversineKm(restaurant, delivery);
    expect(result.etaSeconds).toBe(Math.ceil(((distance * 1.3) / 20) * 3600 + 120));
    expect(result.arrivalAt).toBe(
      new Date(now.getTime() + result.etaSeconds! * 1000).toISOString(),
    );
  });

  it('uses rider-to-customer distance after pickup', () => {
    const result = eta.calculate('PICKED_UP', rider, restaurant, delivery, now);
    expect(result.etaSeconds).toBe(Math.ceil(((haversineKm(rider, delivery) * 1.3) / 20) * 3600));
  });

  it('returns zero for delivery and unavailable ETA for cancellation or missing GPS', () => {
    expect(eta.calculate('DELIVERED', null, restaurant, delivery, now)).toMatchObject({
      etaSeconds: 0,
    });
    expect(eta.calculate('CANCELLED', rider, restaurant, delivery, now)).toMatchObject({
      etaSeconds: null,
      arrivalAt: null,
    });
    expect(eta.calculate('READY', null, restaurant, delivery, now).etaSeconds).toBeNull();
  });
});
