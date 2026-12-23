import { z } from 'zod';

const minorUnits = z.number().int().nonnegative().safe();
export const createOrderSchema = z.strictObject({
  restaurant_id: z.uuid(),
  items: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(200),
        quantity: z.number().int().min(1).max(100),
        unit_price: minorUnits,
      }),
    )
    .min(1)
    .max(100),
  delivery_lat: z.number().finite().min(-90).max(90),
  delivery_lng: z.number().finite().min(-180).max(180),
});
export const statusSchema = z.strictObject({
  status: z.enum(['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']),
});
export const orderIdSchema = z.uuid();
export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
