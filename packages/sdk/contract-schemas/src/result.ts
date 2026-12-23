import { z } from 'zod/v4';
import { RESULT_FAILURE_REASONS } from './canonical-policy.ts';

/** Wire shape of the SDK's Result<T>. */
export const resultSchema = <T extends z.ZodType>(value: T) =>
  z.union([z.strictObject({ ok: z.literal(true), value }), z.strictObject({ ok: z.literal(false), reason: z.enum(RESULT_FAILURE_REASONS), detail: z.string().optional() })]);
