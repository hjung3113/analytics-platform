import { ROUND_RESULT_SEND_ID, type RoundResultSendReceipt } from '@ap/contract-schemas';
import { replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { roundLogFiles, roundLogSampleSet } from '@ap/contract-schemas/log-archive-inspector';
import { roundLogFiles as roundLogFileTable } from '../../db/schema/log-lifecycle.js';
import { viewerOf } from '../log-knowledge/index.js';
// The validation round write actions (#1444 c, design §3/§5): open and close. Right: `lifecycle.round.manage`
// (workspace-scoped, same shape as the project right). Rules: a round opens only on an OPEN project and at most one
// round per project is open (partial unique index); `seq` is allocated under the project row lock; `stage` is the
// project's stage at open; the sample set, its digest and the server-computed spec pin are immutable from insert (DB
// guard trigger; there is no edit action). `roundClose` is final. Opening with received logs also appends a development event.

import { LinkAttachmentsRejected, linkAttachments, readRoundLogUploads } from '../attachments/index.js';
import type { EntityLinksActor, EntityLinksService } from '../entity-links/index.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { isUuid } from '../../lib/input/fields.js';
import type { Tx } from '../../db/tx.js';
import {
  type ActionHandlerResult,
  type FieldError,
  type MenuActionDeclaration,
  MenuActionInvalidError,
  MenuActionNotFoundError,
} from '../menu-dispatch/types.js';
import { type CheckService, applyAdminModuleBypass } from '../permissions/check-service.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import type { KnowledgeLookup } from '../log-knowledge/index.js';
import { LIFECYCLE_INPUT_KEYS, parseLifecycleInput, parseRoundOpen, type RoundOpenInput, validateLifecycleInput } from './domain/lifecycle-input.js';
import { sampleManifestDigest } from './domain/sample-set.js';
import { isOpenStage } from './domain/stage-transitions.js';
import { LOG_MODELS_MENU_ID } from './menu.js';
import {
  OPEN_ROUND_CONSTRAINT,
  closeRound,
  insertEvent,
  insertRound,
  lockProject,
  lockRound,
  mapUnique,
  nextRoundSeq,
} from './repositories/lifecycle-write.js';

import { lockRoundProject, projectIdOfRound } from './repositories/gate.js';
import { roundInWorkspace } from './repositories/lifecycle-read.js';
import { readRoundSummaryRef } from './repositories/round-results.js';

export const LIFECYCLE_ROUND_PERMISSION = 'lifecycle.round.manage';
/** The menu permission the Round actions declare: bootstrap lists it exactly for the users `LIFECYCLE_ROUND_PERMISSION` lets write (`platform-port/permissions.ts`). */
export const LIFECYCLE_ROUND_MENU_PERMISSION = 'lifecycle:round-manage';

const INVALIDATES = ['logLifecycle.models', 'logLifecycle.projectDetail', 'logLifecycle.rounds', 'logLifecycle.roundDetail', 'logLifecycle.roundEvidence'] as const;

export interface RoundActionDeps {
  checkService: CheckService;
  knowledgeLookup: KnowledgeLookup;
  entityLinks: Pick<EntityLinksService, 'createNoManagedSystemLink'>;
}

const invalid = (...errors: FieldError[]) => new MenuActionInvalidError(errors);

export function roundActions(deps: RoundActionDeps): MenuActionDeclaration[] {
  const audit = createAuditService();

  const authorize = async (actor: PlatformActor, tx: Tx) =>
    applyAdminModuleBypass(
      actor.role_level,
      LIFECYCLE_ROUND_PERMISSION,
      await deps.checkService.checkCapability(actor, LIFECYCLE_ROUND_PERMISSION, { workspace_id: actor.workspace_id }, { tx }),
    ).allow;

  const base = (op: 'roundOpen' | 'roundClose' | 'roundResultSend' | 'roundEvidenceAttach', concurrency: 'none' | 'version') => ({
    id: `logLifecycle.${op}`,
    menuId: LOG_MODELS_MENU_ID,
    inputKeys: LIFECYCLE_INPUT_KEYS[op],
    permission: LIFECYCLE_ROUND_MENU_PERMISSION,
    requiresScope: false,
    concurrency,
    invalidates: INVALIDATES,
  });

  async function writeRound(
    tx: Tx, actor: PlatformActor, value: RoundOpenInput,
  ): Promise<ActionHandlerResult> {
    const ws = actor.workspace_id;
    // The project row lock orders concurrent opens of one project: the second waits, then sees the first's open round.
    const project = await lockProject(tx, ws, value.projectId, viewerOf(actor));
    if (!project) throw invalid({ path: ['projectId'], code: 'not_found' });
    if (value.expectedStage !== undefined && project.stage !== value.expectedStage) {
      throw invalid({ path: ['expectedStage'], code: 'project_stage_changed' });
    }
    if (!isOpenStage(project.stage)) throw invalid({ path: ['projectId'], code: 'project_not_open' });
    const seq = value.expectedRoundSeq === undefined ? undefined : await nextRoundSeq(tx, ws, project.id);
    if (seq !== value.expectedRoundSeq) throw invalid({ path: ['expectedRoundSeq'], code: 'round_seq_changed' });
    const attachmentIds = 'logUploads' in value ? value.logUploads.attachmentIds : [];
    const rows = attachmentIds.length ? await readRoundLogUploads(tx, actor, attachmentIds, { lock: 'for-open' }) : [];
    const files = roundLogFiles(rows.map(row => {
      if (row.ok) return row;
      const path = row.error.code === 'log_total_too_large' ? ['projectId'] : ['logUploads', ...row.error.path];
      throw invalid({ path, code: row.error.code });
    }));
    const sampleSet = 'sampleSet' in value ? value.sampleSet : roundLogSampleSet(files);
    // The pin is server-computed from the model's effective spec; null = no published revision (shown as 미고정).
    const specPin = await deps.knowledgeLookup.getEffectiveSpecPin(tx, ws, project.modelId, project.softwareId, actor.actor_id);
    const round = await mapUnique(
      () =>
        insertRound(tx, {
          workspaceId: ws,
          actorId: actor.actor_id,
          projectId: project.id,
          ownerModelId: project.modelId,
          ownerSoftwareId: project.softwareId,
          stage: project.stage,
          sampleSet,
          sampleManifestDigest: sampleManifestDigest(sampleSet),
          specPin,
          note: value.note ?? null,
        }, seq),
      OPEN_ROUND_CONSTRAINT,
      () => invalid({ path: ['projectId'], code: 'open_round_exists' }),
    );
    if (attachmentIds.length) {
      try {
        await linkAttachments(tx, {
          attachmentIds,
          parent: { kind: 'validation_round_log', roundId: round.id, workspaceId: ws },
          uploaderActorId: actor.actor_id,
        });
      } catch (error) {
        if (!(error instanceof LinkAttachmentsRejected)) throw error;
        const code = error.reason === 'already_linked' ? 'not_unlinked' : 'not_found';
        throw invalid({ path: ['logUploads', 'attachmentIds', String(error.index)], code });
      }
      await tx.insert(roundLogFileTable).values(files.map(file => ({ ...file, workspaceId: ws, roundId: round.id })));
      await insertEvent(tx, {
        workspaceId: ws, projectId: project.id, actorId: actor.actor_id, kind: 'round_logs_opened', before: {},
        after: {
          roundId: round.id, roundSeq: round.seq, fileCount: files.length,
          ...(round.ownerSoftwareId === null ? {} : { softwareId: round.ownerSoftwareId }),
        },
      });
    }
    await audit.record(tx, {
      workspace_id: ws,
      actor_id: actor.actor_id,
      event_type: 'lifecycle.round.opened',
      subject_type: 'validation_round',
      subject_id: round.id,
      summary: 'validation round opened',
      detail: {
        projectId: project.id,
        seq: round.seq,
        stage: round.stage,
        fileCount: sampleSet.files.length,
        pinned: specPin !== null,
      },
    });
    return { data: { roundId: round.id, seq: round.seq, version: String(round.rowVersion) }, version: null };
  }

  const roundOpen: MenuActionDeclaration = {
    receiptPaths: { targets: ['roundId'], fixed: ['version'] },
    replayTargets: (input, receipt) => replayTargetsOf(
      ['lifecycle.project', input.projectId],
      ['lifecycle.round', replayField(receipt, 'roundId')],
    ),
    spec: { ...base('roundOpen', 'none'), invalidates: [...INVALIDATES, 'logLifecycle.roundLogInspect', 'logLifecycle.roundLogFiles', 'logLifecycle.projectEvents', 'logLifecycle.roundWorkspace'] },
    authorize,
    authorizeAtCommit: authorize,
    validate: (input) => validateLifecycleInput('roundOpen', input),
    async handle(tx, actor, input) {
      const parsed = parseRoundOpen(input);
      if (!parsed.ok) throw new Error('action roundOpen: validate passed but parse failed');
      return writeRound(tx, actor, parsed.value);
    },
  };

  const roundClose: MenuActionDeclaration = {
    receiptPaths: { fixed: ['version'] },
    replayTargets: (input) => replayTargetsOf(['lifecycle.round', input.id]),
    spec: base('roundClose', 'version'),
    authorize,
    authorizeAtCommit: authorize,
    validate: (input) => validateLifecycleInput('roundClose', input),
    async currentVersion(tx, actor, input) {
      const row = await lockRound(tx, actor.workspace_id, input.id as string, viewerOf(actor));
      return row ? String(row.rowVersion) : null;
    },
    async handle(tx, actor, input): Promise<ActionHandlerResult> {
      const ws = actor.workspace_id;
      const parsed = parseLifecycleInput('roundClose', input);
      if (!parsed.ok) throw new Error('action roundClose: validate passed but parse failed');
      const row = await lockRound(tx, ws, parsed.value.id, viewerOf(actor));
      if (!row) throw new Error('action roundClose: currentVersion judged not_found first');
      // Closed is final: the same answer whatever version the caller holds.
      if (row.status !== 'open') throw invalid({ path: ['id'], code: 'illegal_transition' });
      const version = await closeRound(tx, ws, row.id, actor.actor_id);
      await audit.record(tx, {
        workspace_id: ws,
        actor_id: actor.actor_id,
        event_type: 'lifecycle.round.closed',
        subject_type: 'validation_round',
        subject_id: row.id,
        summary: 'validation round closed',
        detail: { projectId: row.projectId, seq: row.seq },
      });
      return { data: { version: String(version) }, version: String(version) };
    },
  };

  const authorizeResultSend = async (actor: PlatformActor, tx: Tx) =>
    currentAuthContext().kind === 'session' && authorize(actor, tx);
  const roundResultSend: MenuActionDeclaration = {
    receiptPaths: { targets: ['roundId'], metadata: { eventId: 'Result send event visible through its checked Round.' } },
    replayTargets: (input, receipt) => replayTargetsOf(
      ['lifecycle.round', input.roundId], ['lifecycle.round', replayField(receipt, 'roundId')],
    ),
    spec: { ...base('roundResultSend', 'none'), id: ROUND_RESULT_SEND_ID, invalidates: ['logLifecycle.roundWorkspace', 'logLifecycle.projectEvents', 'logLifecycle.models'] },
    async authorize(actor, tx, input) {
      if (currentAuthContext().kind !== 'session') return false;
      const roundId = input?.roundId;
      if (typeof roundId === 'string' && isUuid(roundId)
        && !(await roundInWorkspace(tx, actor.workspace_id, roundId, viewerOf(actor)))) throw new MenuActionNotFoundError();
      return authorize(actor, tx);
    },
    authorizeAtCommit: authorizeResultSend,
    validate: (input) => validateLifecycleInput('roundResultSend', input),
    async handle(tx, actor, input): Promise<ActionHandlerResult> {
      const parsed = parseLifecycleInput('roundResultSend', input);
      if (!parsed.ok) throw new Error('action roundResultSend: validate passed but parse failed');
      const { roundId, recipient } = parsed.value;
      const viewer = viewerOf(actor);
      const { workspaceId } = viewer;
      const actorId = actor.actor_id;
      const projectId = await projectIdOfRound(tx, workspaceId, roundId, viewer);
      const project = projectId ? await lockRoundProject(tx, workspaceId, projectId, roundId, viewer) : null;
      const round = project ? await lockRound(tx, workspaceId, roundId, viewer) : null;
      if (!project || !round) throw new MenuActionNotFoundError();
      if (project.stage === 'cancelled') throw invalid({ path: ['roundId'], code: 'project_cancelled' });
      const summaryRef = await readRoundSummaryRef(tx, viewer, round.id);
      const eventId = await insertEvent(tx, {
        workspaceId, projectId: project.id, actorId, kind: 'result_sent', before: {},
        after: {
          roundId: round.id, recipient, summaryRef,
          ...(round.ownerSoftwareId === null ? {} : { softwareId: round.ownerSoftwareId }),
        },
      });
      await audit.record(tx, {
        workspace_id: workspaceId, actor_id: actorId, event_type: 'lifecycle.round.result_sent',
        subject_type: 'validation_round', subject_id: round.id, summary: 'validation round result sent',
        detail: { projectId: project.id, eventId },
      });
      return { data: { roundId: round.id, eventId } satisfies RoundResultSendReceipt, version: null };
    },
  };

  // Manual validation attachment (#1451, D6): link pre-uploaded attachments (`POST /attachments`, uploaded by the caller) to a round
  // as parent kind `validation_round`. Write right = `lifecycle.round.manage` like the other round writes; only an open
  // round takes Evidence (a closed round is final). The link guard (unlinked, not archived, uploaded by the caller)
  // is the attachments module's; any miss rolls the whole call back. Each attachment also gets its Entity Link
  // (attachment -> round, `evidence_of`, ADR-0123) in the same transaction: a failed link write rolls the attach back.
  const roundEvidenceAttach: MenuActionDeclaration = {
    receiptPaths: { targets: ['roundId'] },
    replayTargets: (input, receipt) => replayTargetsOf(['lifecycle.round', input.roundId], ['lifecycle.round', replayField(receipt, 'roundId')]),
    spec: base('roundEvidenceAttach', 'none'),
    authorize,
    authorizeAtCommit: authorize,
    validate: (input) => validateLifecycleInput('roundEvidenceAttach', input),
    async handle(tx, actor, input): Promise<ActionHandlerResult> {
      const ws = actor.workspace_id;
      const parsed = parseLifecycleInput('roundEvidenceAttach', input);
      if (!parsed.ok) throw new Error('action roundEvidenceAttach: validate passed but parse failed');
      const { roundId, attachmentIds } = parsed.value;
      const round = await lockRound(tx, ws, roundId, viewerOf(actor));
      if (!round) throw invalid({ path: ['roundId'], code: 'not_found' });
      if (round.status !== 'open') throw invalid({ path: ['roundId'], code: 'illegal_transition' });
      try {
        await linkAttachments(tx, {
          attachmentIds,
          parent: { kind: 'validation_round', roundId: round.id },
          uploaderActorId: actor.actor_id,
        });
      } catch (err) {
        if (err instanceof LinkAttachmentsRejected) {
          throw invalid({ path: ['attachmentIds', String(err.index)], code: 'invalid' });
        }
        throw err;
      }
      const linkActor: EntityLinksActor = {
        actor_id: actor.actor_id,
        workspace_id: ws,
        role_level: actor.role_level as EntityLinksActor['role_level'],
      };
      for (const attachmentId of attachmentIds) {
        await deps.entityLinks.createNoManagedSystemLink({
          actor: linkActor,
          source: { type: 'manual_validation_attachment', id: attachmentId },
          target: { type: 'validation_round', id: round.id },
          relation_type: 'evidence_of',
          tx,
        });
      }
      await audit.record(tx, {
        workspace_id: ws,
        actor_id: actor.actor_id,
        event_type: 'lifecycle.round.evidence_attached',
        subject_type: 'validation_round',
        subject_id: round.id,
        summary: 'validation round evidence attached',
        detail: { projectId: round.projectId, seq: round.seq, count: attachmentIds.length },
      });
      return { data: { roundId: round.id, count: attachmentIds.length }, version: null };
    },
  };

  return [roundOpen, roundClose, roundResultSend, roundEvidenceAttach];
}
