import { VF_REASON_MAX_LENGTH } from '@ap/feature-shared';
import { z } from 'zod';

import { uuid } from '../../../lib/input/fields.js';
import { unsafeText } from '../../../lib/text-safety.js';
import { looksSecret, looksVfClaimSecret } from '../../../lib/secret-text.js';
import { vfInputFieldErrors } from './vf-review-snapshot.js';

const LINE_BREAK_OR_CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export const vfRowId = uuid.refine((value) => value.length === 36, 'malformed').transform((value) => value.toLowerCase());

function vfReason({ claimBound }: { claimBound: boolean }) {
  const containsSecret = claimBound ? looksVfClaimSecret : looksSecret;
  return z.string()
    .refine((value) => !unsafeText(value) && !LINE_BREAK_OR_CONTROL.test(value), 'malformed')
    .transform((value, ctx) => {
      const trimmed = value.trim();
      if (claimBound && trimmed !== '' && trimmed !== value) {
        ctx.addIssue({ code: 'custom', message: 'malformed', fatal: true });
        return z.NEVER;
      }
      return trimmed;
    })
    .refine((value) => value !== '', 'required')
    .refine((value) => (claimBound ? value.length : [...value].length) <= VF_REASON_MAX_LENGTH, 'too_long')
    .refine((value) => !containsSecret(value), 'secret_detected');
}

export const vfHumanReason = vfReason({ claimBound: false });
// Use for every reason that can be copied into an apply claim, including rule and reuse reasons (LLC-18). `vfHumanReason`
// is only for text that never enters a claim.
export const vfDecisionReason = vfReason({ claimBound: true });

export const vfReasonNeedsReentry = (reason: string) => !vfDecisionReason.safeParse(reason).success;

export function parseVfHumanInput<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: Record<string, unknown>) {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed;
  const fields = parsed.error.issues.flatMap(vfInputFieldErrors).map(({ path, code }) => ({ path: path.map(String), code }));
  return { success: false as const, fields };
}
