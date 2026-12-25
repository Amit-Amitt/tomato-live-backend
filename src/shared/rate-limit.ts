import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import type { RequestHandler } from 'express';
import type Redis from 'ioredis';
import { AppError } from './errors';
import { verifyAccessToken, type TokenConfig } from '../modules/auth/auth.service';

export type RateLimitConfig = {
  enabled: boolean;
  windowSeconds: number;
  authLimit: number;
  generalLimit: number;
  aiLimit: number;
  namespace?: string;
};

// A single Redis operation gives every API instance the same fixed window.
const INCREMENT_WITH_EXPIRY = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = redis.call('PTTL', KEYS[1])
end
return {count, ttl}
`;

function category(method: string, path: string): 'auth' | 'ai' | 'general' | null {
  // Express routes are case insensitive and accept a trailing slash by default.
  path = path.toLowerCase().replace(/\/+$/, '') || '/';
  if (method === 'POST' && (path === '/api/auth/login' || path === '/api/auth/register'))
    return 'auth';
  if (path === '/api/eval/actors' || path === '/api/payments/webhook') return null;
  if (method === 'POST' && /^\/api\/riders\/[^/]+\/location$/.test(path)) return null;
  if (method === 'GET' && /^\/api\/riders\/[^/]+\/offers$/.test(path)) return null;
  if (method === 'GET' && /^\/api\/orders\/[^/]+\/track$/.test(path)) return null;
  if (method === 'POST' && path === '/api/support/ask') return 'ai';
  return path.startsWith('/api/') ? 'general' : null;
}

export function rateLimit(
  redis: Redis,
  tokens: TokenConfig,
  config: RateLimitConfig,
): RequestHandler {
  if (!config.enabled) return (_req, _res, next) => next();
  return async (req, res, next) => {
    const scope = category(req.method, req.path);
    if (!scope) return next();
    let identity: string;
    if (scope === 'auth') {
      const address = req.ip ?? req.socket.remoteAddress ?? '';
      identity = isIP(address) ? address : 'unknown';
    } else {
      const match = /^Bearer ([^\s]+)$/.exec(req.header('authorization') ?? '');
      if (!match?.[1]) return next(); // The route's JWT middleware returns 401.
      try {
        const principal = verifyAccessToken(match[1], tokens);
        identity = `${principal.role}:${principal.actorId}`;
      } catch {
        return next();
      }
    }
    const limit =
      scope === 'auth' ? config.authLimit : scope === 'ai' ? config.aiLimit : config.generalLimit;
    const hash = createHash('sha256').update(identity).digest('hex');
    const key = `${config.namespace ?? 'tomato:rate:v1'}:${scope}:${hash}`;
    try {
      const [count, ttl] = (await redis.eval(
        INCREMENT_WITH_EXPIRY,
        1,
        key,
        config.windowSeconds * 1000,
      )) as [number, number];
      if (count > limit) {
        res.setHeader('Retry-After', Math.max(1, Math.ceil(ttl / 1000)).toString());
        throw new AppError(429, 'RATE_LIMITED', 'Too many requests');
      }
      next();
    } catch (error) {
      if (error instanceof AppError) return next(error);
      if (scope === 'general') return next();
      next(new AppError(503, 'RATE_LIMIT_UNAVAILABLE', 'Rate limiting unavailable'));
    }
  };
}
