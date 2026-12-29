import { replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { VF_RECOMMENDATION_AGREEMENT_REASON, type VfDecisionConflictCode } from '@ap/feature-shared';

import { createAuditService } from '../core/audit/audit-service.js';
import { viewerOf } from '../log-knowledge/index.js';
import { markTypedHandler, MenuActionInvalidError, type MenuActionDeclaration } from '../menu-dispatch/types.js';
import type { CheckService } from '../permissions/check-service.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS } from './audit-events.js';
import {
  judgeVfDecision, parseVfDecisionInput, vfDecisionDigest, vfDecisionReasonFor, VF_DECISION_INPUT_KEYS,
} from './domain/vf-item-decision.js';
import { vfRequestVisible } from './repositories/access-visibility.js';
import { lockRequest } from './repositories/queue-write.js';
import {
  insertVfDecisionAtDbClock, lockVfDecisionId, lockVfDecisionPointer, vfDecisionById,
} from './repositories/vf-item-decisions.js';
import { currentVfReviewSnapshot, lockVfReviewRound, vfReviewItemsById } from './repositories/vf-review-snapshots.js';
import { vfHumanAccess, vfRequestNotFound } from './vf-human-access.js';

export const VF_ITEM_DECIDE_PERMISSION = {
  permission: 'lifecycle:item-decide', capability: 'lifecycle.item.decide',
} as const;

const invalid = (field: string, code: string) => new MenuActionInvalidError([{ path: [field], code }]);

export function vfItemDecisionAction({ checkService }: { checkService: CheckService }) {
  const audit = createAuditService(LOG_LIFECYCLE_AUDIT_EVENTS);

  const { authorize, canAct, requireAccess } = vfHumanAccess(checkService, VF_ITEM_DECIDE_PERMISSION.capability, {
    idKey: 'requestId', visible: vfRequestVisible,
  });

  return markTypedHandler({
    receiptPaths: {
      targets: ['requestId'],
      fixed: ['decisionDigest', 'recordedAt'],
      metadata: {
        decisionId: 'Append-only decision visible through its checked request.',
        itemId: 'Opaque item key within the checked request.',
        verdictRevision: 'Opaque VF producer revision of the snapshot within the checked request.',
      },
    },
    replayTargets: (input, receipt) => replayTargetsOf(
      ['lifecycle.request', input.requestId],
      ['lifecycle.request', replayField(receipt, 'requestId')],
    ),
    spec: {
      id: 'logLifecycle.itemDecide',
      menuId: 'log-model-round',
      inputKeys: VF_DECISION_INPUT_KEYS,
      permission: VF_ITEM_DECIDE_PERMISSION.permission,
      requiresScope: false,
      concurrency: 'none',
      idempotencyKeyFormat: 'uuid-v4',
      invalidates: ['logLifecycle.vfReviewItems'],
    },
    authorize,
    authorizeAtCommit: (actor, tx) => canAct(tx, actor),
    validate(input) {
      const result = parseVfDecisionInput(input);
      return result.success ? [] : result.fields;
    },
    async handle(tx, actor, raw, { idempotencyKey: decisionId }) {
      const parsed = parseVfDecisionInput(raw);
      if (!parsed.success) throw new MenuActionInvalidError(parsed.fields);

      const input = parsed.data;
      const { requestId, itemId, verdictRevision, choice, expectedVersion, classification, reason: submittedReason, ...content } = input;
      const { workspace_id: workspaceId, actor_id: actorId } = actor;
      const viewer = viewerOf(actor);

      await lockVfDecisionId(tx, workspaceId, decisionId);
      await requireAccess(tx, actor, requestId);
      const saved = await vfDecisionById(tx, workspaceId, decisionId);
      if (saved) {
        // Use the predecessor from the saved submission, which may no longer be current.
        const reason = submittedReason ?? VF_RECOMMENDATION_AGREEMENT_REASON;
        if (saved.classification !== (classification ?? null) || saved.actorId !== actorId || saved.decisionVersion !== expectedVersion + 1 ||
          saved.decisionDigest !== vfDecisionDigest({ ...input, reason }, { decisionId, actorId, previousDecisionId: saved.previousDecisionId })) {
          throw invalid('idempotencyKey', 'decision_id_reused' satisfies VfDecisionConflictCode);
        }
        return { data: saved.receipt, version: null };
      }

      const request = await lockRequest(tx, workspaceId, requestId, viewer);
      await requireAccess(tx, actor, requestId);
      if (!request?.roundId) throw vfRequestNotFound();
      const round = await lockVfReviewRound(tx, workspaceId, request.roundId);
      await requireAccess(tx, actor, requestId);
      if (!round) throw vfRequestNotFound();
      if (round.status !== 'open') throw invalid('requestId', 'round_closed');

      const pointer = await lockVfDecisionPointer(tx, { workspaceId, requestId, itemId });
      await requireAccess(tx, actor, requestId);
      const snapshot = await currentVfReviewSnapshot(tx, viewer, requestId);
      const [item] = snapshot ? await vfReviewItemsById(tx, viewer, { requestId, verdictRevision: snapshot.verdictRevision, itemIds: [itemId] }) : [];
      // The projection reads filter by current ACL too. Confirm access before disclosing any conflict.
      await requireAccess(tx, actor, requestId);
      const binding = snapshot && item ? { ...item, snapshotDigest: snapshot.snapshotDigest } : null;
      // Conflicts first: a stale or undecidable submission is answered as such even when its reason is missing.
      const conflict = judgeVfDecision(input, binding, pointer?.decisionVersion ?? 0);
      if (conflict) throw new MenuActionInvalidError([conflict]);
      const reason = vfDecisionReasonFor(input, item?.recommendation?.recommendedClass);
      if (reason === null) throw invalid('reason', 'required');
      const decisionInput = { ...input, reason };

      const previousDecisionId = pointer?.decisionId ?? null;
      const decisionDigest = vfDecisionDigest(decisionInput, { decisionId, actorId, previousDecisionId });
      const decisionVersion = expectedVersion + 1;
      const receipt = await insertVfDecisionAtDbClock(tx, {
        ...content, reason, classification, workspaceId, requestId, itemId, verdictRevision, choice, decisionId, actorId, previousDecisionId,
        decisionVersion, decisionDigest,
        receipt: { decisionId, requestId, itemId, verdictRevision, decisionDigest, decisionVersion },
      });
      await audit.record(tx, {
        workspace_id: workspaceId,
        actor_id: actorId,
        event_type: 'lifecycle.item.decided',
        subject_type: 'execution_request',
        subject_id: requestId,
        summary: 'VF review item decision recorded',
        detail: { decisionId, itemId, choice, verdictRevision, decisionVersion, ...(classification && { classification }) },
      });
      return { data: receipt, version: null };
    },
  } satisfies MenuActionDeclaration);
}
