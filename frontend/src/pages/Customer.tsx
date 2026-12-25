import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, Clock3, PackagePlus } from 'lucide-react';
import { createOrder, getOrder, type Order } from '../lib/api';
import { useSession } from '../lib/session';
import { useOrderStream } from '../lib/useOrderStream';
import { LiveMap } from '../components/LiveMap';
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  Input,
  Loading,
  SectionHeading,
} from '../components/ui';
import { formatMoney, OrderLookup, shortId, statusOrder, StatusBadge } from './shared';

export function Customer() {
  const { actor, actors, orderIds, addOrder } = useSession();
  const [params, setParams] = useSearchParams();
  const selectedId = params.get('order');
  const [restaurantId, setRestaurantId] = useState('');
  const [itemName, setItemName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitPrice, setUnitPrice] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const key = useRef(crypto.randomUUID());
  const queryClient = useQueryClient();
  const order = useQuery({
    queryKey: ['order', actor?.id, selectedId],
    queryFn: () => getOrder(actor!, selectedId!),
    enabled: !!actor && !!selectedId,
    refetchInterval: 8000,
  });
  const stream = useOrderStream(actor, selectedId);
  const current = (stream.snapshot?.status ?? order.data?.status) as Order['status'] | undefined;
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!actor) return;
    setError('');
    setBusy(true);
    try {
      const result = await createOrder(
        actor,
        {
          restaurant_id: restaurantId,
          items: [{ name: itemName, quantity: Number(quantity), unit_price: Number(unitPrice) }],
          delivery_lat: Number(lat),
          delivery_lng: Number(lng),
        },
        key.current,
      );
      addOrder(result.id);
      queryClient.setQueryData(['order', actor.id, result.id], result);
      setParams({ order: result.id });
      key.current = crypto.randomUUID();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create order');
    } finally {
      setBusy(false);
    }
  };
  const restaurantOptions = actors.filter((item) => item.role === 'RESTAURANT');
  return (
    <>
      <SectionHeading
        eyebrow="Customer experience"
        title="Order & tracking"
        detail="Create an order, then follow authoritative status, rider position, and ETA."
      />
      <div className="grid gap-5 xl:grid-cols-[.9fr_1.1fr]">
        <Card className="p-6">
          <div className="mb-5 flex items-center gap-3">
            <div className="rounded-xl bg-red-50 p-2.5 text-red-600">
              <PackagePlus size={20} />
            </div>
            <div>
              <h3 className="font-bold">Create an order</h3>
              <p className="text-xs text-slate-500">
                Prices are integer minor units, such as 500 for ₹5.00.
              </p>
            </div>
          </div>
          {actor?.role !== 'CUSTOMER' ? (
            <Empty
              title="Customer actor required"
              detail="Sign in as a customer or select a generated customer in Demo lab."
            />
          ) : (
            <form onSubmit={create} className="space-y-4">
              <Field label="Restaurant ID">
                <Input
                  value={restaurantId}
                  onChange={(event) => setRestaurantId(event.target.value)}
                  placeholder="Restaurant UUID"
                  required
                />
              </Field>
              {restaurantOptions.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {restaurantOptions.map((item) => (
                    <Button
                      key={item.id}
                      size="sm"
                      type="button"
                      variant="secondary"
                      onClick={() => setRestaurantId(item.id)}
                    >
                      Use demo restaurant {shortId(item.id)}
                    </Button>
                  ))}
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
                <Field label="Item name">
                  <Input
                    value={itemName}
                    onChange={(event) => setItemName(event.target.value)}
                    placeholder="Meal"
                    required
                  />
                </Field>
                <Field label="Qty">
                  <Input
                    type="number"
                    min="1"
                    max="100"
                    value={quantity}
                    onChange={(event) => setQuantity(event.target.value)}
                    required
                  />
                </Field>
                <Field label="Unit price">
                  <Input
                    type="number"
                    min="0"
                    step="1"
                    value={unitPrice}
                    onChange={(event) => setUnitPrice(event.target.value)}
                    required
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Delivery latitude">
                  <Input
                    type="number"
                    step="any"
                    min="-90"
                    max="90"
                    value={lat}
                    onChange={(event) => setLat(event.target.value)}
                    placeholder="22.3039"
                    required
                  />
                </Field>
                <Field label="Delivery longitude">
                  <Input
                    type="number"
                    step="any"
                    min="-180"
                    max="180"
                    value={lng}
                    onChange={(event) => setLng(event.target.value)}
                    placeholder="70.8022"
                    required
                  />
                </Field>
              </div>
              {error && <ErrorNote message={error} />}
              <Button disabled={busy} className="w-full">
                {busy ? 'Creating…' : 'Create with idempotency key'}
                <ArrowRight size={16} />
              </Button>
              <p className="text-xs text-slate-400">
                The same key is reused if a request fails; a new key is generated only after
                success.
              </p>
            </form>
          )}
        </Card>
        <Card className="p-6">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="font-bold">Order detail</h3>
              <p className="text-xs text-slate-500">
                Only an actor authorized for this order can view it.
              </p>
            </div>
            {selectedId && (
              <Badge tone={stream.state === 'live' ? 'green' : 'slate'}>
                {stream.state === 'live' ? 'Live stream' : stream.state}
              </Badge>
            )}
          </div>
          <OrderLookup onFound={(id) => setParams({ order: id })} />
          {order.isPending && selectedId && (
            <div className="mt-5">
              <Loading />
            </div>
          )}
          {order.error && (
            <div className="mt-5">
              <ErrorNote message={order.error.message} />
            </div>
          )}
          {order.data && (
            <div className="mt-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-mono text-xs text-slate-500">{order.data.id}</p>
                  <p className="mt-1 text-2xl font-bold">{formatMoney(order.data.total)}</p>
                </div>
                <StatusBadge status={current ?? order.data.status} />
              </div>
              <div className="rounded-xl bg-slate-50 px-4 py-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-500">Payment</span>
                  <b>{stream.snapshot?.payment_status ?? order.data.payment_status}</b>
                </div>
                <div className="mt-2 flex justify-between">
                  <span className="text-slate-500">ETA</span>
                  <b>
                    {stream.snapshot?.eta_seconds == null
                      ? 'Unavailable'
                      : `About ${Math.ceil(stream.snapshot.eta_seconds / 60)} min`}
                  </b>
                </div>
                <div className="mt-2 flex justify-between">
                  <span className="text-slate-500">Rider</span>
                  <b>
                    {order.data.assignment ? shortId(order.data.assignment.rider_id) : 'Unassigned'}
                  </b>
                </div>
              </div>
              <div>
                {order.data.items.map((item) => (
                  <div
                    key={item.id}
                    className="flex justify-between border-b border-slate-100 py-2 text-sm"
                  >
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <b>{formatMoney(item.line_total)}</b>
                  </div>
                ))}
              </div>
              {stream.error && <ErrorNote message={stream.error} />}
            </div>
          )}
          {!selectedId && (
            <div className="mt-5">
              <Empty
                title="Select an order"
                detail="Create one, open a known order below, or paste an authorized order ID."
              />
            </div>
          )}
          {orderIds.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-2">
              {orderIds.slice(0, 6).map((id) => (
                <Link
                  key={id}
                  to={`/customer?order=${id}`}
                  className="rounded-lg bg-slate-100 px-2 py-1 font-mono text-xs text-slate-600 hover:bg-slate-200"
                >
                  {shortId(id)}
                </Link>
              ))}
            </div>
          )}
        </Card>
      </div>
      <div className="mt-5 grid gap-5 xl:grid-cols-[1.1fr_.9fr]">
        <Card className="p-6">
          <div className="mb-4">
            <h3 className="font-bold">Delivery map</h3>
            <p className="text-xs text-slate-500">
              Only fresh, authorized rider coordinates are displayed.
            </p>
          </div>
          <LiveMap
            restaurant={stream.snapshot?.restaurant}
            delivery={stream.snapshot?.delivery}
            rider={stream.snapshot?.rider_location}
          />
        </Card>
        <Card className="p-6">
          <h3 className="font-bold">Status timeline</h3>
          <p className="mb-5 text-xs text-slate-500">
            Stages inferred only from the current legal state. Exact earlier timestamps are
            unavailable.
          </p>
          <div className="space-y-4">
            {statusOrder.map((status, index) => {
              const reached =
                current !== 'CANCELLED' && current ? statusOrder.indexOf(current) >= index : false;
              return (
                <div key={status} className="flex items-center gap-3">
                  <div
                    className={`flex h-9 w-9 items-center justify-center rounded-full ${reached ? 'bg-red-50 text-red-600' : 'bg-slate-100 text-slate-400'}`}
                  >
                    {reached ? <CheckCircle2 size={18} /> : <Clock3 size={17} />}
                  </div>
                  <div>
                    <p
                      className={`text-sm font-semibold ${reached ? 'text-slate-800' : 'text-slate-400'}`}
                    >
                      {status.replace('_', ' ')}
                    </p>
                    <p className="text-xs text-slate-400">
                      {current === status && stream.snapshot?.status_updated_at
                        ? new Date(stream.snapshot.status_updated_at).toLocaleString()
                        : reached
                          ? 'Reached · time unavailable'
                          : 'Pending'}
                    </p>
                  </div>
                </div>
              );
            })}
            {current === 'CANCELLED' && <Badge tone="red">Cancelled</Badge>}
          </div>
          {stream.events.length > 0 && (
            <div className="mt-6 border-t border-slate-100 pt-4">
              <h4 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500">
                Recent stream events
              </h4>
              {stream.events.slice(0, 5).map((event, index) => (
                <p key={`${event.at}-${index}`} className="py-1 text-xs text-slate-500">
                  {new Date(event.at).toLocaleTimeString()} · {event.name}
                </p>
              ))}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
