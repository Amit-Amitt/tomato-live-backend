import type { PrismaClient } from '@prisma/client';
import type { Principal } from '../auth/auth.service';
import { AppError } from '../../shared/errors';
import { assertCanRead } from '../orders/order.state-machine';
import { orderInclude } from '../orders/order.types';
import type { RiderLocationService } from '../riders/rider.location.service';
import { EtaService } from './eta.service';
import type { TrackingSnapshot } from './tracking.types';

export class TrackingService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly locations: RiderLocationService,
    private readonly eta: EtaService,
  ) {}

  async snapshot(orderId: string, actor?: Principal): Promise<TrackingSnapshot> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        ...orderInclude,
        statusHistory: { orderBy: { sequence: 'desc' }, take: 1 },
      },
    });
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    if (actor) assertCanRead(order, actor);
    let location: Awaited<ReturnType<RiderLocationService['getRiderLocation']>> = null;
    let online: boolean | null = order.assignment ? false : null;
    let lastSeen: string | null = null;
    if (order.assignment && !['DELIVERED', 'CANCELLED'].includes(order.status)) {
      try {
        const presence = await this.locations.getRiderPresence(order.assignment.riderId);
        location = presence.location;
        online = presence.online;
        lastSeen = presence.lastSeen;
      } catch {
        online = null;
      }
    }
    const now = new Date();
    const restaurant = {
      lat: Number(order.restaurant.latitude),
      lng: Number(order.restaurant.longitude),
    };
    const delivery = { lat: Number(order.deliveryLatitude), lng: Number(order.deliveryLongitude) };
    const eta = this.eta.calculate(order.status, location, restaurant, delivery, now);
    return {
      order_id: order.id,
      status: order.status,
      payment_status:
        order.payments.find((payment) => payment.status === 'SUCCEEDED')?.status ??
        order.payments[0]?.status ??
        'PENDING',
      restaurant,
      delivery,
      rider_id: order.assignment?.riderId ?? null,
      rider_location: location ? { lat: location.lat, lng: location.lng } : null,
      rider_online: online,
      rider_last_seen: lastSeen,
      eta_seconds: eta.etaSeconds,
      estimated_arrival_at: eta.arrivalAt,
      eta_calculated_at: eta.calculatedAt,
      eta_is_estimate: true,
      created_at: order.createdAt.toISOString(),
      updated_at: order.updatedAt.toISOString(),
      status_updated_at: order.statusHistory[0]?.occurredAt.toISOString() ?? null,
      assigned_at: order.assignment?.assignedAt.toISOString() ?? null,
      released_at: order.assignment?.releasedAt?.toISOString() ?? null,
    };
  }
}
