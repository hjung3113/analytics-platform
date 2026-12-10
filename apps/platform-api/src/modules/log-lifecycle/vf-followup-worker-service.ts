import type { Db } from '../../db/client.js';
import { HttpError } from '../../lib/errors.js';
import { createAuditService } from '../core/audit/audit-service.js';
import type { ClaimFilter } from './domain/claim-filter.js';
import type { VfFollowupReceipt, VfFollowupResultReceipt } from './domain/vf-followup.js';
import { parseVfFollowupClaim, parseVfFollowupHeartbeat, parseVfFollowupResult, vfFollowupResultDigest } from './domain/vf-followup-worker-input.js';
import { LeaseLostError } from './queue-service.js';
import { vfRequestVisible } from './repositories/access-visibility.js';
import { getQueueSettings } from './repositories/queue-write.js';
import {
  expiredVfFollowupIds, expireVfFollowup, lockExpiredVfFollowup, lockNextVfFollowup, readFrozenVfApplyDelivery,
  setVfFollowupLease, visibleVfFollowupTarget,
} from './repositories/vf-followup-worker.js';
import { lockVfOriginalRequest, lockVfReviewRound } from './repositories/vf-review-snapshots.js';
import {
  admitVfFollowupResult, completeVfFollowup, lockVfWorkerFollowup, requireVfAttemptOwner,
  requireVfFollowupTarget, requireVfRemergeBase, requireVfWorkerWriteAccess, vfWorkerTargetNotFound,
} from './vf-followup-admission.js';
import { createWorkerWrite, requireActiveWorkerToken, type TokenWorkerCaller, type WorkerTokenCheck } from './worker-token.js';

const invalidOutcome = (code: string) =>
  new HttpError('validation.failed', 'VF result refused', { fields: [{ path: ['outcome'], code }] });

