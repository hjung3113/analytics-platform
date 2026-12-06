import { z } from 'zod/v4';
// eslint-disable-next-line ap/no-relative-package-escape -- The private compiler emits this leaf beside the schemas, keeping the SDK out of the server runtime.
import { RESULT_FAILURE_REASONS } from '../../contracts/src/links/result.ts';

/** Wire shape of the SDK's Result<T>. */
export const resultSchema = <T extends z.ZodType>(value: T) =>
  z.union([z.strictObject({ ok: z.literal(true), value }), z.strictObject({ ok: z.literal(false), reason: z.enum(RESULT_FAILURE_REASONS), detail: z.string().optional() })]);
