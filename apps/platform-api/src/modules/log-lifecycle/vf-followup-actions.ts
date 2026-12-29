import { replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { createAuditService, type AuditService } from '../core/audit/audit-service.js';
import { viewerOf } from '../log-knowledge/index.js';
import { markTypedHandler, MenuActionInvalidError, type MenuActionDeclaration } from '../menu-dispatch/types.js';
import type { CheckService } from '../permissions/check-service.js';
import { canonicalJson } from '../platform-port/index.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS, type LogLifecycleAuditEvent } from './audit-events.js';
import {
  applicableVfDecisions, canTransitionVfFollowup, parseVfFollowupCancel, parseVfFollowupCreate, vfDecisionSetDigest,
  VF_FOLLOWUP_CANCEL_INPUT_KEYS, VF_FOLLOWUP_CREATE_INPUT_KEYS, type VfFollowupKind, type VfFrozenDecision,
} from './domain/vf-followup.js';
import { vfReasonNeedsReentry } from './domain/vf-human-input.js';
import { vfRequestVisible } from './repositories/access-visibility.js';
import { lockRequest } from './repositories/queue-write.js';
import {
  cancelVfFollowup, insertVfFollowup, lockVfFollowup, lockVfFollowupCommandId, vfFollowupByCommandId, vfFollowupVisible,
  type VfFollowupRow,
} from './repositories/vf-followups.js';
import { currentVfDecisionBindings } from './repositories/vf-item-decisions.js';
import { currentVfReviewSnapshot, lockVfReviewRound, vfReviewItemsById } from './repositories/vf-review-snapshots.js';
import { vfHumanAccess, vfRequestNotFound } from './vf-human-access.js';

export const VF_FOLLOWUP_REQUEST_PERMISSION = {
  permission: 'lifecycle:followup-request', capability: 'lifecycle.followup.request',
} as const;

const invalid = (field: string, code: string) => new MenuActionInvalidError([{ path: [field], code }]);

type VfFollowupCreateResult = {
  data: {
    followupId: string;
    requestId: string;
    kind: VfFollowupKind;
    state: 'queued';
    verdictRevision: string;
    decisionSetDigest: string | null;
  };
  version: null;
};

type VfFollowupCancelResult = {
  data: { followupId: string; state: 'cancelled' };
  version: null;
};

function creationData(row: VfFollowupRow): VfFollowupCreateResult['data'] {
  return {
    followupId: row.id, requestId: row.requestId, kind: row.kind, state: 'queued',
    verdictRevision: row.verdictRevision, decisionSetDigest: row.decisionSetDigest,
  };
}

function followupAudit(row: VfFollowupRow, actorId: string, event: 'requested' | 'cancelled'): Parameters<AuditService<LogLifecycleAuditEvent>['record']>[1] {
  return {
    workspace_id: row.workspaceId,
    actor_id: actorId,
    event_type: `lifecycle.vf_followup.${event}`,
    subject_type: 'execution_request',
    subject_id: row.requestId,
    summary: `VF follow-up ${event}`,
    detail: {
      followupId: row.id, kind: row.kind, verdictRevision: row.verdictRevision,
      ...(row.kind === 'apply' ? { decisionSetDigest: row.decisionSetDigest } : {}),
    },
  };
}

export function vfFollowupActions({ checkService }: { checkService: CheckService }) {
  const audit = createAuditService(LOG_LIFECYCLE_AUDIT_EVENTS);
  const permission = VF_FOLLOWUP_REQUEST_PERMISSION;
  const createAccess = vfHumanAccess(checkService, permission.capability, { idKey: 'requestId', visible: vfRequestVisible });
  const cancelAccess = vfHumanAccess(checkService, permission.capability, { idKey: 'followupId', visible: vfFollowupVisible });
  const commonSpec = {
    menuId: 'log-model-round', permission: permission.permission, requiresScope: false, concurrency: 'none',
    idempotencyKeyFormat: 'uuid-v4', invalidates: ['logLifecycle.vfReviewItems'],
  } as const;

  const create = markTypedHandler({
    receiptPaths: {
      targets: ['followupId', 'requestId'],
      fixed: ['decisionSetDigest', 'kind', 'state'],
      metadata: { verdictRevision: 'Opaque VF producer revision of the snapshot within the checked request.' },
    },
    replayTargets: (input, receipt) => replayTargetsOf(
      ['lifecycle.request', input.requestId],
      ['lifecycle.request', replayField(receipt, 'requestId')],
      ['lifecycle.followup', replayField(receipt, 'followupId')],
    ),
    spec: { ...commonSpec, id: 'logLifecycle.vfFollowupCreate' as const, inputKeys: VF_FOLLOWUP_CREATE_INPUT_KEYS },
    authorize: createAccess.authorize,
    authorizeAtCommit: (actor, tx) => createAccess.canAct(tx, actor),
    validate(input) {
      const parsed = parseVfFollowupCreate(input);
      return parsed.success ? [] : parsed.fields;
    },
    async handle(tx, actor, raw, { idempotencyKey: creationCommandId }): Promise<VfFollowupCreateResult> {
      const parsed = parseVfFollowupCreate(raw);
      if (!parsed.success) throw new MenuActionInvalidError(parsed.fields);
      const input = parsed.data;
      const { requestId, kind, verdictRevision } = input;
      const { workspace_id: workspaceId, actor_id: actorId } = actor;
      const viewer = viewerOf(actor);

      await lockVfFollowupCommandId(tx, workspaceId, creationCommandId);
      await createAccess.requireAccess(tx, actor, requestId);
      const saved = await vfFollowupByCommandId(tx, workspaceId, creationCommandId);
      if (saved) {
        if (saved.requestedByActorId !== actorId || canonicalJson(saved.creationInput) !== canonicalJson(input)) {
          throw invalid('idempotencyKey', 'idempotency_key_reuse');
        }
        return { data: creationData(saved), version: null };
      }

      const request = await lockRequest(tx, workspaceId, requestId, viewer);
      await createAccess.requireAccess(tx, actor, requestId);
      if (!request?.roundId) throw vfRequestNotFound();
      const round = await lockVfReviewRound(tx, workspaceId, request.roundId);
      await createAccess.requireAccess(tx, actor, requestId);
      if (!round) throw vfRequestNotFound();
      if (round.status !== 'open') throw invalid('requestId', 'round_closed');

      const snapshot = await currentVfReviewSnapshot(tx, viewer, requestId);
      await createAccess.requireAccess(tx, actor, requestId);
      if (!snapshot) throw invalid('verdictRevision', 'proposal_pending');
      if (snapshot.verdictRevision !== verdictRevision) throw invalid('verdictRevision', 'projection_changed');

      let frozenDecisions: VfFrozenDecision[] | null = null;
      let decisionSetDigest: string | null = null;
      if (input.kind === 'apply') {
        const decisions = await currentVfDecisionBindings(tx, viewer, requestId);
        const items = await vfReviewItemsById(tx, viewer, { requestId, verdictRevision, itemIds: decisions.map(({ itemId }) => itemId) });
        await createAccess.requireAccess(tx, actor, requestId);
        frozenDecisions = applicableVfDecisions(items, decisions.filter(({ reason }) => !vfReasonNeedsReentry(reason)));
        decisionSetDigest = vfDecisionSetDigest(frozenDecisions);
        if (decisionSetDigest !== input.decisionSetDigest) throw invalid('decisionSetDigest', 'projection_changed');
        if (frozenDecisions.length === 0) throw invalid('decisionSetDigest', 'no_applicable_decisions');
      }

      const created = await insertVfFollowup(tx, {
        workspaceId, requestId, requestedByActorId: actorId, creationCommandId, creationInput: input,
        kind, verdictRevision, decisionSetDigest, frozenDecisions,
      });
      // The partial unique index can wait for a concurrent update releasing the open slot.
      await createAccess.requireAccess(tx, actor, requestId);
      if (!created) throw invalid('kind', 'followup_already_open');
      await audit.record(tx, followupAudit(created, actorId, 'requested'));
      return { data: creationData(created), version: null };
    },
  } satisfies MenuActionDeclaration);

  const cancel = markTypedHandler({
    receiptPaths: { targets: ['followupId'], fixed: ['state'] },
    replayTargets: (input, receipt) => replayTargetsOf(
      ['lifecycle.followup', input.followupId],
      ['lifecycle.followup', replayField(receipt, 'followupId')],
    ),
    spec: { ...commonSpec, id: 'logLifecycle.vfFollowupCancel' as const, inputKeys: VF_FOLLOWUP_CANCEL_INPUT_KEYS },
    authorize: cancelAccess.authorize,
    authorizeAtCommit: (actor, tx) => cancelAccess.canAct(tx, actor),
    validate(input) {
      const parsed = parseVfFollowupCancel(input);
      return parsed.success ? [] : parsed.fields;
    },
    async handle(tx, actor, raw): Promise<VfFollowupCancelResult> {
      const parsed = parseVfFollowupCancel(raw);
      if (!parsed.success) throw new MenuActionInvalidError(parsed.fields);
      const { followupId, reason } = parsed.data;
      const row = await lockVfFollowup(tx, actor.workspace_id, followupId);
      if (!row) throw vfRequestNotFound();
      await cancelAccess.requireAccess(tx, actor, row.requestId);
      if (!canTransitionVfFollowup(row.state, 'cancelled')) throw invalid('followupId', 'illegal_transition');

      await cancelVfFollowup(tx, row, actor.actor_id, reason);
      await cancelAccess.requireAccess(tx, actor, row.requestId);
      await audit.record(tx, followupAudit(row, actor.actor_id, 'cancelled'));
      return { data: { followupId, state: 'cancelled' }, version: null };
    },
  } satisfies MenuActionDeclaration);

  return [create, cancel];
}
