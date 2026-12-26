import { createHash } from 'node:crypto';

import { VF_DIGEST_PATTERN, VF_LOG_REF_ROLES, VF_RECOMMENDATION_CLASSES, VF_REVIEW_KINDS, VF_REVIEW_STATES, VF_REVISION_MAX_LENGTH, VF_REVISION_PATTERN, VF_SNAPSHOT_MAX_ITEMS } from '@ap/feature-shared';
import { z } from 'zod';

import { UUID_PATTERN } from '../../../lib/input/fields.js';
import { canonicalJson } from '../../platform-port/index.js';
import { looksSecret, looksVfClaimSecret } from '../../../lib/secret-text.js';
import { unsafeText } from '../../../lib/text-safety.js';
import { FILE_REF_MAX } from './sample-set.js';

export const VF_SNAPSHOT_BODY_LIMIT = 64 * 1024 * 1024;
const NORMALIZED_BYTE_LIMIT = 47 * 1024 * 1024;
const CHECK_LIMIT = 100;
const REFERENCE_LIMIT = 20;
const RULE_LINK_LIMIT = 20;
const ID_LIMIT = 200;
const LOCATOR_LIMIT = 209;
const MEDIA_TYPE_LIMIT = 100;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]*(?![\s\S])/;
const LOCATOR = /^artifact:[A-Za-z0-9][A-Za-z0-9._:-]*(?![\s\S])/;
const MEDIA_TYPE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+\/[A-Za-z0-9!#$%&'*+.^_`|~-]+(?![\s\S])/;

type FieldPath = (string | number)[];
type FieldError = { path: FieldPath; code: string };

function issue(ctx: z.RefinementCtx, path: FieldPath, message: string) {
  ctx.addIssue({ code: 'custom', path, message });
}

function workerString(pattern: RegExp, limit: number) {
  return z.string().superRefine((value, ctx) => {
    if (looksSecret(value)) issue(ctx, [], 'secret_detected');
    else if (value.length > limit) issue(ctx, [], 'too_long');
    else if (!pattern.test(value)) issue(ctx, [], 'malformed');
  });
}

// Check the wire count before Zod walks elements. An oversized array of malformed
// entries could otherwise allocate a field error for every missing field.
function boundedArray<S extends z.ZodType<unknown>>(entry: S, max: number, { min = 0 } = {}) {
  return z.preprocess((value, ctx) => {
    if (Array.isArray(value) && value.length > max) {
      ctx.addIssue({ code: 'custom', message: 'too_many', fatal: true });
      return z.NEVER;
    }
    return value;
  }, z.array(entry).min(min, 'required'));
}

const identifier = workerString(IDENTIFIER, ID_LIMIT);
const digest = workerString(VF_DIGEST_PATTERN, 64);
const revision = workerString(VF_REVISION_PATTERN, VF_REVISION_MAX_LENGTH);

export const vfItemDigestFields = {
  claimDigest: digest,
  membershipDigest: digest,
  evidenceDigest: digest,
  ruleDigest: digest,
};
export const vfBindingDigestFields = {
  snapshotDigest: digest,
  ...vfItemDigestFields,
};
export const vfBindingFields = {
  verdictRevision: revision,
  ...vfBindingDigestFields,
};
export const vfItemIdField = identifier;
export const vfReasonCodeField = identifier;
export const vfPositiveInteger = z.number().int('malformed').safe('malformed').positive('malformed');
const workerRowId = z.string().length(36, 'malformed').regex(UUID_PATTERN, 'malformed').transform((id) => id.toLowerCase());

function checkUnique(values: readonly string[], ctx: z.RefinementCtx, path: (i: number) => FieldPath) {
  const seen = new Set<string>();
  for (const [i, value] of values.entries()) {
    if (seen.has(value)) issue(ctx, path(i), 'duplicate');
    seen.add(value);
  }
}

const lineRange = z.object({ start: vfPositiveInteger, end: vfPositiveInteger }).strict().superRefine((range, ctx) => {
  if (range.end < range.start) issue(ctx, ['end'], 'malformed');
});

export const vfArtifactRefField = z.object({
  artifactId: identifier,
  sha256: digest,
  mediaType: workerString(MEDIA_TYPE, MEDIA_TYPE_LIMIT),
  locator: workerString(LOCATOR, LOCATOR_LIMIT),
  contentClass: z.enum(['internal', 'synthetic']),
  lineRange: lineRange.optional(),
}).strict();

const TITLE_LIMIT = 160;
const STABLE_TARGET_LIMIT = 200;
const RATIONALE_LIMIT = 600;
const CHECK_EXCERPT_LIMIT = 120;
const RECOMMENDATION_CHECK_LIMIT = 10;
const SIMILAR_CASE_LIMIT = 3;
const LOG_REF_LIMIT = 10;
const LINE_BREAK_OR_CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

function oneLineText(limit: number, { stableTarget = false, excerpt = false } = {}) {
  return z.string().superRefine((value, ctx) => {
    if ((excerpt ? looksVfClaimSecret : looksSecret)(value)) issue(ctx, [], 'secret_detected');
    else if (unsafeText(value) || LINE_BREAK_OR_CONTROL.test(value)) issue(ctx, [], 'malformed');
    else if (stableTarget && (value.length === 0 || value.includes('|') || [...value].length > limit)) issue(ctx, [], 'malformed');
    else if (!excerpt && value.length === 0) issue(ctx, [], 'malformed');
    else if ([...value].length > limit) issue(ctx, [], 'too_long');
  });
}

const titleField = z.string().superRefine((value, ctx) => {
  if (looksVfClaimSecret(value)) issue(ctx, [], 'secret_detected');
  else if (unsafeText(value) || LINE_BREAK_OR_CONTROL.test(value) || value.length === 0 || value !== value.trim()) {
    issue(ctx, [], 'malformed');
  } else if ([...value].length > TITLE_LIMIT) issue(ctx, [], 'too_long');
});

const stableKeyField = z.object({ checkId: identifier, target: oneLineText(STABLE_TARGET_LIMIT, { stableTarget: true }) }).strict();

export function vfStableKey(key: z.infer<typeof stableKeyField>): string {
  return `${key.checkId}|${key.target}`;
}

const similarCase = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('vf_item'), requestId: workerRowId, itemId: identifier }).strict(),
  z.object({ kind: z.literal('knowledge_item'), itemId: workerRowId }).strict(),
]);

