import type Redis from 'ioredis';
import type { PrismaClient } from '@prisma/client';
import { AppError } from '../../shared/errors';
import { RiderRepository } from './rider.repository';
import { locationSchema } from './rider.schema';
import type { Coordinates, NearbyRider, RiderLocation } from './rider.types';

export const RIDER_GEO_KEY = 'tomato:riders:geo';
export const RIDER_LAST_SEEN_KEY = 'tomato:riders:last-seen';
export const riderHeartbeatKey = (id: string) => `tomato:rider:${id}:heartbeat`;
export const riderLocationChannel = (id: string) => `tomato:rider:${id}:location`;

// Redis TIME and one Lua invocation serialize each update across API instances.
const UPDATE_LOCATION = `
local now = redis.call('TIME')
local ms = now[1] * 1000 + math.floor(now[2] / 1000)
redis.call('GEOADD', KEYS[1], ARGV[2], ARGV[3], ARGV[1])
redis.call('SET', KEYS[2], ms, 'EX', ARGV[4])
redis.call('ZADD', KEYS[3], ms, ARGV[1])
local timestamp = ARGV[5]
if ARGV[6] == '1' then
  redis.call('PUBLISH', KEYS[4], cjson.encode({type='rider.location.updated', riderId=ARGV[1], lat=tonumber(ARGV[3]), lng=tonumber(ARGV[2]), timestamp=timestamp}))
end
return ms
`;

const CLEAN_STALE = `
local removed = 0
for i = 2, #ARGV do
  local id = ARGV[i]
  local score = redis.call('ZSCORE', KEYS[2], id)
  if score and tonumber(score) <= tonumber(ARGV[1]) and redis.call('EXISTS', 'tomato:rider:' .. id .. ':heartbeat') == 0 then
    redis.call('ZREM', KEYS[1], id)
    redis.call('ZREM', KEYS[2], id)
    removed = removed + 1
  end
end
return removed
`;

export class RiderLocationService {
  constructor(
    private readonly redis: Redis,
    private readonly riders: RiderRepository,
    private readonly offlineSeconds = 60,
    private readonly defaultRadiusKm = 5,
  ) {}

  private async write(id: string, location: Coordinates, publish: boolean): Promise<number> {
    locationSchema.parse({ lat: location.lat, lng: location.lng });
    try {
      return Number(
        await this.redis.eval(
          UPDATE_LOCATION,
          4,
          RIDER_GEO_KEY,
          riderHeartbeatKey(id),
          RIDER_LAST_SEEN_KEY,
          riderLocationChannel(id),
          id,
          location.lng,
          location.lat,
          this.offlineSeconds,
          new Date().toISOString(),
          publish ? '1' : '0',
        ),
      );
    } catch {
      throw new AppError(503, 'LOCATION_UNAVAILABLE', 'Rider location storage unavailable');
    }
  }

  async updateRiderLocation(id: string, location: Coordinates): Promise<RiderLocation> {
    if (!(await this.riders.exists(id)))
      throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found');
    const ms = await this.write(id, location, true);
    return { riderId: id, ...location, timestamp: new Date(ms).toISOString() };
  }

  async initializeRiderLocations(riders: { id: string; lat: number; lng: number }[]) {
    for (let start = 0; start < riders.length; start += 100) {
      const batch = riders.slice(start, start + 100);
      const pipeline = this.redis.pipeline();
      for (const rider of batch) {
        locationSchema.parse({ lat: rider.lat, lng: rider.lng });
        pipeline.eval(
          UPDATE_LOCATION,
          4,
          RIDER_GEO_KEY,
          riderHeartbeatKey(rider.id),
          RIDER_LAST_SEEN_KEY,
          riderLocationChannel(rider.id),
          rider.id,
          rider.lng,
          rider.lat,
          this.offlineSeconds,
          new Date().toISOString(),
          '0',
        );
      }
      const results = await pipeline.exec().catch(() => null);
      if (!results || results.some(([error]) => error))
        throw new AppError(503, 'LOCATION_UNAVAILABLE', 'Rider location storage unavailable');
    }
  }

