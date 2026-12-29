import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS } from './audit-events.js';
import type { VfFollowupReceipt } from './domain/vf-followup.js';
import { LeaseLostError } from './queue-service.js';
import { vfRequestsVisible, vfRequestVisible } from './repositories/access-visibility.js';
import { finishVfFollowup, visibleVfFollowupTarget, type VfFollowupCompletion } from './repositories/vf-followup-worker.js';
import { lockVfFollowup, type VfFollowupRow } from './repositories/vf-followups.js';
import { currentVfReviewSnapshot } from './repositories/vf-review-snapshots.js';
import { requireActiveWorkerToken, type TokenWorkerCaller, type WorkerTokenCheck } from './worker-token.js';

const audit = createAuditService(LOG_LIFECYCLE_AUDIT_EVENTS);
export const vfWorkerTargetNotFound = () => new HttpError('not_found.record', 'VF review target not found');
export const staleVfRemergeBase = () => new HttpError('conflict.stale_write', 'VF remerge base revision changed');

/** UPDATEs and audit inserts can wait after the explicit admission locks have been taken. */
export async function requireVfWorkerWriteAccess(
  tx: Tx, caller: TokenWorkerCaller, tokenIsActive: WorkerTokenCheck, requestIds: Iterable<string>,
): Promise<void> {
  await requireActiveWorkerToken(tokenIsActive, caller.tokenId, tx);
  if (!(await vfRequestsVisible(tx, caller, requestIds))) throw vfWorkerTargetNotFound();
}

export async function requireVfFollowupTarget(tx: Tx, caller: TokenWorkerCaller, id: string) {
  const target = await visibleVfFollowupTarget(tx, caller, id);
  if (!target) throw vfWorkerTargetNotFound();
  return target;
}

export async function lockVfWorkerFollowup(
  tx: Tx, caller: TokenWorkerCaller, id: string, requestId: string, tokenIsActive: WorkerTokenCheck,
): Promise<VfFollowupRow> {
  const row = await lockVfFollowup(tx, caller.workspaceId, id);
  await requireActiveWorkerToken(tokenIsActive, caller.tokenId, tx);
  if (!row || row.requestId !== requestId || !(await vfRequestVisible(tx, caller, requestId))) throw vfWorkerTargetNotFound();
  return row;
}

export function requireVfAttemptOwner(row: VfFollowupRow, actorId: string, attemptNo: number) {
  if (row.workerActorId !== actorId || row.attemptNo !== attemptNo) throw new LeaseLostError();
}

type ResultAdmission = { kind: 'replay'; response: VfFollowupReceipt } | { kind: 'new'; late: boolean };

/** A follow-up attempt has one receipt, shared by the two submission routes. */
export function admitVfFollowupResult(row: VfFollowupRow, actorId: string, attemptNo: number, digest: string): ResultAdmission {
  requireVfAttemptOwner(row, actorId, attemptNo);
  if (row.resultResponse !== null) {
    if (row.resultDigest !== digest) throw new HttpError('conflict.stale_write', 'this attempt already holds a different VF result');
    return { kind: 'replay', response: row.resultResponse };
  }
  switch (row.state) {
    case 'claimed':
      return { kind: 'new', late: false };
    case 'queued':
    case 'expired':
      return { kind: 'new', late: true };
    case 'cancelled':
    case 'failed':
    case 'succeeded':
    default:
      throw new LeaseLostError();
  }
}

export async function requireVfRemergeBase(tx: Tx, caller: TokenWorkerCaller, row: VfFollowupRow, revision: string) {
  const current = await currentVfReviewSnapshot(tx, caller, row.requestId);
  if (!current) throw vfWorkerTargetNotFound();
  if (revision !== row.verdictRevision || revision !== current.verdictRevision) throw staleVfRemergeBase();
}

export async function completeVfFollowup(
  tx: Tx, caller: TokenWorkerCaller, row: VfFollowupRow, completion: VfFollowupCompletion,
) {
  await finishVfFollowup(tx, row, completion);
  const { resultOutcome, late } = completion;
  await audit.record(tx, {
    workspace_id: caller.workspaceId,
    actor_id: caller.actorId,
    subject_type: 'vf_followup_request',
    subject_id: row.id,
    event_type: 'lifecycle.vf_followup.completed',
    summary: 'VF follow-up completed',
    detail: {
      kind: row.kind, attemptNo: row.attemptNo, late,
      state: resultOutcome === 'failed' ? 'failed' : 'succeeded',
      ...(resultOutcome === 'unchanged' && { unchanged: true }),
    },
  });
}
