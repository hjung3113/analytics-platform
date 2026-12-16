import { describe, expect, expectTypeOf, it } from 'vitest';

import type { vfFollowupRequests } from '../../../db/schema/log-lifecycle.js';
import { builtInMenuContributions } from '../../../menu-contributions.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import {
  applicableVfDecisions, canTransitionVfFollowup, parseVfFollowupCancel, parseVfFollowupCreate,
  vfDecisionSetDigest, VF_REASON_REENTRY_CANCEL_REASON, type VfFollowupResultReceipt,
} from '../domain/vf-followup.js';
import type { VfReviewSnapshotReceipt } from '../domain/vf-review-snapshot.js';
import type { buildLogLifecycleContribution } from '../index.js';

const requestId = '00000000-0000-4000-8000-00000000000a';
const firstId = '00000000-0000-4000-8000-000000000001';
const secondId = '00000000-0000-4000-8000-000000000002';
const digest = 'a'.repeat(64);
const other = 'b'.repeat(64);
const create = { requestId, kind: 'apply', verdictRevision: 'rev-1', decisionSetDigest: digest };
const snapshot = { verdictRevision: 'rev-1', snapshotDigest: digest };
const item = { itemId: 'A', reviewState: 'decidable', claimDigest: digest, membershipDigest: digest, evidenceDigest: digest, ruleDigest: digest } as const;
const decision = { ...item, ...snapshot, decisionId: firstId, decisionVersion: 3, decisionDigest: digest };
const frozen = { itemId: 'A', decisionId: firstId, decisionVersion: 3, decisionDigest: digest };

type FollowupAction = ReturnType<typeof buildLogLifecycleContribution>['actions'][number];
type FollowupResult<Id extends string> = Awaited<ReturnType<Extract<FollowupAction, { spec: { id: Id } }>['handle']>>;

it('keeps the exact create and cancel success types in the Lifecycle contribution', () => {
  expectTypeOf<FollowupResult<'logLifecycle.vfFollowupCreate'>>().toEqualTypeOf<{
    data: {
      followupId: string;
      requestId: string;
      kind: 'apply' | 'remerge';
      state: 'queued';
      verdictRevision: string;
      decisionSetDigest: string | null;
    };
    version: null;
  }>();
  expectTypeOf<FollowupResult<'logLifecycle.vfFollowupCancel'>>().toEqualTypeOf<{
    data: { followupId: string; state: 'cancelled' };
    version: null;
  }>();
});

it.each(['logLifecycle.vfFollowupCreate', 'logLifecycle.vfFollowupCancel'])(
  'registers the typed handler for %s',
  (id) => {
    // Registration builds declarations without calling their request-time dependencies.
    const registry = createMenuDispatchRegistry(builtInMenuContributions({
      logExplorer: { db: {}, checkService: {}, lifecycleEvidence: {} },
    } as never));
    expect(hasTypedHandler(defined(registry.action(id)))).toBe(true);
  },
);

describe('VF follow-up input', () => {
  it('canonicalizes both UUIDs and the cancellation reason', () => {
    expect(parseVfFollowupCreate({ ...create, requestId: requestId.toUpperCase() })).toEqual({ success: true, data: create });
    expect(parseVfFollowupCancel({ followupId: requestId.toUpperCase(), reason: '  cancelled  ' }))
      .toEqual({ success: true, data: { followupId: requestId, reason: 'cancelled' } });
  });

  it.each([
    [{ ...create, decisionSetDigest: undefined }, 'decisionSetDigest', 'required'],
    [{ ...create, kind: 'remerge' }, 'decisionSetDigest', 'unexpected_field'],
    [{ ...create, decisionSetDigest: other.toUpperCase() }, 'decisionSetDigest', 'malformed'],
    [{ ...create, verdictRevision: 'rev\n' }, 'verdictRevision', 'malformed'],
    [{ ...create, actorId: firstId }, 'actorId', 'unexpected_field'],
    [{ ...create, kind: 'retry' }, 'kind', 'malformed'],
  ])('rejects an invalid creation (%j)', (input, field, code) => {
    expect(parseVfFollowupCreate(input)).toEqual({ success: false, fields: [{ path: [field], code }] });
  });

  it.each([
    [' ', 'required'], ['a\nb', 'malformed'], ['x'.repeat(1001), 'too_long'],
    ['api_key=super-secret-token-value', 'secret_detected'],
  ])('rejects an unsafe cancellation reason (%s)', (reason, code) => {
    expect(parseVfFollowupCancel({ followupId: requestId, reason }))
      .toEqual({ success: false, fields: [{ path: ['reason'], code }] });
  });
});

