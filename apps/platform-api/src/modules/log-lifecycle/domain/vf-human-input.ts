import { VF_REASON_MAX_LENGTH } from '@ap/feature-shared';
import { z } from 'zod';

import { uuid } from '../../../lib/input/fields.js';
import { unsafeText } from '../../../lib/text-safety.js';
import { looksSecret } from '../../../lib/secret-text.js';
import { vfInputFieldErrors } from './vf-review-snapshot.js';

const LINE_BREAK_OR_CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export const vfRowId = uuid.refine((value) => value.length === 36, 'malformed').transform((value) => value.toLowerCase());
export const vfHumanReason = z.string()
  .refine((value) => !unsafeText(value) && !LINE_BREAK_OR_CONTROL.test(value), 'malformed')
  .transform((value) => value.trim())
  .refine((value) => value !== '', 'required')
  .refine((value) => [...value].length <= VF_REASON_MAX_LENGTH, 'too_long')
  .refine((value) => !looksSecret(value), 'secret_detected');

export function parseVfHumanInput<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: Record<string, unknown>) {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed;
  const fields = parsed.error.issues.flatMap(vfInputFieldErrors).map(({ path, code }) => ({ path: path.map(String), code }));
  return { success: false as const, fields };
}
