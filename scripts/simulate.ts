import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { createDispatchQueue } from '../src/modules/dispatch/dispatch.queue';
import { signPaymentWebhook } from '../src/modules/payments/payment.signature';
import { auditInvariants } from '../src/test/invariants';

type Profile = 'SMOKE' | 'STANDARD' | 'EVALUATOR' | 'EXPIRATION' | 'OFFLINE' | 'RECOVERY';
type Actor = { id: string; token: string; capacity?: number };
type OrderRun = {
  id: string;
  customer: Actor;
  restaurant: Actor;
  readyAtMs?: number;
  offerSeenAtMs?: number;
  acceptedAtMs?: number;
  pickedUpAtMs?: number;
  deliveredAtMs?: number;
};
type Config = {
  profile: Profile;
  baseUrl: string;
  orders: number;
  riders: number;
  restaurants: number;
  customers: number;
  durationSeconds: number;
  concurrency: number;
  gpsIntervalMs: number;
  seed: number;
  reportDir: string;
  databaseUrl: string;
  redisUrl: string;
  webhookSecret: string;
  manageWorker: boolean;
  preparationMs: number;
};
type HttpResult<T> = { status: number; data: T | null; elapsedMs: number };

function parseOptions(): Config {
  const args = process.argv.slice(2);
  const get = (key: string, fallback: string) => {
    const index = args.indexOf(`--${key}`);
    return index < 0 ? fallback : (args[index + 1] ?? fallback);
  };
  const profile = get('profile', 'STANDARD').toUpperCase() as Profile;
  const defaults: Record<
    Profile,
    { orders: number; riders: number; durationSeconds: number; concurrency: number }
  > = {
    SMOKE: { orders: 10, riders: 5, durationSeconds: 45, concurrency: 5 },
    STANDARD: { orders: 200, riders: 100, durationSeconds: 120, concurrency: 20 },
    EVALUATOR: { orders: 300, riders: 100, durationSeconds: 120, concurrency: 20 },
    EXPIRATION: { orders: 10, riders: 5, durationSeconds: 80, concurrency: 5 },
    OFFLINE: { orders: 10, riders: 5, durationSeconds: 90, concurrency: 5 },
    RECOVERY: { orders: 10, riders: 5, durationSeconds: 60, concurrency: 5 },
  };
  if (!defaults[profile]) throw new Error('Invalid --profile');
  const number = (key: string, fallback: number) => Number(get(key, String(fallback)));
  const databaseUrl = process.env.SIMULATION_DATABASE_URL ?? '';
  const redisUrl = process.env.SIMULATION_REDIS_URL ?? '';
  const developmentDatabase = process.env.DATABASE_URL ?? '';
  const developmentRedis = process.env.REDIS_URL ?? '';
  if (!databaseUrl || !redisUrl || !developmentDatabase || !developmentRedis)
    throw new Error(
      'Set SIMULATION_DATABASE_URL and SIMULATION_REDIS_URL separately from DATABASE_URL and REDIS_URL',
    );
  const db = new URL(databaseUrl);
  const devDb = new URL(developmentDatabase);
  const redis = new URL(redisUrl);
  const devRedis = new URL(developmentRedis);
  if (
    db.pathname === devDb.pathname ||
    !/localhost|127\.0\.0\.1/.test(db.hostname) ||
    !/(test|phase11|simulation)/i.test(db.pathname)
  )
    throw new Error('Simulation database must be a separate local test database');
  if (
    redis.pathname === devRedis.pathname ||
    !/localhost|127\.0\.0\.1/.test(redis.hostname) ||
    !redis.pathname ||
    redis.pathname === '/0'
  )
    throw new Error('Simulation Redis must use a separate local nonzero database');
  const config: Config = {
    profile,
    baseUrl: get('base-url', 'http://127.0.0.1:3001').replace(/\/$/, ''),
    orders: number('orders', defaults[profile].orders),
    riders: number('riders', defaults[profile].riders),
    restaurants: number('restaurants', Math.max(1, Math.ceil(defaults[profile].orders / 20))),
    customers: number('customers', defaults[profile].orders),
    durationSeconds: number('duration-seconds', defaults[profile].durationSeconds),
    concurrency: number('concurrency', defaults[profile].concurrency),
    gpsIntervalMs: number('gps-interval-ms', 5000),
    seed: number('seed', 11025),
    reportDir: get('report-dir', 'reports'),
    databaseUrl,
    redisUrl,
    webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET ?? '',
    manageWorker: args.includes('--manage-worker'),
    preparationMs: number('preparation-ms', 100),
  };
  if (!config.webhookSecret) throw new Error('PAYMENT_WEBHOOK_SECRET is required');
  for (const key of [
    'orders',
    'riders',
    'restaurants',
    'customers',
    'durationSeconds',
    'concurrency',
    'gpsIntervalMs',
    'seed',
    'preparationMs',
  ] as const)
    if (!Number.isSafeInteger(config[key]) || config[key] < (key === 'preparationMs' ? 0 : 1))
      throw new Error(`Invalid ${key}`);
  if (config.profile === 'EVALUATOR' && config.durationSeconds !== 120)
    throw new Error('EVALUATOR uses the original 120-second window');
  if (config.profile === 'RECOVERY' && !config.manageWorker)
    throw new Error('RECOVERY requires --manage-worker');
  return config;
}

