import request from 'supertest';
import { createApp } from './app';
import { createLogger } from './infrastructure/logger';
import { checkHealth } from './modules/health/health.service';

const logger = createLogger({ LOG_LEVEL: 'silent' });

describe('foundation API', () => {
  it('returns dependency readiness', async () => {
    const app = createApp({ postgres: async () => 1, redis: async () => 'PONG' }, logger);
    await request(app)
      .get('/health')
      .expect(200, {
        status: 'ok',
        services: { postgres: 'up', redis: 'up' },
      });
  });

  it('reports a failed dependency without exposing its error', async () => {
    const app = createApp(
      {
        postgres: async () => {
          throw new Error('database password');
        },
        redis: async () => 'PONG',
      },
      logger,
    );
    const response = await request(app).get('/health').expect(503);
    expect(response.body).toEqual({
      status: 'unavailable',
      services: { postgres: 'down', redis: 'up' },
    });
    expect(response.text).not.toContain('database password');
  });

  it('bounds a stalled dependency check', async () => {
    jest.useFakeTimers();
    try {
      const reportPromise = checkHealth({
        postgres: async () => new Promise(() => undefined),
        redis: async () => 'PONG',
      });
      await jest.advanceTimersByTimeAsync(2_000);
      const report = await reportPromise;
      expect(report.status).toBe('unavailable');
      expect(report.services.postgres).toBe('down');
    } finally {
      jest.useRealTimers();
    }
  });

  it('serves Swagger documentation', async () => {
    const app = createApp({ postgres: async () => 1, redis: async () => 'PONG' }, logger);
    const response = await request(app).get('/docs/').expect(200);
    expect(response.text).toContain('Swagger UI');
  });

  it('uses the common error envelope for unknown routes', async () => {
    const app = createApp({ postgres: async () => 1, redis: async () => 'PONG' }, logger);
    await request(app)
      .get('/missing')
      .expect(404, {
        error: { code: 'NOT_FOUND', message: 'Route not found' },
      });
  });

  it('returns a validation envelope for malformed JSON', async () => {
    const app = createApp({ postgres: async () => 1, redis: async () => 'PONG' }, logger);
    await request(app)
      .post('/missing')
      .set('Content-Type', 'application/json')
      .send('{bad-json')
      .expect(400, { error: { code: 'VALIDATION_ERROR', message: 'Invalid JSON' } });
  });
});
