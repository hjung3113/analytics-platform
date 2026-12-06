import { describe, expect, it, vi } from 'vitest';

import { runAsToken } from '../../../lib/auth-context.js';
import { defined } from '../../../test-support/defined.js';
import { createCheckService } from '../../permissions/check-service.js';
import { deriveVfReviewItem } from '../domain/vf-review-derive.js';
import { vfQueueReconfirmation, vfWaitingSince } from '../domain/vf-workspace-queue.js';
import { vfWorkspaceQueueEndpoints } from '../vf-workspace-queue-endpoints.js';

const binding = { snapshotDigest: 's', claimDigest: 'c', membershipDigest: 'm', evidenceDigest: 'e', ruleDigest: 'r' };
const tip = { ...binding, itemId: 'a', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable',
  verdictRevision: 'tip', recordedAt: new Date('2026-11-03') } as const;
const parent = { ...tip, verdictRevision: 'parent', recordedAt: new Date('2026-11-01'), distance: 1 };
const root = { ...tip, verdictRevision: 'root', recordedAt: new Date('2026-11-02'), distance: 2 };

describe('VF queue waiting time', () => {
  it.each(['snapshotDigest', 'claimDigest', 'membershipDigest', 'evidenceDigest', 'ruleDigest'] as const)(
    'starts again when %s changes, even if the same binding appeared earlier',
    field => expect(vfWaitingSince(tip, [{ ...parent, [field]: 'other' }, root])).toBe(tip.recordedAt),
  );

  it('keeps a binding across revisions and follows chain order instead of timestamps', () => {
    expect(vfWaitingSince(tip, [parent, root])).toBe(root.recordedAt);
  });

  it.each([
    { name: 'hold', history: [{ ...parent, reviewState: 'hold' as const }, root] },
    { name: 'missing item', history: [root] },
  ])('ends the prior run at $name', ({ history }) => {
    expect(vfWaitingSince(tip, history)).toBe(tip.recordedAt);
  });

  it('starts the new binding run for an item whose previous confirmation went stale', () => {
    const confirm = { ...root, decisionId: 'd', decisionVersion: 1, decisionDigest: 'd', choice: 'confirm' } as const;
    const changed = { ...tip, ruleDigest: 'changed' };
    const changedParent = { ...parent, ruleDigest: 'changed' };
    expect(deriveVfReviewItem(changed, changed, confirm, 'open')).toMatchObject({ pending: true, waitingReason: 'binding_changed' });
    expect(vfWaitingSince(changed, [changedParent, root])).toBe(parent.recordedAt);
  });
});

describe('VF queue reconfirmation', () => {
  const previousDecision = { choice: 'confirm' };
  it.each([
    { roundStatus: 'open', roundClosed: false },
    { roundStatus: 'closed', roundClosed: true },
  ] as const)('includes a stale defect confirmation in a $roundStatus Round', ({ roundStatus, roundClosed }) => {
    expect(vfQueueReconfirmation({ staleReconfirmEligible: true, previousDecision }, roundStatus))
      .toEqual({ decision: previousDecision, roundClosed });
  });

  it('excludes an ineligible prior decision', () => {
    expect(vfQueueReconfirmation({ staleReconfirmEligible: false, previousDecision }, 'open')).toBeNull();
  });
});

describe('VF personal queue authorization', () => {
  it('refuses a workspace.read token before checking any capability', async () => {
    const unused = {} as never;
    const checkService = createCheckService({ db: unused });
    const checkCapability = vi.spyOn(checkService, 'checkCapability').mockResolvedValue({ allow: true, via: 'role' });
    const endpoint = defined(vfWorkspaceQueueEndpoints({
      db: unused, checkService, knowledgeLookup: unused, entityLinks: unused, ruleCoverage: unused,
    }).find(({ spec }) => spec.id === 'logLifecycle.vfMyQueue'), 'vfMyQueue declaration');
    const actor = {
      workspace_id: '00000000-0000-4000-8000-000000000001',
      actor_id: '00000000-0000-4000-8000-000000000002',
      role_level: 'user',
    };

    expect(await runAsToken('synthetic-token', ['workspace.read'], () => endpoint.authorize(actor))).toBe(false);
    expect(checkCapability).toHaveBeenCalledTimes(0);
  });
});
