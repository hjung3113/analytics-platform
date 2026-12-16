import { z } from 'zod/v4';

import { validationClaimInputSchema } from './validation-queue.ts';
import { VF_LOG_REF_ROLES, VF_RECOMMENDATION_CLASSES, VF_REVIEW_KINDS, VF_REVIEW_STATES } from './vocab.ts';

// VF worker REST bodies. The server also checks the transport byte caps, secrets, and admission against stored state.
const ID_MAX = 200;
const LOCATOR_MAX = 209;
const MEDIA_TYPE_MAX = 100;
const CHECK_MAX = 100;
const EVIDENCE_MAX = 20;
const RULE_LINK_MAX = 20;
const SNAPSHOT_ITEM_MAX = 500;
const TITLE_MAX = 160;
// The #3933 item additions (#3933 node k2).
const STABLE_TARGET_MAX = 200;
const RATIONALE_MAX = 600;
const CHECK_EXCERPT_MAX = 120;
const RECOMMENDATION_CHECK_MAX = 10;
const SIMILAR_CASE_MAX = 3;
const LOG_REF_MAX = 10;
// The server reads the sample set's file reference bound (`FILE_REF_MAX`, 1024).
const LOG_REF_FILE_REF_MAX = 1024;

const CAPABILITY_DESCRIPTION = 'Capability declaration. Only the boolean true declares it; an absent field or any other value is accepted and leaves it undeclared.';
// `decisionProvenance` is accepted and ignored by the server today; it reads `carriedDecisions` and `engineProfiles`.
const DECISION_PROVENANCE_DESCRIPTION = 'Declaration field. The server accepts this field and ignores it today: it reads `carriedDecisions` and `engineProfiles`. Only the boolean true declares it; an absent field or any other value is accepted and leaves it undeclared.';
/**
 * The body of `POST /vf-followups/claim` (#3525). Not strict, like the queue claim: the server reads `engineProfiles`
 * (the queue claim's rules) and `carriedDecisions`, and ignores every other field. A capability is declared only by the
 * boolean `true`; an absent field or any other value leaves it undeclared and is not refused. JSON Schema cannot state
 * «any other value is accepted and read as undeclared» for these two fields, so the artifact leaves them unconstrained
 * and this comment and each field description carry the rule.
 */
export const vfFollowupClaimInputSchema = z.object({
  engineProfiles: validationClaimInputSchema.shape.engineProfiles,
  decisionProvenance: z.unknown().optional().meta({ description: DECISION_PROVENANCE_DESCRIPTION }),
  carriedDecisions: z.unknown().optional().meta({
    description: `${CAPABILITY_DESCRIPTION} The server reads this declaration: a claim without it does not receive an apply that holds a carried decision.`,
  }),
}).catchall(z.unknown()).meta({
  description: 'Claim body. Not strict: the server reads `engineProfiles` and `carriedDecisions` and ignores every other field.',
});

const identifier = z.string().max(ID_MAX).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*(?![\s\S])/);
const digest = z.string().regex(/^[0-9a-f]{64}(?![\s\S])/);
const rowId = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![\s\S])/);
const positiveInteger = z.int().min(1);

const lineRange = z.strictObject({ start: positiveInteger, end: positiveInteger })
  .refine(({ start, end }) => end >= start, { path: ['end'] });

