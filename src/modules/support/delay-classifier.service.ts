import type { PrismaClient } from '@prisma/client';
import type { Principal } from '../auth/auth.service';
import { AppError } from '../../shared/errors';
import { OrderService } from '../orders/order.service';
import type { RiderLocationService } from '../riders/rider.location.service';
import type { DelayReason, DelayResult, DelayThresholds } from './support.types';

export const defaultDelayThresholds: DelayThresholds = {
  paymentSeconds: 600,
  acceptanceSeconds: 600,
  preparationSeconds: 1800,
  assignmentSeconds: 180,
  pickupSeconds: 600,
  deliverySeconds: 1800,
};

export class DelayClassifierService {
  private readonly orders: OrderService;
  constructor(
    private readonly prisma: PrismaClient,
    private readonly locations: RiderLocationService,
    private readonly thresholds: DelayThresholds = defaultDelayThresholds,
  ) {
    this.orders = new OrderService(prisma);
  }

  async classify(orderId: string, actor: Principal, now = new Date()): Promise<DelayResult> {
    await this.orders.get(orderId, actor);
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        payments: { select: { status: true, succeededAt: true } },
        statusHistory: { orderBy: { sequence: 'desc' }, take: 1 },
        assignment: { select: { riderId: true, assignedAt: true, releasedAt: true } },
        offers: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: { status: true, expiresAt: true, createdAt: true },
        },
      },
    });
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    const stageAt = order.statusHistory[0]?.occurredAt ?? order.createdAt;
    let elapsed = Math.max(0, Math.floor((now.getTime() - stageAt.getTime()) / 1000));
    let reason: DelayReason = 'UNKNOWN';
    let threshold: number | null = null;
    let inferred = false;
    const evidence = [`status=${order.status}`, `stage_since=${stageAt.toISOString()}`];
    if (
      order.status !== 'PLACED' &&
      !['DELIVERED', 'CANCELLED'].includes(order.status) &&
      !order.statusHistory.length
    ) {
      return {
        order_id: orderId,
        reason_code: 'UNKNOWN',
        evidence: ['status_transition_timestamp=unavailable'],
        elapsed_seconds: 0,
        threshold_seconds: null,
        inferred: false,
        classified_at: now.toISOString(),
      };
    }
    const set = (code: DelayReason, seconds: number, inference = false) => {
      threshold = seconds;
      reason = elapsed >= seconds ? code : 'NO_DELAY';
      inferred = inference && reason !== 'NO_DELAY';
    };
    if (order.status === 'DELIVERED') reason = 'NO_DELAY';
    else if (order.status === 'CANCELLED') evidence.push('cancelled_order');
    else if (order.status === 'PLACED') {
      if (!order.payments.length)
        return {
          order_id: orderId,
          reason_code: 'UNKNOWN',
          evidence: ['payment_record=unavailable'],
          elapsed_seconds: elapsed,
          threshold_seconds: null,
          inferred: false,
          classified_at: now.toISOString(),
        };
      const paid = order.payments.some((payment) => payment.status === 'SUCCEEDED');
      evidence.push(`payment=${paid ? 'SUCCEEDED' : 'PENDING'}`);
      if (paid) set('RESTAURANT_ACCEPTANCE_DELAY', this.thresholds.acceptanceSeconds);
      else set('PAYMENT_PENDING', this.thresholds.paymentSeconds);
    } else if (order.status === 'ACCEPTED') {
      set('RESTAURANT_PREPARATION_DELAY', this.thresholds.preparationSeconds);
      if (elapsed >= this.thresholds.preparationSeconds) inferred = true;
    } else if (order.status === 'READY') {
      if (order.assignment && !order.assignment.releasedAt) {
        evidence.push(`assigned_at=${order.assignment.assignedAt.toISOString()}`);
        const assignedElapsed = Math.max(
          0,
          Math.floor((now.getTime() - order.assignment.assignedAt.getTime()) / 1000),
        );
        elapsed = assignedElapsed;
        threshold = this.thresholds.pickupSeconds;
        if (assignedElapsed >= threshold) {
          try {
            const presence = await this.locations.getRiderPresence(order.assignment.riderId);
            evidence.push(
              `rider_online=${presence.online}`,
              `rider_last_seen=${presence.lastSeen ?? 'unknown'}`,
            );
            reason = presence.online ? 'PICKUP_DELAY' : 'RIDER_OFFLINE';
            inferred = presence.online;
          } catch {
            evidence.push('rider_presence=unavailable');
          }
        } else reason = 'NO_DELAY';
      } else {
        const pending = order.offers.some(
          (offer) => offer.status === 'PENDING' && offer.expiresAt > now,
        );
        const expired = order.offers.filter((offer) => offer.status === 'EXPIRED').length;
        evidence.push(`pending_offer=${pending}`, `expired_offers=${expired}`);
        set(
          expired > 0 && !pending ? 'NO_AVAILABLE_RIDER' : 'RIDER_ASSIGNMENT_DELAY',
          this.thresholds.assignmentSeconds,
          true,
        );
      }
    } else if (order.status === 'PICKED_UP') {
      set('DELIVERY_DELAY', this.thresholds.deliverySeconds, true);
    }
    return {
      order_id: orderId,
      reason_code: reason,
      evidence,
      elapsed_seconds: elapsed,
      threshold_seconds: threshold,
      inferred,
      classified_at: now.toISOString(),
    };
  }
}
