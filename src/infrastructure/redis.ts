import Redis from 'ioredis';

export function createRedisClient(url: string, apiRequests = false): Redis {
  return new Redis(url, {
    family: 0,
    lazyConnect: true,
    maxRetriesPerRequest: apiRequests ? 1 : null,
    enableOfflineQueue: !apiRequests,
  });
}
