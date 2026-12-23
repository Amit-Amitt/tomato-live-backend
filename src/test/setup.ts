import { config } from 'dotenv';

config();
const testUrl = process.env.TEST_DATABASE_URL;
const developmentUrl = process.env.DATABASE_URL;
if (!testUrl || !developmentUrl || new URL(testUrl).pathname === new URL(developmentUrl).pathname) {
  throw new Error('TEST_DATABASE_URL must point to a separate test database');
}
process.env.DATABASE_URL = testUrl;
