import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { AppError } from '../../shared/errors';
import { DispatchRepository } from './dispatch.repository';
import type { AssignmentResponse } from './dispatch.types';

export class OfferService {
  private readonly repository: DispatchRepository;
  constructor(private readonly prisma: PrismaClient) {
    this.repository = new DispatchRepository(prisma);
  }

  async list(riderId: string) {
    return { offers: await this.repository.validOffers(riderId) };
  }

  async accept(riderId: string, offerId: string): Promise<AssignmentResponse> {
    const reference = await this.prisma.dispatchOffer.findUnique({ where: { id: offerId } });
    if (!reference) throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    if (reference.riderId !== riderId) throw new AppError(403, 'FORBIDDEN', 'Offer access denied');
    try {
      return await this.repository.transaction(async (tx) => {
        await this.repository.lockOrder(tx, reference.orderId);
        await this.repository.lockRider(tx, riderId);
        await this.repository.lockOffer(tx, offerId);
        const offer = await tx.dispatchOffer.findUnique({ where: { id: offerId } });
        if (!offer || offer.riderId !== riderId)
          throw new AppError(403, 'FORBIDDEN', 'Offer access denied');
        const prior = await tx.assignment.findUnique({ where: { orderId: offer.orderId } });
        if (offer.status === 'ACCEPTED' && prior?.offerId === offerId)
          return { assignment_id: prior.id, order_id: prior.orderId, rider_id: prior.riderId };
        if (offer.status !== 'PENDING')
          throw new AppError(409, 'OFFER_CLOSED', 'Offer is no longer pending');
        const now = await this.repository.dbNow(tx);
        if (now >= offer.expiresAt) throw new AppError(409, 'OFFER_EXPIRED', 'Offer has expired');
        const order = await tx.order.findUnique({ where: { id: offer.orderId } });
        if (order?.status !== 'READY' || prior)
          throw new AppError(409, 'ORDER_NOT_READY', 'Order cannot be assigned');
        // The trigger transfers the reserved slot before the assignment trigger uses it.
        await tx.dispatchOffer.update({ where: { id: offerId }, data: { status: 'ACCEPTED' } });
        const assignment = await tx.assignment.create({
          data: { id: randomUUID(), orderId: offer.orderId, riderId, offerId },
        });
        await tx.outboxEvent.create({
          data: {
            aggregateType: 'order',
            aggregateId: order.id,
            eventType: 'assignment_created',
            payload: { orderId: order.id, assignmentId: assignment.id, riderId },
          },
        });
        return { assignment_id: assignment.id, order_id: order.id, rider_id: riderId };
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      const rows = await this.prisma.$queryRaw<{ expired: boolean }[]>`
        SELECT clock_timestamp() >= "expiresAt" AS expired
        FROM "dispatch_offers" WHERE "id" = ${offerId}::uuid`;
      if (rows[0]?.expired) throw new AppError(409, 'OFFER_EXPIRED', 'Offer has expired');
      throw error;
    }
  }

  async expire(offerId: string): Promise<{ expired: boolean; orderId?: string; expiresAt?: Date }> {
    const reference = await this.prisma.dispatchOffer.findUnique({ where: { id: offerId } });
    if (!reference) return { expired: false };
    return this.repository.transaction(async (tx) => {
      await this.repository.lockOrder(tx, reference.orderId);
      await this.repository.lockRider(tx, reference.riderId);
      await this.repository.lockOffer(tx, offerId);
      const offer = await tx.dispatchOffer.findUnique({ where: { id: offerId } });
      if (!offer || offer.status !== 'PENDING') return { expired: false };
      const now = await this.repository.dbNow(tx);
      if (now < offer.expiresAt) return { expired: false, expiresAt: offer.expiresAt };
      await tx.dispatchOffer.update({ where: { id: offerId }, data: { status: 'EXPIRED' } });
      const order = await tx.order.findUnique({
        where: { id: offer.orderId },
        include: { assignment: true },
      });
      if (order?.status === 'READY' && !order.assignment)
        await tx.order.update({ where: { id: order.id }, data: { dispatchNextAttemptAt: null } });
      return { expired: true, orderId: offer.orderId };
    });
  }
}
