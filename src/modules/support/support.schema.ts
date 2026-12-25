import { z } from 'zod';

export const supportAskSchema = z.strictObject({
  order_id: z.uuid(),
  question: z.string().trim().min(3).max(1000),
});
export const supportOrderIdSchema = z.uuid();
export const toolArgumentsSchema = z.strictObject({ order_id: z.uuid() });
