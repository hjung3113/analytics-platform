import { z } from 'zod/v4';
// eslint-disable-next-line ap/no-relative-package-escape -- Emit the shared worker grammar beside the private runtime schemas.
import { VALIDATION_WORKER_KIND, VALIDATION_WORKER_KIND_MAX, VALIDATION_WORKER_NAME_MAX } from '../../contracts/src/worker-identity.ts';
import { sha256Schema } from './values.ts';

export { VALIDATION_WORKER_KIND, VALIDATION_WORKER_KIND_MAX, VALIDATION_WORKER_NAME_MAX };

// Validation request queue, worker REST, `v0` (ADR-0117, #1445). PROVISIONAL: shapes, limits and error codes may change
// without compatibility until a first real worker pins them. Token-only: `Authorization: Bearer ap_…` with the scope
// `validation.worker` (service token); a login session or a token without the scope is 403 `permission.denied`.
//   POST /api/v1/validation-queue/claim                       -> 200 claim response | 204 (nothing claimable now) | 422
//     body `validationClaimInputSchema` (#3521): `engineProfiles` takes only requests of those engine profiles; absent = only
//     requests without an engine profile.
//   POST /api/v1/validation-queue/requests/:id/heartbeat      -> 200 | 409 `queue.lease_lost`
//   POST /api/v1/validation-queue/requests/:id/result         -> 200 | 409 `conflict.stale_write` | 409 `queue.lease_lost` | 422
//   POST /api/v1/validation-queue/requests/:id/fail           -> 200 | 409 `conflict.stale_write` | 409 `queue.lease_lost`
// The server computes the verdict from the rule results; the worker sends no verdict, and the body has no field for an AI
// opinion. A result is idempotent by (request, attemptNo, result digest): the same body again answers the same 200, a
// different body for the same attempt is 409. Runtime-only (not expressible here): size limits of the text fields and the
// excerpt total (256 KB), refusal of control characters and token / secret patterns (422 `validation.failed`, field
// codes `too_long`, `too_many`, `secret_detected`, `not_in_sample`, `duplicate`, `excerpt_total_too_large`), and that
// every evidence `fileRef` is one of the Round's sample files.

export const VALIDATION_QUEUE_VERSION = 'v0';
export const VALIDATION_QUEUE_ERROR_CODES = ['queue.lease_lost', 'conflict.stale_write', 'permission.denied', 'validation.failed'] as const;

const uuid = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/);
const instant = z.iso.datetime({ offset: true });
const attemptNo = z.number().int().min(1).max(1000);

export const ruleResultValueSchema = z.enum(['PASS', 'FAIL', 'WARN', 'NOT_CHECKED', 'SKIPPED', 'NOT_APPLICABLE', 'ERROR']);
export const verdictSchema = z.enum(['pass', 'fail', 'incomplete']);

/** 근거 위치 (EvidenceRef): the one evidence type: file, line, file hash; `excerpt` is the optional short log text. */
export const evidenceInputSchema = z.strictObject({
  fileRef: z.string().min(1).max(1024),
  line: z.number().int().min(1),
  fileSha256: sha256Schema,
  excerpt: z.string().max(2000).nullable().optional(),
});

export const ruleResultInputSchema = z.strictObject({
  ruleId: z.string().min(1).max(200),
  result: ruleResultValueSchema,
  required: z.boolean(),
  expected: z.string().max(500).nullable().optional(),
  observed: z.string().max(500).nullable().optional(),
  evidence: z.array(evidenceInputSchema).max(20).nullable().optional(),
});

export const validationResultInputSchema = z.strictObject({
  attemptNo,
  /** The digest of the sample manifest the worker actually used; a mismatch makes the verdict `incomplete`. */
  inputManifestDigest: sha256Schema,
  executorVersion: z.string().max(200).nullable().optional(),
  executorDigest: z.string().max(200).nullable().optional(),
  ruleSetRevision: z.string().max(200).nullable().optional(),
  /** The worker's own summary, stored for reference (<= 4,096 bytes serialised) and never used for the verdict. */
  summary: z.record(z.string(), z.unknown()).nullable().optional(),
  results: z.array(ruleResultInputSchema).max(2000),
});

export const validationResultResponseSchema = z.strictObject({
  requestId: uuid,
  attemptNo,
  state: z.literal('succeeded'),
  verdict: verdictSchema,
  resultDigest: sha256Schema,
  ruleCount: z.number().int().min(0),
});

