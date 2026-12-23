import { Queue, Worker } from 'bullmq';
import type Redis from 'ioredis';

export const SYSTEM_QUEUE = 'system';
export const SYSTEM_PING_JOB = 'system.ping';

export function createSystemQueue(connection: Redis): Queue {
  return new Queue(SYSTEM_QUEUE, { connection });
}

export function createSystemWorker(connection: Redis): Worker {
  return new Worker(
    SYSTEM_QUEUE,
    async (job) => {
      if (job.name !== SYSTEM_PING_JOB) {
        throw new Error(`Unsupported system job: ${job.name}`);
      }
      return { ok: true };
    },
    { connection },
  );
}
