import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChefHat } from 'lucide-react';
import { changeStatus, type Order, type Status } from '../lib/api';
import { useSession } from '../lib/session';
import { Badge, Button, Card, Empty, ErrorNote, Loading, SectionHeading } from '../components/ui';
import { formatMoney, OrderLookup, shortId, StatusBadge, useKnownOrders } from './shared';

export function Restaurant() {
  const { actor } = useSession();
  const { orders, loading } = useKnownOrders(actor);
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: Status }) =>
      changeStatus(actor!, id, status),
    onSuccess: (order: Order) => {
      setError('');
      queryClient.setQueryData(['order', actor?.id, order.id], order);
      void queryClient.invalidateQueries({ queryKey: ['order'] });
    },
    onError: (cause) => setError(cause.message),
  });
  const accessible =
    actor?.role === 'RESTAURANT' ? orders.filter((order) => order.restaurant.id === actor.id) : [];
  return (
    <>
      <SectionHeading
        eyebrow="Kitchen operations"
        title="Restaurant portal"
        detail="Move paid orders through acceptance and preparation. The API has no restaurant order-list route, so this page shows known accessible IDs only."
        action={
          <Badge tone="amber">
            <ChefHat size={13} className="mr-1" />
            Restaurant role
          </Badge>
        }
      />
      {actor?.role !== 'RESTAURANT' ? (
        <Empty
          title="Restaurant actor required"
          detail="Select a restaurant actor from Demo lab or sign in with a restaurant account."
        />
      ) : (
        <div className="space-y-5">
          <Card className="p-5">
            <h3 className="mb-4 font-bold">Open an order</h3>
            <OrderLookup />
            {error && (
              <div className="mt-4">
                <ErrorNote message={error} />
              </div>
            )}
          </Card>
          <div className="grid gap-4 sm:grid-cols-3">
            {[
              {
                title: 'Awaiting payment',
                value: accessible.filter(
                  (order) => order.status === 'PLACED' && order.payment_status !== 'SUCCEEDED',
                ).length,
              },
              {
                title: 'Ready to accept',
                value: accessible.filter(
                  (order) => order.status === 'PLACED' && order.payment_status === 'SUCCEEDED',
                ).length,
              },
              {
                title: 'Preparing',
                value: accessible.filter((order) => order.status === 'ACCEPTED').length,
              },
            ].map((item) => (
              <Card key={item.title} className="p-5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {item.title}
                </p>
                <p className="mt-3 text-3xl font-bold">{item.value}</p>
                <p className="mt-1 text-xs text-slate-400">Known accessible orders</p>
              </Card>
            ))}
          </div>
          {loading && <Loading />}
          {accessible.length ? (
            <div className="grid gap-4 lg:grid-cols-2">
              {accessible.map((order) => (
                <Card key={order.id} className="p-5">
                  <div className="mb-4 flex items-start justify-between">
                    <div>
                      <p className="font-mono text-xs text-slate-400">#{shortId(order.id)}</p>
                      <h3 className="mt-1 text-lg font-bold">
                        {order.items.map((item) => `${item.quantity}× ${item.name}`).join(', ')}
                      </h3>
                    </div>
                    <StatusBadge status={order.status} />
                  </div>
                  <div className="flex justify-between border-y border-slate-100 py-3 text-sm">
                    <span className="text-slate-500">Payment</span>
                    <Badge tone={order.payment_status === 'SUCCEEDED' ? 'green' : 'amber'}>
                      {order.payment_status}
                    </Badge>
                  </div>
                  <div className="mt-4 flex items-center justify-between">
                    <span className="font-bold">{formatMoney(order.total)}</span>
                    {order.status === 'PLACED' && order.payment_status === 'SUCCEEDED' ? (
                      <Button
                        size="sm"
                        disabled={mutation.isPending}
                        onClick={() => mutation.mutate({ id: order.id, status: 'ACCEPTED' })}
                      >
                        Accept paid order
                      </Button>
                    ) : order.status === 'ACCEPTED' ? (
                      <Button
                        size="sm"
                        disabled={mutation.isPending}
                        onClick={() => mutation.mutate({ id: order.id, status: 'READY' })}
                      >
                        Mark READY
                      </Button>
                    ) : (
                      <span className="text-xs text-slate-400">
                        {order.payment_status !== 'SUCCEEDED'
                          ? 'Payment required'
                          : 'No action available'}
                      </span>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          ) : (
            !loading && (
              <Empty
                title="No known restaurant orders"
                detail="Paste an order ID you own. There is no list endpoint for discovering other orders."
              />
            )
          )}
        </div>
      )}
    </>
  );
}
