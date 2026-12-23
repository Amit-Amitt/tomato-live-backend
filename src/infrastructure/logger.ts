import pino from 'pino';
import type { Environment } from '../config/env';

export function createLogger(env: Pick<Environment, 'LOG_LEVEL'>) {
  return pino({
    level: env.LOG_LEVEL,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-signature"]',
        'config.DATABASE_URL',
        'config.REDIS_URL',
        'password',
        'token',
        'secret',
      ],
      censor: '[Redacted]',
    },
  });
}
