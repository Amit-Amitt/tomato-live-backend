import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { UserRole, type PrismaClient } from '@prisma/client';
import { AppError } from '../../shared/errors';

export type Principal = { userId: string; actorId: string; role: UserRole; expiresAt?: number };
export type TokenConfig = { secret: string; expiresInSeconds: number };

export function issueAccessToken(principal: Principal, config: TokenConfig): string {
  return jwt.sign({ role: principal.role, actorId: principal.actorId }, config.secret, {
    algorithm: 'HS256',
    expiresIn: config.expiresInSeconds,
    subject: principal.userId,
    issuer: 'tomato-live',
    audience: 'tomato-live-api',
  });
}

export function verifyAccessToken(token: string, config: TokenConfig): Principal {
  try {
    const payload = jwt.verify(token, config.secret, {
      algorithms: ['HS256'],
      issuer: 'tomato-live',
      audience: 'tomato-live-api',
    });
    if (
      typeof payload === 'string' ||
      typeof payload.sub !== 'string' ||
      typeof payload.actorId !== 'string' ||
      !Object.values(UserRole).includes(payload.role as UserRole)
    ) {
      throw new Error('Invalid token claims');
    }
    return {
      userId: payload.sub,
      actorId: payload.actorId,
      role: payload.role as UserRole,
      expiresAt: typeof payload.exp === 'number' ? payload.exp * 1000 : undefined,
    };
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token');
  }
}

export async function registerCustomer(prisma: PrismaClient, email: string, password: string) {
  const passwordHash = await bcrypt.hash(password, 12);
  try {
    const user = await prisma.user.create({ data: { email, role: 'CUSTOMER', passwordHash } });
    return { id: user.id, email: user.email, role: user.role };
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
      throw new AppError(409, 'CONFLICT', 'Email already registered');
    }
    throw error;
  }
}

export async function login(
  prisma: PrismaClient,
  email: string,
  password: string,
  config: TokenConfig,
) {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { rider: true, restaurant: true },
  });
  const valid = user?.passwordHash ? await bcrypt.compare(password, user.passwordHash) : false;
  if (!user || !valid) throw new AppError(401, 'UNAUTHORIZED', 'Invalid credentials');
  const actorId =
    user.role === 'RIDER'
      ? user.rider?.id
      : user.role === 'RESTAURANT'
        ? user.restaurant?.id
        : user.id;
  if (!actorId) throw new AppError(401, 'UNAUTHORIZED', 'Invalid credentials');
  return {
    token: issueAccessToken({ userId: user.id, actorId, role: user.role }, config),
    user: { id: actorId, email: user.email, role: user.role },
  };
}
