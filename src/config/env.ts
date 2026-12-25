import { config as loadDotEnv } from 'dotenv';
import { z } from 'zod';

loadDotEnv();

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z
    .string()
    .url()
    .refine(
      (value) => value.startsWith('postgresql://') || value.startsWith('postgres://'),
      'Must be a PostgreSQL URL',
    ),
  REDIS_URL: z
    .string()
    .url()
    .refine(
      (value) => value.startsWith('redis://') || value.startsWith('rediss://'),
      'Must be a Redis URL',
    ),
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),
  PAYMENT_WEBHOOK_SECRET: z.string().min(1),
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(1).max(3600).default(300),
  RIDER_OFFLINE_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  DISPATCH_RADIUS_KM: z.coerce.number().positive().finite().max(1000).default(5),
  OFFER_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),
  DISPATCH_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
  DISPATCH_RETRY_DELAY_MS: z.coerce.number().int().min(100).max(60000).default(2000),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(1000),
  DISPATCH_RECOVERY_INTERVAL_MS: z.coerce.number().int().min(100).max(300000).default(5000),
  AVERAGE_RIDER_SPEED_KMH: z.coerce.number().positive().finite().max(200).default(20),
  ETA_ROAD_DISTANCE_MULTIPLIER: z.coerce.number().finite().min(1).max(10).default(1.3),
  ETA_PICKUP_BUFFER_SECONDS: z.coerce.number().int().min(0).max(3600).default(120),
  SSE_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(15000),
  SSE_SNAPSHOT_REFRESH_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(15000),
  OPENAI_API_KEY: z.string().min(1).optional(),
  OPENAI_MODEL: z.string().min(1).default('gpt-4o-mini'),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
  AI_MAX_TOOL_ITERATIONS: z.coerce.number().int().min(1).max(10).default(5),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(50).max(4000).default(500),
  DELAY_PAYMENT_SECONDS: z.coerce.number().int().min(1).max(86400).default(600),
  DELAY_ACCEPTANCE_SECONDS: z.coerce.number().int().min(1).max(86400).default(600),
  DELAY_PREPARATION_SECONDS: z.coerce.number().int().min(1).max(86400).default(1800),
  DELAY_ASSIGNMENT_SECONDS: z.coerce.number().int().min(1).max(86400).default(180),
  DELAY_PICKUP_SECONDS: z.coerce.number().int().min(1).max(86400).default(600),
  DELAY_DELIVERY_SECONDS: z.coerce.number().int().min(1).max(86400).default(1800),
  RATE_LIMIT_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  RATE_LIMIT_AUTH_REQUESTS: z.coerce.number().int().min(1).max(10000).default(30),
  RATE_LIMIT_ACTOR_REQUESTS: z.coerce.number().int().min(1).max(100000).default(600),
  RATE_LIMIT_AI_REQUESTS: z.coerce.number().int().min(1).max(10000).default(20),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(3).default(0),
  EVAL_MODE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
});

export type Environment = z.infer<typeof envSchema>;

export function parseEnvironment(input: NodeJS.ProcessEnv = process.env): Environment {
  const result = envSchema.safeParse(input);
  if (!result.success) {
    const names = result.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Invalid environment variables: ${names}`);
  }
  return result.data;
}
