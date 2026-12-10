import { and, asc, eq, exists, inArray, lte, sql } from 'drizzle-orm';

import { executionRequests as requests, validationRounds as rounds, vfFollowupRequests as followups, vfItemDecisions as decisions } from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import { ref, type Viewer } from '../../log-knowledge/index.js';
import type { VfFollowupClaim } from '../domain/vf-followup-worker-input.js';
import { vfReasonNeedsReentry } from '../domain/vf-human-input.js';
import { vfReviewDecision } from '../domain/vf-item-decision.js';
import { requestVisibleSql, roundVisibleSql, vfRequestVisible } from './access-visibility.js';
import { engineProfileSql } from './queue-write.js';
import { vfHasCarriedDecisionSql, type VfFollowupRow } from './vf-followups.js';

function visibleTo(viewer: Viewer) {
  return and(eq(followups.workspaceId, viewer.workspaceId), requestVisibleSql(viewer, ref(followups.requestId)));
}

function expiredLease() {
  return and(eq(followups.state, 'claimed'), lte(followups.leaseExpiresAt, sql`now()`));
}

export async function expiredVfFollowupIds(tx: Tx, viewer: Viewer) {
  return tx.select({ id: followups.id }).from(followups)
    .where(and(visibleTo(viewer), expiredLease())).orderBy(asc(followups.id));
}

export async function lockExpiredVfFollowup(tx: Tx, viewer: Viewer, id: string) {
  const [row] = await tx.select().from(followups)
    .where(and(visibleTo(viewer), eq(followups.id, id), expiredLease())).for('update');
  return row;
}

export async function visibleVfFollowupTarget(tx: Tx, viewer: Viewer, id: string) {
  const [target] = await tx.select({ requestId: followups.requestId, roundId: rounds.id }).from(followups)
    .innerJoin(requests, and(eq(requests.workspaceId, followups.workspaceId), eq(requests.id, followups.requestId)))
    .innerJoin(rounds, and(eq(rounds.workspaceId, requests.workspaceId), eq(rounds.id, requests.roundId)))
    .where(and(eq(followups.workspaceId, viewer.workspaceId), eq(followups.id, id), roundVisibleSql(viewer, ref(rounds.id))));
  return target;
}

export async function lockNextVfFollowup(tx: Tx, viewer: Viewer, { filter, carriedDecisions }: VfFollowupClaim) {
  // Keep the selection lock on the follow-up alone. The service locks the Round and rechecks its status.
  const claimableRequest = tx.select({ one: sql`1` }).from(requests)
    .innerJoin(rounds, and(eq(rounds.workspaceId, requests.workspaceId), eq(rounds.id, requests.roundId)))
    .where(and(
      eq(requests.workspaceId, ref(followups.workspaceId)), eq(requests.id, ref(followups.requestId)),
      eq(rounds.status, 'open'), engineProfileSql(filter),
    ));
  const [row] = await tx.select().from(followups)
    .where(and(visibleTo(viewer), eq(followups.state, 'queued'),
      carriedDecisions ? undefined : sql`not ${vfHasCarriedDecisionSql()}`, exists(claimableRequest)))
    .orderBy(asc(followups.createdAt), asc(followups.id)).limit(1).for('update', { skipLocked: true });
  return row;
}

export async function readFrozenVfApplyDelivery(tx: Tx, viewer: Viewer, row: VfFollowupRow) {
  const { requestId, decisionSetDigest, frozenDecisions } = row;
  if (!decisionSetDigest || !frozenDecisions?.length) throw new Error('VF apply request has no frozen decision set');
  const history = await tx.select().from(decisions).where(and(
    eq(decisions.workspaceId, viewer.workspaceId), eq(decisions.requestId, requestId),
    requestVisibleSql(viewer, ref(decisions.requestId)), inArray(decisions.decisionId, frozenDecisions.map(({ decisionId }) => decisionId)),
  ));
  if (history.length !== frozenDecisions.length && !(await vfRequestVisible(tx, viewer, requestId))) return null;
  const byId = new Map(history.map((decision) => [decision.decisionId, decision]));
  const recorded = frozenDecisions.map(({ decisionId, itemId, decisionVersion, decisionDigest }) => {
    const decision = byId.get(decisionId);
    if (!decision || decision.itemId !== itemId || decision.decisionVersion !== decisionVersion || decision.decisionDigest !== decisionDigest) {
      throw new Error('VF frozen decision does not match the recorded decision');
    }
    return decision;
  });
  if (recorded.some(({ reason }) => vfReasonNeedsReentry(reason))) return { kind: 'reason_reentry_required' } as const;
  return { kind: 'deliverable', delivery: {
    decisionSetDigest,
    decisions: recorded.map(decision => ({
      ...vfReviewDecision(decision, decision), submitted_at: decision.recordedAt.toISOString(),
      decisionVersion: decision.decisionVersion, decisionDigest: decision.decisionDigest,
    })),
  } } as const;
}

export async function expireVfFollowup(tx: Tx, row: VfFollowupRow) {
  const state = row.attemptNo < row.maxAttempts ? 'queued' : 'expired';
  await tx.update(followups).set({ state, leaseExpiresAt: null })
    .where(and(eq(followups.workspaceId, row.workspaceId), eq(followups.id, row.id)));
  return state;
}

export async function setVfFollowupLease(
  tx: Tx, row: VfFollowupRow, delivery: { attemptNo: number; actorId: string; leaseSeconds: number },
): Promise<string> {
  const [updated] = await tx.update(followups).set({
    state: 'claimed', attemptNo: delivery.attemptNo, workerActorId: delivery.actorId,
    leaseExpiresAt: sql`now() + make_interval(secs => ${delivery.leaseSeconds})`,
  }).where(and(eq(followups.workspaceId, row.workspaceId), eq(followups.id, row.id)))
    .returning({ leaseExpiresAt: followups.leaseExpiresAt });
  if (!updated?.leaseExpiresAt) throw new Error('VF follow-up lease update matched no row');
  return updated.leaseExpiresAt.toISOString();
}

export type VfFollowupCompletion = {
  resultDigest: NonNullable<VfFollowupRow['resultDigest']>;
  resultResponse: NonNullable<VfFollowupRow['resultResponse']>;
  resultOutcome: NonNullable<VfFollowupRow['resultOutcome']>;
  late: boolean;
}
  & Partial<Pick<VfFollowupRow, 'failureCode' | 'exportDigest' | 'reportRef'>>;

export async function finishVfFollowup(tx: Tx, row: VfFollowupRow, completion: VfFollowupCompletion) {
  const { resultOutcome } = completion;
  const state = resultOutcome === 'failed' ? 'failed' : 'succeeded';
  await tx.update(followups).set({
    ...completion, state, leaseExpiresAt: null, unchanged: resultOutcome === 'unchanged',
  }).where(and(eq(followups.workspaceId, row.workspaceId), eq(followups.id, row.id)));
}