const checkExcerpt = oneLineText(CHECK_EXCERPT_LIMIT, { excerpt: true });
const recommendationField = z.object({
  recommendedClass: z.enum(VF_RECOMMENDATION_CLASSES),
  rationale: oneLineText(RATIONALE_LIMIT, { excerpt: true }).optional(),
  similarCases: boundedArray(similarCase, SIMILAR_CASE_LIMIT).optional(),
  checks: boundedArray(z.object({
    checkId: identifier,
    expected: checkExcerpt.optional(),
    observed: checkExcerpt.optional(),
  }).strict(), RECOMMENDATION_CHECK_LIMIT).optional(),
}).strict();

const logRefField = z.object({
  fileRef: oneLineText(FILE_REF_MAX),
  lineRange,
  role: z.enum(VF_LOG_REF_ROLES),
}).strict();

const reviewItem = z.object({
  itemId: vfItemIdField,
  title: titleField.optional(),
  itemKind: z.enum(['single', 'group']),
  reviewKind: z.enum(VF_REVIEW_KINDS).optional(),
  recommendation: recommendationField.optional(),
  stableKey: stableKeyField.optional(),
  logRefs: boundedArray(logRefField, LOG_REF_LIMIT).optional(),
  reviewState: z.enum(VF_REVIEW_STATES),
  holdReasonCode: identifier.optional(),
  candidateReasonCode: identifier.optional(),
  checkIds: boundedArray(identifier, CHECK_LIMIT, { min: 1 }),
  memberCount: vfPositiveInteger,
  ...vfItemDigestFields,
  contentRef: vfArtifactRefField,
  membersRef: vfArtifactRefField,
  evidenceRefs: boundedArray(vfArtifactRefField, REFERENCE_LIMIT, { min: 1 }),
  ruleResultIds: boundedArray(workerRowId, RULE_LINK_LIMIT).optional(),
}).strict().superRefine((item, ctx) => {
  if (item.reviewState === 'hold' && item.holdReasonCode === undefined) issue(ctx, ['holdReasonCode'], 'required');
  if (item.reviewState === 'decidable' && item.holdReasonCode !== undefined) issue(ctx, ['holdReasonCode'], 'unexpected_field');
  if ((item.itemKind === 'single') !== (item.memberCount === 1)) issue(ctx, ['memberCount'], 'malformed');
  checkUnique(item.checkIds, ctx, (i) => ['checkIds', i]);
  checkUnique(item.ruleResultIds ?? [], ctx, (i) => ['ruleResultIds', i]);
});

