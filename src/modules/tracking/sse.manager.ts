import type { Response } from 'express';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { riderLocationChannel } from '../riders/rider.location.service';
import { changedEvents, formatSse, type TrackingEvent } from './tracking.events';
import type { SseConfig, TrackingSnapshot } from './tracking.types';
import { TrackingService } from './tracking.service';

export const orderEventChannel = (id: string) => `tomato:order:${id}:events`;
const MAX_BUFFER_BYTES = 64 * 1024;
const MAX_BLOCKED_MS = 30000;

type Client = {
  res: Response;
  orderId: string;
  last: TrackingSnapshot;
  blocked: boolean;
  blockedAt: number;
  needsSnapshot: boolean;
  closed: boolean;
  expiresAt?: number;
  expiryTimer?: NodeJS.Timeout;
  drainListener?: () => void;
};

export class SseManager {
  private subscriber?: Redis;
  private clients = new Map<string, Set<Client>>();
  private riderOrders = new Map<string, Set<string>>();
  private orderRiders = new Map<string, string>();
  private refreshing = new Map<string, { dirty: boolean; force: boolean }>();
  private heartbeatTimer?: NodeJS.Timeout;
  private refreshTimer?: NodeJS.Timeout;
  private closing = false;
  private subscriptionTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly redis: Redis,
    private readonly service: TrackingService,
    private readonly config: SseConfig,
    private readonly logger: Logger,
  ) {}

  get clientCount(): number {
    return [...this.clients.values()].reduce((sum, set) => sum + set.size, 0);
  }

  get orderCount(): number {
    return this.clients.size;
  }

  private async ensureSubscriber(): Promise<Redis> {
    if (!this.subscriber) {
      const subscriber = this.redis.duplicate({
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });
      this.subscriber = subscriber;
      subscriber.on('message', (channel) => {
        if (channel.startsWith('tomato:order:') && channel.endsWith(':events')) {
          const id = channel.slice('tomato:order:'.length, -':events'.length);
          if (this.clients.has(id)) void this.refreshOrder(id);
        } else if (channel.startsWith('tomato:rider:') && channel.endsWith(':location')) {
          const id = channel.slice('tomato:rider:'.length, -':location'.length);
          for (const orderId of this.riderOrders.get(id) ?? []) void this.refreshOrder(orderId);
        }
      });
      subscriber.on('ready', () => {
        // ioredis auto-resubscribes, and this also repairs any initial subscribe failure.
        void this.restoreSubscriptions().catch((error: unknown) =>
          this.logger.warn({ err: error }, 'Tracking subscription recovery failed'),
        );
      });
      subscriber.on('error', (error) =>
        this.logger.warn({ err: error }, 'Tracking subscriber error'),
      );
    }
    const subscriber = this.subscriber;
    if (subscriber.status === 'wait') await subscriber.connect();
    else if (subscriber.status === 'connecting' || subscriber.status === 'reconnecting')
      await new Promise<void>((resolve, reject) => {
        subscriber.once('ready', resolve);
        subscriber.once('end', () => reject(new Error('Tracking subscriber disconnected')));
      });
    return subscriber;
  }

  private async restoreSubscriptions(): Promise<void> {
    const subscriber = this.subscriber;
    if (!subscriber || this.closing || subscriber.status !== 'ready') return;
    for (const orderId of this.clients.keys())
      await this.updateSubscription(orderEventChannel(orderId), () => this.clients.has(orderId));
    for (const riderId of this.riderOrders.keys())
      await this.updateSubscription(riderLocationChannel(riderId), () =>
        this.riderOrders.has(riderId),
      );
    for (const orderId of this.clients.keys()) void this.refreshOrder(orderId, true);
  }

  private updateSubscription(channel: string, needed: () => boolean): Promise<void> {
    const task = this.subscriptionTail.then(async () => {
      if (this.closing) return;
      if (needed()) await (await this.ensureSubscriber()).subscribe(channel);
      else if (this.subscriber?.status === 'ready') await this.subscriber.unsubscribe(channel);
    });
    this.subscriptionTail = task.catch((error: unknown) =>
      this.logger.warn({ err: error, channel }, 'Tracking subscription update failed'),
    );
    return task;
  }

  private startTimers(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const set of this.clients.values())
        for (const client of set) {
          if (client.blocked && Date.now() - client.blockedAt > MAX_BLOCKED_MS) this.detach(client);
          else this.write(client, ': heartbeat\n\n');
        }
    }, this.config.heartbeatIntervalMs);
    this.refreshTimer = setInterval(() => {
      for (const orderId of this.clients.keys()) void this.refreshOrder(orderId);
    }, this.config.snapshotRefreshIntervalMs);
  }

  private stopTimers(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.heartbeatTimer = undefined;
    this.refreshTimer = undefined;
  }

  private write(client: Client, chunk: string): boolean {
    if (client.closed) return false;
    if (client.blocked) {
      client.needsSnapshot = true;
      return false;
    }
    if (client.res.writableLength + Buffer.byteLength(chunk) > MAX_BUFFER_BYTES) {
      this.detach(client);
      return false;
    }
    try {
      if (!client.res.write(chunk)) {
        client.blocked = true;
        client.blockedAt = Date.now();
        client.needsSnapshot = true;
        client.drainListener = () => {
          client.drainListener = undefined;
          if (client.closed) return;
          client.blocked = false;
          if (client.needsSnapshot) {
            client.needsSnapshot = false;
            void this.refreshOrder(client.orderId, true);
          }
        };
        client.res.once('drain', client.drainListener);
      }
      return true;
    } catch {
      this.detach(client);
      return false;
    }
  }

  private event(client: Client, event: TrackingEvent): void {
    this.write(client, formatSse(event));
  }

  async attach(res: Response, initial: TrackingSnapshot, expiresAt?: number): Promise<void> {
    if (this.closing) {
      res.end();
      return;
    }
    const client: Client = {
      res,
      orderId: initial.order_id,
      last: initial,
      blocked: false,
      blockedAt: 0,
      needsSnapshot: false,
      closed: false,
      expiresAt,
    };
    res.once('close', () => this.detach(client));
    this.event(client, { event: 'order.snapshot', data: initial });
    if (['DELIVERED', 'CANCELLED'].includes(initial.status)) {
      res.end();
      return;
    }
    if (client.closed || res.destroyed) return;
    let set = this.clients.get(initial.order_id);
    const first = !set;
    if (!set) {
      set = new Set();
      this.clients.set(initial.order_id, set);
    }
    set.add(client);
    if (expiresAt) {
      client.expiryTimer = setTimeout(
        () => this.detach(client),
        Math.max(0, expiresAt - Date.now()),
      );
      client.expiryTimer.unref();
    }
    this.startTimers();
    try {
      if (first)
        await this.updateSubscription(orderEventChannel(initial.order_id), () =>
          this.clients.has(initial.order_id),
        );
      if (client.closed) return;
      await this.syncRider(initial.order_id, initial.rider_id);
    } catch (error) {
      this.logger.warn(
        { err: error, orderId: initial.order_id },
        'Tracking subscription unavailable',
      );
    }
    // This second read closes the gap between authorization/snapshot and subscriptions.
    if (!client.closed) await this.refreshOrder(initial.order_id);
  }

  private async syncRider(orderId: string, riderId: string | null): Promise<void> {
    const before = this.orderRiders.get(orderId);
    if (before === riderId) return;
    if (before) {
      const orders = this.riderOrders.get(before);
      orders?.delete(orderId);
      if (orders?.size === 0) {
        this.riderOrders.delete(before);
        void this.updateSubscription(riderLocationChannel(before), () =>
          this.riderOrders.has(before),
        ).catch(() => undefined);
      }
      this.orderRiders.delete(orderId);
    }
    if (!riderId) return;
    let orders = this.riderOrders.get(riderId);
    const first = !orders;
    if (!orders) {
      orders = new Set();
      this.riderOrders.set(riderId, orders);
    }
    orders.add(orderId);
    this.orderRiders.set(orderId, riderId);
    if (first)
      await this.updateSubscription(riderLocationChannel(riderId), () =>
        this.riderOrders.has(riderId),
      );
  }

  private async refreshOrder(orderId: string, force = false): Promise<void> {
    if (!this.clients.has(orderId)) return;
    const state = this.refreshing.get(orderId);
    if (state) {
      state.dirty = true;
      state.force ||= force;
      return;
    }
    const own = { dirty: true, force };
    this.refreshing.set(orderId, own);
    try {
      while (own.dirty && this.clients.has(orderId)) {
        own.dirty = false;
        const forceThis = own.force;
        own.force = false;
        const next = await this.service.snapshot(orderId);
        await this.syncRider(orderId, next.rider_id);
        for (const client of this.clients.get(orderId) ?? []) {
          if (client.closed) continue;
          if (client.expiresAt && Date.now() >= client.expiresAt) {
            this.detach(client);
            continue;
          }
          if (forceThis) this.event(client, { event: 'order.snapshot', data: next });
          else for (const event of changedEvents(client.last, next)) this.event(client, event);
          if (client.blocked) client.needsSnapshot = true;
          else client.last = next;
          if (['DELIVERED', 'CANCELLED'].includes(next.status)) {
            this.event(client, { event: 'order.snapshot', data: next });
            client.res.end();
            this.detach(client);
          }
        }
      }
    } catch (error) {
      this.logger.warn({ err: error, orderId }, 'Tracking snapshot refresh failed');
    } finally {
      this.refreshing.delete(orderId);
      if (own.dirty && this.clients.has(orderId)) void this.refreshOrder(orderId, own.force);
    }
  }

  private detach(client: Client): void {
    if (client.closed) return;
    client.closed = true;
    if (client.expiryTimer) clearTimeout(client.expiryTimer);
    if (client.drainListener) client.res.removeListener('drain', client.drainListener);
    client.res.end();
    const set = this.clients.get(client.orderId);
    set?.delete(client);
    if (set?.size === 0) {
      this.clients.delete(client.orderId);
      void this.updateSubscription(orderEventChannel(client.orderId), () =>
        this.clients.has(client.orderId),
      ).catch(() => undefined);
      void this.syncRider(client.orderId, null).catch(() => undefined);
    }
    if (this.clientCount === 0) this.stopTimers();
  }

  async closeAll(): Promise<void> {
    this.closing = true;
    for (const client of [...this.clients.values()].flatMap((set) => [...set])) this.detach(client);
    this.stopTimers();
    this.subscriber?.disconnect();
    this.subscriber = undefined;
  }
}
