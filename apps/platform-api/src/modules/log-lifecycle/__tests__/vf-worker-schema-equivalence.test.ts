import { vfFollowupClaimInputSchema, vfFollowupHeartbeatInputSchema, vfFollowupResultInputSchema, vfReviewSnapshotInputSchema } from '@ap/contract-schemas';
import { VF_LOG_REF_ROLES, VF_RECOMMENDATION_CLASSES, VF_REVIEW_KINDS, VF_REVIEW_STATES, type VfRecommendationClass, type VfReviewKind, type VfReviewState } from '@ap/feature-shared';
import { describe, expect, expectTypeOf, it } from 'vitest';

import { parseVfFollowupClaim, parseVfFollowupHeartbeat, parseVfFollowupResult, type VfFollowupResultInput } from '../domain/vf-followup-worker-input.js';
import { parseVfReviewSnapshot, type VfReviewSnapshotBody } from '../domain/vf-review-snapshot.js';

const digest = 'a'.repeat(64);
const id = '5f56a27f-3f14-44e1-9a2a-7839445a4728';
const ref = { artifactId: 'report', sha256: digest, mediaType: 'application/json', locator: 'artifact:report', contentClass: 'synthetic' };
const apply = { attemptNo: 1, outcome: 'succeeded', decisionSetDigest: digest, exportDigest: digest, reportRef: ref };
const unchanged = { attemptNo: 1, outcome: 'unchanged', verdictRevision: 'rev:1' };
const failed = { attemptNo: 1, outcome: 'failed', failureCode: 'MissingArtifact' };
const item = {
  itemId: 'item:1', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable',
  checkIds: ['R1'], memberCount: 1, claimDigest: digest, membershipDigest: digest, evidenceDigest: digest,
  ruleDigest: digest, contentRef: ref, membersRef: ref, evidenceRefs: [ref],
};
const snapshot = { schemaVersion: 1, verdictRevision: 'rev:1', snapshotDigest: digest, items: [item] };
// The #3933 item additions: recommendation, stable key and log references.
const recommendation = {
  recommendedClass: 'defect',
  rationale: 'Threshold exceeded in three steps.',
  similarCases: [
    { kind: 'vf_item', requestId: id, itemId: 'item:9' },
    { kind: 'knowledge_item', itemId: id },
  ],
  checks: [{ checkId: 'R1', expected: 'below 5', observed: '7' }],
};
const stableKey = { checkId: 'EQ-0123', target: 'Module3/LotChange' };
const logRef = { fileRef: '3d2f#20261208_14.txt', lineRange: { start: 48211, end: 48213 }, role: 'defect' };
const withItem = (entry: Record<string, unknown>) => ({ ...snapshot, items: [{ ...item, ...entry }] });

const secret = 'secret:synthetic';
const referenceSecrets = {
  artifactId: secret,
  mediaType: 'application/AKIA' + 'A'.repeat(16),
  locator: 'artifact:' + secret,
};
const remerge = { followupId: id, attemptNo: 1, baseVerdictRevision: 'rev:0' };

type Case = [label: string, body: unknown, accepted: boolean];
type ServerOnlyCase = [label: string, body: unknown, path: (string | number)[], code: 'secret_detected'];
// The server's Zod is 3 and the SDK's is 4, so the SDK output type is read from the schema type itself.
type SdkOutput<T> = T extends { _output: infer O } ? O : never;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

