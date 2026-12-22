import type { Db } from '../../db/client.js';
import { HttpError } from '../../lib/errors.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS } from './audit-events.js';
import { parseVfReviewSnapshot, vfSnapshotPayloadDigest, type VfReviewSnapshotReceipt } from './domain/vf-review-snapshot.js';
import { AttemptNotSucceededError } from './opinion-service.js';
import { vfRequestVisible } from './repositories/access-visibility.js';
import { lockRequest } from './repositories/queue-write.js';
import {
  insertVfReviewSnapshot, lockVfOriginalRequest, lockVfSnapshotAttempt, readVfReviewAdmission, vfSnapshotLogRefs, vfSnapshotRuleLinks,
} from './repositories/vf-review-snapshots.js';
import type { VfFollowupRow } from './repositories/vf-followups.js';
import {
  admitVfFollowupResult, completeVfFollowup, lockVfWorkerFollowup, requireVfAttemptOwner,
  requireVfFollowupTarget, requireVfRemergeBase, requireVfWorkerWriteAccess, vfWorkerTargetNotFound,
} from './vf-followup-admission.js';
import { createWorkerWrite, requireActiveWorkerToken, type TokenWorkerCaller, type WorkerTokenCheck } from './worker-token.js';

const MAX_STORED_ATTEMPT_NO = 2_147_483_647;
const revisionConflict = () => new HttpError('conflict.stale_write', 'this revision already holds a different VF snapshot');

export function createVfReviewSnapshotService(deps: { db: Db; tokenIsActive: WorkerTokenCheck }) {
  const audit = createAuditService(LOG_LIFECYCLE_AUDIT_EVENTS);
  // The transaction ends with the token judgment as its last statement (#3431); see `createWorkerWrite`.
  const workerWrite = createWorkerWrite(deps);

  async function record(caller: TokenWorkerCaller, requestId: string, attemptNo: number, raw: unknown): Promise<VfReviewSnapshotReceipt> {
    return workerWrite(caller, async (tx) => {
      const { workspaceId, actorId, tokenId } = caller;
      const isRemerge = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'remerge');
      // The shared request lock serializes snapshot publication, decisions and follow-up creation.
      const request = isRemerge
        ? await lockVfOriginalRequest(tx, caller, requestId, { includeSuite: true })
        : await lockRequest(tx, workspaceId, requestId, caller, true);
      await requireActiveWorkerToken(deps.tokenIsActive, tokenId, tx);
      if (!request) throw new HttpError('not_found.record', 'validation request not found');
      if (request.roundId === null) {
        throw new HttpError('validation.failed', 'VF review requires a Round', { fields: [{ path: ['requestId'], code: 'round_required' }] });
      }

      if (isRemerge && !(await vfRequestVisible(tx, caller, request.id))) throw vfWorkerTargetNotFound();

      const attempt = attemptNo <= MAX_STORED_ATTEMPT_NO ? await lockVfSnapshotAttempt(tx, workspaceId, request.id, attemptNo) : null;
      await requireActiveWorkerToken(deps.tokenIsActive, tokenId, tx);
      if (!attempt) throw new HttpError('not_found.record', 'attempt not found');

      const parsed = parseVfReviewSnapshot(raw);
      const admission = await readVfReviewAdmission(tx, caller, request.id, parsed.success ? parsed.data.verdictRevision : null);
      if (admission.kind === 'access_lost') throw new HttpError('not_found.record', 'validation request not found');
      if (admission.kind === 'unpublished' && isRemerge) {
        throw new HttpError('conflict.stale_write', 'a first VF snapshot cannot be a remerge');
      }
      if (!parsed.success) throw new HttpError('validation.failed', 'VF snapshot refused', { fields: parsed.fields });

      const body = parsed.data;
      const { remerge, verdictRevision } = body;
      const payloadDigest = vfSnapshotPayloadDigest(request.id, attemptNo, body);
      const previous = admission.kind === 'published' ? admission.snapshot : undefined;
      const existing = previous?.verdictRevision === verdictRevision ? previous : undefined;
      let completion: { row: VfFollowupRow; baseRevision: string; late: boolean } | undefined;

      if (remerge) {
        if (previous?.attemptId !== attempt.id) throw vfWorkerTargetNotFound();
        const target = await requireVfFollowupTarget(tx, caller, remerge.followupId);
        if (target.requestId !== request.id) throw vfWorkerTargetNotFound();
        const row = await lockVfWorkerFollowup(tx, caller, remerge.followupId, request.id, deps.tokenIsActive);
        if (existing) {
          requireVfAttemptOwner(row, actorId, remerge.attemptNo);
          if (existing.followupId !== row.id || existing.payloadDigest !== payloadDigest) throw revisionConflict();
        }
        const followupAdmission = admitVfFollowupResult(row, actorId, remerge.attemptNo, payloadDigest);
        if (followupAdmission.kind === 'replay') {
          if (!('payloadDigest' in followupAdmission.response)) throw new Error('VF snapshot receipt has an unexpected shape');
          return followupAdmission.response;
        }
        if (row.kind !== 'remerge') throw vfWorkerTargetNotFound();
        await requireVfRemergeBase(tx, caller, row, remerge.baseVerdictRevision);
        completion = { row, baseRevision: remerge.baseVerdictRevision, late: followupAdmission.late };
      } else if (previous) {
        if (!existing) throw new HttpError('conflict.stale_write', 'another VF revision is already published');
        if (existing.payloadDigest !== payloadDigest) throw revisionConflict();
        return { requestId: request.id, attemptNo, verdictRevision, payloadDigest, itemCount: existing.itemCount, followupId: existing.followupId };
      }
      if (attempt.outcome !== 'succeeded') throw new AttemptNotSucceededError('VF review requires a succeeded attempt');

      const fields = await vfSnapshotRuleLinks(tx, workspaceId, attempt.id, body);
      if (fields.length > 0) throw new HttpError('validation.failed', 'VF rule links refused', { fields });
      const logRefFields = await vfSnapshotLogRefs(tx, workspaceId, request.roundId, body);
      if (logRefFields.length) throw new HttpError('validation.failed', 'VF log references refused', { fields: logRefFields });
      const key = { workspaceId, requestId: request.id, attemptId: attempt.id };
      const snapshot = { requestId: request.id, attemptNo, verdictRevision, payloadDigest, itemCount: body.items.length };
      const remergeReceipt = completion && { ...snapshot, followupId: completion.row.id };
      const receipt: VfReviewSnapshotReceipt = remergeReceipt ?? { ...snapshot, followupId: null };
      await insertVfReviewSnapshot(tx, {
        ...key, ...(completion && { followupId: completion.row.id, predecessorVerdictRevision: completion.baseRevision }),
      }, body, payloadDigest);
      if (completion && remergeReceipt) {
        await completeVfFollowup(tx, caller, completion.row, {
          resultDigest: payloadDigest, resultResponse: remergeReceipt, resultOutcome: 'succeeded', late: completion.late,
        });
      }
      await audit.record(tx, {
        workspace_id: workspaceId,
        actor_id: actorId,
        event_type: 'lifecycle.vf_snapshot.recorded',
        subject_type: 'execution_request',
        subject_id: request.id,
        summary: 'VF review snapshot recorded',
        detail: { attemptNo, verdictRevision, itemCount: receipt.itemCount, followupId: receipt.followupId },
      });
      if (completion) await requireVfWorkerWriteAccess(tx, caller, deps.tokenIsActive, [request.id]);
      return receipt;
    });
  }

  return { record };
}
