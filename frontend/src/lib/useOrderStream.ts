import { useEffect, useState } from 'react';
import { streamOrder, type Actor, type Snapshot } from './api';

export type StreamEvent = { name: string; at: string; status?: string };
export function useOrderStream(actor: Actor | null, orderId: string | null) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [state, setState] = useState<'idle' | 'connecting' | 'live' | 'reconnecting' | 'closed'>(
    'idle',
  );
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setSnapshot(null);
    setEvents([]);
    setError(null);
    if (!actor || !orderId) {
      setState('idle');
      return;
    }
    let active = true;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const connect = async () => {
      setState(attempt ? 'reconnecting' : 'connecting');
      try {
        await streamOrder(actor, orderId, controller.signal, (name, data) => {
          if (!active) return;
          if (name === 'order.snapshot') {
            setSnapshot(data as Snapshot);
            setState('live');
            setError(null);
            attempt = 0;
          } else {
            setEvents((current) =>
              [
                {
                  name,
                  at: new Date().toISOString(),
                  status: (data as { status?: string })?.status,
                },
                ...current,
              ].slice(0, 30),
            );
            const update = data as Record<string, unknown>;
            setSnapshot((current) => {
              if (!current) return current;
              if (name === 'order.status.updated' && typeof update.status === 'string')
                return {
                  ...current,
                  status: update.status as Snapshot['status'],
                  status_updated_at: String(update.timestamp),
                };
              if (name === 'rider.assigned' && typeof update.rider_id === 'string')
                return {
                  ...current,
                  rider_id: update.rider_id,
                  assigned_at: String(update.assigned_at),
                };
              if (
                name === 'rider.location.updated' &&
                typeof update.lat === 'number' &&
                typeof update.lng === 'number'
              )
                return {
                  ...current,
                  rider_location: { lat: update.lat, lng: update.lng },
                  rider_last_seen: String(update.last_seen),
                };
              if (name === 'rider.online.updated' && typeof update.online === 'boolean')
                return {
                  ...current,
                  rider_online: update.online,
                  rider_location: update.online ? current.rider_location : null,
                };
              if (name === 'eta.updated')
                return {
                  ...current,
                  eta_seconds: typeof update.eta_seconds === 'number' ? update.eta_seconds : null,
                  estimated_arrival_at:
                    typeof update.estimated_arrival_at === 'string'
                      ? update.estimated_arrival_at
                      : null,
                };
              return current;
            });
          }
        });
        if (active) setState('closed');
      } catch (cause) {
        if (!active || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : 'Tracking unavailable');
        if (attempt < 5) {
          attempt++;
          retry = setTimeout(connect, Math.min(1000 * 2 ** attempt, 10000));
        } else setState('closed');
      }
    };
    void connect();
    return () => {
      active = false;
      controller.abort();
      if (retry) clearTimeout(retry);
    };
  }, [actor?.id, actor?.token, orderId]);
  return { snapshot, events, state, error };
}