const snapshotBody = z.object({
  schemaVersion: z.literal(1),
  verdictRevision: revision,
  snapshotDigest: digest,
  items: boundedArray(reviewItem, VF_SNAPSHOT_MAX_ITEMS),
  remerge: z.object({
    followupId: workerRowId,
    attemptNo: vfPositiveInteger,
    baseVerdictRevision: revision,
  }).strict().optional(),
}).strict().superRefine((body, ctx) => {
  checkUnique(body.items.map((item) => item.itemId), ctx, (i) => ['items', i, 'itemId']);
  const stableKeys = new Set<string>();
  for (const [i, item] of body.items.entries()) {
    if (!item.stableKey) continue;
    const key = vfStableKey(item.stableKey);
    if (stableKeys.has(key)) issue(ctx, ['items', i, 'stableKey'], 'duplicate');
    stableKeys.add(key);
  }
});

export type VfArtifactRef = z.infer<typeof vfArtifactRefField>;
export type VfReviewItem = z.infer<typeof reviewItem>;
/** The stored recommendation: the submitted shape, or its erased form (free text removed by retention or administrator deletion). */
export type VfStoredRecommendation = NonNullable<VfReviewItem['recommendation']> & { textErased?: true };
export type VfReviewSnapshotBody = z.infer<typeof snapshotBody>;

export interface VfReviewSnapshotReceipt {
  requestId: string;
  attemptNo: number;
  verdictRevision: string;
  payloadDigest: string;
  itemCount: number;
  followupId: string | null;
}

export function vfInputFieldErrors(error: z.ZodIssue): FieldError[] {
  switch (error.code) {
    case 'unrecognized_keys':
      return error.keys.map((key) => {
        // Unknown field names are untrusted too. Do not reflect secrets or arbitrary text in the error envelope.
        if (looksSecret(key)) return { path: error.path, code: 'secret_detected' };
        const path = key.length <= ID_LIMIT && IDENTIFIER.test(key) ? [...error.path, key] : error.path;
        return { path, code: 'unexpected_field' };
      });
    case 'invalid_type':
      return [{ path: error.path, code: error.received === 'undefined' ? 'required' : 'malformed' }];
    case 'invalid_literal':
      return [{ path: error.path, code: error.received === undefined ? 'required' : 'malformed' }];
    case 'too_small':
    case 'too_big':
    case 'custom':
      return [{ path: error.path, code: error.message }];
    case 'invalid_arguments':
    case 'invalid_date':
    case 'invalid_enum_value':
    case 'invalid_intersection_types':
    case 'invalid_return_type':
    case 'invalid_string':
    case 'invalid_union_discriminator':
    case 'invalid_union':
    case 'not_finite':
    case 'not_multiple_of':
    default:
      return [{ path: error.path, code: 'malformed' }];
  }
}

/** `normalizedByteLimit` is the bound on the canonical UTF-8 size of the parsed body; only tests pass another value. */
export function parseVfReviewSnapshot(raw: unknown, normalizedByteLimit = NORMALIZED_BYTE_LIMIT):
  | { success: true; data: VfReviewSnapshotBody }
  | { success: false; fields: FieldError[] } {
  const parsed = snapshotBody.safeParse(raw);
  if (!parsed.success) return { success: false, fields: parsed.error.issues.flatMap(vfInputFieldErrors) };
  if (Buffer.byteLength(canonicalJson(parsed.data), 'utf8') > normalizedByteLimit) {
    return { success: false, fields: [{ path: [], code: 'too_long' }] };
  }
  return parsed;
}

export function vfSnapshotPayloadDigest(requestId: string, attemptNo: number, body: VfReviewSnapshotBody): string {
  return createHash('sha256').update(canonicalJson({ requestId, attemptNo, body }), 'utf8').digest('hex');
}