export function createVfFollowupWorkerService(deps: { db: Db; tokenIsActive: WorkerTokenCheck }) {
  const audit = createAuditService();
  // Each transaction ends with the token judgment as its last statement (#3431); see `createWorkerWrite`.
  const workerWrite = createWorkerWrite(deps);

  async function claim(caller: TokenWorkerCaller, raw: unknown) {
    const parsed = parseVfFollowupClaim(raw);
    if (!parsed.success) throw new HttpError('validation.failed', 'VF claim refused', { fields: parsed.fields });

    try {
      return await claimAvailable(caller, parsed.data);
    } catch (error) {
      // A Round that became hidden after the last write rolls back the whole claim, expiries included, and answers
      // "nothing claimable" (204). The worker's next poll selects with the current visibility; no in-request retry,
      // so the request always terminates.
      if (error instanceof HttpError && error.code === 'not_found.record') return null;
      throw error;
    }
  }

  async function claimAvailable(caller: TokenWorkerCaller, filter: ClaimFilter) {
    return workerWrite(caller, async (tx) => {
      const { workspaceId, actorId, tokenId } = caller;
      const writtenRequestIds = new Set<string>();
      for (const { id } of await expiredVfFollowupIds(tx, caller)) {
        const row = await lockExpiredVfFollowup(tx, caller, id);
        await requireActiveWorkerToken(deps.tokenIsActive, tokenId, tx);
        if (!row || !(await vfRequestVisible(tx, caller, row.requestId))) continue;
        const state = await expireVfFollowup(tx, row);
        await audit.record(tx, {
          workspace_id: workspaceId, actor_id: actorId, subject_type: 'vf_followup_request', subject_id: id,
          event_type: 'lifecycle.vf_followup.lease_expired', summary: 'VF follow-up lease expired',
          detail: { kind: row.kind, attemptNo: row.attemptNo, state },
        });
        await requireVfWorkerWriteAccess(tx, caller, deps.tokenIsActive, [row.requestId]);
        writtenRequestIds.add(row.requestId);
      }

      const { leaseSeconds } = await getQueueSettings(tx, workspaceId);
      while (true) {
        const row = await lockNextVfFollowup(tx, caller, filter);
        if (!row) {
          await requireVfWorkerWriteAccess(tx, caller, deps.tokenIsActive, writtenRequestIds);
          return null;
        }
        await requireActiveWorkerToken(deps.tokenIsActive, tokenId, tx);
        const target = await visibleVfFollowupTarget(tx, caller, row.id);
        if (!target) continue;
        const { roundId } = target;
        // Serialize delivery with closing the Round, including when close was uncommitted in the candidate query.
        const round = await lockVfReviewRound(tx, workspaceId, roundId);
        await requireActiveWorkerToken(deps.tokenIsActive, tokenId, tx);
        if (round?.status !== 'open' || !(await vfRequestVisible(tx, caller, row.requestId))) continue;
        const { id, kind, requestId, verdictRevision } = row;
        const applyDelivery = kind === 'apply' ? await readFrozenVfApplyDelivery(tx, caller, row) : {};
        if (!applyDelivery) continue;
        const attemptNo = row.attemptNo + 1;
        const leaseExpiresAt = await setVfFollowupLease(tx, row, { attemptNo, actorId, leaseSeconds });
        await audit.record(tx, {
          workspace_id: workspaceId, actor_id: actorId, subject_type: 'vf_followup_request', subject_id: id,
          event_type: 'lifecycle.vf_followup.claimed', summary: 'VF follow-up claimed', detail: { kind, attemptNo },
        });
        writtenRequestIds.add(requestId);
        await requireVfWorkerWriteAccess(tx, caller, deps.tokenIsActive, writtenRequestIds);
        return {
          request: { id, kind, requestId, roundId, runId: requestId, verdictRevision, ...applyDelivery },
          attemptNo, leaseExpiresAt,
        };
      }
    });
  }

  async function heartbeat(caller: TokenWorkerCaller, id: string, raw: unknown) {
    const parsed = parseVfFollowupHeartbeat(raw);
    if (!parsed.success) throw new HttpError('validation.failed', 'VF heartbeat refused', { fields: parsed.fields });
    const { attemptNo } = parsed.data;
    return workerWrite(caller, async (tx) => {
      const { requestId } = await requireVfFollowupTarget(tx, caller, id);
      const row = await lockVfWorkerFollowup(tx, caller, id, requestId, deps.tokenIsActive);
      requireVfAttemptOwner(row, caller.actorId, attemptNo);
      const recoverable = row.state === 'queued' && row.attemptNo < row.maxAttempts;
      if (row.state !== 'claimed' && !recoverable) throw new LeaseLostError();
      const { leaseSeconds } = await getQueueSettings(tx, caller.workspaceId);
      const leaseExpiresAt = await setVfFollowupLease(tx, row, { attemptNo, actorId: caller.actorId, leaseSeconds });
      await requireVfWorkerWriteAccess(tx, caller, deps.tokenIsActive, [requestId]);
      return { leaseExpiresAt };
    });
  }

  async function submitResult(caller: TokenWorkerCaller, id: string, raw: unknown): Promise<VfFollowupReceipt> {
    const parsed = parseVfFollowupResult(raw);
    if (!parsed.success) throw new HttpError('validation.failed', 'VF result refused', { fields: parsed.fields });
    const input = parsed.data;
    const { attemptNo, outcome } = input;
    const resultDigest = vfFollowupResultDigest(input);

    return workerWrite(caller, async (tx) => {
      const { requestId } = await requireVfFollowupTarget(tx, caller, id);
      if (outcome === 'unchanged') {
        const request = await lockVfOriginalRequest(tx, caller, requestId);
        await requireActiveWorkerToken(deps.tokenIsActive, caller.tokenId, tx);
        if (!request || !(await vfRequestVisible(tx, caller, requestId))) throw vfWorkerTargetNotFound();
      }
      const row = await lockVfWorkerFollowup(tx, caller, id, requestId, deps.tokenIsActive);
      const admission = admitVfFollowupResult(row, caller.actorId, attemptNo, resultDigest);
      if (admission.kind === 'replay') return admission.response;

      if (input.outcome === 'unchanged') {
        if (row.kind !== 'remerge') throw invalidOutcome('unsupported_for_kind');
        await requireVfRemergeBase(tx, caller, row, input.verdictRevision);
      }
      if (input.outcome === 'succeeded') {
        if (row.kind !== 'apply') throw invalidOutcome('snapshot_required');
        if (row.decisionSetDigest !== input.decisionSetDigest) {
          throw new HttpError('conflict.stale_write', 'VF apply decision set changed');
        }
      }
      const resultResponse: VfFollowupResultReceipt = {
        followupId: id, attemptNo, state: outcome === 'failed' ? 'failed' : 'succeeded', resultDigest,
      };
      await completeVfFollowup(tx, caller, row, {
        resultDigest, resultResponse, resultOutcome: outcome, late: admission.late,
        ...(input.outcome === 'succeeded' && { exportDigest: input.exportDigest, reportRef: input.reportRef }),
        ...(input.outcome === 'failed' && { failureCode: input.failureCode }),
      });
      await requireVfWorkerWriteAccess(tx, caller, deps.tokenIsActive, [requestId]);
      return resultResponse;
    });
  }

  return { claim, heartbeat, submitResult };
}
