import { createHash } from 'node:crypto';

import { z } from 'zod';

import { canonicalJson } from '../../platform-port/index.js';
import { parseClaimFilter, type ClaimFilter } from './claim-filter.js';
import { vfArtifactRefField, vfBindingFields, vfInputFieldErrors, vfPositiveInteger, vfReasonCodeField } from './vf-review-snapshot.js';

// The body is read non-strictly: `engineProfiles` is validated by `parseClaimFilter`; any other field is ignored.
const claim = z.object({
  engineProfiles: z.unknown().optional(),
  carriedDecisions: z.unknown().optional().transform(value => value === true),
});
/** What a claim declared: the engine-profile filter and whether the worker accepts carried decisions. */
export interface VfFollowupClaim {
  filter: ClaimFilter;
  carriedDecisions: boolean;
}
const heartbeat = z.object({ attemptNo: vfPositiveInteger }).strict();
const outcome = z.object({ outcome: z.enum(['succeeded', 'unchanged', 'failed']) });
const result = z.discriminatedUnion('outcome', [
  heartbeat.extend({
    outcome: z.literal('succeeded'),
    decisionSetDigest: vfBindingFields.snapshotDigest,
    exportDigest: vfBindingFields.snapshotDigest,
    reportRef: vfArtifactRefField,
  }),
  heartbeat.extend({ outcome: z.literal('unchanged'), verdictRevision: vfBindingFields.verdictRevision }),
  heartbeat.extend({ outcome: z.literal('failed'), failureCode: vfReasonCodeField }),
]);
export type VfFollowupResultInput = z.infer<typeof result>;

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, raw: unknown) {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed;
  return { success: false as const, fields: parsed.error.issues.flatMap(vfInputFieldErrors) };
}

export function parseVfFollowupClaim(raw: unknown) {
  const body = parse(claim, raw);
  if (!body.success) return body;
  const parsed = parseClaimFilter(body.data);
  return parsed.ok
    ? { success: true as const, data: { filter: parsed.filter, carriedDecisions: body.data.carriedDecisions } satisfies VfFollowupClaim }
    : { success: false as const, fields: [parsed.field] };
}

export const parseVfFollowupHeartbeat = (raw: unknown) => parse(heartbeat, raw);

export function parseVfFollowupResult(raw: unknown) {
  const discriminator = parse(outcome, raw);
  if (!discriminator.success) return discriminator;
  return parse(result, raw);
}

export function vfFollowupResultDigest(input: VfFollowupResultInput): string {
  return createHash('sha256').update(canonicalJson(input), 'utf8').digest('hex');
}
