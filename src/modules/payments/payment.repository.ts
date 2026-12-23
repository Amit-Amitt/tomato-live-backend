import type { PrismaClient, Prisma } from '@prisma/client';

type Transaction = Prisma.TransactionClient;

export class PaymentRepository {
  constructor(private readonly prisma: PrismaClient) {}

  transaction<T>(run: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(run, { maxWait: 30000, timeout: 30000 });
  }

  findEvent(eventId: string) {
    return this.prisma.webhookEvent.findUnique({ where: { eventId } });
  }

  findEventInTransaction(tx: Transaction, eventId: string) {
    return tx.webhookEvent.findUnique({ where: { eventId } });
  }

  async lockOrder(tx: Transaction, orderId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
    return rows.length > 0;
  }

  async lockPayments(tx: Transaction, orderId: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "payments" WHERE "orderId" = ${orderId}::uuid ORDER BY "id" FOR UPDATE`;
  }

  getOrder(tx: Transaction, orderId: string) {
    return tx.order.findUnique({
      where: { id: orderId },
      include: { payments: { orderBy: { createdAt: 'asc' } } },
    });
  }

  createEvent(
    tx: Transaction,
    data: {
      eventId: string;
      fingerprint: string;
      orderId: string;
      amountMinor: bigint;
      paymentId?: string;
      processedAt?: Date;
    },
  ) {
    return tx.webhookEvent.create({
      data: {
        eventId: data.eventId,
        eventType: 'payment.succeeded',
        provider: 'mock',
        fingerprint: data.fingerprint,
        orderId: data.orderId,
        amountMinor: data.amountMinor,
        paymentId: data.paymentId,
        processedAt: data.processedAt,
      },
    });
  }

  succeedPayment(tx: Transaction, paymentId: string, eventId: string, now: Date) {
    return tx.payment.update({
      where: { id: paymentId },
      data: { status: 'SUCCEEDED', providerPaymentId: eventId, succeededAt: now },
    });
  }
}
