import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import { createRiderLocationService } from '../riders/rider.location.service';
import { GEO_LATITUDE_LIMIT } from '../riders/rider.schema';
import { issueAccessToken, type TokenConfig } from '../auth/auth.service';

export type EvalInput = {
  riders: number;
  restaurants: number;
  customers: number;
  near: { lat: number; lng: number };
  rider_capacity: number;
};

function nearCoordinate(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value + (Math.random() - 0.5) * 0.01));
}

export async function createEvaluationActors(
  prisma: PrismaClient,
  redis: Redis,
  input: EvalInput,
  config: TokenConfig,
  offlineSeconds = 60,
) {
  const locations = createRiderLocationService(redis, prisma, offlineSeconds);
  const batch = randomUUID();
  const riders = Array.from({ length: input.riders }, (_, i) => ({
    userId: randomUUID(),
    id: randomUUID(),
    email: `rider-${batch}-${i}@eval.invalid`,
    role: 'RIDER' as const,
    lat: nearCoordinate(input.near.lat, GEO_LATITUDE_LIMIT),
    lng: nearCoordinate(input.near.lng, 180),
  }));
  const restaurants = Array.from({ length: input.restaurants }, (_, i) => ({
    userId: randomUUID(),
    id: randomUUID(),
    email: `restaurant-${batch}-${i}@eval.invalid`,
    role: 'RESTAURANT' as const,
    lat: nearCoordinate(input.near.lat, 90),
    lng: nearCoordinate(input.near.lng, 180),
  }));
  const customers = Array.from({ length: input.customers }, (_, i) => ({
    userId: randomUUID(),
    email: `customer-${batch}-${i}@eval.invalid`,
    role: 'CUSTOMER' as const,
  }));
  let locationsWritten = false;
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.user.createMany({
          data: [...riders, ...restaurants, ...customers].map(({ userId, email, role }) => ({
            id: userId,
            email,
            role,
          })),
        });
        if (riders.length)
          await tx.rider.createMany({
            data: riders.map(({ id, userId }) => ({ id, userId, capacity: input.rider_capacity })),
          });
        if (restaurants.length)
          await tx.restaurant.createMany({
            data: restaurants.map(({ id, userId, lat, lng }, i) => ({
              id,
              userId,
              name: `Evaluation restaurant ${i + 1}`,
              latitude: lat,
              longitude: lng,
            })),
          });
        if (riders.length) {
          locationsWritten = true;
          await locations.initializeRiderLocations(riders);
        }
      },
      { timeout: 30000 },
    );
  } catch (error) {
    if (locationsWritten)
      await locations.removeRiderLocations(riders.map(({ id }) => id)).catch(() => undefined);
    throw error;
  }
  return {
    riders: riders.map(({ id, userId }) => ({
      id,
      token: issueAccessToken({ userId, actorId: id, role: 'RIDER' }, config),
      capacity: input.rider_capacity,
    })),
    restaurants: restaurants.map(({ id, userId }) => ({
      id,
      token: issueAccessToken({ userId, actorId: id, role: 'RESTAURANT' }, config),
    })),
    customers: customers.map(({ userId }) => ({
      id: userId,
      token: issueAccessToken({ userId, actorId: userId, role: 'CUSTOMER' }, config),
    })),
  };
}
