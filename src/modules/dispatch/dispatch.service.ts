import type { PrismaClient } from '@prisma/client';
import type { Queue } from 'bullmq';
import { DispatchRepository } from './dispatch.repository';
import { OfferService } from './offer.service';
import { assertAvailableCapacity } from './capacity.service';
import { enqueueDispatch, enqueueExpiration } from './dispatch.queue';
import type { DispatchConfig } from './dispatch.types';
import type { RiderLocationService } from '../riders/rider.location.service';
import { GEO_LATITUDE_LIMIT } from '../riders/rider.schema';

export class DispatchService {
  private readonly repository: DispatchRepository;
  private readonly offers: OfferService;
  constructor(
    private readonly prisma: PrismaClient,
    private readonly locations: RiderLocationService,
    private readonly queue: Queue,
    private readonly config: DispatchConfig,
  ) {
    this.repository = new DispatchRepository(prisma);
    this.offers = new OfferService(prisma);
  }

  private async reserve(orderId: string, riderId: string) {
    return this.repository.transaction(async (tx) => {
      if (!(await this.repository.lockOrder(tx, orderId))) return null;
      await this.repository.lockRider(tx, riderId);
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          assignment: true,
          offers: { where: { status: 'PENDING' }, take: 1 },
        },
      });
      if (!order || order.status !== 'READY' || order.assignment) return null;
      if (order.offers[0]) return order.offers[0];
      const now = await this.repository.dbNow(tx);
      if (order.dispatchNextAttemptAt && order.dispatchNextAttemptAt > now) return null;
      if (await tx.dispatchOffer.count({ where: { orderId, round: order.dispatchRound, riderId } }))
        return null;
      const rider = await tx.rider.findUnique({ where: { id: riderId } });
      if (!rider) return null;
      try {
        assertAvailableCapacity(rider);
      } catch {
        return null;
      }
      const last = await tx.dispatchOffer.findFirst({
        where: { orderId },
        orderBy: { attempt: 'desc' },
        select: { attempt: true },
      });
      const offer = await tx.dispatchOffer.create({
        data: {
          orderId,
          riderId,
          round: order.dispatchRound,
          attempt: (last?.attempt ?? 0) + 1,
          expiresAt: new Date(now.getTime() + this.config.offerTimeoutSeconds * 1000),
        },
      });
      await tx.order.update({ where: { id: orderId }, data: { dispatchNextAttemptAt: null } });
      return offer;
    });
  }

  private async defer(orderId: string): Promise<number | null> {
    return this.repository.transaction(async (tx) => {
      if (!(await this.repository.lockOrder(tx, orderId))) return null;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          assignment: true,
          offers: { where: { status: 'PENDING' }, take: 1 },
        },
      });
      if (!order || order.status !== 'READY' || order.assignment || order.offers.length)
        return null;
      const now = await this.repository.dbNow(tx);
      if (order.dispatchNextAttemptAt && order.dispatchNextAttemptAt > now) return null;
      const delay = Math.min(
        30000,
        this.config.retryDelayMs * Math.pow(2, Math.min(order.dispatchRound - 1, 4)),
      );
      await tx.order.update({
        where: { id: orderId },
        data: {
          dispatchRound: { increment: 1 },
          dispatchNextAttemptAt: new Date(now.getTime() + delay),
        },
      });
      return delay;
    });
  }

  async dispatchOrder(orderId: string): Promise<void> {
    const pending = await this.repository.pending(orderId);
    if (pending) {
      const result = await this.offers.expire(pending.id);
      if (!result.expired) {
        if (result.expiresAt) await enqueueExpiration(this.queue, pending.id, result.expiresAt);
        return;
      }
    }
    const order = await this.repository.order(orderId);
    if (!order || order.status !== 'READY' || order.assignment) return;
    if (order.offers[0]) {
      await enqueueExpiration(this.queue, order.offers[0].id, order.offers[0].expiresAt);
      return;
    }
    const candidates = await this.locations.findNearbyRiders(
      Math.max(
        -GEO_LATITUDE_LIMIT,
        Math.min(GEO_LATITUDE_LIMIT, Number(order.restaurant.latitude)),
      ),
      Number(order.restaurant.longitude),
      this.config.radiusKm,
      Number.MAX_SAFE_INTEGER,
    );
    const attempted = new Set(
      (await this.repository.attempted(orderId, order.dispatchRound)).map((offer) => offer.riderId),
    );
    for (const candidate of candidates) {
      if (attempted.has(candidate.riderId)) continue;
      if (!(await this.locations.isRiderOnline(candidate.riderId))) continue;
      const offer = await this.reserve(orderId, candidate.riderId);
      if (offer) {
        await enqueueExpiration(this.queue, offer.id, offer.expiresAt);
        return;
      }
    }
    const delay = await this.defer(orderId);
    if (delay !== null) await enqueueDispatch(this.queue, orderId, delay);
  }

  async expireOffer(offerId: string): Promise<void> {
    const result = await this.offers.expire(offerId);
    if (result.expiresAt) await enqueueExpiration(this.queue, offerId, result.expiresAt);
    if (result.expired && result.orderId) await enqueueDispatch(this.queue, result.orderId);
  }
}
