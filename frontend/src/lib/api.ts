export const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
export type Role = 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN';
export type Status = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';
export type Actor = { id: string; token: string; role: Role; capacity?: number; label?: string };
export type Order = {
  id: string;
  status: Status;
  total: number;
  payment_status: string;
  items: { id: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  restaurant: { id: string; name: string; lat: number; lng: number };
  assignment: {
    id: string;
    rider_id: string;
    assigned_at: string;
    released_at: string | null;
  } | null;
  delivery_lat: number;
  delivery_lng: number;
  created_at: string;
  updated_at: string;
};
export type Coordinate = { lat: number; lng: number };
export type Snapshot = {
  order_id: string;
  status: Status;
  payment_status: string;
  restaurant: Coordinate;
  delivery: Coordinate;
  rider_id: string | null;
  rider_location: Coordinate | null;
  rider_online: boolean | null;
  eta_seconds: number | null;
  estimated_arrival_at: string | null;
  created_at: string;
  updated_at: string;
  status_updated_at: string | null;
  assigned_at: string | null;
  released_at: string | null;
};
export type Offer = { offer_id: string; order_id: string };
export type SupportAnswer = {
  order_id: string;
  status: Status;
  answer: string;
  mode: 'tool_grounded' | 'fallback';
  fallback_reason: string | null;
};
export type EvalActors = {
  riders: { id: string; token: string; capacity: number }[];
  restaurants: { id: string; token: string }[];
  customers: { id: string; token: string }[];
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  options: {
    actor?: Actor | null;
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    signal: options.signal,
    headers: {
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(options.actor ? { Authorization: `Bearer ${options.actor.token}` } : {}),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data as { error?: { code?: string; message?: string } } | null;
    throw new ApiError(
      response.status,
      error?.error?.code ?? 'HTTP_ERROR',
      error?.error?.message ?? `Request failed (${response.status})`,
    );
  }
  return data as T;
}

export function createOrder(
  actor: Actor,
  body: {
    restaurant_id: string;
    items: { name: string; quantity: number; unit_price: number }[];
    delivery_lat: number;
    delivery_lng: number;
  },
  key: string,
) {
  return api<Order>('/api/orders', {
    actor,
    method: 'POST',
    body,
    headers: { 'Idempotency-Key': key },
  });
}
export function getOrder(actor: Actor, id: string) {
  return api<Order>(`/api/orders/${encodeURIComponent(id)}`, { actor });
}
export function changeStatus(actor: Actor, id: string, status: Status) {
  return api<Order>(`/api/orders/${encodeURIComponent(id)}/status`, {
    actor,
    method: 'POST',
    body: { status },
  });
}
export function getOffers(actor: Actor) {
  return api<{ offers: Offer[] }>(`/api/riders/${actor.id}/offers`, { actor });
}
export function updateLocation(actor: Actor, point: Coordinate) {
  return api<{ riderId: string; timestamp: string }>(`/api/riders/${actor.id}/location`, {
    actor,
    method: 'POST',
    body: point,
  });
}

// Fetch is required: native EventSource cannot send the Authorization header.
export async function streamOrder(
  actor: Actor,
  id: string,
  signal: AbortSignal,
  onEvent: (event: string, data: unknown) => void,
): Promise<void> {
  const response = await fetch(`${API_BASE}/api/orders/${encodeURIComponent(id)}/track`, {
    headers: { Authorization: `Bearer ${actor.token}`, Accept: 'text/event-stream' },
    signal,
  });
  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new ApiError(
      response.status,
      'STREAM_ERROR',
      body?.error?.message ?? `Tracking failed (${response.status})`,
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = frame
          .split('\n')
          .find((line) => line.startsWith('event:'))
          ?.slice(6)
          .trim();
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (event && data) {
          try {
            onEvent(event, JSON.parse(data));
          } catch {
            /* malformed frame is ignored */
          }
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
  }
}
