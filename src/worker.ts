import { parseEnvironment } from './config/env';
import { createLogger } from './infrastructure/logger';
import { createPrismaClient } from './infrastructure/prisma';
import { createRedisClient } from './infrastructure/redis';
import { createSystemWorker } from './infrastructure/queue';
import { createRiderLocationService } from './modules/riders/rider.location.service';
import {
  createDispatchQueue,
  createDispatchWorker,
  DISPATCH_JOB,
  EXPIRE_JOB,
} from './modules/dispatch/dispatch.queue';
import { DispatchService } from './modules/dispatch/dispatch.service';
import { OutboxPublisher } from './modules/dispatch/outbox.publisher';
import { DispatchRecovery } from './modules/dispatch/dispatch.recovery';
import { riderIdSchema } from './modules/riders/rider.schema';

async function main(): Promise<void> {
  const env = parseEnvironment();
  const logger = createLogger(env);
  const prisma = createPrismaClient();
  const workerRedis = createRedisClient(env.REDIS_URL);
  const producerRedis = createRedisClient(env.REDIS_URL, true);
  const queue = createDispatchQueue(producerRedis);
  queue.on('error', (error) => logger.error({ err: error }, 'Dispatch queue error'));
  workerRedis.on('error', (error) => logger.error({ err: error }, 'Worker Redis error'));
  producerRedis.on('error', (error) => logger.error({ err: error }, 'Producer Redis error'));
  const locations = createRiderLocationService(
    workerRedis,
    prisma,
    env.RIDER_OFFLINE_SECONDS,
    env.DISPATCH_RADIUS_KM,
  );
  const config = {
    radiusKm: env.DISPATCH_RADIUS_KM,
    offerTimeoutSeconds: env.OFFER_TIMEOUT_SECONDS,
    retryDelayMs: env.DISPATCH_RETRY_DELAY_MS,
    workerConcurrency: env.DISPATCH_WORKER_CONCURRENCY,
    outboxPollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
    recoveryIntervalMs: env.DISPATCH_RECOVERY_INTERVAL_MS,
  };
  const dispatch = new DispatchService(prisma, locations, queue, config);
  const publisher = new OutboxPublisher(prisma, queue, producerRedis, logger);
  const recovery = new DispatchRecovery(prisma, queue, dispatch, logger, config.recoveryIntervalMs);
  let systemWorker: ReturnType<typeof createSystemWorker> | undefined;
  let dispatchWorker: ReturnType<typeof createDispatchWorker> | undefined;
  let pollTimer: NodeJS.Timeout | undefined;
  let recoveryTimer: NodeJS.Timeout | undefined;
  let polling = false;
  let reconciling = false;
  let shuttingDown = false;
  let pollTask: Promise<void> | undefined;
  let recoveryTask: Promise<void> | undefined;

  const poll = () => {
    if (polling || shuttingDown) return;
    polling = true;
    pollTask = (async () => {
      try {
        await publisher.publishBatch();
      } catch (error) {
        logger.error({ err: error }, 'Outbox poll failed');
      } finally {
        polling = false;
      }
    })();
  };
  const reconcile = () => {
    if (reconciling || shuttingDown) return;
    reconciling = true;
    recoveryTask = (async () => {
      try {
        await recovery.reconcile();
      } catch (error) {
        logger.error({ err: error }, 'Dispatch recovery failed');
      } finally {
        reconciling = false;
      }
    })();
  };

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (pollTimer) clearInterval(pollTimer);
    if (recoveryTimer) clearInterval(recoveryTimer);
    logger.info({ signal }, 'Shutting down worker');
    const forceExit = setTimeout(() => process.exit(1), 10_000);
    forceExit.unref();
    try {
      await Promise.all([dispatchWorker?.close(), systemWorker?.close()]);
      await Promise.allSettled([pollTask, recoveryTask]);
      await queue.close();
      await Promise.all([prisma.$disconnect(), producerRedis.quit(), workerRedis.quit()]);
      clearTimeout(forceExit);
      process.exitCode = 0;
    } catch (error) {
      logger.error({ err: error }, 'Worker shutdown failed');
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await Promise.all([prisma.$connect(), workerRedis.connect(), queue.waitUntilReady()]);
    systemWorker = createSystemWorker(workerRedis);
    systemWorker.on('error', (error) => logger.error({ err: error }, 'System worker error'));
    dispatchWorker = createDispatchWorker(workerRedis, config.workerConcurrency, async (job) => {
      if (job.name === DISPATCH_JOB)
        await dispatch.dispatchOrder(riderIdSchema.parse(job.data.orderId));
      else if (job.name === EXPIRE_JOB)
        await dispatch.expireOffer(riderIdSchema.parse(job.data.offerId));
      else throw new Error(`Unsupported dispatch job: ${job.name}`);
    });
    dispatchWorker.on('error', (error) => logger.error({ err: error }, 'Dispatch worker error'));
    dispatchWorker.on('failed', (job, error) =>
      logger.error({ err: error, jobId: job?.id, jobName: job?.name }, 'Dispatch job failed'),
    );
    pollTimer = setInterval(() => void poll(), config.outboxPollIntervalMs);
    recoveryTimer = setInterval(() => void reconcile(), config.recoveryIntervalMs);
    void poll();
    void reconcile();
    logger.info({ concurrency: config.workerConcurrency }, 'Dispatch worker ready');
  } catch (error) {
    logger.fatal({ err: error }, 'Worker startup failed');
    await Promise.allSettled([
      dispatchWorker?.close(),
      systemWorker?.close(),
      queue.close(),
      prisma.$disconnect(),
      producerRedis.quit(),
      workerRedis.quit(),
    ]);
    process.exitCode = 1;
  }
}

void main();
