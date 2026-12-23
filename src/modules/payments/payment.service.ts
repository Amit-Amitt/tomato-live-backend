import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { AppError } from '../../shared/errors';
import { PaymentRepository } from './payment.repository';
import type { PaymentEvent, WebhookAcknowledgement } from './payment.types';

function fingerprint(event: PaymentEvent): string {
  return createHash('sha256').update(JSON.stringify(event)).digest('hex');
}

export class PaymentService {
  private readonly repository: PaymentRepository;
  constructor(prisma: PrismaClient) {
    this.repository = new PaymentRepository(prisma);
  }

  async process(event: PaymentEvent): Promise<WebhookAcknowledgement> {
    const hash = fingerprint(event);
    const existing = await this.repository.findEvent(event.id);
    if (existing) return this.replay(existing.fingerprint, hash);
    try {
      return await this.repository.transaction(async (tx) => {
        if (!(await this.repository.lockOrder(tx, event.data.order_id)))
          throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
        const prior = await this.repository.findEventInTransaction(tx, event.id);
        if (prior) return this.replay(prior.fingerprint, hash);
        await this.repository.lockPayments(tx, event.data.order_id);
        const order = await this.repository.getOrder(tx, event.data.order_id);
        if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
        const amountMinor = BigInt(event.data.amount);
        if (amountMinor !== order.totalMinor)
          throw new AppError(409, 'AMOUNT_MISMATCH', 'Payment amount does not match order total');
        const now = new Date();
        const paid = order.payments.find((payment) => payment.status === 'SUCCEEDED');
        if (paid) {
          await this.repository.createEvent(tx, {
            eventId: event.id,
            fingerprint: hash,
            orderId: order.id,
            amountMinor,
            paymentId: paid.id,
            processedAt: now,
          });
          return { received: true };
        }
        if (order.status !== 'PLACED') {
          await this.repository.createEvent(tx, {
            eventId: event.id,
            fingerprint: hash,
            orderId: order.id,
            amountMinor,
          });
          return { received: true };
        }
        const pending = order.payments.find(
          (payment) => payment.status === 'PENDING' && payment.amountMinor === amountMinor,
        );
        if (!pending) throw new AppError(409, 'PAYMENT_NOT_PENDING', 'No matching pending payment');
        await this.repository.succeedPayment(tx, pending.id, event.id, now);
        await this.repository.createEvent(tx, {
          eventId: event.id,
          fingerprint: hash,
          orderId: order.id,
          amountMinor,
          paymentId: pending.id,
          processedAt: now,
        });
        return { received: true };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const duplicate = await this.repository.findEvent(event.id);
        if (duplicate) return this.replay(duplicate.fingerprint, hash);
      }
      throw error;
    }
  }

  private replay(existingHash: string, incomingHash: string): WebhookAcknowledgement {
    if (existingHash !== incomingHash)
      throw new AppError(
        409,
        'WEBHOOK_EVENT_CONFLICT',
        'Webhook event ID reused with different data',
      );
    return { received: true };
  }
}
