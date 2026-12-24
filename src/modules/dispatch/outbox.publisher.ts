import type { PrismaClient } from '@prisma/client';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { DISPATCH_JOB, dispatchJobId } from './dispatch.queue';

export class OutboxPublisher {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly queue: Queue,
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  async publishBatch(limit = 50): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "outbox_events" WHERE "publishedAt" IS NULL
          AND ("attempts" = 0 OR "updatedAt" +
            (LEAST(30000, 2000 * power(2, LEAST("attempts" - 1, 4))) * INTERVAL '1 millisecond')
            <= clock_timestamp())
        ORDER BY "createdAt", "id" LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
        let published = 0;
        for (const row of rows) {
          const event = await tx.outboxEvent.findUniqueOrThrow({ where: { id: row.id } });
          try {
            if (event.eventType === 'dispatch_requested') {
              await this.queue.add(
                DISPATCH_JOB,
                { orderId: event.aggregateId },
                { jobId: dispatchJobId(event.id) },
              );
            } else if (
              event.eventType === 'assignment_created' ||
              event.eventType === 'order_status_changed'
            ) {
              await this.redis.publish(
                `tomato:order:${event.aggregateId}:events`,
                JSON.stringify({
                  type: event.eventType,
                  orderId: event.aggregateId,
                  payload: event.payload,
                }),
              );
            } else {
              this.logger.error(
                { eventId: event.id, eventType: event.eventType },
                'Unknown outbox event',
              );
              continue;
            }
            await tx.outboxEvent.update({
              where: { id: event.id },
              data: {
                publishedAt: new Date(),
                attempts: { increment: 1 },
              },
            });
            published++;
          } catch (error) {
            await tx.outboxEvent.update({
              where: { id: event.id },
              data: { attempts: { increment: 1 } },
            });
            this.logger.warn({ err: error, eventId: event.id }, 'Outbox publication failed');
          }
        }
        return published;
      },
      { maxWait: 5000, timeout: 15000 },
    );
  }
}
