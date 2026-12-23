import type Redis from 'ioredis';

export const RIDER_GEO_KEY = 'riders:geo';
export const riderHeartbeatKey = (id: string) => `rider:heartbeat:${id}`;

export async function initializeRiderLocations(
  redis: Redis,
  riders: { id: string; lat: number; lng: number }[],
): Promise<void> {
  if (riders.length === 0) return;
  const pipeline = redis.pipeline();
  const now = Date.now().toString();
  for (const rider of riders) {
    pipeline.geoadd(RIDER_GEO_KEY, rider.lng, rider.lat, rider.id);
    pipeline.set(riderHeartbeatKey(rider.id), now, 'EX', 60);
  }
  const results = await pipeline.exec();
  if (!results || results.some(([error]) => error))
    throw new Error('Rider location initialization failed');
}

export async function removeRiderLocations(redis: Redis, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const pipeline = redis.pipeline();
  pipeline.zrem(RIDER_GEO_KEY, ...ids);
  for (const id of ids) pipeline.del(riderHeartbeatKey(id));
  await pipeline.exec();
}
