import { parseEnvironment } from './env';

const base = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('environment validation', () => {
  it('applies defaults and converts types', () => {
    expect(parseEnvironment({ ...base, PORT: '4000', ENABLE_EVAL_ACTORS: 'true' })).toMatchObject({
      PORT: 4000,
      ENABLE_EVAL_ACTORS: true,
      NODE_ENV: 'development',
    });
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
