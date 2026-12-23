import type { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';

export type ServiceStatus = 'up' | 'down';
export type HealthReport = {
  status: 'ok' | 'unavailable';
  services: { postgres: ServiceStatus; redis: ServiceStatus };
};

export type HealthChecks = {
  postgres: () => Promise<unknown>;
  redis: () => Promise<unknown>;
};

export function createHealthChecks(prisma: PrismaClient, redis: Redis): HealthChecks {
  return {
    postgres: () => prisma.$queryRaw`SELECT 1`,
    redis: () => redis.ping(),
  };
}

async function withTimeout(check: () => Promise<unknown>): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Health check timed out')), 2_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkHealth(checks: HealthChecks): Promise<HealthReport> {
  const [postgres, redis] = await Promise.allSettled([
    withTimeout(checks.postgres),
    withTimeout(checks.redis),
  ]);
  const services = {
    postgres: postgres.status === 'fulfilled' ? 'up' : 'down',
    redis: redis.status === 'fulfilled' ? 'up' : 'down',
  } as const;
  return {
    status: services.postgres === 'up' && services.redis === 'up' ? 'ok' : 'unavailable',
    services,
  };
}
