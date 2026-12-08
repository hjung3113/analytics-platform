import { createHash } from 'node:crypto';

import { VF_DIGEST_PATTERN, VF_REVIEW_KINDS, VF_REVIEW_STATES, VF_REVISION_MAX_LENGTH, VF_REVISION_PATTERN, VF_SNAPSHOT_MAX_ITEMS } from '@ap/feature-shared';
import { z } from 'zod';

import { UUID_REGEX } from '../../../lib/http-headers.js';
import { canonicalJson } from '../../platform-port/index.js';
import { looksSecret } from '../../../lib/secret-text.js';

export const VF_SNAPSHOT_BODY_LIMIT = 1024 * 1024;
const NORMALIZED_BYTE_LIMIT = 512 * 1024;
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

const itemDigestFields = {
  claimDigest: digest,
  membershipDigest: digest,
  evidenceDigest: digest,
  ruleDigest: digest,
};
export const vfBindingDigestFields = {
  snapshotDigest: digest,
  ...itemDigestFields,
};
export const vfBindingFields = {
  verdictRevision: revision,
  ...vfBindingDigestFields,
};
export const vfItemIdField = identifier;
export const vfReasonCodeField = identifier;
export const vfPositiveInteger = z.number().int('malformed').safe('malformed').positive('malformed');
const workerRowId = z.string().length(36, 'malformed').regex(UUID_REGEX, 'malformed').transform((id) => id.toLowerCase());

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

const reviewItem = z.object({
  itemId: vfItemIdField,
  itemKind: z.enum(['single', 'group']),
  reviewKind: z.enum(VF_REVIEW_KINDS),
  reviewState: z.enum(VF_REVIEW_STATES),
  holdReasonCode: identifier.optional(),
  candidateReasonCode: identifier.optional(),
  checkIds: boundedArray(identifier, CHECK_LIMIT, { min: 1 }),
  memberCount: vfPositiveInteger,
  ...itemDigestFields,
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
});

export type VfArtifactRef = z.infer<typeof vfArtifactRefField>;
export type VfReviewItem = z.infer<typeof reviewItem>;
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
    default:
      return [{ path: error.path, code: 'malformed' }];
  }
}

export function parseVfReviewSnapshot(raw: unknown):
  | { success: true; data: VfReviewSnapshotBody }
  | { success: false; fields: FieldError[] } {
  const parsed = snapshotBody.safeParse(raw);
  if (!parsed.success) return { success: false, fields: parsed.error.issues.flatMap(vfInputFieldErrors) };
  if (Buffer.byteLength(canonicalJson(parsed.data), 'utf8') > NORMALIZED_BYTE_LIMIT) {
    return { success: false, fields: [{ path: [], code: 'too_long' }] };
  }
  return parsed;
}

export function vfSnapshotPayloadDigest(requestId: string, attemptNo: number, body: VfReviewSnapshotBody): string {
  return createHash('sha256').update(canonicalJson({ requestId, attemptNo, body }), 'utf8').digest('hex');
}
