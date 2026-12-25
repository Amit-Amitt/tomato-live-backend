import express from 'express';
import request from 'supertest';
import { createLogger } from '../infrastructure/logger';
import { errorHandler } from './errors';
import { allowedOrigins } from './cors';

const app = express();
app.use(allowedOrigins(['https://approved.example']));
app.get('/api/test', (_req, res) => res.json({ ok: true }));
app.use(errorHandler(createLogger({ LOG_LEVEL: 'silent' })));

it('allows only the configured browser origin and its authorization preflight', async () => {
  await request(app)
    .options('/api/test')
    .set('Origin', 'https://approved.example')
    .set('Access-Control-Request-Headers', 'authorization,idempotency-key')
    .expect(204)
    .expect('Access-Control-Allow-Origin', 'https://approved.example');
  await request(app).get('/api/test').set('Origin', 'https://unapproved.example').expect(403);
  await request(app).options('/api/test').set('Origin', 'https://unapproved.example').expect(403);
  await request(app).get('/api/test').expect(200);
});