  async getRiderLastSeen(id: string): Promise<string | null> {
    const value = await this.redis.get(riderHeartbeatKey(id));
    if (!value) return null;
    const ms = Number(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  async isRiderOnline(id: string): Promise<boolean> {
    return (await this.getRiderLastSeen(id)) !== null;
  }

  async getRiderLocation(id: string): Promise<RiderLocation | null> {
    const [timestamp, positions] = await Promise.all([
      this.getRiderLastSeen(id),
      this.redis.geopos(RIDER_GEO_KEY, id),
    ]);
    const position = positions[0];
    if (!timestamp || !position) return null;
    return { riderId: id, lng: Number(position[0]), lat: Number(position[1]), timestamp };
  }

  async getRiderPresence(id: string): Promise<{
    online: boolean;
    lastSeen: string | null;
    location: RiderLocation | null;
  }> {
    const results = await this.redis
      .multi()
      .get(riderHeartbeatKey(id))
      .geopos(RIDER_GEO_KEY, id)
      .zscore(RIDER_LAST_SEEN_KEY, id)
      .exec();
    if (!results || results.some(([error]) => error)) throw new Error('Rider presence unavailable');
    const heartbeat = results[0]?.[1] as string | null;
    const position = (results[1]?.[1] as ([string, string] | null)[])?.[0];
    const indexed = results[2]?.[1] as string | null;
    const online = typeof heartbeat === 'string';
    const ms = Number(heartbeat ?? indexed);
    const lastSeen =
      (heartbeat || indexed) && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    return {
      online,
      lastSeen,
      location:
        online && position && lastSeen
          ? { riderId: id, lng: Number(position[0]), lat: Number(position[1]), timestamp: lastSeen }
          : null,
    };
  }

  async findNearbyRiders(
    lat: number,
    lng: number,
    radiusKm = this.defaultRadiusKm,
    limit = 20,
  ): Promise<NearbyRider[]> {
    locationSchema.parse({ lat, lng });
    if (!Number.isFinite(radiusKm) || radiusKm <= 0 || !Number.isInteger(limit) || limit < 1)
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid search radius or limit');
    // Never COUNT before filtering: stale or full near riders cannot hide farther eligible ones.
    const rows = (await this.redis.call(
      'GEOSEARCH',
      RIDER_GEO_KEY,
      'FROMLONLAT',
      lng,
      lat,
      'BYRADIUS',
      radiusKm,
      'km',
      'ASC',
      'WITHDIST',
      'WITHCOORD',
    )) as [string, string, [string, string]][];
    if (!rows.length) return [];
    const ids = rows.map((row) => row[0]);
    const [heartbeats, eligible] = await Promise.all([
      this.redis.mget(...ids.map(riderHeartbeatKey)),
      this.riders.eligible(ids),
    ]);
    const byId = new Map(eligible.map((rider) => [rider.id, rider]));
    const result: NearbyRider[] = [];
    rows.forEach(([riderId, distance, coordinates], index) => {
      const rider = byId.get(riderId);
      const heartbeat = heartbeats[index];
      if (!rider || !heartbeat) return;
      const availableCapacity = rider.capacity - rider.reservedCapacity - rider.assignedCapacity;
      if (availableCapacity < 1) return;
      result.push({
        riderId,
        lng: Number(coordinates[0]),
        lat: Number(coordinates[1]),
        timestamp: new Date(Number(heartbeat)).toISOString(),
        distanceKm: Number(distance),
        capacity: rider.capacity,
        availableCapacity,
      });
    });
    return result.slice(0, limit);
  }

  async removeStaleRiders(batchSize = 100): Promise<number> {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000)
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid cleanup batch size');
    const now = await this.redis.time();
    const cutoff =
      Number(now[0]) * 1000 + Math.floor(Number(now[1]) / 1000) - this.offlineSeconds * 1000;
    const ids = await this.redis.zrangebyscore(
      RIDER_LAST_SEEN_KEY,
      '-inf',
      cutoff,
      'LIMIT',
      0,
      batchSize,
    );
    if (!ids.length) return 0;
    return Number(
      await this.redis.eval(CLEAN_STALE, 2, RIDER_GEO_KEY, RIDER_LAST_SEEN_KEY, cutoff, ...ids),
    );
  }

  async removeRiderLocations(ids: string[]): Promise<void> {
    for (let start = 0; start < ids.length; start += 100) {
      const batch = ids.slice(start, start + 100);
      const transaction = this.redis.multi();
      transaction.zrem(RIDER_GEO_KEY, ...batch).zrem(RIDER_LAST_SEEN_KEY, ...batch);
      for (const id of batch) transaction.del(riderHeartbeatKey(id));
      const result = await transaction.exec();
      if (!result || result.some(([error]) => error))
        throw new Error('Rider location cleanup failed');
    }
  }
}

export async function initializeRiderLocations(
  redis: Redis,
  riders: { id: string; lat: number; lng: number }[],
) {
  await new RiderLocationService(redis, {} as RiderRepository).initializeRiderLocations(riders);
}
export async function removeRiderLocations(redis: Redis, ids: string[]) {
  await new RiderLocationService(redis, {} as RiderRepository).removeRiderLocations(ids);
}
export function createRiderLocationService(
  redis: Redis,
  prisma: PrismaClient,
  offlineSeconds = 60,
  radiusKm = 5,
) {
  return new RiderLocationService(redis, new RiderRepository(prisma), offlineSeconds, radiusKm);
}
