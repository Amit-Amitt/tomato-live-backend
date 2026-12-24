import { createServer } from 'node:http';
import { createApp } from './app';
import { parseEnvironment } from './config/env';
import { createLogger } from './infrastructure/logger';
import { createPrismaClient } from './infrastructure/prisma';
import { createRedisClient } from './infrastructure/redis';
import { createHealthChecks } from './modules/health/health.service';
import { createRiderLocationService } from './modules/riders/rider.location.service';

async function main(): Promise<void> {
  const env = parseEnvironment();
  const logger = createLogger(env);
  const prisma = createPrismaClient();
  const redis = createRedisClient(env.REDIS_URL, true);
  const locations = createRiderLocationService(
    redis,
    prisma,
    env.RIDER_OFFLINE_SECONDS,
    env.DISPATCH_RADIUS_KM,
  );
  let cleanupRunning = false;
  const cleanupTimer = setInterval(() => {
    if (cleanupRunning) return;
    cleanupRunning = true;
    void locations
      .removeStaleRiders()
      .catch((error: unknown) => logger.warn({ err: error }, 'Rider location cleanup failed'))
      .finally(() => {
        cleanupRunning = false;
      });
  }, 30_000);
  cleanupTimer.unref();
  const server = createServer(
    createApp(createHealthChecks(prisma, redis), logger, {
      prisma,
      redis,
      tokens: { secret: env.JWT_SECRET, expiresInSeconds: env.JWT_EXPIRES_IN_SECONDS },
      evalMode: env.EVAL_MODE,
      riderOfflineSeconds: env.RIDER_OFFLINE_SECONDS,
      dispatchRadiusKm: env.DISPATCH_RADIUS_KM,
      webhook: {
        secret: env.PAYMENT_WEBHOOK_SECRET,
        toleranceSeconds: env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
      },
    }),
  );
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(cleanupTimer);
    logger.info({ signal }, 'Shutting down API');
    const forceExit = setTimeout(() => process.exit(1), 10_000);
    forceExit.unref();
    try {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await Promise.all([prisma.$disconnect(), redis.quit()]);
      clearTimeout(forceExit);
      process.exitCode = 0;
    } catch (error) {
      logger.error({ err: error }, 'API shutdown failed');
      process.exitCode = 1;
    }
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await Promise.all([prisma.$connect(), redis.connect()]);
    server.listen(env.PORT, () => logger.info({ port: env.PORT }, 'API listening'));
  } catch (error) {
    clearInterval(cleanupTimer);
    logger.fatal({ err: error }, 'API startup failed');
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
    process.exitCode = 1;
  }
}

void main();
