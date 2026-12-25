import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bike, MapPin, Radio, RefreshCw } from 'lucide-react';
import {
  api,
  changeStatus,
  getOffers,
  updateLocation,
  type Offer,
  type Order,
  type Status,
} from '../lib/api';
import { useSession } from '../lib/session';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionHeading } from '../components/ui';
import { OrderLookup, shortId, StatusBadge, useKnownOrders } from './shared';

export function Rider() {
  const { actor, addOrder } = useSession();
  const queryClient = useQueryClient();
  const [gps, setGps] = useState(false);
  const [gpsError, setGpsError] = useState('');
  const [lastPing, setLastPing] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const offers = useQuery({
    queryKey: ['offers', actor?.id],
    queryFn: () => getOffers(actor!),
    enabled: actor?.role === 'RIDER',
    refetchInterval: 2000,
  });
  const { orders, loading } = useKnownOrders(actor);
  const assigned =
    actor?.role === 'RIDER'
      ? orders.filter(
          (order) => order.assignment?.rider_id === actor.id && !order.assignment.released_at,
        )
      : [];
  useEffect(() => {
    if (!gps || actor?.role !== 'RIDER') return;
    let active = true;
    const send = () => {
      if (!navigator.geolocation) {
        setGpsError('Geolocation is unavailable in this browser.');
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (!active) return;
          void updateLocation(actor, {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
          })
            .then((result) => {
              if (active) {
                setLastPing(result.timestamp);
                setGpsError('');
              }
            })
            .catch((cause) => {
              if (active)
                setGpsError(cause instanceof Error ? cause.message : 'Location update failed');
            });
        },
        (error) => {
          if (active) setGpsError(error.message);
        },
        { enableHighAccuracy: true, timeout: 4000, maximumAge: 0 },
      );
    };
    send();
    const timer = setInterval(send, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [gps, actor?.id, actor?.token]);
  const accept = useMutation({
    mutationFn: (offer: Offer) =>
      api<{ assignment_id: string; order_id: string }>(
        `/api/riders/${actor!.id}/offers/${offer.offer_id}/accept`,
        { actor, method: 'POST' },
      ),
    onSuccess: (result) => {
      addOrder(result.order_id);
      setActionError('');
      void queryClient.invalidateQueries({ queryKey: ['offers'] });
      void queryClient.invalidateQueries({ queryKey: ['order'] });
    },
    onError: (cause) => setActionError(cause.message),
  });
  const advance = useMutation({
    mutationFn: ({ id, status }: { id: string; status: Status }) =>
      changeStatus(actor!, id, status),
    onSuccess: (order: Order) => {
      setActionError('');
      queryClient.setQueryData(['order', actor?.id, order.id], order);
      void queryClient.invalidateQueries({ queryKey: ['order'] });
    },
    onError: (cause) => setActionError(cause.message),
  });
  return (
    <>
      <SectionHeading
        eyebrow="Rider operations"
        title="Rider portal"
        detail="Send authorized GPS pings, review live offers, and complete assigned deliveries."
        action={
          <Badge tone={gps ? 'green' : 'slate'}>
            <Radio size={12} className="mr-1" />
            {gps ? 'GPS every 5s' : 'GPS off'}
          </Badge>
        }
      />
      {actor?.role !== 'RIDER' ? (
        <Empty
          title="Rider actor required"
          detail="Select a rider actor from Demo lab or sign in with a rider account."
        />
      ) : (
        <div className="grid gap-5 xl:grid-cols-[.8fr_1.2fr]">
          <div className="space-y-5">
            <Card className="p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="rounded-xl bg-red-50 p-2.5 text-red-600">
                    <MapPin size={19} />
                  </span>
                  <div>
                    <h3 className="font-bold">Location heartbeat</h3>
                    <p className="text-xs text-slate-500">
                      Browser GPS requires permission and HTTPS.
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={gps ? 'secondary' : 'default'}
                  onClick={() => setGps(!gps)}
                >
                  {gps ? 'Stop GPS' : 'Start GPS'}
                </Button>
              </div>
              <p className="mt-4 text-xs text-slate-500">
                {lastPing
                  ? `Last accepted ping: ${new Date(lastPing).toLocaleTimeString()}`
                  : 'No location sent in this session.'}
              </p>
              {gpsError && (
                <div className="mt-3">
                  <ErrorNote message={gpsError} />
                </div>
              )}
            </Card>
            <Card className="p-5">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="font-bold">Incoming offers</h3>
                <Button size="sm" variant="ghost" onClick={() => void offers.refetch()}>
                  <RefreshCw size={14} />
                  Refresh
                </Button>
              </div>
              <p className="mb-4 text-xs text-slate-500">
                The API returns only currently valid offers. Exact expiry timestamps are not
                exposed; the policy window is 30 seconds.
              </p>
              {offers.isPending && <Loading />}
              {offers.error && <ErrorNote message={offers.error.message} />}
              {offers.data?.offers.length ? (
                <div className="space-y-3">
                  {offers.data.offers.map((offer) => (
                    <div key={offer.offer_id} className="rounded-xl border border-slate-200 p-3">
                      <p className="font-mono text-xs text-slate-500">
                        Order {shortId(offer.order_id)}
                      </p>
                      <div className="mt-2 flex items-center justify-between">
                        <Badge tone="amber">Expiry time unavailable</Badge>
                        <Button
                          size="sm"
                          disabled={accept.isPending}
                          onClick={() => accept.mutate(offer)}
                        >
                          Accept
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                !offers.isPending && (
                  <Empty
                    title="No open offers"
                    detail="Stay online near a READY restaurant. Offers are worker driven."
                  />
                )
              )}
            </Card>
          </div>
          <div className="space-y-5">
            <Card className="p-5">
              <h3 className="mb-4 font-bold">Assigned deliveries</h3>
              <OrderLookup />
              {actionError && (
                <div className="mt-4">
                  <ErrorNote message={actionError} />
                </div>
              )}
              {loading && (
                <div className="mt-4">
                  <Loading />
                </div>
              )}
              {assigned.length ? (
                <div className="mt-4 space-y-3">
                  {assigned.map((order) => (
                    <div key={order.id} className="rounded-xl border border-slate-200 p-4">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-xs text-slate-500">
                          #{shortId(order.id)}
                        </span>
                        <StatusBadge status={order.status} />
                      </div>
                      <p className="mt-3 text-sm font-semibold">
                        {order.items.map((item) => item.name).join(', ')}
                      </p>
                      <div className="mt-4 flex justify-end">
                        {order.status === 'READY' ? (
                          <Button
                            size="sm"
                            disabled={advance.isPending}
                            onClick={() => advance.mutate({ id: order.id, status: 'PICKED_UP' })}
                          >
                            Mark PICKED_UP
                          </Button>
                        ) : order.status === 'PICKED_UP' ? (
                          <Button
                            size="sm"
                            disabled={advance.isPending}
                            onClick={() => advance.mutate({ id: order.id, status: 'DELIVERED' })}
                          >
                            Mark DELIVERED
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                !loading && (
                  <div className="mt-4">
                    <Empty
                      title="No known assignments"
                      detail="Accept an offer or open an assigned order ID."
                    />
                  </div>
                )
              )}
            </Card>
            <Card className="p-5">
              <div className="flex items-center gap-3">
                <Bike size={19} className="text-red-600" />
                <h3 className="font-bold">Dispatch facts</h3>
              </div>
              <ul className="mt-4 space-y-2 text-sm text-slate-500">
                <li>• Riders cannot accept an expired offer.</li>
                <li>• Assignment and capacity are confirmed by PostgreSQL.</li>
                <li>• Pickup and delivery need explicit rider actions.</li>
              </ul>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
