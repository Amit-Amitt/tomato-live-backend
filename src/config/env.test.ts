import { parseEnvironment } from './env';

const base = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'test-secret-at-least-32-characters-long',
  PAYMENT_WEBHOOK_SECRET: 'test-webhook-secret',
};

describe('environment validation', () => {
  it('applies defaults and converts types', () => {
    expect(parseEnvironment({ ...base, PORT: '4000', EVAL_MODE: 'true' })).toMatchObject({
      PORT: 4000,
      EVAL_MODE: true,
      NODE_ENV: 'development',
      PAYMENT_WEBHOOK_TOLERANCE_SECONDS: 300,
      RIDER_OFFLINE_SECONDS: 60,
      DISPATCH_RADIUS_KM: 5,
      OFFER_TIMEOUT_SECONDS: 30,
      DISPATCH_WORKER_CONCURRENCY: 10,
      DISPATCH_RETRY_DELAY_MS: 2000,
      OUTBOX_POLL_INTERVAL_MS: 1000,
      DISPATCH_RECOVERY_INTERVAL_MS: 5000,
      AVERAGE_RIDER_SPEED_KMH: 20,
      ETA_ROAD_DISTANCE_MULTIPLIER: 1.3,
      ETA_PICKUP_BUFFER_SECONDS: 120,
      SSE_HEARTBEAT_INTERVAL_MS: 15000,
      SSE_SNAPSHOT_REFRESH_INTERVAL_MS: 15000,
    });
  });

  it('bounds rider freshness and search radius configuration', () => {
    expect(() => parseEnvironment({ ...base, RIDER_OFFLINE_SECONDS: '0' })).toThrow(
      'RIDER_OFFLINE_SECONDS',
    );
    expect(() => parseEnvironment({ ...base, DISPATCH_RADIUS_KM: '0' })).toThrow(
      'DISPATCH_RADIUS_KM',
    );
    expect(() => parseEnvironment({ ...base, OFFER_TIMEOUT_SECONDS: '0' })).toThrow(
      'OFFER_TIMEOUT_SECONDS',
    );
    expect(() => parseEnvironment({ ...base, DISPATCH_WORKER_CONCURRENCY: '0' })).toThrow(
      'DISPATCH_WORKER_CONCURRENCY',
    );
    expect(() => parseEnvironment({ ...base, AVERAGE_RIDER_SPEED_KMH: '0' })).toThrow(
      'AVERAGE_RIDER_SPEED_KMH',
    );
    expect(() => parseEnvironment({ ...base, ETA_ROAD_DISTANCE_MULTIPLIER: '0.5' })).toThrow(
      'ETA_ROAD_DISTANCE_MULTIPLIER',
    );
  });

  it('requires a webhook secret and bounds timestamp tolerance', () => {
    expect(() => parseEnvironment({ ...base, PAYMENT_WEBHOOK_SECRET: '' })).toThrow(
      'PAYMENT_WEBHOOK_SECRET',
    );
    expect(() => parseEnvironment({ ...base, PAYMENT_WEBHOOK_TOLERANCE_SECONDS: '0' })).toThrow(
      'PAYMENT_WEBHOOK_TOLERANCE_SECONDS',
    );
  });

  it('reports only invalid variable names', () => {
    expect(() => parseEnvironment({ ...base, DATABASE_URL: 'secret-value' })).toThrow(
      'DATABASE_URL',
    );
    expect(() => parseEnvironment({ ...base, DATABASE_URL: 'secret-value' })).not.toThrow(
      /secret-value/,
    );
  });
});