const suites: {
  name: string;
  server: (body: unknown) => { success: boolean; fields?: { path: (string | number)[]; code: string }[] };
  cases: Case[];
  serverOnly?: ServerOnlyCase[];
  sdk: { safeParse: (body: unknown) => { success: boolean } };
}[] = [
  {
    name: 'claim', server: parseVfFollowupClaim, sdk: vfFollowupClaimInputSchema,
    cases: [
      ['unprofiled', {}, true],
      ['exact profile references', { engineProfiles: ['engine-a', ' engine-a '] }, true],
      ['unknown claim field', { other: true }, true],
      ['queue-only worker identity', { engineProfiles: ['engine-a'], worker: { kind: 'vf' } }, true],
      ['provenance declaration', { decisionProvenance: true }, true],
      ['carried decision declaration', { carriedDecisions: true }, true],
      ['non-true declarations read as undeclared', { carriedDecisions: false, decisionProvenance: 'true' }, true],
      ['declaration does not excuse a malformed profile list', { engineProfiles: [], carriedDecisions: true }, false],
      ['empty profile list', { engineProfiles: [] }, false],
      ['duplicate profile', { engineProfiles: ['engine-a', 'engine-a'] }, false],
      ['oversized profile list', { engineProfiles: Array.from({ length: 21 }, (_, i) => String(i)) }, false],
      ['oversized reference', { engineProfiles: ['😀'.repeat(201)] }, false],
      ['null list', { engineProfiles: null }, false],
      ['NUL reference', { engineProfiles: ['engine\0a'] }, false],
      ['lone surrogate', { engineProfiles: ['engine\ud800a'] }, false],
      ['non-object body', [], false],
    ],
  },
  {
    name: 'heartbeat', server: parseVfFollowupHeartbeat, sdk: vfFollowupHeartbeatInputSchema,
    cases: [
      ['attempt one', { attemptNo: 1 }, true],
      ['largest safe attempt', { attemptNo: Number.MAX_SAFE_INTEGER }, true],
      ['missing attempt', {}, false],
      ['numeric string', { attemptNo: '1' }, false],
      ['unsafe attempt', { attemptNo: Number.MAX_SAFE_INTEGER + 1 }, false],
      ['zero attempt', { attemptNo: 0 }, false],
      ['extra key', { attemptNo: 1, other: true }, false],
    ],
  },
  {
    name: 'result', server: parseVfFollowupResult, sdk: vfFollowupResultInputSchema,
    cases: [
      ['applied', apply, true],
      ['unchanged', unchanged, true],
      ['failed', failed, true],
      ['foreign outcome', { ...failed, outcome: 'cancelled' }, false],
      ['cross-outcome field', { ...unchanged, exportDigest: digest }, false],
      ['missing report', { ...apply, reportRef: undefined }, false],
      ['uppercase digest', { ...apply, exportDigest: digest.toUpperCase() }, false],
      ['digest with trailing newline', { ...apply, exportDigest: digest + '\n' }, false],
      ['HTTP locator', { ...apply, reportRef: { ...ref, locator: 'https://example.com' } }, false],
      ['MIME and locator at their character limits', {
        ...apply, reportRef: { ...ref, mediaType: 'text/' + 'a'.repeat(95), locator: 'artifact:' + 'a'.repeat(200) },
      }, true],
      ['MIME parameters', { ...apply, reportRef: { ...ref, mediaType: 'text/plain;charset=utf-8' } }, false],
      ['MIME over 100 characters', { ...apply, reportRef: { ...ref, mediaType: 'text/' + 'a'.repeat(96) } }, false],
      ['locator with a path segment', { ...apply, reportRef: { ...ref, locator: 'artifact:report/path' } }, false],
      ['locator over 209 characters', { ...apply, reportRef: { ...ref, locator: 'artifact:' + 'a'.repeat(201) } }, false],
      ['reversed lines', { ...apply, reportRef: { ...ref, lineRange: { start: 2, end: 1 } } }, false],
      ['failure code over 200 characters', { ...failed, failureCode: 'a'.repeat(201) }, false],
    ],
    serverOnly: [
      ...Object.entries(referenceSecrets).map(([field, value]): ServerOnlyCase => [
        `reportRef.${field} secret`, { ...apply, reportRef: { ...ref, [field]: value } }, ['reportRef', field], 'secret_detected',
      ]),
      ['verdictRevision secret', { ...unchanged, verdictRevision: secret }, ['verdictRevision'], 'secret_detected'],
      ['failureCode secret', { ...failed, failureCode: secret }, ['failureCode'], 'secret_detected'],
    ],
  },
  {
    name: 'snapshot', server: parseVfReviewSnapshot, sdk: vfReviewSnapshotInputSchema,
    cases: [
      ['first snapshot with items', snapshot, true],
      ['curated item title', withItem({ title: '검수 항목  Δ' }), true],
      ['title at the code point limit', withItem({ title: '😀'.repeat(160) }), true],
      ['title over the code point limit', withItem({ title: '😀'.repeat(161) }), false],
      ['non-string title', withItem({ title: 42 }), false],
      ['null title', withItem({ title: null }), false],
      ['empty title', withItem({ title: '' }), false],
      ['blank title', withItem({ title: '   ' }), false],
      ['title with leading whitespace', withItem({ title: ' label' }), false],
      ['title with trailing Unicode whitespace', withItem({ title: 'label\u00a0' }), false],
      ['title with a leading BOM', withItem({ title: '\ufefflabel' }), false],
      ['title with a trailing BOM', withItem({ title: 'label\ufeff' }), false],
      ['title with a control', withItem({ title: 'label\u007fhidden' }), false],
      ['title with a line break', withItem({ title: 'label\nnext' }), false],
      ['title with a line separator', withItem({ title: 'label\u2028next' }), false],
      ['title with a paragraph separator', withItem({ title: 'label\u2029next' }), false],
      ['title with a lone surrogate', withItem({ title: 'label\ud800' }), false],
      ['legacy item without reviewKind', withItem({ reviewKind: undefined }), true],
      ['item with recommendation, stable key and log references', { ...snapshot, items: [{ ...item, recommendation, stableKey, logRefs: [logRef] }] }, true],
      ['empty recommendation excerpt fields', withItem({ recommendation: { ...recommendation, rationale: '', checks: [{ checkId: 'R1', expected: '', observed: '' }] } }), true],
      ...VF_RECOMMENDATION_CLASSES.map((recommendedClass): Case => [
        `recommendedClass ${recommendedClass}`, withItem({ recommendation: { recommendedClass } }), true,
      ]),
      ...VF_LOG_REF_ROLES.map((role): Case => [`logRef role ${role}`, withItem({ logRefs: [{ ...logRef, role }] }), true]),
      ['k2 field limits in code points', withItem({
        stableKey: { checkId: 'EQ-0123', target: '😀'.repeat(200) },
        recommendation: {
          recommendedClass: 'practice', rationale: '😀'.repeat(600),
          similarCases: Array.from({ length: 3 }, () => ({ kind: 'knowledge_item', itemId: id })),
          checks: Array.from({ length: 10 }, (_, i) => ({ checkId: 'R' + i, expected: 'a'.repeat(120), observed: 'b'.repeat(120) })),
        },
        logRefs: Array.from({ length: 10 }, (_, i) => ({ ...logRef, fileRef: 'f'.repeat(1023) + i })),
      }), true],
      ['unknown reviewKind', withItem({ reviewKind: 'defect' }), false],
      ['recommendation without class', withItem({ recommendation: { rationale: 'x' } }), false],
      ['unknown recommendedClass', withItem({ recommendation: { ...recommendation, recommendedClass: 'legacy_reject' } }), false],
      ['recommendation with unknown key', withItem({ recommendation: { ...recommendation, confidence: 0.9 } }), false],
      ['rationale over 600 code points', withItem({ recommendation: { ...recommendation, rationale: '😀'.repeat(601) } }), false],
      ['check excerpt over 120 code points', withItem({ recommendation: { ...recommendation, checks: [{ checkId: 'R1', observed: 'a'.repeat(121) }] } }), false],
      ['recommendation check without checkId', withItem({ recommendation: { ...recommendation, checks: [{ expected: 'x' }] } }), false],
      ['recommendation check with an unknown key', withItem({ recommendation: { ...recommendation, checks: [{ checkId: 'R1', severity: 'high' }] } }), false],
      ['over 10 recommendation checks', withItem({ recommendation: { ...recommendation, checks: Array.from({ length: 11 }, (_, i) => ({ checkId: 'R' + i })) } }), false],
      ['over 3 similar cases', withItem({ recommendation: { ...recommendation, similarCases: Array.from({ length: 4 }, () => ({ kind: 'knowledge_item', itemId: id })) } }), false],
      ['unknown similar case kind', withItem({ recommendation: { ...recommendation, similarCases: [{ kind: 'issue', itemId: id }] } }), false],
      ['vf_item similar case without request', withItem({ recommendation: { ...recommendation, similarCases: [{ kind: 'vf_item', itemId: 'item:9' }] } }), false],
      ['knowledge similar case with a non-UUID ID', withItem({ recommendation: { ...recommendation, similarCases: [{ kind: 'knowledge_item', itemId: 'item:9' }] } }), false],
      ['similar case with unknown key', withItem({ recommendation: { ...recommendation, similarCases: [{ kind: 'knowledge_item', itemId: id, score: 1 }] } }), false],
      ['stable key without target', withItem({ stableKey: { checkId: 'EQ-0123' } }), false],
      ['stable key target empty', withItem({ stableKey: { ...stableKey, target: '' } }), false],
      ['stable key target over 200 code points', withItem({ stableKey: { ...stableKey, target: '😀'.repeat(201) } }), false],
      ['stable key target with the key separator', withItem({ stableKey: { ...stableKey, target: 'a|b' } }), false],
      ['stable key target with a line break', withItem({ stableKey: { ...stableKey, target: 'a\nb' } }), false],
      // Both edges of the artifact's control class `\u0000-\u001f\u007f-\u009f\u2028\u2029`, equal to the server's `[\p{Cc}\p{Zl}\p{Zp}]`.
      ...['\u007f', '\u0085', '\u009f', '\u2029'].map((control): Case => [
        `stable key target with U+${control.charCodeAt(0).toString(16).padStart(4, '0')}`, withItem({ stableKey: { ...stableKey, target: 'a' + control + 'b' } }), false,
      ]),
      ['stable key target with a non-breaking space (outside the class)', withItem({ stableKey: { ...stableKey, target: 'a\u00a0b' } }), true],
      ['stable key with unknown key', withItem({ stableKey: { ...stableKey, scope: 'x' } }), false],
      ['stable keys sharing a check ID with different targets', {
        ...snapshot, items: [
          { ...item, stableKey }, { ...item, stableKey: { ...stableKey, target: 'Module4/LotChange' }, itemId: 'item:2', checkIds: ['R2'] },
        ],
      }, true],
      ['stable keys sharing a target with different check IDs', {
        ...snapshot, items: [
          { ...item, stableKey }, { ...item, stableKey: { ...stableKey, checkId: 'EQ-0124' }, itemId: 'item:2', checkIds: ['R2'] },
        ],
      }, true],
      ['duplicate stable key', {
        ...snapshot, items: [
          { ...item, recommendation, stableKey, logRefs: [logRef] },
          { ...item, recommendation, stableKey, itemId: 'item:2', checkIds: ['R2'] },
        ],
      }, false],
      ['over 10 log references', withItem({ logRefs: Array.from({ length: 11 }, () => logRef) }), false],
      ['log reference without role', withItem({ logRefs: [{ fileRef: logRef.fileRef, lineRange: logRef.lineRange }] }), false],
      ['unknown log reference role', withItem({ logRefs: [{ ...logRef, role: 'cause' }] }), false],
      ['log reference without line range', withItem({ logRefs: [{ fileRef: logRef.fileRef, role: 'defect' }] }), false],
      ['log reference with a reversed line range', withItem({ logRefs: [{ ...logRef, lineRange: { start: 2, end: 1 } }] }), false],
      ['log reference with an extra line range key', withItem({ logRefs: [{ ...logRef, lineRange: { start: 1, end: 1, unit: 'line' } }] }), false],
      ['log reference with an unknown key', withItem({ logRefs: [{ ...logRef, note: 'x' }] }), false],
      ['empty file reference', withItem({ logRefs: [{ ...logRef, fileRef: '' }] }), false],
      ['file reference over 1024 code points', withItem({ logRefs: [{ ...logRef, fileRef: 'f'.repeat(1025) }] }), false],
      ['file reference with a line break', withItem({ logRefs: [{ ...logRef, fileRef: 'a\nb' }] }), false],
      ['file reference with U+0085', withItem({ logRefs: [{ ...logRef, fileRef: 'a\u0085b' }] }), false],
      ['file reference with U+009F', withItem({ logRefs: [{ ...logRef, fileRef: 'a\u009fb' }] }), false],
      ['file reference with NUL', withItem({ logRefs: [{ ...logRef, fileRef: 'a\0b' }] }), false],
      ['rationale with a line break', withItem({ recommendation: { ...recommendation, rationale: 'a\nb' } }), false],
      ['rationale with a lone surrogate', withItem({ recommendation: { ...recommendation, rationale: 'a\ud800b' } }), false],
      ['empty first snapshot', { ...snapshot, items: [] }, true],
      ...VF_REVIEW_KINDS.map((reviewKind): Case => [
        `reviewKind ${reviewKind}`, { ...snapshot, items: [{ ...item, reviewKind }] }, true,
      ]),
      ...VF_REVIEW_STATES.map((reviewState): Case => [
        `reviewState ${reviewState}`, {
          ...snapshot, items: [{ ...item, reviewState, ...(reviewState === 'hold' ? { holdReasonCode: 'waiting' } : {}) }],
        }, true,
      ]),
      ['remerge with held group and uppercase row ID', {
        ...snapshot,
        items: [{ ...item, itemKind: 'group', memberCount: 2, reviewKind: 'review_candidate', reviewState: 'hold', holdReasonCode: 'waiting', ruleResultIds: [id.toUpperCase()] }],
        remerge: { followupId: id.toUpperCase(), attemptNo: 1, baseVerdictRevision: 'rev:0' },
      }, true],
      ['unsupported version', { ...snapshot, schemaVersion: 2 }, false],
      ['incomplete remerge', { ...snapshot, remerge: { followupId: id, attemptNo: 1 } }, false],
      ['duplicate item IDs with different data', { ...snapshot, items: [item, { ...item, checkIds: ['R2'] }] }, false],
      ['over 500 items', { ...snapshot, items: Array.from({ length: 501 }, (_, i) => ({ ...item, itemId: 'i' + i })) }, false],
      ['hold without reason', { ...snapshot, items: [{ ...item, reviewState: 'hold' }] }, false],
      ['decidable with hold reason', { ...snapshot, items: [{ ...item, holdReasonCode: 'waiting' }] }, false],
      ['one-member group', { ...snapshot, items: [{ ...item, itemKind: 'group' }] }, false],
      ['two-member single', { ...snapshot, items: [{ ...item, memberCount: 2 }] }, false],
      ['duplicate check IDs', { ...snapshot, items: [{ ...item, checkIds: ['R1', 'R1'] }] }, false],
      ['duplicate row UUIDs by case', { ...snapshot, items: [{ ...item, ruleResultIds: [id, id.toUpperCase()] }] }, false],
      ['missing evidence', { ...snapshot, items: [{ ...item, evidenceRefs: [] }] }, false],
      ['nested unknown key', { ...snapshot, items: [{ ...item, excerpt: 'raw text' }] }, false],
    ],
    serverOnly: [
      ['title secret', withItem({ title: 'auth_token:synthetic' }), ['items', 0, 'title'], 'secret_detected'],
      ['verdictRevision secret', { ...snapshot, verdictRevision: secret }, ['verdictRevision'], 'secret_detected'],
      ['remerge.baseVerdictRevision secret', { ...snapshot, remerge: { ...remerge, baseVerdictRevision: secret } }, ['remerge', 'baseVerdictRevision'], 'secret_detected'],
      ['itemId secret', { ...snapshot, items: [{ ...item, itemId: secret }] }, ['items', 0, 'itemId'], 'secret_detected'],
      ['holdReasonCode secret', { ...snapshot, items: [{ ...item, reviewState: 'hold', holdReasonCode: secret }] }, ['items', 0, 'holdReasonCode'], 'secret_detected'],
      ['candidateReasonCode secret', { ...snapshot, items: [{ ...item, candidateReasonCode: secret }] }, ['items', 0, 'candidateReasonCode'], 'secret_detected'],
      ['checkIds entry secret', { ...snapshot, items: [{ ...item, checkIds: [secret] }] }, ['items', 0, 'checkIds', 0], 'secret_detected'],
      ...Object.entries(referenceSecrets).flatMap(([field, value]): ServerOnlyCase[] => {
        const secretRef = { ...ref, [field]: value };
        return [
          ...(['contentRef', 'membersRef'] as const).map((key): ServerOnlyCase => [
            `${key}.${field} secret`, { ...snapshot, items: [{ ...item, [key]: secretRef }] }, ['items', 0, key, field], 'secret_detected',
          ]),
          [`evidenceRefs[0].${field} secret`, { ...snapshot, items: [{ ...item, evidenceRefs: [secretRef] }] }, ['items', 0, 'evidenceRefs', 0, field], 'secret_detected'],
        ];
      }),
      ['stableKey.target secret', withItem({ stableKey: { ...stableKey, target: secret } }), ['items', 0, 'stableKey', 'target'], 'secret_detected'],
      ['stableKey.checkId secret', withItem({ stableKey: { ...stableKey, checkId: secret } }), ['items', 0, 'stableKey', 'checkId'], 'secret_detected'],
      ['recommendation.checks[0].checkId secret', withItem({ recommendation: { ...recommendation, checks: [{ checkId: secret, expected: 'x' }] } }), ['items', 0, 'recommendation', 'checks', 0, 'checkId'], 'secret_detected'],
      ['recommendation.similarCases[0].itemId secret', withItem({ recommendation: { ...recommendation, similarCases: [{ kind: 'vf_item', requestId: id, itemId: secret }] } }), ['items', 0, 'recommendation', 'similarCases', 0, 'itemId'], 'secret_detected'],
      ['recommendation.rationale secret', withItem({ recommendation: { ...recommendation, rationale: secret } }), ['items', 0, 'recommendation', 'rationale'], 'secret_detected'],
      ['recommendation.rationale with a VF apply-claim pattern only', withItem({ recommendation: { ...recommendation, rationale: 'ap_abcdefghijklmnop' } }), ['items', 0, 'recommendation', 'rationale'], 'secret_detected'],
      ['recommendation.checks[0].expected secret', withItem({ recommendation: { ...recommendation, checks: [{ checkId: 'R1', expected: secret }] } }), ['items', 0, 'recommendation', 'checks', 0, 'expected'], 'secret_detected'],
      ['recommendation.checks[0].observed secret', withItem({ recommendation: { ...recommendation, checks: [{ checkId: 'R1', observed: secret }] } }), ['items', 0, 'recommendation', 'checks', 0, 'observed'], 'secret_detected'],
      ['logRefs[0].fileRef secret', withItem({ logRefs: [{ ...logRef, fileRef: secret }] }), ['items', 0, 'logRefs', 0, 'fileRef'], 'secret_detected'],
    ],
  },
];

