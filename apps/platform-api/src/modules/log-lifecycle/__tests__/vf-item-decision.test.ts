import { readFileSync } from 'node:fs';

import { describe, expect, expectTypeOf, it } from 'vitest';

import { defined } from '../../../test-support/defined.js';
import { hasTypedHandler, type WireDrift } from '../../menu-dispatch/types.js';
import {
  isVfDefectDecision, judgeVfDecision, parseVfDecisionInput, vfDecisionDigest, vfDecisionReasonFor, readVfDecisionClass,
  type VfDecisionInput, type VfDecisionReceipt,
} from '../domain/vf-item-decision.js';
import { logLifecycleContribution } from '../index.js';
import type { vfItemDecisionAction } from '../vf-item-decision-action.js';

it('infers the complete VF decision receipt from the action factory', () => {
  type Result = Awaited<ReturnType<ReturnType<typeof vfItemDecisionAction>['handle']>>;
  expectTypeOf<WireDrift<{ data: VfDecisionReceipt; version: null }, Result>>().toBeNever();
});

it('registers the typed VF item decision handler', () => {
  // Contribution construction only wires dependencies. It does not query the database.
  const { actions } = logLifecycleContribution({ db: {}, checkService: {} } as never);
  const decision = defined(actions?.find(({ spec }) => spec.id === 'logLifecycle.itemDecide'));
  expect(hasTypedHandler(decision)).toBe(true);
});

// VF examples/synthetic-review/review-decision.json and review-receipt-recorded.json.
// The VF example uses synthetic IDs. AP feeds canonical UUIDs for its request, actor and decision.
const vector = {
  itemId: 'item-001',
  verdictRevision: 'synthetic-v1',
  snapshotDigest: '0d5884c50a081ee307aedbb79ae8cd071c07dda40f33581c51ca7ba32deefcfb',
  claimDigest: 'e0172c75817a7e6845eb19c731d4d46daf7319896e32da2e02d2a68e64831ce8',
  membershipDigest: 'd5a2e4d0bc3a10310bb77f45f2b0e1c64ebfe5eead4409fc3687807de7b6620c',
  evidenceDigest: 'cc3457d1d8e1e39cfdb98ccaf64ab244506b03a440e43a0b1758d775d26eac06',
  ruleDigest: '8ac6c12bc5cf3c22196582bc93d2e2e0022e8c152af2bc85eb19716d20d7790a',
  reason: 'Synthetic contract example only; this is not a user decision.',
  choice: 'confirm',
  expectedVersion: 0,
} as const;
const input: VfDecisionInput = { ...vector, requestId: '150876a3-aba2-4b2e-991b-3f7d155901df' };

const { vectors: reasonVectors } = JSON.parse(readFileSync(new URL(
  '../../../../../../packages/sdk/contract-schemas/fixtures/vf-apply-reason-vectors.json',
  import.meta.url,
), 'utf8')) as { vectors: { text: string; vfRefuses: boolean; apRefuses: boolean; why: string }[] };

describe('VF item decision input', () => {
  it.each(reasonVectors)('applies the shared reason contract: $why', ({ text, vfRefuses, apRefuses }) => {
    if (vfRefuses) expect(apRefuses).toBe(true);
    const parsed = parseVfDecisionInput({ ...input, reason: text });
    expect(!parsed.success).toBe(apRefuses);
    if (!parsed.success) expect(parsed.fields).toEqual([{ path: ['reason'], code: expect.any(String) }]);
  });

  it('normalizes the UUID and preserves a canonical reason at the limit', () => {
    const reason = '가'.repeat(1_000);
    expect(parseVfDecisionInput({ ...input, requestId: input.requestId.toUpperCase(), reason }))
      .toEqual({ success: true, data: { ...input, reason } });
  });

  it.each([
    ['reason', '', 'required'],
    ['reason', 'a'.repeat(1_001), 'too_long'],
    ['reason', ' a ', 'malformed'],
    ['reason', 'a\n', 'malformed'],
    ['reason', 'a\r', 'malformed'],
    ['reason', 'a\t', 'malformed'],
    ['reason', 'a\u2028b', 'malformed'],
    ['reason', 'a\ud800', 'malformed'],
    ['reason', '-----BEGIN PRIVATE KEY-----', 'secret_detected'],
    ['itemId', 'a'.repeat(201), 'too_long'],
    ['verdictRevision', 'a'.repeat(201), 'too_long'],
    ['claimDigest', 'A'.repeat(64), 'malformed'],
    ['expectedVersion', -1, 'malformed'],
    ['expectedVersion', 0.5, 'malformed'],
    ['expectedVersion', Number.MAX_SAFE_INTEGER + 1, 'malformed'],
    ['choice', 'approved', 'malformed'],
    ['actorId', 'injected', 'unexpected_field'],
  ])('refuses %s (%#)', (field, value, code) => {
    expect(parseVfDecisionInput({ ...input, [field]: value })).toEqual({
      success: false, fields: [{ path: [field], code }],
    });
  });
});

