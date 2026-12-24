import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { createApp } from '../../app';
import { createLogger } from '../../infrastructure/logger';
import { issueAccessToken } from '../auth/auth.service';
import { OrderService } from '../orders/order.service';
import {
  createRiderLocationService,
  RIDER_GEO_KEY,
  RIDER_LAST_SEEN_KEY,
  riderHeartbeatKey,
} from '../riders/rider.location.service';
import { orderEventChannel, SseManager } from './sse.manager';

const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const publisher = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
const locations = createRiderLocationService(redis, prisma);
const tokens = {
  secret: 'tracking-integration-secret-at-least-32-characters',
  expiresInSeconds: 3600,
};
const app = createApp(
  { postgres: async () => 1, redis: async () => 'PONG' },
  createLogger({ LOG_LEVEL: 'silent' }),
  {
    prisma,
    redis,
    tokens,
    evalMode: false,
    sse: { heartbeatIntervalMs: 150, snapshotRefreshIntervalMs: 1500 },
  },
);
const manager = app.locals.sseManager as SseManager;
const orderService = new OrderService(prisma);
const users: string[] = [];
const restaurants: string[] = [];
const riders: string[] = [];
const orders: string[] = [];
const clients = new Set<StreamClient>();
let server: Server;
let baseUrl: string;

type Event = { event: string; data: Record<string, unknown> };