function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
function percentile(sorted: number[], fraction: number): number | null {
  return sorted.length
    ? Number(
        sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]!.toFixed(2),
      )
    : null;
}
function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: values.length,
    average_ms: values.length
      ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2))
      : null,
    p50_ms: percentile(sorted, 0.5),
    p95_ms: percentile(sorted, 0.95),
    p99_ms: percentile(sorted, 0.99),
    max_ms: sorted.length ? Number(sorted[sorted.length - 1]!.toFixed(2)) : null,
  };
}
async function pool<T>(
  items: T[],
  concurrency: number,
  run: (item: T, index: number) => Promise<void>,
) {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        await run(items[index]!, index);
      }
    }),
  );
}
function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', done);
      resolve();
    }, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', done, { once: true });
  });
}

async function main() {
  const config = parseOptions();
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  const random = rng(config.seed);
  const prisma = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
  const redis = new Redis(config.redisUrl);
  const queue = createDispatchQueue(redis);
  const latencies: number[] = [];
  const statuses: Record<string, number> = {};
  let failedRequests = 0;
  let httpErrorResponses = 0;
  let networkErrors = 0;
  let gpsSuccess = 0;
  let gpsFailure = 0;
  let gpsRunning = false;
  let managedWorker: ChildProcess | null = null;
  const orders: OrderRun[] = [];
  let actors: { riders: Actor[]; restaurants: Actor[]; customers: Actor[] } = {
    riders: [],
    restaurants: [],
    customers: [],
  };
  const start = performance.now();
  const deadline = start + config.durationSeconds * 1000;
  const request = async <T>(
    method: string,
    path: string,
    body?: unknown,
    token?: string,
    headers: Record<string, string> = {},
  ): Promise<HttpResult<T>> => {
    let last: HttpResult<T> = { status: 0, data: null, elapsedMs: 0 };
    for (let attempt = 0; attempt < 3 && !controller.signal.aborted; attempt++) {
      const before = performance.now();
      try {
        const response = await fetch(`${config.baseUrl}${path}`, {
          method,
          headers: {
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...headers,
          },
          body:
            body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        const elapsedMs = performance.now() - before;
        latencies.push(elapsedMs);
        statuses[String(response.status)] = (statuses[String(response.status)] ?? 0) + 1;
        if (response.status >= 400) httpErrorResponses++;
        const text = await response.text();
        let data: T | null = null;
        try {
          data = text ? (JSON.parse(text) as T) : null;
        } catch {
          /* HTML and empty responses are valid for docs. */
        }
        last = { status: response.status, data, elapsedMs };
        if (response.status < 500 && response.status !== 429) return last;
      } catch {
        networkErrors++;
        last = { status: 0, data: null, elapsedMs: performance.now() - before };
        statuses.network_error = (statuses.network_error ?? 0) + 1;
      }
      if (attempt < 2) await delay(100 * 2 ** attempt, controller.signal);
    }
    return last;
  };
  const requireOk = <T>(result: HttpResult<T>, context: string): T => {
    if (result.status < 200 || result.status >= 300 || result.data === null) {
      failedRequests++;
      throw new Error(`${context}: HTTP ${result.status}`);
    }
    return result.data;
  };
  const workerEnvironment = {
    ...process.env,
    DATABASE_URL: config.databaseUrl,
    REDIS_URL: config.redisUrl,
    EVAL_MODE: 'true',
    LOG_LEVEL: 'error',
  };
  const startWorker = () => {
    managedWorker = spawn(process.execPath, ['dist/worker.js'], {
      cwd: process.cwd(),
      env: workerEnvironment,
      stdio: 'ignore',
    });
  };
  const stopWorker = async () => {
    const child = managedWorker;
    if (!child) return;
    child.kill('SIGINT');
    await Promise.race([
      new Promise<void>((resolve) => child.once('exit', () => resolve())),
      delay(5000, controller.signal),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
    managedWorker = null;
  };
  let fatal: string | null = null;
  let report: Record<string, unknown> | null = null;
  try {
    await Promise.all([prisma.$connect(), redis.ping()]);
    if (config.manageWorker) startWorker();
    const health = await request<{ status: string }>('GET', '/health');
    if (health.status !== 200) throw new Error(`API health: HTTP ${health.status}`);
    actors = requireOk(
      await request<typeof actors>('POST', '/api/eval/actors', {
        riders: config.riders,
        restaurants: config.restaurants,
        customers: config.customers,
        near: { lat: 22.3039, lng: 70.8022 },
        rider_capacity: 2,
      }),
      'evaluation actors',
    );
    if (
      actors.riders.length !== config.riders ||
      actors.restaurants.length !== config.restaurants ||
      actors.customers.length !== config.customers
    )
      throw new Error('Evaluation actor response count mismatch');
    const positions = actors.riders.map(() => ({
      lat: 22.3039 + (random() - 0.5) * 0.002,
      lng: 70.8022 + (random() - 0.5) * 0.002,
    }));
    const ignored = new Set<string>();
    const offline = new Set(
      config.profile === 'OFFLINE'
        ? actors.riders.slice(0, Math.ceil(actors.riders.length / 2)).map((rider) => rider.id)
        : [],
    );
    const gpsTick = async () => {
      if (gpsRunning || controller.signal.aborted) return;
      gpsRunning = true;
      try {
        await pool(actors.riders, config.concurrency, async (rider, index) => {
          if (offline.has(rider.id) && performance.now() - start > 2000) return;
          const position = positions[index]!;
          position.lat += (random() - 0.5) * 0.0003;
          position.lng += (random() - 0.5) * 0.0003;
          const response = await request(
            'POST',
            `/api/riders/${rider.id}/location`,
            position,
            rider.token,
          );
          if (response.status === 200) gpsSuccess++;
          else gpsFailure++;
        });
      } finally {
        gpsRunning = false;
      }
    };
    await gpsTick();
    const gpsTimer = setInterval(() => void gpsTick(), config.gpsIntervalMs);
    const pollRiders = async () => {
      while (!controller.signal.aborted && performance.now() < deadline) {
        await pool(actors.riders, config.concurrency, async (rider) => {
          const listed = await request<{ offers: { offer_id: string; order_id: string }[] }>(
            'GET',
            `/api/riders/${rider.id}/offers`,
            undefined,
            rider.token,
          );
          if (listed.status !== 200 || !Array.isArray(listed.data?.offers)) return;
          if (config.profile === 'EXPIRATION' && ignored.size === 0 && listed.data.offers.length)
            ignored.add(rider.id);
          if (ignored.has(rider.id)) return;
          for (const offer of listed.data.offers) {
            const run = orders.find((order) => order.id === offer.order_id);
            if (!run || run.acceptedAtMs) continue;
            run.offerSeenAtMs ??= performance.now();
            const accepted = await request(
              'POST',
              `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
              undefined,
              rider.token,
            );
            if (accepted.status !== 200) continue;
            run.acceptedAtMs = performance.now();
            const pickup = await request(
              'POST',
              `/api/orders/${run.id}/status`,
              { status: 'PICKED_UP' },
              rider.token,
            );
            if (pickup.status !== 200) continue;
            run.pickedUpAtMs = performance.now();
            const position = positions[actors.riders.findIndex((entry) => entry.id === rider.id)]!;
            await request('POST', `/api/riders/${rider.id}/location`, position, rider.token);
            const delivered = await request(
              'POST',
              `/api/orders/${run.id}/status`,
              { status: 'DELIVERED' },
              rider.token,
            );
            if (delivered.status === 200) run.deliveredAtMs = performance.now();
          }
        });
        if (orders.length === config.orders && orders.every((order) => order.deliveredAtMs)) break;
        await delay(1000, controller.signal);
      }
    };
    const riderTask = pollRiders();
    if (config.profile === 'RECOVERY') await stopWorker();
    if (config.profile === 'OFFLINE') await delay(65000, controller.signal);
    const orderTasks = Array.from({ length: config.orders }, (_, index) => index);
    await pool(orderTasks, config.concurrency, async (index) => {
      if (controller.signal.aborted || performance.now() >= deadline) return;
      const customer = actors.customers[index % actors.customers.length]!;
      const restaurant = actors.restaurants[index % actors.restaurants.length]!;
      const body = {
        restaurant_id: restaurant.id,
        items: [{ name: 'Meal', quantity: 1, unit_price: 500 + (index % 100) }],
        delivery_lat: 22.3039 + (random() - 0.5) * 0.01,
        delivery_lng: 70.8022 + (random() - 0.5) * 0.01,
      };
      const created = await request<{ id: string; total: number }>(
        'POST',
        '/api/orders',
        body,
        customer.token,
        { 'Idempotency-Key': randomUUID() },
      );
      if (created.status !== 201 || !created.data?.id) {
        failedRequests++;
        return;
      }
      const run: OrderRun = { id: created.data.id, customer, restaurant };
      orders.push(run);
      const raw = JSON.stringify({
        id: `evt_${randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: run.id, amount: created.data.total },
      });
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = `t=${timestamp},v1=${signPaymentWebhook(Buffer.from(raw), timestamp, config.webhookSecret)}`;
      const payment = await request('POST', '/api/payments/webhook', raw, undefined, {
        'X-Signature': signature,
      });
      if (payment.status !== 200) {
        failedRequests++;
        return;
      }
      const accepted = await request(
        'POST',
        `/api/orders/${run.id}/status`,
        { status: 'ACCEPTED' },
        restaurant.token,
      );
      if (accepted.status !== 200) {
        failedRequests++;
        return;
      }
      await delay(config.preparationMs, controller.signal);
      const ready = await request(
        'POST',
        `/api/orders/${run.id}/status`,
        { status: 'READY' },
        restaurant.token,
      );
      if (ready.status === 200) run.readyAtMs = performance.now();
      else failedRequests++;
    });
    if (config.profile === 'RECOVERY') {
      await delay(5000, controller.signal);
      startWorker();
    }
    await riderTask;
    clearInterval(gpsTimer);
    while (gpsRunning) await delay(20, controller.signal);
    const ids = orders.map((order) => order.id);
    const riderIds = actors.riders.map((rider) => rider.id);
    const [dbOrders, payments, assignments, offers, histories, audit, backlog] = await Promise.all([
      prisma.order.findMany({
        where: { id: { in: ids } },
        select: { id: true, status: true, dispatchRound: true },
      }),
      prisma.payment.findMany({
        where: { orderId: { in: ids } },
        select: { orderId: true, status: true },
      }),
      prisma.assignment.findMany({
        where: { orderId: { in: ids } },
        select: { orderId: true, assignedAt: true },
      }),
      prisma.dispatchOffer.findMany({
        where: { orderId: { in: ids } },
        select: { orderId: true, riderId: true, createdAt: true, status: true },
      }),
      prisma.orderStatusHistory.findMany({
        where: { orderId: { in: ids }, toStatus: 'READY' },
        select: { orderId: true, occurredAt: true },
      }),
      auditInvariants(prisma, ids, riderIds),
      queue.getJobCounts('waiting', 'active', 'delayed', 'failed'),
    ]);
    const readyById = new Map(histories.map((row) => [row.orderId, row.occurredAt.getTime()]));
    const offerLatency = offers
      .filter((row) => readyById.has(row.orderId))
      .map((row) => row.createdAt.getTime() - readyById.get(row.orderId)!);
    const assignmentLatency = assignments
      .filter((row) => readyById.has(row.orderId))
      .map((row) => row.assignedAt.getTime() - readyById.get(row.orderId)!);
    const acceptanceLatency = orders
      .filter((row) => row.offerSeenAtMs && row.acceptedAtMs)
      .map((row) => row.acceptedAtMs! - row.offerSeenAtMs!);
    const durationMs = performance.now() - start;
    const counts = {
      requested: config.orders,
      created: dbOrders.length,
      paid: payments.filter((row) => row.status === 'SUCCEEDED').length,
      ready: histories.length,
      assigned: assignments.length,
      picked_up: dbOrders.filter((row) => ['PICKED_UP', 'DELIVERED'].includes(row.status)).length,
      delivered: dbOrders.filter((row) => row.status === 'DELIVERED').length,
      cancelled: dbOrders.filter((row) => row.status === 'CANCELLED').length,
      unassigned: dbOrders.filter(
        (row) => !assignments.some((assignment) => assignment.orderId === row.id),
      ).length,
      unfinished: dbOrders.filter((row) => row.status !== 'DELIVERED').length,
    };
    const profileChecks =
      config.profile === 'EXPIRATION'
        ? { expired_offers_observed: offers.some((offer) => offer.status === 'EXPIRED') }
        : config.profile === 'OFFLINE'
          ? { offline_rider_excluded: offers.every((offer) => !offline.has(offer.riderId)) }
          : {};
    const pass =
      counts.created === config.orders &&
      counts.delivered === config.orders &&
      audit.violations.length === 0 &&
      failedRequests === 0 &&
      httpErrorResponses === 0 &&
      networkErrors === 0 &&
      (config.profile !== 'EXPIRATION' || offers.some((offer) => offer.status === 'EXPIRED')) &&
      (config.profile !== 'OFFLINE' || offers.every((offer) => !offline.has(offer.riderId)));
    report = {
      timestamp: new Date().toISOString(),
      git: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
      working_tree: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()
        ? 'dirty'
        : 'clean',
      environment: {
        database: new URL(config.databaseUrl).pathname.slice(1),
        redis_db: new URL(config.redisUrl).pathname.slice(1),
        base_url: config.baseUrl,
        node: process.version,
      },
      parameters: {
        profile: config.profile,
        orders: config.orders,
        riders: config.riders,
        restaurants: config.restaurants,
        customers: config.customers,
        duration_seconds: config.durationSeconds,
        concurrency: config.concurrency,
        gps_interval_ms: config.gpsIntervalMs,
        seed: config.seed,
        preparation_ms: config.preparationMs,
        managed_worker: config.manageWorker,
      },
      duration_ms: Number(durationMs.toFixed(2)),
      counts,
      failed_requests: httpErrorResponses + networkErrors,
      failed_workflow_steps: failedRequests,
      http_error_responses: httpErrorResponses,
      network_errors: networkErrors,
      http_status_distribution: statuses,
      requests_per_second: Number((latencies.length / (durationMs / 1000)).toFixed(2)),
      api_latency: stats(latencies),
      offer_creation_latency: stats(offerLatency),
      dispatch_assignment_latency: stats(assignmentLatency),
      offer_acceptance_latency: stats(acceptanceLatency),
      offer_expiration_count: offers.filter((offer) => offer.status === 'EXPIRED').length,
      dispatch_retry_count: dbOrders.reduce(
        (sum, order) => sum + Math.max(0, order.dispatchRound - 1),
        0,
      ),
      gps: {
        successful: gpsSuccess,
        failed: gpsFailure,
        success_rate:
          gpsSuccess + gpsFailure
            ? Number((gpsSuccess / (gpsSuccess + gpsFailure)).toFixed(4))
            : null,
      },
      queue_backlog: backlog,
      invariants: audit,
      profile_checks: profileChecks,
      limitations: [
        'Actor coordinates are randomized by the evaluation endpoint; seed controls simulator choices and movement.',
        'Queue job counts include delayed expiration jobs until they complete.',
      ],
      result: pass ? 'PASS' : 'FAIL',
    };
  } catch (error) {
    fatal = error instanceof Error ? error.message : 'Unknown simulation failure';
  } finally {
    await stopWorker();
    await Promise.allSettled([queue.close(), redis.quit(), prisma.$disconnect()]);
  }
  const output = report ?? {
    timestamp: new Date().toISOString(),
    parameters: { profile: config.profile },
    result: 'FAIL',
    fatal,
    duration_ms: Number((performance.now() - start).toFixed(2)),
  };
  await mkdir(config.reportDir, { recursive: true });
  const name = config.profile.toLowerCase();
  await writeFile(
    `${config.reportDir}/simulation-${name}.json`,
    `${JSON.stringify(output, null, 2)}\n`,
  );
  const summary = `# ${config.profile} simulation\n\n- Result: **${output.result}**\n- Timestamp: ${output.timestamp}\n- Duration: ${output.duration_ms} ms\n- Orders: ${JSON.stringify((output as { counts?: unknown }).counts ?? {})}\n- API latency: ${JSON.stringify((output as { api_latency?: unknown }).api_latency ?? {})}\n- Dispatch assignment latency: ${JSON.stringify((output as { dispatch_assignment_latency?: unknown }).dispatch_assignment_latency ?? {})}\n- Invariants: ${JSON.stringify((output as { invariants?: unknown }).invariants ?? {})}\n- Fatal error: ${fatal ?? 'none'}\n`;
  await writeFile(`${config.reportDir}/simulation-${name}.md`, summary);
  console.log(
    JSON.stringify({
      report: `${config.reportDir}/simulation-${name}.json`,
      result: output.result,
      counts: (output as { counts?: unknown }).counts,
      fatal,
    }),
  );
  if (output.result !== 'PASS') process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Simulation failed');
  process.exitCode = 1;
});
