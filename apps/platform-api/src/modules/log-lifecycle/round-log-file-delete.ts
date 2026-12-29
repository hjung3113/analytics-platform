import type { RoundLogFileDeleteInput } from '@ap/contract-schemas/log-archive-inspector';
import { projectMaterialDeleteReason } from '@ap/feature-shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { roundLogFileDeletions, roundLogFiles, validationRounds } from '../../db/schema/log-lifecycle.js';
import type { Tx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { uuid } from '../../lib/input/fields.js';
import { deleteParentFile } from '../attachments/index.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { viewerOf } from '../log-knowledge/index.js';
import { replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { markTypedHandler, MenuActionNotFoundError, type MenuActionDeclaration } from '../menu-dispatch/types.js';
import { holdsPlatformPermission, type PlatformActor } from '../platform-port/permissions.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS } from './audit-events.js';
import type { LogLifecycleDeps } from './deps.js';
import { LOG_MODELS_MENU_ID } from './menu.js';
import { lockRoundProject, projectIdOfRound } from './repositories/gate.js';
import { insertEvent } from './repositories/lifecycle-write.js';
import { fieldErrors } from './validation-issue-actions.js';

const audit = createAuditService(LOG_LIFECYCLE_AUDIT_EVENTS);

const inputSchema: z.ZodType<RoundLogFileDeleteInput> = z.object({ attachmentId: uuid, reason: projectMaterialDeleteReason });

export async function lockArchiveOwner(tx: Tx, actor: PlatformActor, attachmentId: string) {
  const workspaceId = actor.workspace_id;
  const viewer = viewerOf(actor);
  const [file] = await tx.select({ roundId: validationRounds.id, ownerSoftwareId: validationRounds.ownerSoftwareId })
    .from(roundLogFiles)
    .innerJoin(validationRounds, and(eq(validationRounds.workspaceId, roundLogFiles.workspaceId), eq(validationRounds.id, roundLogFiles.roundId)))
    .where(and(eq(roundLogFiles.workspaceId, workspaceId), eq(roundLogFiles.attachmentId, attachmentId))).limit(1);
  if (!file) return null;
  const projectId = await projectIdOfRound(tx, workspaceId, file.roundId, viewer);
  if (!projectId || !(await lockRoundProject(tx, workspaceId, projectId, file.roundId, viewer))) return null;
  return { projectId, ...file };
}

export function roundLogFileDeleteAction(deps: LogLifecycleDeps) {
  const allowed: MenuActionDeclaration['authorize'] = async (actor, tx) =>
    currentAuthContext().kind === 'session' && holdsPlatformPermission(deps.checkService, actor, 'console:access', { tx });
  return markTypedHandler({
    spec: {
      id: 'logLifecycle.roundLogFileDelete', menuId: LOG_MODELS_MENU_ID, permission: 'console:access',
      inputKeys: ['attachmentId', 'reason'], requiresScope: false, concurrency: 'none',
      invalidates: ['logLifecycle.roundLogFiles', 'logLifecycle.projectEvents', 'logLifecycle.roundLogEntryPreview', 'logLifecycle.roundWorkspace', 'logLifecycle.models'],
    },
    receiptPaths: {
      targets: ['attachmentId'],
      metadata: { eventId: 'Tombstone ID in the checked Round archive history.' },
    },
    replayTargets: (input, receipt) => replayTargetsOf(
      ['lifecycle.roundLogArchive', input.attachmentId],
      ['lifecycle.roundLogArchive', replayField(receipt, 'attachmentId')],
    ),
    authorize: allowed,
    validate(input) {
      const result = inputSchema.safeParse(input);
      return result.success ? [] : result.error.issues.map(issue => ({ path: issue.path.map(String), code: issue.message }));
    },
    async handle(tx, actor, input) {
      const { attachmentId, reason } = inputSchema.parse(input);
      const target = await lockArchiveOwner(tx, actor, attachmentId);
      if (!target) throw new MenuActionNotFoundError();
      const { roundId, projectId, ownerSoftwareId } = target;
      const workspaceId = actor.workspace_id;
      const actorId = actor.actor_id;
      const deleted = await deleteParentFile(tx, {
        attachmentId, parentKind: 'validation_round_log', parentId: roundId, workspaceId, actorId, reason,
      }, { service: audit, event: 'lifecycle.round.log_file_deleted', summary: 'received Round log archive deleted' }, async (id) => {
        const [tombstone] = await tx.insert(roundLogFileDeletions).values({ workspaceId, roundId, attachmentId: id, actorId, reason })
          .returning({ id: roundLogFileDeletions.id });
        if (!tombstone) throw new Error('Round log deletion did not return its tombstone id');
        await insertEvent(tx, { workspaceId, projectId, actorId, kind: 'round_log_file_deleted', before: {},
          after: {
            roundId, attachmentId: id, eventId: tombstone.id,
            ...(ownerSoftwareId === null ? {} : { softwareId: ownerSoftwareId }),
          } });
        return tombstone.id;
      }).catch(fieldErrors);
      if (!deleted) throw new MenuActionNotFoundError();
      return { data: deleted, version: null };
    },
  } satisfies MenuActionDeclaration);
}