class StreamClient {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = '';
  private events: Event[] = [];
  private waiters: {
    type: string;
    resolve: (event: Event) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }[] = [];
  readonly headers: Headers;
  constructor(
    private readonly response: Response,
    private readonly controller: AbortController,
  ) {
    this.reader = response.body!.getReader();
    this.headers = response.headers;
    void this.consume();
  }
  private async consume() {
    try {
      while (!this.controller.signal.aborted) {
        const { done, value } = await this.reader.read();
        if (done) break;
        this.buffer += this.decoder.decode(value, { stream: true });
        let end: number;
        while ((end = this.buffer.indexOf('\n\n')) >= 0) {
          const frame = this.buffer.slice(0, end);
          this.buffer = this.buffer.slice(end + 2);
          const event = frame.startsWith(':')
            ? { event: 'heartbeat', data: {} }
            : {
                event: frame.match(/^event: (.+)$/m)?.[1] ?? '',
                data: JSON.parse(frame.match(/^data: (.+)$/m)?.[1] ?? '{}') as Record<
                  string,
                  unknown
                >,
              };
          const index = this.waiters.findIndex((waiter) => waiter.type === event.event);
          if (index >= 0) {
            const waiter = this.waiters.splice(index, 1)[0]!;
            clearTimeout(waiter.timer);
            waiter.resolve(event);
          } else this.events.push(event);
        }
      }
    } catch {
      /* Abort closes the reader. */
    }
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('SSE stream closed'));
    }
  }
  next(type: string, timeoutMs = 3000): Promise<Event> {
    const index = this.events.findIndex((event) => event.event === type);
    if (index >= 0) return Promise.resolve(this.events.splice(index, 1)[0]!);
    return new Promise((resolve, reject) => {
      const waiter = {
        type,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((item) => item !== waiter);
          reject(new Error(`Timed out waiting for ${type}`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }
  close() {
    this.controller.abort();
    clients.delete(this);
  }
}

async function open(orderId: string, token: string): Promise<StreamClient> {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/orders/${orderId}/track`, {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const client = new StreamClient(response, controller);
  clients.add(client);
  return client;
}

async function actor(role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER') {
  const user = await prisma.user.create({ data: { email: `${randomUUID()}@tracking.test`, role } });
  users.push(user.id);
  const profile =
    role === 'RESTAURANT'
      ? await prisma.restaurant.create({
          data: { userId: user.id, name: 'Kitchen', latitude: 22.3039, longitude: 70.8022 },
        })
      : role === 'RIDER'
        ? await prisma.rider.create({ data: { userId: user.id } })
        : null;
  if (role === 'RESTAURANT' && profile) restaurants.push(profile.id);
  if (role === 'RIDER' && profile) riders.push(profile.id);
  const id = profile?.id ?? user.id;
  return {
    id,
    userId: user.id,
    role,
    token: issueAccessToken({ userId: user.id, actorId: id, role }, tokens),
  };
}

async function fixture() {
  const customer = await actor('CUSTOMER');
  const restaurant = await actor('RESTAURANT');
  const rider = await actor('RIDER');
  const order = await prisma.order.create({
    data: {
      customerId: customer.id,
      restaurantId: restaurant.id,
      status: 'READY',
      totalMinor: 500n,
      deliveryLatitude: 22.3139,
      deliveryLongitude: 70.8122,
    },
  });
  orders.push(order.id);
  await prisma.payment.create({
    data: { orderId: order.id, provider: 'mock', status: 'SUCCEEDED', amountMinor: 500n },
  });
  return { customer, restaurant, rider, order };
}

async function assign(orderId: string, riderId: string) {
  const offer = await prisma.dispatchOffer.create({
    data: { orderId, riderId, attempt: 1, expiresAt: new Date(Date.now() + 30000) },
  });
  await prisma.dispatchOffer.update({ where: { id: offer.id }, data: { status: 'ACCEPTED' } });
  await prisma.assignment.create({ data: { orderId, riderId, offerId: offer.id } });
  await publisher.publish(
    orderEventChannel(orderId),
    JSON.stringify({ type: 'assignment_created', orderId }),
  );
}

async function waitForCount(count: number) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (manager.clientCount === count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect(manager.clientCount).toBe(count);
}

beforeAll(async () => {
  await Promise.all([prisma.$connect(), redis.ping(), publisher.ping()]);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  for (const client of clients) client.close();
  await manager.closeAll();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.assignment.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.dispatchOffer.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.payment.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: orders } } });
  await prisma.order.deleteMany({ where: { id: { in: orders } } });
  await prisma.rider.deleteMany({ where: { id: { in: riders } } });
  await prisma.restaurant.deleteMany({ where: { id: { in: restaurants } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  if (riders.length) {
    await redis.zrem(RIDER_GEO_KEY, ...riders);
    await redis.zrem(RIDER_LAST_SEEN_KEY, ...riders);
    await redis.del(...riders.map(riderHeartbeatKey));
  }
  await Promise.all([prisma.$disconnect(), redis.quit(), publisher.quit()]);
});

describe('authorized SSE tracking with PostgreSQL and Redis', () => {
  it('rejects missing/invalid JWT, unrelated actors, and unknown orders before opening SSE', async () => {
    const f = await fixture();
    const other = await actor('CUSTOMER');
    const cases = [
      { headers: {}, status: 401 },
      { headers: { authorization: 'Bearer invalid' }, status: 401 },
      { headers: { authorization: `Bearer ${other.token}` }, status: 403 },
    ];
    for (const { headers, status } of cases) {
      const response = await fetch(`${baseUrl}/api/orders/${f.order.id}/track`, { headers });
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(response.status).toBe(status);
    }
    const unknown = await fetch(`${baseUrl}/api/orders/${randomUUID()}/track`, {
      headers: { authorization: `Bearer ${f.customer.token}` },
    });
    expect(unknown.status).toBe(404);
  });

  it('sends a snapshot immediately with SSE headers, heartbeats and cleanup', async () => {
    const f = await fixture();
    const client = await open(f.order.id, f.customer.token);
    expect(client.headers.get('content-type')).toContain('text/event-stream');
    expect(client.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(client.headers.get('x-accel-buffering')).toBe('no');
    const snapshot = await client.next('order.snapshot');
    expect(snapshot.data).toMatchObject({
      order_id: f.order.id,
      status: 'READY',
      payment_status: 'SUCCEEDED',
      rider_id: null,
      rider_location: null,
      eta_seconds: null,
    });
    await client.next('heartbeat', 1000);
    client.close();
    await waitForCount(0);
  });

  it('streams assignment, location, ETA, offline, status and terminal delivery', async () => {
    const f = await fixture();
    const client = await open(f.order.id, f.customer.token);
    await client.next('order.snapshot');
    await assign(f.order.id, f.rider.id);
    expect((await client.next('rider.assigned')).data.rider_id).toBe(f.rider.id);
    await locations.updateRiderLocation(f.rider.id, { lat: 22.301, lng: 70.801 });
    expect((await client.next('rider.location.updated')).data).toMatchObject({
      order_id: f.order.id,
      rider_id: f.rider.id,
    });
    expect(Number((await client.next('eta.updated')).data.eta_seconds)).toBeGreaterThan(0);
    await redis.del(riderHeartbeatKey(f.rider.id));
    expect((await client.next('rider.online.updated', 3500)).data.online).toBe(false);
    expect((await client.next('eta.updated')).data.eta_seconds).toBeNull();
    await locations.updateRiderLocation(f.rider.id, { lat: 22.305, lng: 70.805 });
    await client.next('rider.location.updated');
    await orderService.changeStatus(f.order.id, 'PICKED_UP', {
      userId: f.rider.userId,
      actorId: f.rider.id,
      role: 'RIDER',
    });
    await publisher.publish(orderEventChannel(f.order.id), '{}');
    expect((await client.next('order.status.updated')).data.status).toBe('PICKED_UP');
    await orderService.changeStatus(f.order.id, 'DELIVERED', {
      userId: f.rider.userId,
      actorId: f.rider.id,
      role: 'RIDER',
    });
    await publisher.publish(orderEventChannel(f.order.id), '{}');
    await client.next('order.delivered');
    expect((await client.next('order.snapshot')).data).toMatchObject({
      status: 'DELIVERED',
      eta_seconds: 0,
    });
    await waitForCount(0);
  });

  it('fans out to multiple clients and isolates another order', async () => {
    const a = await fixture();
    const b = await fixture();
    await assign(a.order.id, a.rider.id);
    const first = await open(a.order.id, a.customer.token);
    const second = await open(a.order.id, a.restaurant.token);
    const unrelated = await open(b.order.id, b.customer.token);
    await Promise.all([
      first.next('order.snapshot'),
      second.next('order.snapshot'),
      unrelated.next('order.snapshot'),
    ]);
    expect(manager.clientCount).toBe(3);
    expect(manager.orderCount).toBe(2);
    await locations.updateRiderLocation(a.rider.id, { lat: 22.3, lng: 70.8 });
    await Promise.all([
      first.next('rider.location.updated'),
      second.next('rider.location.updated'),
    ]);
    await expect(unrelated.next('rider.location.updated', 400)).rejects.toThrow();
    first.close();
    second.close();
    unrelated.close();
    await waitForCount(0);
  });

  it('recovers a missed change through periodic authoritative snapshots', async () => {
    const f = await fixture();
    const client = await open(f.order.id, f.customer.token);
    await client.next('order.snapshot');
    await prisma.order.update({ where: { id: f.order.id }, data: { status: 'CANCELLED' } });
    await client.next('order.cancelled', 3500);
    expect((await client.next('order.snapshot')).data.status).toBe('CANCELLED');
    await waitForCount(0);
  });

  it('receives a state change published from a separate process', async () => {
    const f = await fixture();
    await assign(f.order.id, f.rider.id);
    const client = await open(f.order.id, f.customer.token);
    await client.next('order.snapshot');
    await orderService.changeStatus(f.order.id, 'PICKED_UP', {
      userId: f.rider.userId,
      actorId: f.rider.id,
      role: 'RIDER',
    });
    const code = `const Redis=require('ioredis'); const r=new Redis(process.env.REDIS_URL); r.publish('tomato:order:'+process.argv[1]+':events','{}').then(()=>r.quit()).catch(()=>process.exit(1));`;
    await promisify(execFile)(process.execPath, ['-e', code, f.order.id], {
      env: { ...process.env, REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379' },
    });
    expect((await client.next('order.status.updated', 1200)).data.status).toBe('PICKED_UP');
    client.close();
  });

  it('receives a committed status event through the independent worker outbox publisher', async () => {
    const f = await fixture();
    await assign(f.order.id, f.rider.id);
    const client = await open(f.order.id, f.customer.token);
    await client.next('order.snapshot');
    await orderService.changeStatus(f.order.id, 'PICKED_UP', {
      userId: f.rider.userId,
      actorId: f.rider.id,
      role: 'RIDER',
    });
    const worker = spawn(process.execPath, [require.resolve('tsx/cli'), 'src/worker.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        OUTBOX_POLL_INTERVAL_MS: '100',
        DISPATCH_RECOVERY_INTERVAL_MS: '300000',
        LOG_LEVEL: 'silent',
      },
      stdio: 'ignore',
    });
    try {
      expect((await client.next('order.status.updated', 6000)).data.status).toBe('PICKED_UP');
      const published = await prisma.outboxEvent.findFirst({
        where: {
          aggregateId: f.order.id,
          eventType: 'order_status_changed',
          publishedAt: { not: null },
        },
      });
      expect(published).not.toBeNull();
    } finally {
      client.close();
      worker.kill('SIGINT');
      if (worker.exitCode === null)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            worker.kill('SIGKILL');
            resolve();
          }, 4000);
          worker.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
    }
  }, 12000);

  it('refreshes an authoritative snapshot when the Redis subscriber reconnects', async () => {
    const f = await fixture();
    const client = await open(f.order.id, f.customer.token);
    await client.next('order.snapshot');
    const subscriber = (manager as unknown as { subscriber: Redis }).subscriber;
    subscriber.disconnect();
    await prisma.order.update({ where: { id: f.order.id }, data: { status: 'CANCELLED' } });
    await subscriber.connect();
    expect((await client.next('order.snapshot', 3000)).data.status).toBe('CANCELLED');
    await waitForCount(0);
  });

  it('bounds writes to a slow client and recovers with a fresh snapshot on drain', async () => {
    const f = await fixture();
    const client = await open(f.order.id, f.customer.token);
    await client.next('order.snapshot');
    const internals = manager as unknown as {
      clients: Map<
        string,
        Set<{
          res: {
            write: (chunk: string) => boolean;
            emit: (event: string) => boolean;
          };
        }>
      >;
    };
    const response = [...internals.clients.get(f.order.id)!][0]!.res;
    const original = response.write.bind(response);
    let writes = 0;
    response.write = (chunk: string) => {
      writes++;
      original(chunk);
      return false;
    };
    await assign(f.order.id, f.rider.id);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const before = writes;
    expect(before).toBeGreaterThan(0);
    await publisher.publish(orderEventChannel(f.order.id), '{}');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(writes).toBe(before);
    response.write = original;
    response.emit('drain');
    expect((await client.next('order.snapshot')).data.order_id).toBe(f.order.id);
    client.close();
    await waitForCount(0);
  });

  it('cleans up repeated connections and refreshes after a subscribe race', async () => {
    const f = await fixture();
    for (let i = 0; i < 5; i++) {
      const client = await open(f.order.id, f.customer.token);
      await client.next('order.snapshot');
      client.close();
      await waitForCount(0);
    }
    const client = await open(f.order.id, f.customer.token);
    await prisma.order.update({ where: { id: f.order.id }, data: { status: 'CANCELLED' } });
    await client.next('order.snapshot');
    await client.next('order.cancelled', 3500);
    await waitForCount(0);
  });
});
