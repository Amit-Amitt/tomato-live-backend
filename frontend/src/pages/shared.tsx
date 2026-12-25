import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { getOrder, type Actor, type Order, type Status } from '../lib/api';
import { useSession } from '../lib/session';
import { Badge, Button, Field, Input } from '../components/ui';

export const statusOrder: Status[] = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];
export function StatusBadge({ status }: { status: Status }) {
  const tone =
    status === 'DELIVERED'
      ? 'green'
      : status === 'CANCELLED'
        ? 'red'
        : status === 'READY' || status === 'PICKED_UP'
          ? 'blue'
          : 'amber';
  return <Badge tone={tone}>{status.replace('_', ' ')}</Badge>;
}
export function useKnownOrders(actor: Actor | null) {
  const { orderIds } = useSession();
  const results = useQueries({
    queries: orderIds.map((id) => ({
      queryKey: ['order', actor?.id, id],
      queryFn: () => getOrder(actor!, id),
      enabled: !!actor,
      refetchInterval: 10000,
      retry: false,
    })),
  });
  return {
    orders: results.filter((result) => result.isSuccess).map((result) => result.data as Order),
    loading: results.some((result) => result.isPending && result.fetchStatus === 'fetching'),
    inaccessible: results.filter((result) => result.isError).length,
  };
}
export function OrderLookup({ onFound }: { onFound?: (id: string) => void }) {
  const { actor, addOrder } = useSession();
  const [id, setId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();
  const lookup = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!actor) return;
    setBusy(true);
    setError('');
    try {
      const order = await getOrder(actor, id.trim());
      addOrder(order.id);
      queryClient.setQueryData(['order', actor.id, order.id], order);
      onFound?.(order.id);
      setId('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Order unavailable');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={lookup} className="flex flex-wrap items-end gap-2">
      <div className="min-w-52 flex-1">
        <Field label="Open an authorized order ID">
          <Input
            value={id}
            onChange={(event) => setId(event.target.value)}
            placeholder="Order UUID"
            required
          />
        </Field>
      </div>
      <Button type="submit" variant="secondary" disabled={busy || !actor}>
        Open order
      </Button>
      {error && <p className="w-full text-xs text-red-700">{error}</p>}
    </form>
  );
}
export function formatMoney(minor: number) {
  return `₹${(minor / 100).toFixed(2)}`;
}
export function shortId(id: string) {
  return id.slice(0, 8);
}
