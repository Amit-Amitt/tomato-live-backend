import { Queue, Worker, type JobsOptions, type Job } from 'bullmq';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';

export const DISPATCH_QUEUE = 'tomato-dispatch';
export const DISPATCH_JOB = 'dispatch.order';
export const EXPIRE_JOB = 'offer.expire';
export type DispatchJobData = { orderId: string };
export type ExpireJobData = { offerId: string };
const defaultOptions: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 1000 },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 1000 },
};

export function createDispatchQueue(connection: Redis, prefix = 'bull'): Queue {
  return new Queue(DISPATCH_QUEUE, { connection, prefix, defaultJobOptions: defaultOptions });
}

export function dispatchJobId(outboxId: string): string {
  return `outbox_${outboxId}`;
}

export async function enqueueDispatch(
  queue: Queue,
  orderId: string,
  delayMs = 0,
  key = `retry_${randomUUID()}`,
) {
  return queue.add(DISPATCH_JOB, { orderId }, { jobId: key, delay: delayMs });
}

export async function enqueueExpiration(queue: Queue, offerId: string, expiresAt: Date) {
  return queue.add(
    EXPIRE_JOB,
    { offerId },
    {
      jobId: `expire_${offerId}_${randomUUID()}`,
      delay: Math.max(0, expiresAt.getTime() - Date.now()),
    },
  );
}

export function createDispatchWorker(
  connection: Redis,
  concurrency: number,
  process: (job: Job) => Promise<void>,
  prefix = 'bull',
): Worker {
  return new Worker(DISPATCH_QUEUE, process, { connection, concurrency, prefix });
}
