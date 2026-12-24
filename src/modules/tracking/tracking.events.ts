import type { TrackingSnapshot } from './tracking.types';

export type TrackingEvent = { event: string; data: object };

export function formatSse(event: TrackingEvent): string {
  return `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

export function changedEvents(before: TrackingSnapshot, after: TrackingSnapshot): TrackingEvent[] {
  const events: TrackingEvent[] = [];
  const base = { order_id: after.order_id, timestamp: after.eta_calculated_at };
  if (before.status !== after.status) {
    events.push({ event: 'order.status.updated', data: { ...base, status: after.status } });
    if (after.status === 'DELIVERED')
      events.push({ event: 'order.delivered', data: { ...base, status: after.status } });
    if (after.status === 'CANCELLED')
      events.push({ event: 'order.cancelled', data: { ...base, status: after.status } });
  }
  if (before.rider_id !== after.rider_id && after.rider_id)
    events.push({
      event: 'rider.assigned',
      data: { ...base, rider_id: after.rider_id, assigned_at: after.assigned_at },
    });
  const locationChanged =
    before.rider_last_seen !== after.rider_last_seen ||
    before.rider_location?.lat !== after.rider_location?.lat ||
    before.rider_location?.lng !== after.rider_location?.lng;
  if (locationChanged && after.rider_location)
    events.push({
      event: 'rider.location.updated',
      data: {
        ...base,
        rider_id: after.rider_id,
        lat: after.rider_location.lat,
        lng: after.rider_location.lng,
        last_seen: after.rider_last_seen,
      },
    });
  if (before.rider_online !== after.rider_online)
    events.push({
      event: 'rider.online.updated',
      data: { ...base, rider_id: after.rider_id, online: after.rider_online },
    });
  if (locationChanged || before.status !== after.status || before.eta_seconds !== after.eta_seconds)
    events.push({
      event: 'eta.updated',
      data: {
        ...base,
        eta_seconds: after.eta_seconds,
        estimated_arrival_at: after.estimated_arrival_at,
        calculated_at: after.eta_calculated_at,
        is_estimate: true,
      },
    });
  return events;
}
