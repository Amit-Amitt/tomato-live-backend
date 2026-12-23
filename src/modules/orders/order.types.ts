import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { createOrderSchema, statusSchema } from './order.schema';

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type StatusInput = z.infer<typeof statusSchema>;
export type Transaction = Prisma.TransactionClient;

export const orderInclude = {
  items: { orderBy: { createdAt: 'asc' as const } },
  restaurant: { select: { id: true, name: true, latitude: true, longitude: true, userId: true } },
  payments: {
    orderBy: { createdAt: 'desc' as const },
    select: { status: true, amountMinor: true, createdAt: true },
  },
  assignment: { select: { id: true, riderId: true, assignedAt: true, releasedAt: true } },
} satisfies Prisma.OrderInclude;

export type OrderRecord = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;
