import type { PrismaClient } from '@prisma/client';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';
import { DispatchService } from './dispatch.service';
import { enqueueDispatch, enqueueExpiration } from './dispatch.queue';

export class DispatchRecovery {
  private riderCursor: string | undefined;
  private readyCursor: string | undefined;
  private pendingCursor: string | undefined;
  constructor(
    private readonly prisma: PrismaClient,
    private readonly queue: Queue,
    private readonly dispatch: DispatchService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
  ) {}

  async reconcile(): Promise<void> {
    const clock = await this.prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const now = clock[0]!.now;
    const expired = await this.prisma.dispatchOffer.findMany({
      where: {
        status: 'PENDING',
        expiresAt: { lte: now },
      },
      orderBy: { expiresAt: 'asc' },
      take: 100,
      select: { id: true },
    });
    for (const offer of expired) await this.dispatch.expireOffer(offer.id);

    const pending = await this.prisma.dispatchOffer.findMany({
      where: {
        status: 'PENDING',
        expiresAt: { gt: now },
        order: { status: 'READY' },
        ...(this.pendingCursor ? { id: { gt: this.pendingCursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: 100,
      select: { id: true, expiresAt: true },
    });
    for (const offer of pending) await enqueueExpiration(this.queue, offer.id, offer.expiresAt);
    this.pendingCursor = pending.length === 100 ? pending[99]?.id : undefined;

    const ready = await this.prisma.order.findMany({
      where: {
        status: 'READY',
        assignment: null,
        OR: [{ dispatchNextAttemptAt: null }, { dispatchNextAttemptAt: { lte: now } }],
        offers: { none: { status: 'PENDING', expiresAt: { gt: now } } },
        ...(this.readyCursor ? { id: { gt: this.readyCursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: 100,
      select: { id: true },
    });
    const bucket = Math.floor(now.getTime() / this.intervalMs);
    for (const order of ready)
      await enqueueDispatch(this.queue, order.id, 0, `recovery_${order.id}_${bucket}`);
    this.readyCursor = ready.length === 100 ? ready[99]?.id : undefined;
    await this.checkInvariants();
  }

  private async checkInvariants(): Promise<void> {
    const { riders, violations } = await this.prisma.$transaction(
      async (tx) => {
        const riders = await tx.rider.findMany({
          where: this.riderCursor ? { id: { gt: this.riderCursor } } : {},
          orderBy: { id: 'asc' },
          take: 100,
          select: { id: true, capacity: true, reservedCapacity: true, assignedCapacity: true },
        });
        if (!riders.length) return { riders, violations: [] };
        const ids = riders.map((rider) => rider.id);
        const [offers, assignments] = await Promise.all([
          tx.dispatchOffer.groupBy({
            by: ['riderId'],
            where: { riderId: { in: ids }, status: 'PENDING' },
            _count: true,
          }),
          tx.assignment.groupBy({
            by: ['riderId'],
            where: { riderId: { in: ids }, releasedAt: null },
            _count: true,
          }),
        ]);
        const reserved = new Map(offers.map((row) => [row.riderId, row._count]));
        const assigned = new Map(assignments.map((row) => [row.riderId, row._count]));
        return {
          riders,
          violations: riders.filter(
            (rider) =>
              rider.reservedCapacity < 0 ||
              rider.assignedCapacity < 0 ||
              rider.reservedCapacity + rider.assignedCapacity > rider.capacity ||
              rider.reservedCapacity !== (reserved.get(rider.id) ?? 0) ||
              rider.assignedCapacity !== (assigned.get(rider.id) ?? 0),
          ),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
    this.riderCursor = riders.length === 100 ? riders[99]?.id : undefined;
    for (const rider of violations)
      this.logger.error(
        {
          riderId: rider.id,
          reservedCapacity: rider.reservedCapacity,
          assignedCapacity: rider.assignedCapacity,
        },
        'Rider capacity invariant violation',
      );
  }
}