/** At most this many engine profiles in one claim (#3521). */
export const ENGINE_PROFILES_MAX = 20;
/** Code points of one engine profile reference: the claim entry and the stored `engineProfileRef` of a request or suite. */
export const ENGINE_PROFILE_REF_MAX = 200;
// In Unicode mode, this range matches lone surrogates, while valid pairs are one astral code point.
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
// JSON Schema length counts code points; use the same measure at runtime (rather than UTF-16 units).
const engineProfileRef = z
  .string()
  .refine((value) => value.length > 0 && [...value].length <= ENGINE_PROFILE_REF_MAX)
  .refine((value) => !value.includes('\u0000') && !LONE_SURROGATE.test(value), { message: 'malformed' })
  .meta({
    minLength: 1,
    maxLength: ENGINE_PROFILE_REF_MAX,
    pattern: '^[^\\u0000]*$',
    description: 'Exact engine profile reference. NUL and lone UTF-16 surrogates are invalid.',
  });

/**
 * The claim body (#3521, ADR-0117 amendment 3). `engineProfiles` are the engine profiles the worker runs, compared exactly
 * with the request's `engineProfileRef` (no trimming); absent = only requests without one. Not strict: other fields are
 * ignored by the server, as before the field existed. The server answers a refusal with one field code (`malformed`,
 * `duplicate`, `too_many`, `too_long`).
 */
export const validationClaimInputSchema = z.object({
  worker: z.object({
    kind: z.string().regex(VALIDATION_WORKER_KIND),
    // The server checks the bound after removing controls and trimming.
    name: z.string().refine(value => [...value.replace(/\p{Cc}/gu, '').trim()].length <= VALIDATION_WORKER_NAME_MAX)
      .describe('At most 80 Unicode code points after removing control characters and trimming. Secret detection is server-side.')
      .optional(),
  }).optional(),
  engineProfiles: z
    .array(engineProfileRef)
    .min(1)
    .max(ENGINE_PROFILES_MAX)
    .refine((list) => new Set(list).size === list.length, { message: 'duplicate' })
    .meta({ uniqueItems: true })
    .optional(),
});

/** The decimal path segment uses the claimed sample's order. */
export const validationFileReadOrderSchema = z.string().regex(/^[1-9][0-9]*(?![\s\S])/)
  .refine(value => Number.isSafeInteger(Number(value)));

export const validationFileReadQuerySchema = z.strictObject({
  attemptNo: z.string().regex(/^[1-9][0-9]{0,8}(?![\s\S])/),
});

export const validationHeartbeatInputSchema = z.strictObject({ attemptNo });
export const validationHeartbeatResponseSchema = z.strictObject({ leaseExpiresAt: instant });

export const validationFailInputSchema = z.strictObject({ attemptNo, reason: z.string().max(500).nullable().optional() });
export const validationFailResponseSchema = z.strictObject({ requestId: uuid, attemptNo, state: z.literal('failed') });

const sampleFileSchema = z.strictObject({ fileRef: z.string(), order: z.number().int().min(1), sha256: sha256Schema });
// The request subject (ADR-0117 amendment, #1479): a Round request carries `roundId` (and `suiteRunItemId: null`), a regression suite run
// item request carries `suiteRunItemId` (and `roundId: null`); exactly one is set. `sampleSet` / `sampleManifestDigest` are those of
// whichever subject the request has. A Round request's response is as before plus `suiteRunItemId: null`; the four worker routes are unchanged.
export const validationClaimResponseSchema = z.strictObject({
  request: z
    .strictObject({
      id: uuid,
      roundId: uuid.nullable(),
      suiteRunItemId: uuid.nullable(),
      priority: z.number().int().min(0).max(2),
      immediate: z.boolean(),
      engineProfileRef: z.string().nullable(),
      requestDigest: sha256Schema,
      attemptNo,
      maxAttempts: z.number().int().min(1).max(10),
      sampleSet: z.strictObject({ files: z.array(sampleFileSchema), sourceOwner: z.string() }),
      sampleManifestDigest: sha256Schema,
      specPin: z.unknown().nullable(),
    })
    .refine((r) => (r.roundId === null) !== (r.suiteRunItemId === null), { message: 'exactly one of roundId and suiteRunItemId' }),
  attempt: z.strictObject({ id: uuid, attemptNo }),
  leaseExpiresAt: instant,
});
