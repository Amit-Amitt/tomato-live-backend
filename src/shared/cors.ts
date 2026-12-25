import type { RequestHandler } from 'express';
import { AppError } from './errors';

export function allowedOrigins(origins: string[]): RequestHandler {
  const allowed = new Set(origins);
  return (req, res, next) => {
    const origin = req.header('Origin');
    if (!origin) return next();
    res.vary('Origin');
    if (!allowed.has(origin))
      return next(new AppError(403, 'ORIGIN_FORBIDDEN', 'Origin not allowed'));
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  };
}
