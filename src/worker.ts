import { parseEnvironment } from './config/env';
import { createLogger } from './infrastructure/logger';
import { createPrismaClient } from './infrastructure/prisma';
import { createRedisClient } from './infrastructure/redis';
import { createSystemWorker } from './infrastructure/queue';

async function main(): Promise<void> {
  const env = parseEnvironment();
  const logger = createLogger(env);
  const prisma = createPrismaClient();
  const redis = createRedisClient(env.REDIS_URL);
  let worker: ReturnType<typeof createSystemWorker> | undefined;
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down worker');
    const forceExit = setTimeout(() => process.exit(1), 10_000);
    forceExit.unref();
    try {
      await worker?.close();
      await Promise.all([prisma.$disconnect(), redis.quit()]);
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
    await Promise.all([prisma.$connect(), redis.connect()]);
    worker = createSystemWorker(redis);
    worker.on('error', (error) => logger.error({ err: error }, 'Worker error'));
    logger.info('System worker ready');
  } catch (error) {
    logger.fatal({ err: error }, 'Worker startup failed');
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
    process.exitCode = 1;
  }
}

void main();
