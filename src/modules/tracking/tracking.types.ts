import type { OrderStatus, PaymentStatus } from '@prisma/client';

export type Coordinate = { lat: number; lng: number };

export type TrackingSnapshot = {
  order_id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  restaurant: Coordinate;
  delivery: Coordinate;
  rider_id: string | null;
  rider_location: Coordinate | null;
  rider_online: boolean | null;
  rider_last_seen: string | null;
  eta_seconds: number | null;
  estimated_arrival_at: string | null;
  eta_calculated_at: string;
  eta_is_estimate: true;
  created_at: string;
  updated_at: string;
  status_updated_at: string | null;
  assigned_at: string | null;
  released_at: string | null;
};

export type EtaConfig = {
  averageSpeedKmh: number;
  roadDistanceMultiplier: number;
  pickupBufferSeconds: number;
};

export type SseConfig = {
  heartbeatIntervalMs: number;
  snapshotRefreshIntervalMs: number;
};
