import { AppError } from '../../shared/errors';
import { signPaymentWebhook, verifyPaymentSignature } from './payment.signature';

const config = { secret: 'unit-webhook-secret', toleranceSeconds: 300 };
const body = Buffer.from('{ "id" : "evt_1" }');
const now = 2_000_000_000;
const header = (timestamp: number, bytes = body) =>
  `t=${timestamp},v1=${signPaymentWebhook(bytes, timestamp, config.secret)}`;

describe('raw payment signature verification', () => {
  it('accepts an HMAC over the exact bytes', () => {
    expect(() => verifyPaymentSignature(body, header(now), config, now)).not.toThrow();
    const compact = Buffer.from('{"id":"evt_1"}');
    expect(signPaymentWebhook(body, now, config.secret)).not.toBe(
      signPaymentWebhook(compact, now, config.secret),
    );
    expect(() => verifyPaymentSignature(compact, header(now, compact), config, now)).not.toThrow();
  });
  it.each([
    undefined,
    '',
    't=1',
    'v1=abc',
    't=abc,v1=123',
    `t=1,v1=${'x'.repeat(64)}`,
    `t=1,v1=${'a'.repeat(63)}`,
    `t=1,v1=${'a'.repeat(65)}`,
  ])('rejects missing or malformed header %s', (value) => {
    expect(() => verifyPaymentSignature(body, value, config, now)).toThrow(AppError);
  });
  it('rejects invalid and tampered signatures', () => {
    expect(() => verifyPaymentSignature(Buffer.from('changed'), header(now), config, now)).toThrow(
      'Invalid webhook signature',
    );
    expect(() =>
      verifyPaymentSignature(body, `t=${now},v1=${'0'.repeat(64)}`, config, now),
    ).toThrow('Invalid webhook signature');
  });
  it('enforces past and future tolerance boundaries', () => {
    expect(() => verifyPaymentSignature(body, header(now - 300), config, now)).not.toThrow();
    expect(() => verifyPaymentSignature(body, header(now + 300), config, now)).not.toThrow();
    expect(() => verifyPaymentSignature(body, header(now - 301), config, now)).toThrow(
      'Invalid webhook signature',
    );
    expect(() => verifyPaymentSignature(body, header(now + 301), config, now)).toThrow(
      'Invalid webhook signature',
    );
  });
});
