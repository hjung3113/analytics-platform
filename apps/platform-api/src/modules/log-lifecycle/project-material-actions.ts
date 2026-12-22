import { PROJECT_MATERIALS_PER_ATTACH, projectMaterialDeleteReason } from '@ap/feature-shared';
import { z } from 'zod';

import { projectMaterialDeletions } from '../../db/schema/log-lifecycle.js';
import type { Tx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { attachmentIdList } from '../../lib/input/attachment-ids.js';
import { REQUIRED, uuid } from '../../lib/input/fields.js';
import { deleteParentFile, LinkAttachmentsRejected, linkAttachments } from '../attachments/index.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { viewerOf } from '../log-knowledge/index.js';
import { replayField, replayList, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { markTypedHandler, MenuActionInvalidError, MenuActionNotFoundError, type MenuActionDeclaration } from '../menu-dispatch/types.js';
import { holdsMenuPermission, holdsPlatformPermission, type PlatformActor } from '../platform-port/permissions.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS } from './audit-events.js';
import type { LogLifecycleDeps } from './deps.js';
import { LOG_MODELS_MENU_ID } from './menu.js';
import { lockProject } from './repositories/lifecycle-write.js';
import { LIFECYCLE_ROUND_MENU_PERMISSION, LIFECYCLE_ROUND_PERMISSION } from './round-actions.js';
import { fieldErrors } from './validation-issue-actions.js';

const attach = z.object({ projectId: uuid, attachmentIds: attachmentIdList(uuid, PROJECT_MATERIALS_PER_ATTACH, REQUIRED) });
const remove = z.object({ projectId: uuid, attachmentId: uuid, reason: projectMaterialDeleteReason });
const audit = createAuditService(LOG_LIFECYCLE_AUDIT_EVENTS);

export function projectMaterialActions(deps: LogLifecycleDeps) {
  function action<Name extends string, T extends { projectId: string }, Data extends Record<string, unknown>>(
    name: Name,
    permission: string,
    receiptPaths: MenuActionDeclaration['receiptPaths'],
    schema: z.ZodObject<z.ZodRawShape, 'strip', z.ZodTypeAny, T>,
    allowed: MenuActionDeclaration['authorize'],
    write: (tx: Tx, actor: PlatformActor, input: T) => Promise<Data>,
    replayTargets: MenuActionDeclaration['replayTargets'] = input => replayTargetsOf(['lifecycle.project', input.projectId]),
  ) {
    return {
      receiptPaths,
      replayTargets,
      spec: {
        id: `logLifecycle.${name}` as const, menuId: LOG_MODELS_MENU_ID, inputKeys: Object.keys(schema.shape),
        permission, requiresScope: false, concurrency: 'none', invalidates: ['logLifecycle.projectMaterials', 'logLifecycle.roundWorkspace', 'logLifecycle.models'],
      },
      authorize: allowed,
      validate(input) {
        const result = schema.safeParse(input);
        return result.success ? [] : result.error.issues.map(issue => ({ path: issue.path.map(String), code: issue.message }));
      },
      async handle(tx, actor, input) {
        const parsed = schema.parse(input);
        const project = await lockProject(tx, actor.workspace_id, parsed.projectId, viewerOf(actor));
        if (!project) throw new MenuActionNotFoundError();
        return { data: await write(tx, actor, { ...parsed, projectId: project.id }), version: null };
      },
    } satisfies MenuActionDeclaration;
  }

  return [
    markTypedHandler(action('projectMaterialAttach', LIFECYCLE_ROUND_MENU_PERMISSION, { targets: ['attachmentIds[]'] }, attach,
      (actor, tx) => holdsMenuPermission(deps.checkService, actor, LIFECYCLE_ROUND_PERMISSION, { tx }),
      async (tx, actor, input) => {
        const linked = await linkAttachments(tx, {
          attachmentIds: input.attachmentIds,
          parent: { kind: 'development_project', projectId: input.projectId, workspaceId: actor.workspace_id },
          uploaderActorId: actor.actor_id,
        }).catch((error: unknown) => {
          if (error instanceof LinkAttachmentsRejected) {
            throw new MenuActionInvalidError([{ path: ['attachmentIds', String(error.index)], code: 'invalid' }]);
          }
          throw error;
        });
        const attachmentIds = linked.map(file => file.id);
        await audit.record(tx, {
          workspace_id: actor.workspace_id, actor_id: actor.actor_id,
          event_type: 'lifecycle.project.materials_attached', subject_type: 'development_project',
          subject_id: input.projectId, summary: 'development project materials attached', detail: { attachmentIds },
        });
        return { attachmentIds };
      },
      (input, receipt) => {
        const ids = new Set([...replayList(input.attachmentIds), ...replayList(replayField(receipt, 'attachmentIds'))]
          .filter(id => typeof id === 'string').map(id => id.toLowerCase()));
        return replayTargetsOf(
          ['lifecycle.project', input.projectId],
          ['lifecycle.projectMaterials', ids.size && JSON.stringify([input.projectId, ...ids])],
        );
      })),
    markTypedHandler(action('projectMaterialDelete', 'console:access', {
      metadata: {
        attachmentId: 'Tombstone of the file removed from the checked project.',
        eventId: 'Deletion event of the checked project.',
      },
    }, remove,
      async (actor, tx) => currentAuthContext().kind === 'session'
        && holdsPlatformPermission(deps.checkService, actor, 'console:access', { tx }),
      async (tx, actor, input) => {
        const deleted = await deleteParentFile(tx, {
          attachmentId: input.attachmentId, parentKind: 'development_project', parentId: input.projectId,
          actorId: actor.actor_id, workspaceId: actor.workspace_id, reason: input.reason,
        }, { service: audit, event: 'lifecycle.project.material_deleted', summary: 'development project material deleted' }, async (attachmentId) => {
          const [event] = await tx.insert(projectMaterialDeletions).values({
            workspaceId: actor.workspace_id, projectId: input.projectId,
            attachmentId, actorId: actor.actor_id, reason: input.reason,
          }).returning({ id: projectMaterialDeletions.id });
          if (!event) throw new Error('project material deletion did not return its event id');
          return event.id;
        }).catch(fieldErrors);
        if (!deleted) throw new MenuActionNotFoundError();
        return deleted;
      })),
  ];
}