describe('VF decision digest', () => {
  it('matches the cross-language digest without submitted_at or a version-zero predecessor', () => {
    expect(vfDecisionDigest({ ...vector, requestId: 'synthetic-run-001' }, {
      decisionId: 'synthetic-decision-001', actorId: 'synthetic-reviewer', previousDecisionId: null,
    })).toBe('8689fc64998d90f4e2efb3451b4b000f9918644411c966c063d4274389aa9031');
  });

  it('includes supersedes_decision_id in the version-2 decision digest', () => {
    const submission = { ...vector, requestId: 'synthetic-run-001', expectedVersion: 1, choice: 'reject' } as const;
    const identity = { decisionId: 'synthetic-decision-002', actorId: 'synthetic-reviewer' };
    expect(vfDecisionDigest(submission, { ...identity, previousDecisionId: 'synthetic-decision-001' }))
      .toBe('fdc1b77a0570e1efb816933a4c7cb70190f92ea019f2541376c5870649d002ef');
    expect(vfDecisionDigest(submission, { ...identity, previousDecisionId: null }))
      .toBe('a262e5ad2bd9224a06d963e93c80029ce9523020b07202d2a0acf983c79ad6e8');
  });
});

describe('VF decision precedence after ID admission', () => {
  const item = { ...vector, reviewState: 'decidable' };
  it('judges hold before stale binding and stale version', () => {
    expect(judgeVfDecision(input, { ...item, reviewState: 'hold', ruleDigest: 'changed' }, 1))
      .toEqual({ path: ['itemId'], code: 'item_not_decidable' });
  });

  it('judges stale binding before stale version', () => {
    expect(judgeVfDecision(input, { ...item, verdictRevision: 'next' }, 1))
      .toEqual({ path: ['verdictRevision'], code: 'binding_stale' });
  });

  it('judges the pointer version after accepting the binding', () => {
    expect(judgeVfDecision(input, item, 1)).toEqual({ path: ['expectedVersion'], code: 'supersedes_mismatch' });
    expect(judgeVfDecision(input, item, 0)).toBeNull();
  });
});


describe('VF decision classes (#3933)', () => {
  const { choice: _choice, ...base } = input;

  it.each([
    ['defect', 'confirm'], ['practice', 'reject'], ['false_positive', 'reject'], ['close_unverified', 'close_unverified'],
  ] as const)('maps %s to VF %s before hashing', (classification, choice) => {
    const result = parseVfDecisionInput({ ...base, classification });
    expect(result).toMatchObject({ success: true, data: { choice, classification } });
    if (!result.success) return;
    const identity = { decisionId: 'synthetic-decision-001', actorId: 'synthetic-reviewer', previousDecisionId: null };
    expect(vfDecisionDigest({ ...result.data, reason: base.reason }, identity))
      .toBe(vfDecisionDigest({ ...base, choice }, identity));
  });

  it.each([
    ['practice', 'practice', false, '추천과 같음'],
    ['false_positive', 'practice', false, null],
    ['practice', undefined, false, null],
    ['close_unverified', 'practice', false, null],
    ['practice', 'practice', true, null],
  ] as const)('resolves omitted reason for %s with recommendation %s and vendor closure %s',
    (classification, recommendation, closesVendorCheck, expected) => {
      const result = parseVfDecisionInput({ ...base, classification, reason: undefined });
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(vfDecisionReasonFor(result.data, recommendation, { closesVendorCheck })).toBe(expected);
      expect(vfDecisionReasonFor({ ...result.data, reason: base.reason }, recommendation, { closesVendorCheck })).toBe(base.reason);
    },
  );

  it.each([
    ['confirm', null, 'defect_candidate', true], ['confirm', null, 'review_candidate', false], ['confirm', null, null, false],
    ['confirm', 'defect', 'review_candidate', true], ['reject', null, 'defect_candidate', false], ['reject', 'practice', 'defect_candidate', false],
    ['reject', 'false_positive', 'defect_candidate', false], ['close_unverified', null, 'defect_candidate', false],
    ['close_unverified', 'close_unverified', 'defect_candidate', false],
  ] as const)('isVfDefectDecision(%s, class %s, item kind at its revision %s) is %s', (choice, classification, kindAtDecision, expected) => {
    expect(isVfDefectDecision({ choice, classification }, kindAtDecision)).toBe(expected);
  });

  it('distinguishes a legacy reject from both explicit non-defect classes', () => {
    expect(readVfDecisionClass({ choice: 'reject', classification: null })).toBe('legacy_reject');
    expect(readVfDecisionClass({ choice: 'reject', classification: 'practice' })).toBe('practice');
    expect(readVfDecisionClass({ choice: 'reject', classification: 'false_positive' })).toBe('false_positive');
  });
});
