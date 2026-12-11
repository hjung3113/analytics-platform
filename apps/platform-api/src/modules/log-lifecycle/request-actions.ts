import { noReplayTargets, replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { viewerOf } from '../log-knowledge/index.js';
// The validation request write actions (#1445 d, design §5, ADR-0117 decisions 2, 8, 9): register, cancel and restore a request
// (`lifecycle.round.manage`, human session or token), plus the two admin settings of the queue: `queueSettingsUpdate`
// (run window, lease, immediate limit, excerpt retention, engine profiles), `excerptDelete` (erase excerpt and diagnostic bodies of a Round or attempt) and `excerptAccessSet` (who may read the excerpts of a source
// owner, the right `lifecycle.excerpt.read`). Every write is one transaction: row change + `core.audit_log` row.
// Audit detail is body-free (packages/feature/shared/src/audit/log-lifecycle.ts).

import { createHash } from 'node:crypto';

import type { Tx } from '../../db/tx.js';
import { createAuditService } from '../core/audit/audit-service.js';
import {
  type ActionHandlerResult,
  type FieldError,
  type MenuActionDeclaration,
  MenuActionInvalidError,
} from '../menu-dispatch/types.js';
import { type CheckService, applyAdminModuleBypass } from '../permissions/check-service.js';
import { type PlatformActor, holdsPlatformPermission } from '../platform-port/permissions.js';
import { DEFAULT_MAX_ATTEMPTS, parseQueueInput, QUEUE_INPUT_KEYS, type QueueOp, validateQueueInput } from './domain/queue-input.js';
import { readOpinionScale } from './domain/opinion-input.js';
import { canRestoreRequest } from './domain/request-states.js';
import { parseRunWindow } from './domain/run-window.js';
import { LOG_VALIDATION_REQUESTS_MENU_ID } from './menu.js';
import { LIFECYCLE_ROUND_MENU_PERMISSION, LIFECYCLE_ROUND_PERMISSION } from './round-actions.js';
import {
  attemptOwner,
  cancelRequest,
  countActiveImmediate,
  EXCERPT_ERASE_BATCH,
  eraseExcerpts,
  getQueueSettings,
  getRound,
  insertRequest,
  lockImmediateQuota,
  lockQueueSettings,
  lockRequest,
  putQueueSettings,
  restoreRequest,
  roundHasReceivedLogs,
  setExcerptReader,
} from './repositories/queue-write.js';
import { actorInWorkspace } from './repositories/lifecycle-write.js';

const INVALIDATES = ['logLifecycle.requests', 'logLifecycle.requestDetail'] as const;
const invalid = (...errors: FieldError[]) => new MenuActionInvalidError(errors);
const unknownProfile = (field: 'engineProfileRef' | 'defaultEngineProfile') => invalid({ path: [field], code: 'unknown_engine_profile' });
const profileIsKnown = (profiles: readonly string[], ref: string | null) => ref === null || profiles.includes(ref);
/** Queue-local field code of the per-user immediate limit (ADR-0117 decision 8). */
export const IMMEDIATE_LIMIT_CODE = 'queue.immediate_limit';

/** The count and the write that follows share a per-workspace, per-requester advisory lock. */
async function reserveImmediateSlot(tx: Tx, workspaceId: string, requesterId: string): Promise<void> {
  await lockImmediateQuota(tx, workspaceId, requesterId);
  const settings = await getQueueSettings(tx, workspaceId);
  if ((await countActiveImmediate(tx, workspaceId, requesterId)) >= settings.immediateLimit) {
    throw invalid({ path: ['immediate'], code: IMMEDIATE_LIMIT_CODE });
  }
}

const roundRequestVersion: NonNullable<MenuActionDeclaration['currentVersion']> = async (tx, actor, input) => {
  const row = await lockRequest(tx, actor.workspace_id, input.id as string, viewerOf(actor));
  return row && row.roundId !== null ? String(row.rowVersion) : null;
};

export interface RequestActionDeps {
  checkService: CheckService;
}

/** sha256 of the canonical request identity: which round (and so which samples) with which engine profile. */
export function requestDigest(roundId: string, sampleManifestDigest: string, engineProfileRef: string | null): string {
  return createHash('sha256').update(JSON.stringify({ roundId, sampleManifestDigest, engineProfileRef }), 'utf8').digest('hex');
}

export function requestActions(deps: RequestActionDeps): MenuActionDeclaration[] {
  const audit = createAuditService();

  const authorizeManage = async (actor: PlatformActor, tx: Tx) =>
    applyAdminModuleBypass(
      actor.role_level,
      LIFECYCLE_ROUND_PERMISSION,
      await deps.checkService.checkCapability(actor, LIFECYCLE_ROUND_PERMISSION, { workspace_id: actor.workspace_id }, { tx }),
    ).allow;
  // Admin-only settings: the same `console:access` judgment (workspace.admin) the console actions use.
  const authorizeAdmin = (actor: PlatformActor, tx: Tx) => holdsPlatformPermission(deps.checkService, actor, 'console:access', { tx });

  const spec = (op: QueueOp, concurrency: 'none' | 'version', admin: boolean) => ({
    id: `logLifecycle.${op}`,
    menuId: LOG_VALIDATION_REQUESTS_MENU_ID,
    inputKeys: QUEUE_INPUT_KEYS[op],
    permission: admin ? 'console:access' : LIFECYCLE_ROUND_MENU_PERMISSION,
    requiresScope: false,
    concurrency,
    invalidates: op === 'queueSettingsUpdate' ? [...INVALIDATES, 'logLifecycle.queueStatus'] : INVALIDATES,
  });

  const requestCreate: MenuActionDeclaration = {
    receiptPaths: { targets: ['requestId'], fixed: ['version'] },
    replayTargets: (input, receipt) => replayTargetsOf(
      ['lifecycle.round', input.roundId],
      ['lifecycle.request', replayField(receipt, 'requestId')],
    ),
    spec: spec('requestCreate', 'none', false),
    authorize: authorizeManage,
    authorizeAtCommit: authorizeManage,
    validate: (input) => validateQueueInput('requestCreate', input),
    async handle(tx, actor, input, ctx): Promise<ActionHandlerResult> {
      const ws = actor.workspace_id;
      const parsed = parseQueueInput('requestCreate', input);
      if (!parsed.ok) throw new Error('action requestCreate: validate passed but parse failed');
      const v = parsed.value;
      const round = await getRound(tx, ws, v.roundId, viewerOf(actor));
      if (!round) throw invalid({ path: ['roundId'], code: 'not_found' });
      if (round.status !== 'open') throw invalid({ path: ['roundId'], code: 'round_closed' });
      // Remove when the lease-bound worker read (ADR-0117 amendment 4) ships.
      if (await roundHasReceivedLogs(tx, ws, round.id)) {
        throw invalid({ path: ['roundId'], code: 'archive_inputs_unavailable' });
      }
      const immediate = v.immediate === true;
      // The per-user count and the insert that follows it are one critical section (advisory lock per workspace + user).
      if (immediate) await lockImmediateQuota(tx, ws, actor.actor_id);
      const settings = await getQueueSettings(tx, ws);
      const engineProfileRef = v.engineProfileRef === undefined ? settings.defaultEngineProfile : v.engineProfileRef;
      if (!profileIsKnown(settings.engineProfiles, engineProfileRef)) throw unknownProfile('engineProfileRef');
      if (immediate && (await countActiveImmediate(tx, ws, actor.actor_id)) >= settings.immediateLimit) {
        throw invalid({ path: ['immediate'], code: IMMEDIATE_LIMIT_CODE });
      }
      const maxAttempts = v.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
      const row = await insertRequest(tx, {
        workspaceId: ws,
        roundId: round.id,
        priority: v.priority,
        immediate,
        requestDigest: requestDigest(round.id, round.sampleManifestDigest, engineProfileRef),
        engineProfileRef,
        requestedByActorId: actor.actor_id,
        idempotencyKey: ctx.idempotencyKey,
        maxAttempts,
      });
      await audit.record(tx, {
        workspace_id: ws,
        actor_id: actor.actor_id,
        event_type: 'lifecycle.request.created',
        subject_type: 'execution_request',
        subject_id: row.id,
        summary: 'validation request registered',
        detail: { roundId: round.id, priority: row.priority, immediate, maxAttempts },
      });
      return { data: { requestId: row.id, version: String(row.rowVersion) }, version: null };
    },
  };

  const requestCancel: MenuActionDeclaration = {
    receiptPaths: { targets: ['requestId'], fixed: ['version'] },
    replayTargets: (input, receipt) => replayTargetsOf(['lifecycle.request', input.id], ['lifecycle.request', replayField(receipt, 'requestId')]),
    spec: spec('requestCancel', 'version', false),
    authorize: authorizeManage,
    authorizeAtCommit: authorizeManage,
    validate: (input) => validateQueueInput('requestCancel', input),
    currentVersion: roundRequestVersion,
    async handle(tx, actor, input): Promise<ActionHandlerResult> {
      const ws = actor.workspace_id;
      const parsed = parseQueueInput('requestCancel', input);
      if (!parsed.ok) throw new Error('action requestCancel: validate passed but parse failed');
      const row = await lockRequest(tx, ws, parsed.value.id, viewerOf(actor));
      if (!row || row.roundId === null) throw new Error('action requestCancel: currentVersion judged not_found first');
      if (row.state !== 'queued' && row.state !== 'claimed') throw invalid({ path: ['id'], code: 'illegal_transition' });
      const reason = parsed.value.reason ?? null;
      if (row.state === 'claimed' && reason === null) throw invalid({ path: ['reason'], code: 'required' });
      const version = String(await cancelRequest(tx, ws, row.id, reason));
      await audit.record(tx, {
        workspace_id: ws,
        actor_id: actor.actor_id,
        event_type: 'lifecycle.request.cancelled',
        subject_type: 'execution_request',
        subject_id: row.id,
        summary: 'validation request cancelled',
        detail: { roundId: row.roundId, from: row.state },
      });
      return { data: { requestId: row.id, version }, version };
    },
  };

  const requestRestore: MenuActionDeclaration = {
    receiptPaths: { targets: ['requestId'], fixed: ['version'] },
    replayTargets: (input, receipt) => replayTargetsOf(['lifecycle.request', input.id], ['lifecycle.request', replayField(receipt, 'requestId')]),
    spec: spec('requestRestore', 'version', false),
    authorize: authorizeManage,
    authorizeAtCommit: authorizeManage,
    validate: (input) => validateQueueInput('requestRestore', input),
    currentVersion: roundRequestVersion,
    async handle(tx, actor, input): Promise<ActionHandlerResult> {
      const ws = actor.workspace_id;
      const viewer = viewerOf(actor);
      const parsed = parseQueueInput('requestRestore', input);
      if (!parsed.ok) throw new Error('action requestRestore: validate passed but parse failed');
      const row = await lockRequest(tx, ws, parsed.value.id, viewer);
      if (!row || row.roundId === null) throw new Error('action requestRestore: currentVersion judged not_found first');
      if (!canRestoreRequest(row.state, row.cancelledFrom)) throw invalid({ path: ['id'], code: 'illegal_transition' });
      const round = await getRound(tx, ws, row.roundId, viewer);
      if (round?.status !== 'open') throw invalid({ path: ['roundId'], code: 'round_closed' });
      if (row.immediate) await reserveImmediateSlot(tx, ws, row.requestedByActorId);

      const version = String(await restoreRequest(tx, ws, row.id, row.rowVersion));
      await audit.record(tx, {
        workspace_id: ws,
        actor_id: actor.actor_id,
        event_type: 'lifecycle.request.restored',
        subject_type: 'execution_request',
        subject_id: row.id,
        summary: 'validation request restored',
        detail: { roundId: row.roundId },
      });
      return { data: { requestId: row.id, version }, version };
    },
  };

  const queueSettingsUpdate: MenuActionDeclaration = {
    receiptPaths: { fixed: ['changed[]'] },
    replayTargets: noReplayTargets('Queue settings return only the names of changed settings.'),
    spec: spec('queueSettingsUpdate', 'none', true),
    authorize: authorizeAdmin,
    authorizeAtCommit: authorizeAdmin,
    validate: (input) => validateQueueInput('queueSettingsUpdate', input),
    async handle(tx, actor, input): Promise<ActionHandlerResult> {
      const ws = actor.workspace_id;
      const parsed = parseQueueInput('queueSettingsUpdate', input);
      if (!parsed.ok) throw new Error('action queueSettingsUpdate: validate passed but parse failed');
      const v = parsed.value;
      const current = await lockQueueSettings(tx, ws);
      const next = {
        runWindow: v.runWindow === undefined ? current.runWindow : (parseRunWindow(v.runWindow) ?? current.runWindow),
        leaseSeconds: v.leaseSeconds ?? current.leaseSeconds,
        immediateLimit: v.immediateLimit ?? current.immediateLimit,
        excerptRetentionDays: v.excerptRetentionDays ?? current.excerptRetentionDays,
        opinionScale: v.opinionScale === undefined ? current.opinionScale : readOpinionScale(v.opinionScale),
        engineProfiles: v.engineProfiles ?? current.engineProfiles,
        defaultEngineProfile: v.defaultEngineProfile === undefined ? current.defaultEngineProfile : v.defaultEngineProfile,
      };
      if (!profileIsKnown(next.engineProfiles, next.defaultEngineProfile)) throw unknownProfile('defaultEngineProfile');
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(current[k]));
      if (changed.length === 0) return { data: { changed: [] }, version: null };
      await putQueueSettings(tx, ws, actor.actor_id, next);
      await audit.record(tx, {
        workspace_id: ws,
        actor_id: actor.actor_id,
        event_type: 'lifecycle.queue_settings.updated',
        subject_type: 'queue_settings',
        subject_id: ws,
        summary: 'validation queue settings updated',
        detail: { changed },
      });
      return { data: { changed }, version: null };
    },
  };

  const excerptAccessSet: MenuActionDeclaration = {
    receiptPaths: {},
    replayTargets: noReplayTargets('The Admin command returns only the access flag for the supplied Actor and source.'),
    spec: spec('excerptAccessSet', 'none', true),
    authorize: authorizeAdmin,
    authorizeAtCommit: authorizeAdmin,
    validate: (input) => validateQueueInput('excerptAccessSet', input),
    async handle(tx, actor, input): Promise<ActionHandlerResult> {
      const ws = actor.workspace_id;
      const parsed = parseQueueInput('excerptAccessSet', input);
      if (!parsed.ok) throw new Error('action excerptAccessSet: validate passed but parse failed');
      const v = parsed.value;
      if (!(await actorInWorkspace(tx, ws, v.actorId))) throw invalid({ path: ['actorId'], code: 'not_found' });
      await setExcerptReader(tx, { workspaceId: ws, sourceOwner: v.sourceOwner, actorId: v.actorId, grantedBy: actor.actor_id, allowed: v.allowed });
      await audit.record(tx, {
        workspace_id: ws,
        actor_id: actor.actor_id,
        event_type: 'lifecycle.excerpt_access.set',
        subject_type: 'excerpt_reader',
        subject_id: v.actorId,
        summary: 'excerpt read access changed',
        detail: { actorId: v.actorId, allowed: v.allowed },
      });
      return { data: { allowed: v.allowed }, version: null };
    },
  };

  // Administrator's immediate erasure (ADR-0117 decision 7): bodies only, never rule results or evidence; the reason is stored
  // on the erased rows, the audit row carries scope and count. Session-only like the other admin settings (`console:access`).
  const excerptDelete: MenuActionDeclaration = {
    receiptPaths: {},
    replayTargets: (input) => replayTargetsOf(
      ['lifecycle.round', input.scope === 'round' ? input.id : undefined],
      ['lifecycle.attempt', (input.scope === 'attempt' ? input.id : undefined)],
    ),
    spec: spec('excerptDelete', 'none', true),
    authorize: authorizeAdmin,
    authorizeAtCommit: authorizeAdmin,
    validate: (input) => validateQueueInput('excerptDelete', input),
    async handle(tx, actor, input): Promise<ActionHandlerResult> {
      const ws = actor.workspace_id;
      const parsed = parseQueueInput('excerptDelete', input);
      if (!parsed.ok) throw new Error('action excerptDelete: validate passed but parse failed');
      const v = parsed.value;
      let subject: { type: 'validation_round' | 'execution_request'; id: string };
      let count = 0;
      if (v.scope === 'round') {
        const round = await getRound(tx, ws, v.id, viewerOf(actor));
        if (!round) throw invalid({ path: ['id'], code: 'not_found' });
        subject = { type: 'validation_round', id: round.id };
        for (;;) {
          const n = await eraseExcerpts(tx, ws, { roundId: round.id }, v.reason);
          count += n;
          if (n < EXCERPT_ERASE_BATCH) break;
        }
      } else {
        const owner = await attemptOwner(tx, ws, v.id, viewerOf(actor));
        if (!owner) throw invalid({ path: ['id'], code: 'not_found' });
        subject = { type: 'execution_request', id: owner.requestId };
        for (;;) {
          const n = await eraseExcerpts(tx, ws, { attemptId: v.id }, v.reason);
          count += n;
          if (n < EXCERPT_ERASE_BATCH) break;
        }
      }
      await audit.record(tx, {
        workspace_id: ws,
        actor_id: actor.actor_id,
        event_type: 'lifecycle.excerpt.deleted',
        subject_type: subject.type,
        subject_id: subject.id,
        summary: 'log excerpts deleted',
        detail: { scope: v.scope, count, ...(v.scope === 'attempt' ? { attemptId: v.id } : {}) },
      });
      return { data: { count }, version: null };
    },
  };

  return [requestCreate, requestCancel, requestRestore, queueSettingsUpdate, excerptAccessSet, excerptDelete];
}