// One line of plain text without control characters, counted in code points like JSON Schema `maxLength`. The separator
// form also refuses the empty string and `|`, which the server uses to build the stored key `checkId|target`.
// The class is the server's `[\p{Cc}\p{Zl}\p{Zp}]` spelled out: a JSON Schema validator that compiles without the `u`
// flag would read `\p{Cc}` as the letter `p`.
const CONTROL_OR_LINE_CLASS = '\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029';
const LINE_BREAK_OR_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
// In Unicode mode, this range matches lone surrogates, while valid pairs are one astral code point.
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
const ONE_LINE_PATTERN = `^(?![\\s\\S]*[${CONTROL_OR_LINE_CLASS}])`;
const SEPARATOR_FREE_PATTERN = `^(?![\\s\\S]*[|${CONTROL_OR_LINE_CLASS}])`;
const oneLineText = (limit: number, { empty = false, separatorFree = false, description }: { empty?: boolean; separatorFree?: boolean; description?: string }) => {
  const pattern = separatorFree ? SEPARATOR_FREE_PATTERN : ONE_LINE_PATTERN;
  const length = (value: string) => [...value].length;
  return z.string()
    .refine((value) => !LINE_BREAK_OR_CONTROL.test(value) && !LONE_SURROGATE.test(value))
    .refine((value) => (empty || length(value) > 0) && length(value) <= limit && !(separatorFree && value.includes('|')))
    .meta({ minLength: empty ? 0 : 1, maxLength: limit, pattern, description });
};
// Accept astral code points in both Unicode-mode regex engines and engines that match UTF-16 code units.
const WELL_FORMED_TEXT = '(?=(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[^\\uD800-\\uDFFF])+(?![\\s\\S]))';
// The remaining ECMAScript trim characters after the one-line control and line-separator check.
const TITLE_EDGE_WHITESPACE = '\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000\\ufeff';
const titleField = oneLineText(TITLE_MAX, {})
  .refine((value) => value === value.trim())
  .meta({
    minLength: 1,
    maxLength: TITLE_MAX,
    pattern: `${ONE_LINE_PATTERN}${WELL_FORMED_TEXT}[^${TITLE_EDGE_WHITESPACE}](?:[\\s\\S]*[^${TITLE_EDGE_WHITESPACE}])?(?![\\s\\S])`,
    description: 'Optional curated item label, trimmed and preserved exactly. Raw logs, excerpts, artifact text, unapproved content, and secrets are forbidden. The server checks for secrets.',
  });
const artifactRef = z.strictObject({
  artifactId: identifier,
  sha256: digest,
  mediaType: z.string().max(MEDIA_TYPE_MAX).regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+\/[A-Za-z0-9!#$%&'*+.^_`|~-]+(?![\s\S])/),
  locator: z.string().max(LOCATOR_MAX).regex(/^artifact:[A-Za-z0-9][A-Za-z0-9._:-]*(?![\s\S])/),
  contentClass: z.enum(['internal', 'synthetic']),
  lineRange: lineRange.optional(),
});

export const vfFollowupHeartbeatInputSchema = z.strictObject({ attemptNo: positiveInteger });

export const vfFollowupResultInputSchema = z.discriminatedUnion('outcome', [
  vfFollowupHeartbeatInputSchema.extend({
    outcome: z.literal('succeeded'),
    decisionSetDigest: digest,
    exportDigest: digest,
    reportRef: artifactRef,
  }),
  vfFollowupHeartbeatInputSchema.extend({ outcome: z.literal('unchanged'), verdictRevision: identifier }),
  vfFollowupHeartbeatInputSchema.extend({ outcome: z.literal('failed'), failureCode: identifier }),
]);

const EXCERPT_DESCRIPTION = 'Excerpt class free text, one line. The server also refuses secrets in it.';
type StableKey = { checkId: string; target: string };
const uniqueStableKeys = (items: { stableKey?: StableKey }[]): boolean => {
  // The server stores and compares `checkId|target` exactly as given.
  const keys = items.flatMap((item) => (item.stableKey ? [`${item.stableKey.checkId}|${item.stableKey.target}`] : []));
  return new Set(keys).size === keys.length;
};

const similarCase = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('vf_item'), requestId: rowId, itemId: identifier }),
  z.strictObject({ kind: z.literal('knowledge_item'), itemId: rowId }),
]);
const checkExcerpt = oneLineText(CHECK_EXCERPT_MAX, { empty: true, description: EXCERPT_DESCRIPTION });
const recommendation = z.strictObject({
  recommendedClass: z.enum(VF_RECOMMENDATION_CLASSES),
  rationale: oneLineText(RATIONALE_MAX, { empty: true, description: EXCERPT_DESCRIPTION }).optional(),
  similarCases: z.array(similarCase).max(SIMILAR_CASE_MAX).optional(),
  checks: z.array(z.strictObject({ checkId: identifier, expected: checkExcerpt.optional(), observed: checkExcerpt.optional() }))
    .max(RECOMMENDATION_CHECK_MAX)
    .optional(),
});
const stableKey = z.strictObject({
  checkId: identifier,
  target: oneLineText(STABLE_TARGET_MAX, {
    separatorFree: true,
    description: 'Stored as `checkId|target` and compared exactly as given. NUL and lone UTF-16 surrogates are invalid.',
  }),
});
const logRef = z.strictObject({
  fileRef: oneLineText(LOG_REF_FILE_REF_MAX, { description: 'A log file of the item\'s Round (the server checks this). NUL and lone UTF-16 surrogates are invalid.' }),
  lineRange,
  role: z.enum(VF_LOG_REF_ROLES),
});

