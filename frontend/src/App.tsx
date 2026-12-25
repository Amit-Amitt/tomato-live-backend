import { lazy, Suspense, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import {
  Activity,
  Bike,
  ChevronDown,
  CircleHelp,
  FlaskConical,
  LayoutDashboard,
  LogIn,
  Menu,
  Store,
  UserRound,
  X,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { API_BASE, api, type Actor } from './lib/api';
import { useSession } from './lib/session';
import { Badge, Button, Card, ErrorNote, Field, Input, Loading } from './components/ui';

const Dashboard = lazy(() =>
  import('./pages/Dashboard').then((module) => ({ default: module.Dashboard })),
);
const Customer = lazy(() =>
  import('./pages/Customer').then((module) => ({ default: module.Customer })),
);
const Restaurant = lazy(() =>
  import('./pages/Restaurant').then((module) => ({ default: module.Restaurant })),
);
const Rider = lazy(() => import('./pages/Rider').then((module) => ({ default: module.Rider })));
const Support = lazy(() =>
  import('./pages/Support').then((module) => ({ default: module.Support })),
);
const DemoLab = lazy(() =>
  import('./pages/DemoLab').then((module) => ({ default: module.DemoLab })),
);

const nav = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/customer', label: 'Customer portal', icon: UserRound },
  { to: '/restaurant', label: 'Restaurant portal', icon: Store },
  { to: '/rider', label: 'Rider portal', icon: Bike },
  { to: '/support', label: 'AI support', icon: CircleHelp },
  { to: '/lab', label: 'Demo lab', icon: FlaskConical },
];

function Connect() {
  const { setActor, addActors } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const result = await api<{
        token: string;
        user: { id: string; role: Actor['role']; email: string };
      }>('/api/auth/login', { method: 'POST', body: { email, password } });
      const actor = {
        id: result.user.id,
        token: result.token,
        role: result.user.role,
        label: result.user.email,
      };
      addActors([actor]);
      setActor(actor);
      setPassword('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="mx-auto max-w-lg p-6">
      <div className="mb-5 flex items-center gap-3">
        <div className="rounded-xl bg-red-50 p-3 text-red-600">
          <LogIn size={20} />
        </div>
        <div>
          <h2 className="font-bold">Connect your account</h2>
          <p className="text-sm text-slate-500">Tokens stay in this tab's memory.</p>
        </div>
      </div>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email">
          <Input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </Field>
        <Field label="Password">
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
        </Field>
        {error && <ErrorNote message={error} />}
        <Button disabled={busy} className="w-full">
          {busy ? 'Connecting…' : 'Sign in'}
        </Button>
      </form>
      <p className="mt-4 text-xs text-slate-500">
        Demo actors can be created in the Demo lab when evaluation mode is enabled.
      </p>
    </Card>
  );
}

function Shell() {
  const { actor, actors, setActor } = useSession();
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api<{ status: string }>('/health'),
    refetchInterval: 30000,
  });
  const title = nav.find((item) => item.to === location.pathname)?.label ?? 'Overview';
  return (
    <div className="min-h-screen bg-[#f6f7f9] text-slate-800 lg:flex">
      <aside
        className={`${mobileOpen ? 'translate-x-0' : '-translate-x-full'} fixed inset-y-0 left-0 z-40 flex w-[260px] flex-col bg-[#172431] text-white transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0`}
      >
        <div className="flex h-24 items-center justify-between px-7">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#e03c37] text-xl font-black shadow-lg shadow-red-900/20">
              t
            </div>
            <div>
              <p className="text-lg font-extrabold tracking-tight">
                tomato<span className="text-[#f46d62]">live</span>
              </p>
              <p className="text-[10px] font-semibold uppercase tracking-[.22em] text-slate-400">
                Operations suite
              </p>
            </div>
          </div>
          <button
            className="lg:hidden"
            onClick={() => setMobileOpen(false)}
            aria-label="Close menu"
          >
            <X size={20} />
          </button>
        </div>
        <div className="mx-7 mb-6 h-px bg-white/10" />
        <p className="px-7 pb-3 text-[10px] font-bold uppercase tracking-[.2em] text-slate-500">
          Workspace
        </p>
        <nav className="space-y-1 px-3">
          {nav.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium transition-colors ${isActive ? 'bg-[#df3e38] text-white shadow-lg shadow-red-950/20' : 'text-slate-400 hover:bg-white/5 hover:text-white'}`
              }
            >
              <Icon size={18} strokeWidth={1.9} />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto p-5">
          <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
            <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-300">
              <Activity size={14} className="text-emerald-400" />
              Backend status
            </div>
            <p className="text-sm font-semibold">
              {health.isPending
                ? 'Checking…'
                : health.data?.status === 'ok'
                  ? 'Connected'
                  : 'Unavailable'}
            </p>
            <p className="mt-1 text-xs text-slate-500">{API_BASE || 'Local API proxy'}</p>
          </div>
        </div>
      </aside>
      {mobileOpen && (
        <button
          className="fixed inset-0 z-30 bg-slate-950/50 lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
        />
      )}
      <div className="min-w-0 flex-1">
        <header className="flex h-20 items-center justify-between border-b border-slate-200 bg-white/90 px-5 lg:px-10">
          <div className="flex items-center gap-4">
            <button
              className="lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
            >
              <Menu size={22} />
            </button>
            <div>
              <p className="text-xs font-medium text-slate-400">Tomato Live / Workspace</p>
              <h2 className="text-lg font-bold">{title}</h2>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Badge tone={health.data?.status === 'ok' ? 'green' : 'amber'}>
              {health.data?.status === 'ok' ? 'API online' : 'API status unknown'}
            </Badge>
            <div className="hidden h-8 w-px bg-slate-200 sm:block" />
            <div className="relative">
              <select
                aria-label="Active actor"
                className="max-w-28 appearance-none rounded-xl border border-slate-200 bg-white py-2 pl-3 pr-7 text-xs font-semibold sm:max-w-48"
                value={actor ? `${actor.role}:${actor.id}` : ''}
                onChange={(event) =>
                  setActor(
                    actors.find((item) => `${item.role}:${item.id}` === event.target.value) ?? null,
                  )
                }
              >
                <option value="">No active actor</option>
                {actors.map((item) => (
                  <option key={`${item.role}:${item.id}`} value={`${item.role}:${item.id}`}>
                    {item.role.toLowerCase()} · {item.id.slice(0, 8)}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} className="pointer-events-none absolute right-2.5 top-2.5" />
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-[1450px] p-5 pb-12 lg:p-10">
          <Suspense fallback={<Loading label="Opening workspace…" />}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/customer" element={<Customer />} />
              <Route path="/restaurant" element={<Restaurant />} />
              <Route path="/rider" element={<Rider />} />
              <Route path="/support" element={<Support />} />
              <Route path="/lab" element={<DemoLab />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
          {!actor && location.pathname !== '/lab' && (
            <div className="mt-8">
              <Connect />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
export default function App() {
  return <Shell />;
}
