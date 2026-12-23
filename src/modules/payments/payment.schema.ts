import { z } from 'zod';

export const paymentEventSchema = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
  type: z.literal('payment.succeeded'),
  data: z.strictObject({
    order_id: z.uuid(),
    amount: z.number().int().nonnegative().safe(),
  }),
});
