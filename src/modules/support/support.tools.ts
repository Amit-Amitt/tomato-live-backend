import type { PrismaClient } from '@prisma/client';
import type { Principal } from '../auth/auth.service';
import { AppError } from '../../shared/errors';
import { OrderService } from '../orders/order.service';
import type { TrackingService } from '../tracking/tracking.service';
import type { DelayClassifierService } from './delay-classifier.service';
import type { ToolDefinition, ToolName } from './support.types';

const parameters = {
  type: 'object' as const,
  properties: { order_id: { type: 'string' as const, format: 'uuid' as const } },
  required: ['order_id'] as ['order_id'],
  additionalProperties: false as const,
};
export const supportToolDefinitions: ToolDefinition[] = [
  {
    name: 'get_order_status',
    description:
      'Get authoritative order, payment, restaurant acceptance, assignment, and status history.',
    parameters,
  },
  {
    name: 'get_rider_location',
    description: 'Get assigned rider presence and latest fresh coordinates, if available.',
    parameters,
  },
  {
    name: 'get_order_eta',
    description: 'Get the existing tracking ETA estimate and its availability.',
    parameters,
  },
  {
    name: 'classify_delay_reason',
    description: 'Get deterministic operational delay classification and evidence.',
    parameters,
  },
];

export class SupportTools {
  private readonly orders: OrderService;
  constructor(
    private readonly prisma: PrismaClient,
    private readonly tracking: TrackingService,
    private readonly classifier: DelayClassifierService,
  ) {
    this.orders = new OrderService(prisma);
  }

  async execute(name: ToolName, orderId: string, actor: Principal): Promise<unknown> {
    if (!supportToolDefinitions.some((tool) => tool.name === name))
      throw new AppError(400, 'UNKNOWN_SUPPORT_TOOL', 'Unknown support tool');
    // Every invocation rechecks current ownership. The LLM cannot provide a query or actor.
    const order = await this.orders.get(orderId, actor);
    if (name === 'get_order_status') {
      const history = await this.prisma.orderStatusHistory.findMany({
        where: { orderId },
        orderBy: { sequence: 'asc' },
        select: { toStatus: true, occurredAt: true },
      });
      return {
        order_id: order.id,
        status: order.status,
        payment_status: order.payment_status,
        restaurant_accepted:
          history.some((entry) => entry.toStatus === 'ACCEPTED') ||
          ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'].includes(order.status),
        rider_assigned: order.assignment !== null && order.assignment.released_at === null,
        rider_assignment_status: !order.assignment
          ? 'UNASSIGNED'
          : order.assignment.released_at
            ? 'RELEASED'
            : 'ACTIVE',
        rider_id: order.assignment?.rider_id ?? null,
        created_at: order.created_at,
        updated_at: order.updated_at,
        assigned_at: order.assignment?.assigned_at ?? null,
        history: history.map((entry) => ({
          status: entry.toStatus,
          at: entry.occurredAt.toISOString(),
        })),
      };
    }
    if (name === 'classify_delay_reason') return this.classifier.classify(orderId, actor);
    const snapshot = await this.tracking.snapshot(orderId, actor);
    if (name === 'get_rider_location')
      return {
        order_id: orderId,
        rider_id: snapshot.rider_id,
        availability: !snapshot.rider_id
          ? 'UNASSIGNED'
          : snapshot.rider_location
            ? 'FRESH'
            : snapshot.rider_online === false
              ? 'STALE'
              : 'UNAVAILABLE',
        online: snapshot.rider_online,
        location: snapshot.rider_location,
        last_seen: snapshot.rider_last_seen,
        location_fresh: snapshot.rider_location !== null,
      };
    return {
      order_id: orderId,
      available: snapshot.eta_seconds !== null,
      eta_seconds: snapshot.eta_seconds,
      estimated_arrival_at: snapshot.estimated_arrival_at,
      stage: snapshot.status,
      calculated_at: snapshot.eta_calculated_at,
      location_fresh: snapshot.rider_location !== null,
      assumptions:
        'Approximate distance with configured average rider speed, road multiplier, and pickup buffer; no live traffic or road routing.',
    };
  }
}
