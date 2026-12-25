import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, FlaskConical, Play, Radio, RefreshCw, Square } from 'lucide-react';
import {
  api,
  changeStatus,
  createOrder,
  getOffers,
  getOrder,
  updateLocation,
  type Actor,
  type EvalActors,
  type Status,
} from '../lib/api';
import { useSession } from '../lib/session';
import { useOrderStream } from '../lib/useOrderStream';
import { Badge, Button, Card, Empty, ErrorNote, SectionHeading } from '../components/ui';
import { formatMoney, shortId, StatusBadge } from './shared';

const near = { lat: 22.3039, lng: 70.8022 };
export function DemoLab() {
  const session = useSession();
  const queryClient = useQueryClient();
  const [demo, setDemo] = useState<{ customer: Actor; restaurant: Actor; rider: Actor } | null>(
    null,
  );
  const [orderId, setOrderId] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [lastPing, setLastPing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const order = useQuery({
    queryKey: ['demo-order', orderId],
    queryFn: () => getOrder(demo!.customer, orderId!),
    enabled: !!demo && !!orderId,
    refetchInterval: 3000,
    retry: false,
  });
  const offers = useQuery({
    queryKey: ['demo-offers', demo?.rider.id],
    queryFn: () => getOffers(demo!.rider),
    enabled: !!demo,
    refetchInterval: 2000,
    retry: false,
  });
  const stream = useOrderStream(demo?.customer ?? null, orderId);
  useEffect(() => {
    if (!moving || !demo) return;
    let active = true;
    let tick = 0;
    const ping = () => {
      const point = {
        lat: near.lat + Math.sin(tick / 6) * 0.0006,
        lng: near.lng + Math.cos(tick / 6) * 0.0006,
      };
      tick++;
      void updateLocation(demo.rider, point)
        .then((result) => {
          if (active) {
            setLastPing(result.timestamp);
            setError('');
          }
        })
        .catch((cause) => {
          if (active) setError(cause instanceof Error ? cause.message : 'Simulated GPS failed');
        });
    };
    ping();
    const timer = setInterval(ping, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [moving, demo?.rider.id, demo?.rider.token]);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['demo-order'] }),
        queryClient.invalidateQueries({ queryKey: ['demo-offers'] }),
      ]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };
  const generate = () =>
    run(async () => {
      const result = await api<EvalActors>('/api/eval/actors', {
        method: 'POST',
        body: { riders: 1, restaurants: 1, customers: 1, near, rider_capacity: 2 },
      });
      const customer: Actor = { ...result.customers[0], role: 'CUSTOMER', label: 'Demo customer' };
      const restaurant: Actor = {
        ...result.restaurants[0],
        role: 'RESTAURANT',
        label: 'Demo restaurant',
      };
      const rider: Actor = { ...result.riders[0], role: 'RIDER', label: 'Demo rider' };
      setMoving(false);
      setOrderId(null);
      setDemo({ customer, restaurant, rider });
      session.addActors([customer, restaurant, rider]);
      session.setActor(customer);
    });
  const place = () =>
    run(async () => {
      if (!demo) return;
      const created = await createOrder(
        demo.customer,
        {
          restaurant_id: demo.restaurant.id,
          items: [{ name: 'Demo meal', quantity: 1, unit_price: 500 }],
          delivery_lat: near.lat + 0.003,
          delivery_lng: near.lng + 0.003,
        },
        crypto.randomUUID(),
      );
      setOrderId(created.id);
      session.addOrder(created.id);
      queryClient.setQueryData(['demo-order', created.id], created);
    });
  const advance = (actor: Actor, status: Status) =>
    run(async () => {
      if (!orderId) return;
      const updated = await changeStatus(actor, orderId, status);
      queryClient.setQueryData(['demo-order', orderId], updated);
    });
  const accept = () =>
    run(async () => {
      const offer = offers.data?.offers[0];
      if (!demo || !offer) return;
      await api(`/api/riders/${demo.rider.id}/offers/${offer.offer_id}/accept`, {
        actor: demo.rider,
        method: 'POST',
      });
    });
  const current = order.data;
  const stage = !demo
    ? 0
    : !current
      ? 1
      : current.payment_status !== 'SUCCEEDED'
        ? 2
        : current.status === 'PLACED'
          ? 3
          : current.status === 'ACCEPTED'
            ? 4
            : current.status === 'READY' && !current.assignment
              ? 5
              : current.status === 'READY'
                ? 6
                : current.status === 'PICKED_UP'
                  ? 7
                  : 8;
  const stages = [
    'Actors',
    'Place order',
    'Payment',
    'Accept',
    'Ready',
    'Dispatch',
    'Pickup',
    'Deliver',
  ];
  return (
    <>
      <SectionHeading
        eyebrow="Guided demonstration"
        title="Demo lab"
        detail="Every step calls the existing API. Evaluation actors require EVAL_MODE=true; payment requires a separately signed webhook."
        action={
          <Badge tone="red">
            <FlaskConical size={13} className="mr-1" />
            Evaluation only
          </Badge>
        }
      />
      <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
        {stages.map((label, index) => (
          <div
            key={label}
            className={`rounded-xl border px-3 py-3 text-center text-xs font-semibold ${index < stage ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : index === stage ? 'border-red-300 bg-red-50 text-red-700' : 'border-slate-200 bg-white text-slate-400'}`}
          >
            {index < stage ? (
              <Check size={14} className="mx-auto mb-1" />
            ) : (
              <span className="mb-1 block">{String(index + 1).padStart(2, '0')}</span>
            )}
            {label}
          </div>
        ))}
      </div>
      {error && (
        <div className="mb-5">
          <ErrorNote message={error} />
        </div>
      )}
      <div className="grid gap-5 xl:grid-cols-[1.15fr_.85fr]">
        <div className="space-y-4">
          <Card className="p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-bold">1. Generate isolated demo actors</h3>
                <p className="mt-1 text-sm text-slate-500">
                  Creates one customer, restaurant, and rider near the demo coordinates. Records
                  persist in the backend.
                </p>
              </div>
              <Button disabled={busy} onClick={() => void generate()}>
                {demo ? 'Generate new' : 'Generate actors'}
              </Button>
            </div>
            {demo && (
              <div className="mt-4 grid gap-2 sm:grid-cols-3">
                {Object.entries(demo).map(([role, actor]) => (
                  <button
                    key={role}
                    onClick={() => session.setActor(actor)}
                    className="rounded-xl bg-slate-50 p-3 text-left"
                  >
                    <p className="text-xs font-semibold uppercase text-slate-500">{role}</p>
                    <p className="mt-1 font-mono text-xs">{shortId(actor.id)}</p>
                  </button>
                ))}
              </div>
            )}
          </Card>
          <Card className="p-5">
            <h3 className="font-bold">2. Place an order</h3>
            <p className="mt-1 text-sm text-slate-500">
              Customer POST with a fresh Idempotency-Key and exact order fields.
            </p>
            <div className="mt-4 flex items-center justify-between">
              <span className="text-sm text-slate-500">
                {current
                  ? `Order ${shortId(current.id)} · ${formatMoney(current.total)}`
                  : 'No demo order yet'}
              </span>
              <Button disabled={!demo || busy} variant="secondary" onClick={() => void place()}>
                Create order <ArrowRight size={14} />
              </Button>
            </div>
          </Card>
          <Card className="p-5">
            <h3 className="font-bold">3. Complete signed payment externally</h3>
            <p className="mt-1 text-sm text-slate-500">
              The browser never receives a webhook signing secret. Run the existing backend payment
              simulator in an authorized server environment, or use your signed payment provider.
            </p>
            {current && (
              <div className="mt-3 overflow-x-auto rounded-xl bg-[#172431] p-3 font-mono text-xs text-slate-200">
                npm run payment:simulate -- --order-id {current.id} --amount {current.total}{' '}
                --base-url &lt;API_URL&gt;
              </div>
            )}
            <div className="mt-3 flex items-center justify-between">
              <Badge tone={current?.payment_status === 'SUCCEEDED' ? 'green' : 'amber'}>
                Payment {current?.payment_status ?? 'not created'}
              </Badge>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void order.refetch()}
                disabled={!current}
              >
                <RefreshCw size={14} />
                Refresh payment
              </Button>
            </div>
          </Card>
          <Card className="p-5">
            <h3 className="font-bold">4. Kitchen handoff</h3>
            <p className="mt-1 text-sm text-slate-500">
              The restaurant may accept only after payment succeeds, then mark READY. The worker
              performs dispatch.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                disabled={
                  !demo ||
                  !current ||
                  current.status !== 'PLACED' ||
                  current.payment_status !== 'SUCCEEDED' ||
                  busy
                }
                onClick={() => demo && void advance(demo.restaurant, 'ACCEPTED')}
              >
                Accept paid order
              </Button>
              <Button
                variant="secondary"
                disabled={!demo || current?.status !== 'ACCEPTED' || busy}
                onClick={() => demo && void advance(demo.restaurant, 'READY')}
              >
                Mark READY
              </Button>
            </div>
          </Card>
          <Card className="p-5">
            <h3 className="font-bold">5. Rider dispatch & delivery</h3>
            <p className="mt-1 text-sm text-slate-500">
              Simulated GPS sends a changing point every five seconds through the rider's own JWT.
              Offers come from the worker.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button
                variant={moving ? 'secondary' : 'dark'}
                disabled={!demo}
                onClick={() => setMoving(!moving)}
              >
                {moving ? <Square size={14} /> : <Play size={14} />}
                {moving ? 'Stop movement' : 'Start movement'}
              </Button>
              <Badge tone={moving ? 'green' : 'slate'}>
                <Radio size={12} className="mr-1" />
                {lastPing
                  ? `Last ping ${new Date(lastPing).toLocaleTimeString()}`
                  : 'No simulated ping'}
              </Badge>
            </div>
            <div className="mt-4 rounded-xl bg-slate-50 p-3 text-sm">
              <div className="flex justify-between">
                <span>Current offers</span>
                <b>{offers.data?.offers.length ?? '—'}</b>
              </div>
              <div className="mt-2 flex justify-between">
                <span>Assignment</span>
                <b>{current?.assignment ? shortId(current.assignment.rider_id) : 'None'}</b>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Offer expiry timestamp is unavailable in this API; expired offers are removed from
                the list.
              </p>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                disabled={!demo || !offers.data?.offers.length || busy}
                onClick={() => void accept()}
              >
                Accept offer
              </Button>
              <Button
                variant="secondary"
                disabled={
                  !demo ||
                  current?.status !== 'READY' ||
                  current.assignment?.rider_id !== demo.rider.id ||
                  busy
                }
                onClick={() => demo && void advance(demo.rider, 'PICKED_UP')}
              >
                Mark PICKED_UP
              </Button>
              <Button
                variant="secondary"
                disabled={
                  !demo ||
                  current?.status !== 'PICKED_UP' ||
                  current.assignment?.rider_id !== demo.rider.id ||
                  busy
                }
                onClick={() => demo && void advance(demo.rider, 'DELIVERED')}
              >
                Mark DELIVERED
              </Button>
            </div>
          </Card>
        </div>
        <div className="space-y-5">
          <Card className="p-5">
            <div className="flex justify-between">
              <h3 className="font-bold">Authoritative order</h3>
              {current && <StatusBadge status={current.status} />}
            </div>
            {current ? (
              <div className="mt-4 space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-500">Order ID</span>
                  <span className="font-mono text-xs">{shortId(current.id)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Payment</span>
                  <b>{current.payment_status}</b>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Total</span>
                  <b>{formatMoney(current.total)}</b>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">ETA</span>
                  <b>
                    {stream.snapshot?.eta_seconds == null
                      ? 'Unavailable'
                      : `${Math.ceil(stream.snapshot.eta_seconds / 60)} min`}
                  </b>
                </div>
              </div>
            ) : (
              <div className="mt-4">
                <Empty title="No order yet" detail="Generate actors, then create the demo order." />
              </div>
            )}
          </Card>
          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h3 className="font-bold">Tracking events</h3>
              <Badge tone={stream.state === 'live' ? 'green' : 'slate'}>{stream.state}</Badge>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Authenticated customer SSE; disconnected streams reconnect for a fresh snapshot.
            </p>
            {stream.error && (
              <div className="mt-3">
                <ErrorNote message={stream.error} />
              </div>
            )}
            {stream.snapshot && (
              <div className="mt-4 rounded-xl bg-red-50 p-3 text-sm">
                <p className="font-semibold">Current snapshot · {stream.snapshot.status}</p>
                <p className="mt-1 text-xs text-slate-600">
                  Rider {stream.snapshot.rider_online ? 'online' : 'offline or unassigned'} · ETA{' '}
                  {stream.snapshot.eta_seconds == null
                    ? 'unavailable'
                    : `${stream.snapshot.eta_seconds}s`}
                </p>
              </div>
            )}
            {stream.events.length ? (
              <div className="mt-3 space-y-2">
                {stream.events.slice(0, 12).map((event, index) => (
                  <div
                    key={`${event.at}-${index}`}
                    className="flex justify-between border-b border-slate-100 pb-2 text-xs"
                  >
                    <span>{event.name}</span>
                    <span className="text-slate-400">
                      {new Date(event.at).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-4 text-sm text-slate-400">Events appear after the order changes.</p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