it('refuses the internal reason-reentry disposition as a human cancellation reason', () => {
  // The queue stores this value in `cancel_reason` to tell a retired follow-up from a cancelled one; no person may write it.
  expect(parseVfFollowupCancel({ followupId: requestId, reason: VF_REASON_REENTRY_CANCEL_REASON }))
    .toEqual({ success: false, fields: [{ path: ['reason'], code: 'malformed' }] });
  expect(parseVfFollowupCancel({ followupId: requestId, reason: VF_REASON_REENTRY_CANCEL_REASON.trim() }))
    .toEqual({ success: true, data: { followupId: requestId, reason: 'reason_reentry_required' } });
});

describe('VF follow-up states', () => {
  const states = ['queued', 'claimed', 'expired', 'succeeded', 'failed', 'cancelled'] as const;
  const pairs = [
    'queued/claimed', 'queued/cancelled', 'claimed/succeeded', 'claimed/failed', 'claimed/queued',
    'claimed/expired', 'claimed/cancelled', 'queued/succeeded', 'queued/failed', 'expired/succeeded', 'expired/failed',
  ];
  it('matches the design state pairs', () => {
    const actual = states.flatMap((from) => states.filter((to) => canTransitionVfFollowup(from, to)).map((to) => `${from}/${to}`));
    expect(actual.sort()).toEqual([...pairs].sort());
  });
});

it('stores and reads both worker response shapes in one follow-up receipt slot', () => {
  type InsertReceipt = NonNullable<typeof vfFollowupRequests.$inferInsert.resultResponse>;
  type StoredReceipt = NonNullable<typeof vfFollowupRequests.$inferSelect.resultResponse>;
  type RemergeSnapshot = VfReviewSnapshotReceipt & { followupId: string };
  expectTypeOf<VfFollowupResultReceipt>().toExtend<InsertReceipt>();
  expectTypeOf<RemergeSnapshot>().toExtend<InsertReceipt>();
  expectTypeOf<Extract<StoredReceipt, { state: string }>>().toEqualTypeOf<VfFollowupResultReceipt>();
  expectTypeOf<Extract<StoredReceipt, { verdictRevision: string }>>().toEqualTypeOf<RemergeSnapshot>();
});

describe('VF applicable decisions', () => {
  it('freezes the current decision identity, version and digest', () => {
    expect(applicableVfDecisions([item], [decision])).toEqual([frozen]);
  });

  it.each(['claimDigest', 'membershipDigest', 'evidenceDigest', 'ruleDigest'] as const)(
    'excludes a decision with a mismatched %s', (field) => {
      expect(applicableVfDecisions([item], [{ ...decision, [field]: other }])).toEqual([]);
    },
  );

  it('carries a keyless decision when only the revision and snapshot digest change', () => {
    const republished = { ...item, verdictRevision: 'rev-2', snapshotDigest: other };
    expect(applicableVfDecisions([republished], [decision])).toEqual([frozen]);
  });

  it('excludes held, missing and undecided items', () => {
    expect(applicableVfDecisions([{ ...item, reviewState: 'hold' }, { ...item, itemId: 'undecided' }], [
      decision, { ...decision, itemId: 'missing' },
    ])).toEqual([]);
  });

  it('hashes the VF snake_case vector in ASCII item order and excludes decisionVersion', () => {
    expect(vfDecisionSetDigest([{ ...frozen, itemId: 'a', decisionId: secondId, decisionDigest: other }, frozen]))
      .toBe('af9ff17a60bfd80a3e750950e9b268edef65c3f878cc2e9f83dc28f1ba8d444b');
    expect(vfDecisionSetDigest([])).toBe('4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945');
  });
});
