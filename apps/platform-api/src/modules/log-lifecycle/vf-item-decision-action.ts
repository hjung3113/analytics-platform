import type { Tx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { viewerOf } from '../log-knowledge/index.js';
import { MenuActionForbiddenError, MenuActionInvalidError, type MenuActionDeclaration } from '../menu-dispatch/types.js';
import type { CheckService } from '../permissions/check-service.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import {
  judgeVfDecision, parseVfDecisionInput, vfDecisionDigest, vfDecisionRequestId, VF_DECISION_INPUT_KEYS, type VfDecisionReceipt,
} from './domain/vf-item-decision.js';
import { actorIsHuman } from './repositories/gate.js';
import { lockRequest } from './repositories/queue-write.js';
import {
  insertVfDecision, lockVfDecisionId, lockVfDecisionPointer, lockVfDecisionRound, vfDecisionById, vfDecisionRequestVisible,
} from './repositories/vf-item-decisions.js';
import { currentVfReviewSnapshot, vfReviewItemsById } from './repositories/vf-review-snapshots.js';

export const VF_ITEM_DECIDE_PERMISSION = {
  permission: 'lifecycle:item-decide', capability: 'lifecycle.item.decide',
} as const;

const notFound = () => new HttpError('not_found.record', 'validation request not found');
const invalid = (field: string, code: string) => new MenuActionInvalidError([{ path: [field], code }]);

export function vfItemDecisionAction({ checkService }: { checkService: CheckService }): MenuActionDeclaration {
  const audit = createAuditService();

  async function canDecide(tx: Tx, actor: PlatformActor): Promise<boolean> {
    // Check the capability before the session guard so the token gate audits a session-only denial.
    const permission = await checkService.checkCapability(actor, VF_ITEM_DECIDE_PERMISSION.capability, { workspace_id: actor.workspace_id }, { tx });
    return permission.allow && currentAuthContext().kind === 'session' && await actorIsHuman(tx, actor.workspace_id, actor.actor_id);
  }

  async function requireAccess(tx: Tx, actor: PlatformActor, requestId: string): Promise<void> {
    if (!await canDecide(tx, actor)) throw new MenuActionForbiddenError();
    if (!await vfDecisionRequestVisible(tx, viewerOf(actor), requestId)) throw notFound();
  }

  return {
    spec: {
      id: 'logLifecycle.itemDecide',
      menuId: 'log-model-round',
      inputKeys: VF_DECISION_INPUT_KEYS,
      permission: VF_ITEM_DECIDE_PERMISSION.permission,
      requiresScope: false,
      concurrency: 'none',
      idempotencyKeyFormat: 'uuid-v4',
      invalidates: [],
    },
    async authorize(actor, tx, input) {
      if (!await canDecide(tx, actor)) return false;
      const request = vfDecisionRequestId.safeParse(input?.requestId);
      if (request.success && !await vfDecisionRequestVisible(tx, viewerOf(actor), request.data)) throw notFound();
      return true;
    },
    async canReplay(tx, actor, input) {
      if (!await canDecide(tx, actor)) throw new MenuActionForbiddenError();
      const request = vfDecisionRequestId.safeParse(input.requestId);
      return request.success && await vfDecisionRequestVisible(tx, viewerOf(actor), request.data);
    },
    validate(input) {
      const result = parseVfDecisionInput(input);
      return result.success ? [] : result.fields;
    },
    async handle(tx, actor, raw, { idempotencyKey: decisionId }) {
      const parsed = parseVfDecisionInput(raw);
      if (!parsed.success) throw new MenuActionInvalidError(parsed.fields);

      const input = parsed.data;
      const { requestId, itemId, verdictRevision, choice, expectedVersion, ...content } = input;
      const { workspace_id: workspaceId, actor_id: actorId } = actor;
      const viewer = viewerOf(actor);

      await lockVfDecisionId(tx, workspaceId, decisionId);
      await requireAccess(tx, actor, requestId);
      const saved = await vfDecisionById(tx, workspaceId, decisionId);
      if (saved) {
        // Use the predecessor from the saved submission, which may no longer be current.
        if (saved.actorId !== actorId || saved.decisionVersion !== expectedVersion + 1 ||
          saved.decisionDigest !== vfDecisionDigest(input, { decisionId, actorId, previousDecisionId: saved.previousDecisionId })) {
          throw invalid('idempotencyKey', 'decision_id_reused');
        }
        return { data: saved.receipt, version: null };
      }

      const request = await lockRequest(tx, workspaceId, requestId, viewer);
      await requireAccess(tx, actor, requestId);
      if (!request?.roundId) throw notFound();
      const round = await lockVfDecisionRound(tx, workspaceId, request.roundId);
      await requireAccess(tx, actor, requestId);
      if (!round) throw notFound();
      if (round.status !== 'open') throw invalid('requestId', 'round_closed');

      const pointer = await lockVfDecisionPointer(tx, { workspaceId, requestId, itemId });
      await requireAccess(tx, actor, requestId);
      const snapshot = await currentVfReviewSnapshot(tx, viewer, requestId);
      const [item] = snapshot ? await vfReviewItemsById(tx, viewer, { requestId, verdictRevision: snapshot.verdictRevision, itemIds: [itemId] }) : [];
      // The projection reads filter by current ACL too. Confirm access before disclosing any conflict.
      await requireAccess(tx, actor, requestId);
      const binding = snapshot && item ? { ...item, snapshotDigest: snapshot.snapshotDigest } : null;
      const conflict = judgeVfDecision(input, binding, pointer?.decisionVersion ?? 0);
      if (conflict) throw new MenuActionInvalidError([conflict]);

      const previousDecisionId = pointer?.decisionId ?? null;
      const decisionDigest = vfDecisionDigest(input, { decisionId, actorId, previousDecisionId });
      const decisionVersion = expectedVersion + 1;
      const recordedAt = new Date();
      const receipt: VfDecisionReceipt = { decisionId, requestId, itemId, verdictRevision, decisionDigest, decisionVersion, recordedAt: recordedAt.toISOString() };
      await insertVfDecision(tx, {
        ...content, workspaceId, requestId, itemId, verdictRevision, choice, decisionId, actorId, previousDecisionId,
        decisionVersion, decisionDigest, recordedAt, receipt,
      });
      await audit.record(tx, {
        workspace_id: workspaceId,
        actor_id: actorId,
        event_type: 'lifecycle.item.decided',
        subject_type: 'execution_request',
        subject_id: requestId,
        summary: 'VF review item decision recorded',
        detail: { decisionId, itemId, choice, verdictRevision, decisionVersion },
      });
      return { data: receipt, version: null };
    },
  };
}
