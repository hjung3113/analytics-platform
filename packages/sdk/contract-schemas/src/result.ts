import { z } from 'zod/v4';

/** Wire shape of the SDK's Result<T>. */
export const resultSchema = <T extends z.ZodType>(value: T) =>
  z.union([z.strictObject({ ok: z.literal(true), value }), z.strictObject({ ok: z.literal(false), reason: z.enum(['conflict', 'forbidden', 'unavailable', 'invalid']), detail: z.string().optional() })]);
