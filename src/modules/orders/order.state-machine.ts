import type { OrderStatus } from '@prisma/client';
import type { Principal } from '../auth/auth.service';
import { AppError } from '../../shared/errors';
import type { OrderRecord } from './order.types';

export function assertCanRead(order: OrderRecord, actor: Principal): void {
  if (
    actor.role === 'ADMIN' ||
    (actor.role === 'CUSTOMER' && order.customerId === actor.userId) ||
    (actor.role === 'RESTAURANT' && order.restaurant.userId === actor.userId) ||
    (actor.role === 'RIDER' && order.assignment?.riderId === actor.actorId)
  )
    return;
  throw new AppError(403, 'FORBIDDEN', 'Resource access denied');
}

export function assertTransition(
  order: OrderRecord,
  next: OrderStatus,
  actor: Principal,
): 'CHANGE' | 'REPLAY' {
  const restaurantOwns = actor.role === 'RESTAURANT' && order.restaurant.userId === actor.userId;
  const customerOwns = actor.role === 'CUSTOMER' && order.customerId === actor.userId;
  const riderAssigned =
    actor.role === 'RIDER' &&
    order.assignment?.riderId === actor.actorId &&
    order.assignment.releasedAt === null;
  const allowedActor =
    next === 'ACCEPTED' || next === 'READY'
      ? restaurantOwns
      : next === 'PICKED_UP' || next === 'DELIVERED'
        ? riderAssigned
        : next === 'CANCELLED'
          ? (customerOwns && ['PLACED', 'ACCEPTED'].includes(order.status)) ||
            ((restaurantOwns || actor.role === 'ADMIN') &&
              ['PLACED', 'ACCEPTED', 'READY'].includes(order.status))
          : false;
  if (next === order.status) {
    if (next === 'CANCELLED' && (customerOwns || restaurantOwns || actor.role === 'ADMIN'))
      return 'REPLAY';
    if (
      next === 'DELIVERED' &&
      actor.role === 'RIDER' &&
      order.assignment?.riderId === actor.actorId
    )
      return 'REPLAY';
    if (allowedActor) return 'REPLAY';
  }
  if (!allowedActor) throw new AppError(403, 'FORBIDDEN', 'Status change not permitted');
  const transitions: Partial<Record<OrderStatus, OrderStatus>> = {
    PLACED: 'ACCEPTED',
    ACCEPTED: 'READY',
    READY: 'PICKED_UP',
    PICKED_UP: 'DELIVERED',
  };
  if (next !== 'CANCELLED' && transitions[order.status] !== next)
    throw new AppError(409, 'INVALID_TRANSITION', 'Invalid order status transition');
  if (next === 'CANCELLED' && !['PLACED', 'ACCEPTED', 'READY'].includes(order.status))
    throw new AppError(409, 'INVALID_TRANSITION', 'Invalid order status transition');
  return 'CHANGE';
}
