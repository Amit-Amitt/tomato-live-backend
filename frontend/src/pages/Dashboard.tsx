import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, ArrowUpRight, Bike, Clock3, PackageCheck, ShoppingBag } from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { LiveMap } from '../components/LiveMap';
import { Badge, Card, Empty, Loading, SectionHeading } from '../components/ui';
import { useSession } from '../lib/session';
import { useOrderStream } from '../lib/useOrderStream';
import {
  formatMoney,
  OrderLookup,
  shortId,
  statusOrder,
  StatusBadge,
  useKnownOrders,
} from './shared';

const colors = ['#e8a64b', '#6c8dd8', '#db3934', '#34a68a', '#27394b', '#a0aabb'];
export function Dashboard() {
  const { actor, orderIds } = useSession();
  const { orders, loading, inaccessible } = useKnownOrders(actor);
  const [selected, setSelected] = useState<string | null>(null);
  const activeId =
    selected && orders.some((order) => order.id === selected) ? selected : (orders[0]?.id ?? null);
  const stream = useOrderStream(actor, activeId);
  const distribution = [...statusOrder, 'CANCELLED' as const]
    .map((status, index) => ({
      name: status.replace('_', ' '),
      value: orders.filter((order) => order.status === status).length,
      color: colors[index],
    }))
    .filter((item) => item.value);
  const assigned = new Set(orders.map((order) => order.assignment?.rider_id).filter(Boolean)).size;
  return (
    <>
      <SectionHeading
        eyebrow="Live operations"
        title="Your delivery workspace"
        detail="Real data from orders this actor can access. Global fleet totals need a dedicated authorized backend endpoint."
        action={
          <Badge tone={stream.state === 'live' ? 'green' : 'slate'}>
            <Activity size={12} className="mr-1" />
            {stream.state === 'live' ? 'Tracking live' : 'Session view'}
          </Badge>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          {
            label: 'Accessible known orders',
            value: orders.length,
            note: `${orderIds.length} IDs in this tab`,
            icon: ShoppingBag,
          },
          {
            label: 'Active known orders',
            value: orders.filter((order) => !['DELIVERED', 'CANCELLED'].includes(order.status))
              .length,
            note: 'From accessible IDs',
            icon: Clock3,
          },
          { label: 'Assigned riders', value: assigned, note: 'Unique in known orders', icon: Bike },
          {
            label: 'Delivered known orders',
            value: orders.filter((order) => order.status === 'DELIVERED').length,
            note: 'From accessible IDs',
            icon: PackageCheck,
          },
        ].map(({ label, value, note, icon: Icon }) => (
          <Card key={label} className="p-5">
            <div className="flex items-start justify-between">
              <div className="rounded-xl bg-red-50 p-2.5 text-[#d83935]">
                <Icon size={19} />
              </div>
              <ArrowUpRight size={17} className="text-slate-300" />
            </div>
            <p className="mt-5 text-3xl font-bold tracking-tight">{value}</p>
            <p className="mt-1 text-sm font-semibold">{label}</p>
            <p className="mt-1 text-xs text-slate-400">{note}</p>
          </Card>
        ))}
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <Card className="p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="font-bold">Authorized live map</h3>
              <p className="text-xs text-slate-500">
                Fresh rider position from one selected order stream
              </p>
            </div>
            <Badge tone={stream.snapshot?.rider_location ? 'green' : 'slate'}>
              {stream.snapshot?.rider_location ? 'Location live' : 'Location unavailable'}
            </Badge>
          </div>
          <LiveMap
            restaurant={stream.snapshot?.restaurant}
            delivery={stream.snapshot?.delivery}
            rider={stream.snapshot?.rider_location}
          />
          {orders.length > 1 && (
            <select
              aria-label="Map order"
              className="mt-3 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              value={activeId ?? ''}
              onChange={(event) => setSelected(event.target.value)}
            >
              {orders.map((order) => (
                <option key={order.id} value={order.id}>
                  Order {shortId(order.id)} · {order.status}
                </option>
              ))}
            </select>
          )}
        </Card>
        <Card className="p-5">
          <h3 className="font-bold">Status distribution</h3>
          <p className="text-xs text-slate-500">Accessible known orders only</p>
          {distribution.length ? (
            <>
              <div className="h-[245px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={distribution}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={65}
                      outerRadius={95}
                      paddingAngle={4}
                    >
                      {distribution.map((item) => (
                        <Cell key={item.name} fill={item.color} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {distribution.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs"
                  >
                    <span className="flex items-center gap-2">
                      <i className="h-2 w-2 rounded-full" style={{ background: item.color }} />
                      {item.name}
                    </span>
                    <b>{item.value}</b>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="mt-5">
              <Empty
                title="No status data"
                detail="Open an authorized order to see its actual status here."
              />
            </div>
          )}
        </Card>
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <Card className="p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="font-bold">Recent known orders</h3>
              <p className="text-xs text-slate-500">There is no global order-list API.</p>
            </div>
            <Link to="/customer" className="text-xs font-semibold text-red-600">
              Customer portal →
            </Link>
          </div>
          <OrderLookup />
          {loading && (
            <div className="mt-4">
              <Loading />
            </div>
          )}
          {inaccessible > 0 && (
            <p className="mt-3 text-xs text-amber-700">
              {inaccessible} known ID(s) are not accessible to this actor.
            </p>
          )}
          {orders.length ? (
            <div className="mt-4 divide-y divide-slate-100">
              {orders.slice(0, 5).map((order) => (
                <div
                  key={order.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                >
                  <span className="font-mono text-xs text-slate-500">{shortId(order.id)}</span>
                  <StatusBadge status={order.status} />
                  <span className="font-semibold">{formatMoney(order.total)}</span>
                  <Link
                    to={`/customer?order=${order.id}`}
                    className="text-xs font-semibold text-red-600"
                  >
                    Open
                  </Link>
                </div>
              ))}
            </div>
          ) : (
            !loading && (
              <div className="mt-4">
                <Empty
                  title="No accessible orders"
                  detail="Use an order ID or the Demo lab to populate this session."
                />
              </div>
            )
          )}
        </Card>
        <Card className="p-5">
          <h3 className="font-bold">Unavailable platform metrics</h3>
          <p className="mt-1 text-xs text-slate-500">
            The current API does not expose authorized aggregate endpoints.
          </p>
          <div className="mt-5 space-y-3">
            {[
              'All-city orders',
              'All-city rider count',
              'Fleet-wide location feed',
              'Average dispatch latency',
            ].map((label) => (
              <div
                key={label}
                className="flex items-center justify-between border-b border-slate-100 pb-3 text-sm"
              >
                <span>{label}</span>
                <Badge>Unavailable</Badge>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}
