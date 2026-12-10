import { describe, expect, it } from 'vitest';

import type { Tx } from '../../../db/tx.js';
import type { Viewer } from '../../log-knowledge/index.js';
import { vfDecisionSetDigest } from '../domain/vf-followup.js';
import { readFrozenVfApplyDelivery } from '../repositories/vf-followup-worker.js';
import type { VfFollowupRow } from '../repositories/vf-followups.js';

// The single place a stored decision reason enters a VF apply claim. A reason VF's apply-claim parser refuses must not
// reach the claim (VF would fail the whole claim), whichever writer stored it and whenever it was stored (LLC-18).
const digest = 'a'.repeat(64);
const decisionId = '11111111-1111-4111-8111-111111111111';
const stored = (reason: string) => ({
  workspaceId: 'w', requestId: 'r', itemId: 'item-1', decisionId, decisionVersion: 1, decisionDigest: digest,
  verdictRevision: 'rev-1', snapshotDigest: digest, claimDigest: digest, membershipDigest: digest, evidenceDigest: digest, ruleDigest: digest,
  actorId: 'actor-1', choice: 'confirm', reason, previousDecisionId: null, recordedAt: new Date('2026-12-10T00:00:00Z'),
});
const viewer = { workspaceId: 'w' } as Viewer;
const followup = {
  requestId: 'r', verdictRevision: 'rev-1',
  decisionSetDigest: vfDecisionSetDigest([{ itemId: 'item-1', decisionId, decisionVersion: 1, decisionDigest: digest }]),
  frozenDecisions: [{ itemId: 'item-1', decisionId, decisionVersion: 1, decisionDigest: digest }],
} as unknown as VfFollowupRow;
const txReading = (rows: unknown[]) => ({ select: () => ({ from: () => ({ where: async () => rows }) }) }) as unknown as Tx;

describe('VF apply claim reason (LLC-18)', () => {
  it('hands a reason the shared check accepts', async () => {
    const delivery = await readFrozenVfApplyDelivery(txReading([stored('검토 완료')]), viewer, followup);
    expect(delivery?.decisions[0]).toMatchObject({ item_id: 'item-1', reason: '검토 완료' });
  });

  it.each([
    ['a secret only VF refuses', 'éap_x'],
    ['an over-long reason in UTF-16 units', '\u{1F600}'.repeat(501)],
    ['a padded reason', ' 검토 완료 '],
    ['a line break', '검토\n완료'],
    ['an empty reason', ''],
  ])('fails closed on %s: no claim is built, the follow-up stays queued', async (_name, reason) => {
    await expect(readFrozenVfApplyDelivery(txReading([stored(reason)]), viewer, followup))
      .rejects.toThrow('VF stored decision reason is refused by the apply-claim reason rule');
  });
});
