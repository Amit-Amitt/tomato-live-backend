import { Prisma, type PrismaClient } from '@prisma/client';
import { orderInclude, type OrderRecord, type Transaction } from './order.types';

export class OrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  transaction<T>(run: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(run, { maxWait: 30000, timeout: 30000 });
  }

  async lockIdempotency(tx: Transaction, customerId: string, key: string): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${customerId + ':' + key}, 0))::text`;
  }

  findIdempotency(tx: Transaction, customerId: string, key: string) {
    return tx.idempotencyKey.findUnique({ where: { customerId_key: { customerId, key } } });
  }

  findRestaurant(tx: Transaction, id: string) {
    return tx.restaurant.findUnique({ where: { id }, select: { id: true } });
  }

  findOrder(id: string): Promise<OrderRecord | null> {
    return this.prisma.order.findUnique({ where: { id }, include: orderInclude });
  }

  findOrderInTransaction(tx: Transaction, id: string): Promise<OrderRecord | null> {
    return tx.order.findUnique({ where: { id }, include: orderInclude });
  }

  async lockOrder(tx: Transaction, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "orders" WHERE "id" = ${id}::uuid FOR UPDATE`;
    return rows.length > 0;
  }

  async lockRidersAndChildren(tx: Transaction, order: OrderRecord): Promise<void> {
    const offers = await tx.dispatchOffer.findMany({
      where: { orderId: order.id, status: 'PENDING' },
      select: { id: true, riderId: true },
    });
    const riderIds = [
      ...new Set([
        ...offers.map((offer) => offer.riderId),
        ...(order.assignment && !order.assignment.releasedAt ? [order.assignment.riderId] : []),
      ]),
    ].sort();
    for (const id of riderIds)
      await tx.$queryRaw`SELECT "id" FROM "riders" WHERE "id" = ${id}::uuid FOR UPDATE`;
    for (const id of offers.map((offer) => offer.id).sort())
      await tx.$queryRaw`SELECT "id" FROM "dispatch_offers" WHERE "id" = ${id}::uuid FOR UPDATE`;
    if (order.assignment && !order.assignment.releasedAt)
      await tx.$queryRaw`SELECT "id" FROM "assignments" WHERE "id" = ${order.assignment.id}::uuid FOR UPDATE`;
  }

  async closeCapacity(tx: Transaction, order: OrderRecord, now: Date): Promise<void> {
    await tx.dispatchOffer.updateMany({
      where: { orderId: order.id, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
    if (order.assignment && !order.assignment.releasedAt)
      await tx.assignment.update({ where: { id: order.assignment.id }, data: { releasedAt: now } });
  }

  async createOrder(
    tx: Transaction,
    data: {
      customerId: string;
      restaurantId: string;
      totalMinor: bigint;
      deliveryLatitude: number;
      deliveryLongitude: number;
      items: { name: string; quantity: number; unitPriceMinor: bigint; lineTotalMinor: bigint }[];
    },
  ): Promise<OrderRecord> {
    return tx.order.create({
      data: {
        customerId: data.customerId,
        restaurantId: data.restaurantId,
        totalMinor: data.totalMinor,
        deliveryLatitude: data.deliveryLatitude,
        deliveryLongitude: data.deliveryLongitude,
        items: { create: data.items },
        payments: { create: { provider: 'mock', status: 'PENDING', amountMinor: data.totalMinor } },
      },
      include: orderInclude,
    });
  }

  async recordCreation(
    tx: Transaction,
    customerId: string,
    key: string,
    fingerprint: string,
    orderId: string,
    response: Prisma.InputJsonValue,
  ): Promise<void> {
    await tx.orderStatusHistory.create({
      data: { orderId, actorId: customerId, fromStatus: null, toStatus: 'PLACED' },
    });
    await tx.idempotencyKey.create({ data: { customerId, key, fingerprint, orderId, response } });
  }
}
