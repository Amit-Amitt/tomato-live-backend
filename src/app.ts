import express, { type Express } from 'express';
import pinoHttp from 'pino-http';
import type { Logger } from 'pino';
import swaggerUi from 'swagger-ui-express';
import { openApiDocument } from './docs/openapi';
import { healthRouter } from './modules/health/health.routes';
import type { HealthChecks } from './modules/health/health.service';
import { errorHandler, notFound } from './shared/errors';

export function createApp(checks: HealthChecks, logger: Logger): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(pinoHttp({ logger, autoLogging: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use(healthRouter(checks));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument));
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
