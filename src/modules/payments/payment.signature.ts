import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../shared/errors';
import type { WebhookConfig } from './payment.types';

const signaturePattern = /^t=([0-9]{1,16}),v1=([a-fA-F0-9]{64})$/;

export function signPaymentWebhook(
  body: Buffer,
  timestamp: number | string,
  secret: string,
): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex');
}

export function verifyPaymentSignature(
  rawBody: Buffer,
  header: string | undefined,
  config: WebhookConfig,
  nowSeconds = Math.floor(Date.now() / 1000),
): void {
  const match = signaturePattern.exec(header ?? '');
  if (!match?.[1] || !match[2])
    throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
  const timestamp = Number(match[1]);
  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    Math.abs(nowSeconds - timestamp) > config.toleranceSeconds
  ) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
  }
  const supplied = Buffer.from(match[2], 'hex');
  const expected = Buffer.from(signPaymentWebhook(rawBody, match[1], config.secret), 'hex');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
  }
}
