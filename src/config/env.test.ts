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
    });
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
