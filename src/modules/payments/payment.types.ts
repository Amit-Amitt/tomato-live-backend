import type { z } from 'zod';
import type { paymentEventSchema } from './payment.schema';

export type PaymentEvent = z.infer<typeof paymentEventSchema>;
export type WebhookConfig = { secret: string; toleranceSeconds: number };
export type WebhookAcknowledgement = { received: true };
