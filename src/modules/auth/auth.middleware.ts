import type { Request, RequestHandler } from 'express';
import { UserRole, type PrismaClient } from '@prisma/client';
import { AppError } from '../../shared/errors';
import { verifyAccessToken, type Principal, type TokenConfig } from './auth.service';

export interface AuthenticatedRequest extends Request {
  auth: Principal;
}

export function authenticate(prisma: PrismaClient, config: TokenConfig): RequestHandler {
  return async (req, _res, next) => {
    try {
      const header = req.header('authorization');
      const match = /^Bearer ([^\s]+)$/.exec(header ?? '');
      if (!match?.[1]) throw new AppError(401, 'UNAUTHORIZED', 'Missing bearer token');
      const principal = verifyAccessToken(match[1], config);
      const user = await prisma.user.findUnique({
        where: { id: principal.userId },
        include: { rider: true, restaurant: true },
      });
      const actorId =
        user?.role === 'RIDER'
          ? user.rider?.id
          : user?.role === 'RESTAURANT'
            ? user.restaurant?.id
            : user?.id;
      if (!user || user.role !== principal.role || actorId !== principal.actorId) {
        throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token');
      }
      (req as AuthenticatedRequest).auth = principal;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function authorizeRoles(...roles: UserRole[]): RequestHandler {
  return (req, _res, next) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) return next(new AppError(401, 'UNAUTHORIZED', 'Missing bearer token'));
    if (!roles.includes(auth.role))
      return next(new AppError(403, 'FORBIDDEN', 'Insufficient permissions'));
    next();
  };
}

export function requireOwnership(
  getOwnerId: (req: Request) => string | Promise<string | null> | null,
  allowAdmin = true,
): RequestHandler {
  return async (req, _res, next) => {
    try {
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new AppError(401, 'UNAUTHORIZED', 'Missing bearer token');
      if (allowAdmin && auth.role === 'ADMIN') return next();
      const ownerId = await getOwnerId(req);
      if (!ownerId || (ownerId !== auth.actorId && ownerId !== auth.userId)) {
        throw new AppError(403, 'FORBIDDEN', 'Resource access denied');
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
