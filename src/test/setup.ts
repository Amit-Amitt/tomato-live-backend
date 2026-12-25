import { config } from 'dotenv';

config();
const testUrl = process.env.TEST_DATABASE_URL;
const developmentUrl = process.env.DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';
const developmentRedisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379/0';
if (!testUrl || !developmentUrl || new URL(testUrl).pathname === new URL(developmentUrl).pathname) {
  throw new Error('TEST_DATABASE_URL must point to a separate test database');
}
if (process.env.NODE_ENV === 'production' || !/test/i.test(new URL(testUrl).pathname))
  throw new Error(
    'Jest requires a database explicitly named for testing and NODE_ENV not production',
  );
if (!['localhost', '127.0.0.1', 'postgres'].includes(new URL(testUrl).hostname))
  throw new Error('Jest requires a local PostgreSQL test service');
if (new URL(testRedisUrl).pathname === new URL(developmentRedisUrl).pathname)
  throw new Error('TEST_REDIS_URL must use a separate Redis database');
if (!['localhost', '127.0.0.1', 'redis'].includes(new URL(testRedisUrl).hostname))
  throw new Error('Jest requires a local Redis test service');
process.env.DATABASE_URL = testUrl;
process.env.REDIS_URL = testRedisUrl;
