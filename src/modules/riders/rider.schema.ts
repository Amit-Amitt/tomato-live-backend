import { z } from 'zod';

export const GEO_LATITUDE_LIMIT = 85.05112878;
export const riderIdSchema = z.uuid();
export const locationSchema = z.strictObject({
  lat: z.number().finite().min(-GEO_LATITUDE_LIMIT).max(GEO_LATITUDE_LIMIT),
  lng: z.number().finite().min(-180).max(180),
});