describe.each(suites)('VF $name input schema equivalence', ({ server, sdk, cases, serverOnly }) => {
  it.each(cases)('%s', (_label, body, accepted) => {
    expect(server(body).success).toBe(accepted);
    expect(sdk.safeParse(body).success).toBe(accepted);
  });
  if (serverOnly) {
    it.each(serverOnly)('server-only refusal: %s', (_label, body, path, code) => {
      expect(sdk.safeParse(body).success).toBe(true);
      expect(server(body)).toMatchObject({ success: false, fields: [{ path, code }] });
    });
  }
});

it('keeps the SDK snapshot vocabulary equal to feature-shared', () => {
  const item = vfReviewSnapshotInputSchema.shape.items.element.shape;
  const reviewKindField = item.reviewKind.unwrap();
  const recommendedClass = item.recommendation.unwrap().shape.recommendedClass;
  const role = item.logRefs.unwrap().element.shape.role;
  expectTypeOf<typeof reviewKindField.options[number]>().toEqualTypeOf<VfReviewKind>();
  expectTypeOf<typeof item.reviewState.options[number]>().toEqualTypeOf<VfReviewState>();
  expectTypeOf<typeof recommendedClass.options[number]>().toEqualTypeOf<VfRecommendationClass>();
  expectTypeOf<typeof role.options[number]>().toEqualTypeOf<(typeof VF_LOG_REF_ROLES)[number]>();
  expect([...reviewKindField.options].sort()).toEqual([...VF_REVIEW_KINDS].sort());
  expect([...item.reviewState.options].sort()).toEqual([...VF_REVIEW_STATES].sort());
  expect([...recommendedClass.options].sort()).toEqual([...VF_RECOMMENDATION_CLASSES].sort());
  expect([...role.options].sort()).toEqual([...VF_LOG_REF_ROLES].sort());
});

it('keeps the SDK field set equal to the server body types', () => {
  // Checked by `tsc`: a field added, removed, renamed or made optional on either side fails typecheck.
  expectTypeOf<Equal<SdkOutput<typeof vfReviewSnapshotInputSchema>, VfReviewSnapshotBody>>().toEqualTypeOf<true>();
  expectTypeOf<Equal<SdkOutput<typeof vfFollowupResultInputSchema>, VfFollowupResultInput>>().toEqualTypeOf<true>();
});
