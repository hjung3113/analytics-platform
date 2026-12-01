import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { parseVfReviewSnapshot, vfSnapshotPayloadDigest, type VfReviewSnapshotReceipt } from './domain/vf-review-snapshot.js';
import { AttemptNotSucceededError } from './opinion-service.js';
import type { WorkerCaller } from './queue-service.js';
import { getAttempt, lockRequest } from './repositories/queue-write.js';
import {
  insertVfReviewSnapshot, readVfReviewAdmission, vfSnapshotRuleLinks,
} from './repositories/vf-review-snapshots.js';

const MAX_STORED_ATTEMPT_NO = 2_147_483_647;

export function createVfReviewSnapshotService(deps: {
  db: Db;
  tokenIsActive: (tokenId: string, tx: Tx) => Promise<boolean>;
}) {
  const audit = createAuditService();

  async function requireActiveToken(tokenId: string, tx: Tx) {
    if (!(await deps.tokenIsActive(tokenId, tx))) throw new HttpError('auth.token_invalid', 'API token is not valid');
  }

  async function record(caller: WorkerCaller & { tokenId: string }, requestId: string, attemptNo: number, raw: unknown): Promise<VfReviewSnapshotReceipt> {
    return deps.db.transaction(async (tx) => {
      const { workspaceId } = caller;
      // This is the shared request row lock used by subsequent VF decisions and follow-ups.
      const request = await lockRequest(tx, workspaceId, requestId, caller, true);
      await requireActiveToken(caller.tokenId, tx);
      if (!request) throw new HttpError('not_found.record', 'validation request not found');
      if (request.roundId === null) {
        throw new HttpError('validation.failed', 'VF review requires a Round', { fields: [{ path: ['requestId'], code: 'round_required' }] });
      }
      const attempt = attemptNo <= MAX_STORED_ATTEMPT_NO ? await getAttempt(tx, request.id, attemptNo) : null;
      await requireActiveToken(caller.tokenId, tx);
      if (!attempt) throw new HttpError('not_found.record', 'attempt not found');

      const isRemerge = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'remerge');
      const parsed = isRemerge ? null : parseVfReviewSnapshot(raw);
      const admission = await readVfReviewAdmission(tx, caller, request.id, parsed?.success ? parsed.data.verdictRevision : null);
      if (admission.kind === 'access_lost') throw new HttpError('not_found.record', 'validation request not found');
      if (!parsed) {
        throw new HttpError('conflict.stale_write', 'remerge snapshots require follow-up admission');
      }
      if (!parsed.success) throw new HttpError('validation.failed', 'VF snapshot refused', { fields: parsed.fields });
      const body = parsed.data;
      const { verdictRevision } = body;
      if (admission.kind === 'published' && admission.snapshot.verdictRevision !== verdictRevision) {
        throw new HttpError('conflict.stale_write', 'another VF revision is already published');
      }
      const payloadDigest = vfSnapshotPayloadDigest(request.id, attemptNo, body);
      if (admission.kind === 'published') {
        const existing = admission.snapshot;
        if (existing.payloadDigest !== payloadDigest) {
          throw new HttpError('conflict.stale_write', 'this revision already holds a different VF snapshot');
        }
        return { requestId: request.id, attemptNo, verdictRevision, payloadDigest, itemCount: existing.itemCount, followupId: existing.followupId };
      }
      if (attempt.outcome !== 'succeeded') throw new AttemptNotSucceededError('VF review requires a succeeded attempt');

      const fields = await vfSnapshotRuleLinks(tx, workspaceId, attempt.id, body);
      if (fields.length > 0) throw new HttpError('validation.failed', 'VF rule links refused', { fields });
      const receipt = { requestId: request.id, attemptNo, verdictRevision, payloadDigest, itemCount: body.items.length, followupId: null };

      await insertVfReviewSnapshot(tx, { workspaceId, requestId: request.id, attemptId: attempt.id }, body, payloadDigest);
      await audit.record(tx, {
        workspace_id: workspaceId,
        actor_id: caller.actorId,
        event_type: 'lifecycle.vf_snapshot.recorded',
        subject_type: 'execution_request',
        subject_id: request.id,
        summary: 'VF review snapshot recorded',
        detail: { attemptNo, verdictRevision, itemCount: receipt.itemCount, followupId: receipt.followupId },
      });
      return receipt;
    });
  }

  return { record };
}
