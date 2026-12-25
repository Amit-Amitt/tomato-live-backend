import { createServer } from 'node:http';
import { createApp } from './app';
import { parseEnvironment } from './config/env';
import { createLogger } from './infrastructure/logger';
import { createPrismaClient } from './infrastructure/prisma';
import { createRedisClient } from './infrastructure/redis';
import { createHealthChecks } from './modules/health/health.service';
import { createRiderLocationService } from './modules/riders/rider.location.service';
import type { SseManager } from './modules/tracking/sse.manager';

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
  const app = createApp(createHealthChecks(prisma, redis), logger, {
    prisma,
    redis,
    tokens: { secret: env.JWT_SECRET, expiresInSeconds: env.JWT_EXPIRES_IN_SECONDS },
    evalMode: env.EVAL_MODE,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    corsOrigins: env.CORS_ORIGINS,
    rateLimit: {
      enabled: env.RATE_LIMIT_ENABLED,
      windowSeconds: env.RATE_LIMIT_WINDOW_SECONDS,
      authLimit: env.RATE_LIMIT_AUTH_REQUESTS,
      generalLimit: env.RATE_LIMIT_ACTOR_REQUESTS,
      aiLimit: env.RATE_LIMIT_AI_REQUESTS,
    },
    riderOfflineSeconds: env.RIDER_OFFLINE_SECONDS,
    dispatchRadiusKm: env.DISPATCH_RADIUS_KM,
    eta: {
      averageSpeedKmh: env.AVERAGE_RIDER_SPEED_KMH,
      roadDistanceMultiplier: env.ETA_ROAD_DISTANCE_MULTIPLIER,
      pickupBufferSeconds: env.ETA_PICKUP_BUFFER_SECONDS,
    },
    sse: {
      heartbeatIntervalMs: env.SSE_HEARTBEAT_INTERVAL_MS,
      snapshotRefreshIntervalMs: env.SSE_SNAPSHOT_REFRESH_INTERVAL_MS,
    },
    webhook: {
      secret: env.PAYMENT_WEBHOOK_SECRET,
      toleranceSeconds: env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
    },
    ai: {
      apiKey: env.OPENAI_API_KEY,
      model: env.OPENAI_MODEL,
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
    },
    aiMaxToolIterations: env.AI_MAX_TOOL_ITERATIONS,
    delayThresholds: {
      paymentSeconds: env.DELAY_PAYMENT_SECONDS,
      acceptanceSeconds: env.DELAY_ACCEPTANCE_SECONDS,
      preparationSeconds: env.DELAY_PREPARATION_SECONDS,
      assignmentSeconds: env.DELAY_ASSIGNMENT_SECONDS,
      pickupSeconds: env.DELAY_PICKUP_SECONDS,
      deliverySeconds: env.DELAY_DELIVERY_SECONDS,
    },
  });
  const server = createServer(app);
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(cleanupTimer);
    logger.info({ signal }, 'Shutting down API');
    const forceExit = setTimeout(() => process.exit(1), 10_000);
    forceExit.unref();
    try {
      await (app.locals.sseManager as SseManager | undefined)?.closeAll();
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
    server.listen(env.PORT, '0.0.0.0', () =>
      logger.info({ host: '0.0.0.0', port: env.PORT }, 'API listening'),
    );
  } catch (error) {
    clearInterval(cleanupTimer);
    logger.fatal({ err: error }, 'API startup failed');
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
    process.exitCode = 1;
  }
}

void main();
