import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import type { Tx } from '../../../db/tx.js';
import type { Viewer } from '../../log-knowledge/index.js';
import { vfDecisionSetDigest } from '../domain/vf-followup.js';
import { lockNextVfFollowup, readFrozenVfApplyDelivery } from '../repositories/vf-followup-worker.js';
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
    expect(delivery).toMatchObject({ kind: 'deliverable', delivery: { decisions: [{ item_id: 'item-1', reason: '검토 완료' }] } });
  });

  it.each([
    ['a secret only VF refuses', 'éap_x'],
    ['an over-long reason in UTF-16 units', '\u{1F600}'.repeat(501)],
    ['a padded reason', ' 검토 완료 '],
    ['a line break', '검토\n완료'],
    ['an empty reason', ''],
  ])('requires reason re-entry for %s without building a delivery', async (_name, reason) => {
    await expect(readFrozenVfApplyDelivery(txReading([stored(reason)]), viewer, followup))
      .resolves.toEqual({ kind: 'reason_reentry_required' });
  });
});

describe('VF carried decision delivery', () => {
  it('filters incompatible and other-profile requests in the locking select, before the lock', async () => {
    const dialect = new PgDialect();
    const clauses: string[] = [];
    const lockedSelects: string[] = [];
    // The claimable-request subselect and the follow-up select both reach `where`; the first is wrapped so `exists` takes it.
    const tx = {
      select: () => ({ from: () => ({
        innerJoin: () => ({ where: (predicate: SQL) => sql`select 1 where ${predicate}` }),
        where: (predicate: SQL) => {
          clauses.push(dialect.sqlToQuery(predicate).sql);
          return { orderBy: () => ({ limit: () => ({
            for: (_lock: string, options: unknown) => {
              expect(options).toEqual({ skipLocked: true });
              lockedSelects.push('locked');
              return [];
            },
          }) }) };
        },
      }) }),
    } as unknown as Tx;
    await lockNextVfFollowup(tx, viewer, { filter: { kind: 'unprofiled' }, carriedDecisions: false });
    await lockNextVfFollowup(tx, viewer, { filter: { kind: 'profiles', profiles: ['vf-engine'] }, carriedDecisions: true });
    expect(lockedSelects).toHaveLength(2);
    expect(clauses[0]).toContain('jsonb_array_elements');
    expect(clauses[0]).toMatch(/not exists \([\s\S]+decision\.verdict_revision <> "log_lifecycle"\."vf_followup_request"\."verdict_revision"/u);
    expect(clauses[0]).toMatch(/"engine_profile_ref" is null/u);
    expect(clauses[1]).not.toContain('jsonb_array_elements');
    expect(clauses[1]).toMatch(/"engine_profile_ref" in \(/u);
  });

  it('delivers the same serialized decision across request revisions', async () => {
    const tx = txReading([stored('검토 완료')]);
    const original = await readFrozenVfApplyDelivery(tx, viewer, followup);
    const carried = await readFrozenVfApplyDelivery(tx, viewer, { ...followup, verdictRevision: 'rev-2' });
    expect(carried).toMatchObject({ kind: 'deliverable', delivery: { decisions: [{ verdict_revision: 'rev-1' }] } });
    expect(JSON.stringify(carried)).toBe(JSON.stringify(original));
  });
});
