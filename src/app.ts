import express, { type Express } from 'express';
import pinoHttp from 'pino-http';
import type { Logger } from 'pino';
import swaggerUi from 'swagger-ui-express';
import { openApiDocument } from './docs/openapi';
import { healthRouter } from './modules/health/health.routes';
import type { HealthChecks } from './modules/health/health.service';
import { errorHandler, notFound } from './shared/errors';
import type { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import { authRouter } from './modules/auth/auth.routes';
import { evaluationRouter } from './modules/actors/eval.routes';
import type { TokenConfig } from './modules/auth/auth.service';
import { orderRouter } from './modules/orders/order.routes';
import { paymentRouter } from './modules/payments/payment.routes';
import type { WebhookConfig } from './modules/payments/payment.types';
import { riderRouter } from './modules/riders/rider.routes';
import { offerRouter } from './modules/dispatch/offer.routes';
import { trackingRouter } from './modules/tracking/tracking.routes';
import type { EtaConfig, SseConfig } from './modules/tracking/tracking.types';
import { supportRouter } from './modules/support/support.routes';
import type { AiConfig } from './modules/support/ai.provider';
import type { AiProvider, DelayThresholds } from './modules/support/support.types';
import { defaultDelayThresholds } from './modules/support/delay-classifier.service';
import { rateLimit, type RateLimitConfig } from './shared/rate-limit';
import { allowedOrigins } from './shared/cors';

export type AppDependencies = {
  prisma: PrismaClient;
  redis: Redis;
  tokens: TokenConfig;
  evalMode: boolean;
  webhook?: WebhookConfig;
  riderOfflineSeconds?: number;
  dispatchRadiusKm?: number;
  eta?: EtaConfig;
  sse?: SseConfig;
  ai?: AiConfig;
  aiProvider?: AiProvider;
  aiMaxToolIterations?: number;
  delayThresholds?: DelayThresholds;
  rateLimit?: RateLimitConfig;
  trustProxyHops?: number;
  corsOrigins?: string[];
};

export function createApp(
  checks: HealthChecks,
  logger: Logger,
  dependencies?: AppDependencies,
): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', dependencies?.trustProxyHops ?? 0);
  app.use(pinoHttp({ logger, autoLogging: false }));
  app.use(allowedOrigins(dependencies?.corsOrigins ?? []));
  if (dependencies?.webhook)
    app.use('/api/payments/webhook', paymentRouter(dependencies.prisma, dependencies.webhook));
  app.use(express.json({ limit: '1mb' }));
  app.use(healthRouter(checks));
  
  // Redirect root URL to Swagger documentation
  app.get('/', (_req, res) => {
    res.redirect(302, '/docs/');
  });

  if (dependencies) {
    if (dependencies.rateLimit)
      app.use(rateLimit(dependencies.redis, dependencies.tokens, dependencies.rateLimit));
    app.use(authRouter(dependencies.prisma, dependencies.tokens));
    app.use(
      evaluationRouter(
        dependencies.prisma,
        dependencies.redis,
        dependencies.tokens,
        dependencies.evalMode,
        dependencies.riderOfflineSeconds,
      ),
    );
    app.use(orderRouter(dependencies.prisma, dependencies.tokens));
    app.use(
      riderRouter(
        dependencies.prisma,
        dependencies.redis,
        dependencies.tokens,
        dependencies.riderOfflineSeconds,
        dependencies.dispatchRadiusKm,
      ),
    );
    app.use(offerRouter(dependencies.prisma, dependencies.tokens));
    const tracking = trackingRouter(
      dependencies.prisma,
      dependencies.redis,
      dependencies.tokens,
      logger,
      dependencies.eta ?? {
        averageSpeedKmh: 20,
        roadDistanceMultiplier: 1.3,
        pickupBufferSeconds: 120,
      },
      dependencies.sse ?? {
        heartbeatIntervalMs: 15000,
        snapshotRefreshIntervalMs: 15000,
      },
    );
    app.use(tracking.router);
    app.locals.sseManager = tracking.manager;
    app.use(
      supportRouter(
        dependencies.prisma,
        dependencies.redis,
        dependencies.tokens,
        dependencies.ai ?? { model: 'gpt-4o-mini', timeoutMs: 15000, maxOutputTokens: 500 },
        dependencies.aiMaxToolIterations ?? 5,
        dependencies.eta ?? {
          averageSpeedKmh: 20,
          roadDistanceMultiplier: 1.3,
          pickupBufferSeconds: 120,
        },
        dependencies.delayThresholds ?? defaultDelayThresholds,
        dependencies.riderOfflineSeconds ?? 60,
        dependencies.aiProvider,
      ),
    );
  }
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument));
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
