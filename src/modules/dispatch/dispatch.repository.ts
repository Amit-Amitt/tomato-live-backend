import { Prisma, type PrismaClient } from '@prisma/client';
import type { Transaction } from '../orders/order.types';

export class DispatchRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async transaction<T>(run: (tx: Transaction) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(run, { maxWait: 10000, timeout: 15000 });
      } catch (error) {
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' ||
            (error.code === 'P2010' && ['40P01', '40001'].includes(String(error.meta?.code))));
        if (!retryable || attempt >= 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
      }
    }
  }

  async lockOrder(tx: Transaction, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "orders" WHERE "id" = ${id}::uuid FOR UPDATE`;
    return rows.length > 0;
  }

  async lockRider(tx: Transaction, id: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "riders" WHERE "id" = ${id}::uuid FOR UPDATE`;
  }

  async lockOffer(tx: Transaction, id: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "dispatch_offers" WHERE "id" = ${id}::uuid FOR UPDATE`;
  }

  async dbNow(tx: Transaction): Promise<Date> {
    const rows = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    return rows[0]!.now;
  }

  order(id: string) {
    return this.prisma.order.findUnique({
      where: { id },
      include: {
        restaurant: true,
        assignment: true,
        offers: { where: { status: 'PENDING' }, take: 1 },
      },
    });
  }

  attempted(orderId: string, round: number) {
    return this.prisma.dispatchOffer.findMany({
      where: { orderId, round },
      select: { riderId: true },
    });
  }

  pending(orderId: string) {
    return this.prisma.dispatchOffer.findFirst({ where: { orderId, status: 'PENDING' } });
  }

  async validOffers(riderId: string) {
    return this.prisma.$queryRaw<{ offer_id: string; order_id: string }[]>`
      SELECT o."id" AS offer_id, o."orderId" AS order_id
      FROM "dispatch_offers" o JOIN "orders" ord ON ord."id" = o."orderId"
      WHERE o."riderId" = ${riderId}::uuid AND o."status" = 'PENDING'
        AND o."expiresAt" > clock_timestamp() AND ord."status" = 'READY'
      ORDER BY o."createdAt" ASC`;
  }
}
