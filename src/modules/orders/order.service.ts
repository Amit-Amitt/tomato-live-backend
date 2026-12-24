import { createHash } from 'node:crypto';
import { Prisma, type OrderStatus, type PrismaClient } from '@prisma/client';
import { AppError } from '../../shared/errors';
import type { Principal } from '../auth/auth.service';
import { assertCanRead, assertTransition } from './order.state-machine';
import { OrderRepository } from './order.repository';
import type { CreateOrderInput, OrderRecord } from './order.types';

export function serializeOrder(order: OrderRecord) {
  return {
    id: order.id,
    status: order.status,
    total: Number(order.totalMinor),
    payment_status: order.payments.find((payment) => payment.status === 'SUCCEEDED')
      ? 'SUCCEEDED'
      : (order.payments[0]?.status ?? 'PENDING'),
    items: order.items.map((item) => ({
      id: item.id,
      name: item.name,
      quantity: item.quantity,
      unit_price: Number(item.unitPriceMinor),
      line_total: Number(item.lineTotalMinor),
    })),
    restaurant: {
      id: order.restaurant.id,
      name: order.restaurant.name,
      lat: Number(order.restaurant.latitude),
      lng: Number(order.restaurant.longitude),
    },
    assignment: order.assignment
      ? {
          id: order.assignment.id,
          rider_id: order.assignment.riderId,
          assigned_at: order.assignment.assignedAt.toISOString(),
          released_at: order.assignment.releasedAt?.toISOString() ?? null,
        }
      : null,
    delivery_lat: Number(order.deliveryLatitude),
    delivery_lng: Number(order.deliveryLongitude),
    created_at: order.createdAt.toISOString(),
    updated_at: order.updatedAt.toISOString(),
  };
}

function fingerprint(input: CreateOrderInput): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export class OrderService {
  private readonly repository: OrderRepository;
  constructor(private readonly prisma: PrismaClient) {
    this.repository = new OrderRepository(prisma);
  }

  async create(input: CreateOrderInput, key: string, actor: Principal) {
    const hash = fingerprint(input);
    try {
      return await this.repository.transaction(async (tx) => {
        await this.repository.lockIdempotency(tx, actor.userId, key);
        const prior = await this.repository.findIdempotency(tx, actor.userId, key);
        if (prior) {
          if (prior.fingerprint !== hash)
            throw new AppError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Idempotency key reused with a different request',
            );
          if (!prior.response)
            throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Incomplete idempotency record');
          return prior.response;
        }
        if (!(await this.repository.findRestaurant(tx, input.restaurant_id)))
          throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
        const items = input.items.map((item) => ({
          name: item.name,
          quantity: item.quantity,
          unitPriceMinor: BigInt(item.unit_price),
          lineTotalMinor: BigInt(item.unit_price) * BigInt(item.quantity),
        }));
        const totalMinor = items.reduce((sum, item) => sum + item.lineTotalMinor, 0n);
        if (totalMinor > BigInt(Number.MAX_SAFE_INTEGER))
          throw new AppError(400, 'VALIDATION_ERROR', 'Order total exceeds supported API range');
        const order = await this.repository.createOrder(tx, {
          customerId: actor.userId,
          restaurantId: input.restaurant_id,
          totalMinor,
          deliveryLatitude: input.delivery_lat,
          deliveryLongitude: input.delivery_lng,
          items,
        });
        const response = serializeOrder(order);
        await this.repository.recordCreation(tx, actor.userId, key, hash, order.id, response);
        return response;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const prior = await this.prisma.idempotencyKey.findUnique({
          where: { customerId_key: { customerId: actor.userId, key } },
        });
        if (prior) {
          if (prior.fingerprint !== hash)
            throw new AppError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Idempotency key reused with a different request',
            );
          if (prior.response) return prior.response;
        }
      }
      throw error;
    }
  }

  async get(id: string, actor: Principal) {
    const order = await this.repository.findOrder(id);
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    assertCanRead(order, actor);
    return serializeOrder(order);
  }

  async changeStatus(id: string, next: OrderStatus, actor: Principal) {
    return this.repository.transaction(async (tx) => {
      if (!(await this.repository.lockOrder(tx, id)))
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      const order = await this.repository.findOrderInTransaction(tx, id);
      if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      const action = assertTransition(order, next, actor);
      if (action === 'REPLAY') return serializeOrder(order);
      if (
        next === 'ACCEPTED' &&
        !order.payments.some(
          (payment) => payment.status === 'SUCCEEDED' && payment.amountMinor === order.totalMinor,
        )
      )
        throw new AppError(409, 'PAYMENT_REQUIRED', 'Successful payment required');
      if (next === 'PICKED_UP' && !order.assignment)
        throw new AppError(409, 'INVALID_TRANSITION', 'Rider assignment required');
      if (next === 'CANCELLED' || next === 'DELIVERED') {
        await this.repository.lockRidersAndChildren(tx, order);
        await this.repository.closeCapacity(tx, order, new Date());
      }
      await tx.order.update({ where: { id }, data: { status: next, version: { increment: 1 } } });
      await tx.orderStatusHistory.create({
        data: { orderId: id, actorId: actor.userId, fromStatus: order.status, toStatus: next },
      });
      await tx.outboxEvent.create({
        data: {
          aggregateType: 'order',
          aggregateId: id,
          eventType: 'order_status_changed',
          payload: { orderId: id, fromStatus: order.status, status: next },
        },
      });
      if (next === 'READY')
        await tx.outboxEvent.create({
          data: {
            aggregateType: 'order',
            aggregateId: id,
            eventType: 'dispatch_requested',
            payload: { orderId: id, status: 'READY', version: order.version + 1 },
          },
        });
      const updated = await this.repository.findOrderInTransaction(tx, id);
      if (!updated) throw new AppError(500, 'INTERNAL_ERROR', 'Order update failed');
      return serializeOrder(updated);
    });
  }
}