const reviewItem = z.strictObject({
  itemId: identifier,
  title: titleField.optional(),
  itemKind: z.enum(['single', 'group']),
  reviewKind: z.enum(VF_REVIEW_KINDS).optional(),
  recommendation: recommendation.optional(),
  stableKey: stableKey.optional(),
  logRefs: z.array(logRef).max(LOG_REF_MAX).optional(),
  reviewState: z.enum(VF_REVIEW_STATES),
  holdReasonCode: identifier.optional(),
  candidateReasonCode: identifier.optional(),
  checkIds: z.array(identifier).min(1).max(CHECK_MAX)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'duplicate' })
    .meta({ uniqueItems: true }),
  memberCount: positiveInteger,
  claimDigest: digest,
  membershipDigest: digest,
  evidenceDigest: digest,
  ruleDigest: digest,
  contentRef: artifactRef,
  membersRef: artifactRef,
  evidenceRefs: z.array(artifactRef).min(1).max(EVIDENCE_MAX),
  ruleResultIds: z.array(rowId).max(RULE_LINK_MAX)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, { message: 'duplicate' })
    .meta({ uniqueItems: true })
    .optional(),
})
  .refine((item) => (item.reviewState === 'hold') === (item.holdReasonCode !== undefined), { path: ['holdReasonCode'] })
  .refine((item) => (item.itemKind === 'single') === (item.memberCount === 1), { path: ['memberCount'] })
  .meta({
    allOf: [
      {
        if: { properties: { reviewState: { const: 'hold' } } },
        // `properties` next to `required` keeps a validator that enforces Ajv `strictRequired` compiling; it adds no constraint.
        then: { required: ['holdReasonCode'], properties: { holdReasonCode: {} } },
        else: { not: { required: ['holdReasonCode'], properties: { holdReasonCode: {} } } },
      },
      {
        if: { properties: { itemKind: { const: 'single' } } },
        then: { properties: { memberCount: { const: 1 } } },
        else: { properties: { memberCount: { type: 'integer', minimum: 2 } } },
      },
    ],
  });

export const vfReviewSnapshotInputSchema = z.strictObject({
  schemaVersion: z.literal(1),
  verdictRevision: identifier,
  snapshotDigest: digest,
  items: z.array(reviewItem).max(SNAPSHOT_ITEM_MAX)
    .refine((items) => new Set(items.map((item) => item.itemId)).size === items.length, { message: 'duplicate item ID' })
    .refine(uniqueStableKeys, { message: 'duplicate stable key', path: ['items'] }),
  remerge: z.strictObject({
    followupId: rowId,
    attemptNo: positiveInteger,
    baseVerdictRevision: identifier,
  }).optional(),
});
