import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { signPaymentWebhook } from '../src/modules/payments/payment.signature';

function argument(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
}

async function main(): Promise<void> {
  const orderId = argument('--order-id');
  const amount = Number(argument('--amount'));
  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (
    !orderId ||
    !/^[0-9a-fA-F-]{36}$/.test(orderId) ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    !secret
  ) {
    throw new Error(
      'Usage: npm run payment:simulate -- --order-id UUID --amount MINOR_UNITS [--event-id ID] [--base-url URL]; set PAYMENT_WEBHOOK_SECRET',
    );
  }
  const eventId = argument('--event-id') ?? `evt_${randomUUID()}`;
  const baseUrl = argument('--base-url') ?? 'http://localhost:3000';
  const body = Buffer.from(
    JSON.stringify({ id: eventId, type: 'payment.succeeded', data: { order_id: orderId, amount } }),
  );
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signPaymentWebhook(body, timestamp, secret);
  const response = await fetch(new URL('/api/payments/webhook', baseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Signature': `t=${timestamp},v1=${signature}`,
    },
    body,
  });
  process.stdout.write(`HTTP ${response.status}\n${await response.text()}\n`);
  if (!response.ok) process.exitCode = 1;
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Webhook request failed'}\n`);
  process.exitCode = 1;
});
