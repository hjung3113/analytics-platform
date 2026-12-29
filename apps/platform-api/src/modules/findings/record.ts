import type { CapabilityRowsReader } from '../permissions/check-service.js';
import type { ListFindingsResponse } from '@ap/feature-shared';
import {
  type FindingDto,
  type FindingOwnerCandidates,
  type FindingStatus,
  LIST_DEFAULT_LIMIT,
  type LinkTaskRequest,
  type PatchFindingRequest,
  type PatchFindingResponse,
  registeredEntityLinkPairSchema,
} from '@ap/feature-shared';
import { lockRecoveryCommand } from '../../db/recovery-command-lock.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { decodeListCursor, encodeListCursor } from '../../lib/list-cursor.js';
import { findWorkspaceActor } from '../auth/index.js';
import { createEntityLink as insertActiveEntityLink } from '../entity-links/index.js';
import { lockTaskById } from '../tasks/index.js';
import { decideFindingOwnerPatch } from './domain/owner.js';
import { decideFindingStatusTransition, isUserDirectedStatusTarget } from './domain/status.js';
import { decideFindingTaskLink } from './domain/transitions.js';
import { activeFindingTaskLinks, reconcileFindingExecution } from './execution-projection.js';
import { actorFindingListScope, findingListRoleRequired } from './list-scope.js';
import {
  countListRows,
  findCreatedFindingSourceLink,
  findFindingById,
  findFindingIdByDisplayId,
  listFindingsByWorkspace,
} from './repo-read.js';
import {
  insertFindingComment,
  lockFindingById,
  updateFindingLinkedTask,
  updateFindingOwner,
  updateFindingStatus,
} from './repo.js';
import { canManageFinding, canReadFinding, sanitizeCommentBody, toDto } from './service-shared.js';
import { checkFindingManage } from './authorization.js';
import type { FindingsActor, FindingsServiceDeps } from './service.js';

import { listEligibleFindingOwnerActors, validateOwner } from './responsibility.js';

function statusChangeBody(reason: string | undefined): unknown {
  if (reason === undefined) return { type: 'doc', content: [{ type: 'paragraph' }] };
  return sanitizeCommentBody({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: reason }] }],
  });
}

export function createFindingRecord(deps: FindingsServiceDeps) {
  async function requireReadableFinding(actor: FindingsActor, findingId: string, tx?: Tx) {
    const row = await findFindingById(tx ?? deps.db, { workspaceId: actor.workspace_id, findingId });
    if (!row) throw new HttpError('not_found.record', 'finding not found');
    const readable = await canReadFinding(
      deps, actor, row.primary_managed_system_id, tx ? { tx } : undefined,
    );
    if (!readable) throw new HttpError('permission.denied', 'finding.read capability required');
    return row;
  }

  async function getFinding(args: {
    actor: FindingsActor;
    findingId: string;
  }): Promise<FindingDto> {
    const row = await requireReadableFinding(args.actor, args.findingId);
    const source = await findCreatedFindingSourceLink(deps.db, {
      workspaceId: args.actor.workspace_id,
      findingId: row.id,
    });
    return toDto(row, source);
  }

  async function getFindingOwnerCandidates(args: {
    actor: Pick<FindingsActor, 'actor_id' | 'workspace_id'>;
    findingId: string;
  }): Promise<FindingOwnerCandidates> {
    return deps.db.transaction(
      async (tx) => {
        const sessionActor = await findWorkspaceActor(tx, {
          workspaceId: args.actor.workspace_id,
          actorId: args.actor.actor_id,
        });
        if (sessionActor?.actor_type !== 'internal_member') {
          throw new HttpError('auth.session_invalid', 'session actor not active');
        }
        const actor = { ...args.actor, role_level: sessionActor.role_level };
        const finding = await requireReadableFinding(actor, args.findingId, tx);
        const managedSystemId = finding.primary_managed_system_id;
        if (!(await canManageFinding(deps, actor, managedSystemId, { tx }))) {
          throw new HttpError('permission.denied', 'finding.manage capability required');
        }
        const actors = await listEligibleFindingOwnerActors(
          tx, deps.checkService, actor.workspace_id, managedSystemId,
        );
        return { actors };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  // Display id → id for /nav/resolve (#731). Same read authority as getFinding
  // above: workspace row + canReadFinding; missing and unreadable both map to
  // null so the route answers a single identical 404.
  async function resolveDisplayId(args: {
    actor: FindingsActor;
    displayId: string;
  }): Promise<{ id: string } | null> {
    const row = await findFindingIdByDisplayId(deps.db, {
      workspaceId: args.actor.workspace_id,
      displayId: args.displayId,
    });
    if (!row) return null;
    const readable = await canReadFinding(deps, args.actor, row.primary_managed_system_id);
    if (!readable) return null;
    return { id: row.id };
  }

  async function listFindings(args: {
    q?: string;
    actor: FindingsActor;
    managedSystemId?: string;
    execution?: 'none';
    analyticsAreaId?: string;
    status?: Extract<FindingStatus, 'active'>;
    ownerActorId?: string;
    ownerTeamId?: string;
    assignment?: 'assigned' | 'unassigned';
    cursor?: string;
    /** Absent means the shared default (50). */
    limit?: number;
  }): Promise<ListFindingsResponse> {
    const limit = args.limit ?? LIST_DEFAULT_LIMIT;
    if (args.actor.role_level !== 'admin' && args.actor.role_level !== 'developer') {
      throw findingListRoleRequired();
    }

    const cursor = args.cursor === undefined ? undefined : decodeListCursor(args.cursor);
    const scope = await actorFindingListScope(
      deps.db,
      deps.checkService,
      args.actor,
      args.managedSystemId,
    );
    const allowedSystemIds = scope.kind === 'all' ? undefined : scope.managedSystemIds;
    const input = {
      workspaceId: args.actor.workspace_id,
      ...(args.q === undefined ? {} : { q: args.q }),
      ...(args.managedSystemId !== undefined ? { managedSystemId: args.managedSystemId } : {}),
      ...(args.execution !== undefined ? { execution: args.execution } : {}),
      ...(args.analyticsAreaId === undefined ? {} : { analyticsAreaId: args.analyticsAreaId }),
      ...(args.status === undefined ? {} : { status: args.status }),
      ...(args.ownerActorId === undefined ? {} : { ownerActorId: args.ownerActorId }),
      ...(args.ownerTeamId === undefined ? {} : { ownerTeamId: args.ownerTeamId }),
      ...(args.assignment === undefined ? {} : { assignment: args.assignment }),
      ...(allowedSystemIds === undefined ? {} : { allowedSystemIds }),
    };
    const empty = allowedSystemIds?.length === 0;
    const rows = empty
      ? []
      : await listFindingsByWorkspace(deps.db, {
          ...input,
          limit,
          ...(cursor === undefined ? {} : { cursor }),
        });
    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);

    const items = pageRows.map((row) => toDto(row));
    const last = pageRows.at(-1);
    return {
      items,
      page: {
        has_more: hasMore,
        ...(hasMore && last
          ? {
              cursor: encodeListCursor({ timestamp: last.cursor_timestamp as string, id: last.id }),
            }
          : {}),
        ...(args.cursor === undefined
          ? { total: empty ? 0 : await countListRows(deps.db, input) }
          : {}),
      },
    };
  }

  async function countFindings({ actor, managedSystemId }: { actor: FindingsActor; managedSystemId?: string }, readRows?: CapabilityRowsReader): Promise<number> {
    const checkService = readRows ? { ...deps.checkService, loadCapabilityRows: readRows } : deps.checkService;
    const scope = await actorFindingListScope(deps.db, checkService, actor, managedSystemId);
    if (scope.kind === 'scoped' && scope.managedSystemIds.length === 0) return 0;
    return countListRows(deps.db, {
      workspaceId: actor.workspace_id,
      ...(managedSystemId === undefined ? {} : { managedSystemId }),
      ...(scope.kind === 'all' ? {} : { allowedSystemIds: scope.managedSystemIds }),
    });
  }

  async function patchFinding(args: {
    actor: FindingsActor;
    findingId: string;
    input: PatchFindingRequest;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ status: number; body: PatchFindingResponse }> {
    const { actor, findingId, input, idempotencyKey, requestHash } = args;

    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, actor.workspace_id);
      return deps.idempotencyService.runIdempotent<PatchFindingResponse>(
        tx,
        actor.actor_id,
        idempotencyKey,
        requestHash,
        async () => {
          let finding = await lockFindingById(tx, {
            workspaceId: actor.workspace_id,
            findingId,
          });
          if (!finding) throw new HttpError('not_found.record', 'finding not found');

          const recovery = await deps.recoveryRecorder?.capture(tx, actor.workspace_id, [
            { type: 'finding', id: findingId },
          ]);
          const responseRecoveries = await deps.outcomeRecoveryRecorder?.captureFinding(
            tx,
            actor.workspace_id,
            findingId,
          );
          const canManage = await canManageFinding(deps, actor, finding.primary_managed_system_id, {
            tx,
          });
          if (!canManage) {
            throw new HttpError('permission.denied', 'finding.manage capability required');
          }

          const readable = await canReadFinding(deps, actor, finding.primary_managed_system_id, { tx });
          const responseBody = (
            row: Parameters<typeof toDto>[0],
            source: Parameters<typeof toDto>[1],
          ): PatchFindingResponse => readable
            ? toDto(row, source)
            : { id: row.id, updated_at: row.updated_at.toISOString() };

          const ownerPatch = decideFindingOwnerPatch(finding, input);
          if (ownerPatch) {
            const { actorId: ownerActorId, teamId: ownerTeamId, changed } = ownerPatch;
            const failure = await validateOwner(
              tx,
              deps,
              actor.workspace_id,
              { id: finding.primary_managed_system_id },
              ownerActorId,
              ownerTeamId,
            );
            if (failure)
              throw new HttpError('validation.failed', 'invalid owner', {
                fields: [
                  { path: [ownerTeamId ? 'owner_team_id' : 'owner_actor_id'], code: failure },
                ],
              });
            if (changed) {
              const previous = finding;
              finding = await updateFindingOwner(tx, {
                workspaceId: actor.workspace_id,
                findingId: finding.id,
                ownerActorId,
                ownerTeamId,
              });
              await deps.auditService.record(tx, {
                workspace_id: actor.workspace_id,
                actor_id: actor.actor_id,
                event_type: 'finding_owner_assigned',
                subject_type: 'finding',
                subject_id: finding.id,
                summary: 'Finding owner assigned',
                detail: {
                  finding_id: finding.id,
                  primary_managed_system_id: finding.primary_managed_system_id,
                  from: { actor_id: previous.owner_actor_id, team_id: previous.owner_team_id },
                  to: { actor_id: ownerActorId, team_id: ownerTeamId },
                },
              });
            }
          }
          if (input.status === undefined) {
            const source = await findCreatedFindingSourceLink(tx, {
              workspaceId: actor.workspace_id,
              findingId: finding.id,
            });
            if (responseRecoveries)
              await deps.outcomeRecoveryRecorder?.finish(
                tx,
                responseRecoveries,
                actor.actor_id,
                'patchFinding',
              );
            if (recovery)
              await deps.recoveryRecorder?.finish(tx, recovery, actor.actor_id, 'patchFinding');
            return { status: 200, body: responseBody(finding, source) };
          }

          if (!isUserDirectedStatusTarget(input.status)) {
            throw new HttpError(
              'validation.failed',
              'finding status target is not user-directed in this slice',
              { fields: [{ path: ['status'], code: 'unsupported_target' }] },
            );
          }

          const source = await findCreatedFindingSourceLink(tx, {
            workspaceId: actor.workspace_id,
            findingId: finding.id,
          });

          const transition = decideFindingStatusTransition(finding.status, input.status);
          if (transition === 'unchanged') {
            if (responseRecoveries)
              await deps.outcomeRecoveryRecorder?.finish(
                tx,
                responseRecoveries,
                actor.actor_id,
                'patchFinding',
              );
            if (recovery)
              await deps.recoveryRecorder?.finish(tx, recovery, actor.actor_id, 'patchFinding');
            return { status: 200, body: responseBody(finding, source) };
          }

          if (transition === 'terminal_source') {
            throw new HttpError(
              'validation.failed',
              'finding status cannot transition from its current state in this slice',
              { fields: [{ path: ['status'], code: 'invalid_transition' }] },
            );
          }

          if (transition === 'invalid_transition') {
            throw new HttpError('validation.failed', 'invalid finding status transition', {
              fields: [{ path: ['status'], code: 'invalid_transition' }],
            });
          }

          const updated = await updateFindingStatus(tx, {
            workspaceId: actor.workspace_id,
            findingId: finding.id,
            status: input.status,
          });

          await insertFindingComment(tx, {
            workspaceId: actor.workspace_id,
            findingId: finding.id,
            actorId: actor.actor_id,
            kind: 'status_change',
            fromStatus: finding.status,
            toStatus: updated.status,
            bodyRichContent: statusChangeBody(input.reason),
          });

          const detail: Record<string, unknown> = {
            finding_id: finding.id,
            from_status: finding.status,
            to_status: updated.status,
            primary_managed_system_id: finding.primary_managed_system_id,
          };
          if (input.reason !== undefined) detail.reason = input.reason;

          await deps.auditService.record(tx, {
            workspace_id: actor.workspace_id,
            actor_id: actor.actor_id,
            event_type: 'finding_status_changed',
            subject_type: 'finding',
            subject_id: finding.id,
            summary: 'Finding status changed',
            detail,
          });

          if (responseRecoveries)
            await deps.outcomeRecoveryRecorder?.finish(
              tx,
              responseRecoveries,
              actor.actor_id,
              'patchFinding',
            );
          if (recovery)
            await deps.recoveryRecorder?.finish(tx, recovery, actor.actor_id, 'patchFinding');
          return { status: 200, body: responseBody(updated, source) };
        },
        {
          beforeReplay: async ({ body }) => {
            const current = await findFindingById(tx, { workspaceId: actor.workspace_id, findingId });
            if (!current) throw new HttpError('not_found.record', 'finding not found');
            if (await canReadFinding(deps, actor, current.primary_managed_system_id, { tx })) return;
            if (!(await canManageFinding(deps, actor, current.primary_managed_system_id, { tx }))) {
              throw new HttpError('permission.denied', 'finding.read capability required');
            }
            return { id: body.id, updated_at: body.updated_at };
          },
        },
      );
    });
  }

  async function linkTask(args: {
    actor: FindingsActor;
    findingId: string;
    input: LinkTaskRequest;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ status: number; body: FindingDto }> {
    const { actor, findingId, input, idempotencyKey, requestHash } = args;

    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, actor.workspace_id);
      return deps.idempotencyService.runIdempotent(
        tx,
        actor.actor_id,
        idempotencyKey,
        requestHash,
        async () => {
          const recovery = await deps.recoveryRecorder?.capture(tx, actor.workspace_id, [
            { type: 'finding', id: findingId },
            { type: 'task', id: input.task_id },
          ]);
          const finding = await lockFindingById(tx, {
            workspaceId: actor.workspace_id,
            findingId,
          });
          if (!finding) throw new HttpError('not_found.record', 'finding not found');

          // Finding Link Task is an Admin/Developer command (05 permission policy): a bare finding.manage grant is not enough.
          const decision = await checkFindingManage(
            deps.checkService,
            actor,
            finding.primary_managed_system_id,
            { requireElevatedRole: true },
            { tx },
          );
          if (!decision.allow) {
            throw new HttpError('permission.denied', 'finding.manage capability required');
          }

          const task = await lockTaskById(tx, {
            workspaceId: actor.workspace_id,
            taskId: input.task_id,
          });
          if (!task) throw new HttpError('not_found.record', 'task not found');
          if (task.primary_managed_system_id !== finding.primary_managed_system_id) {
            throw new HttpError('permission.denied', 'task is outside finding scope');
          }

          const activeTaskLinks = await activeFindingTaskLinks(tx, {
            workspaceId: actor.workspace_id,
            findingId: finding.id,
          });
          const transition = decideFindingTaskLink(activeTaskLinks, task.id);
          if (transition === 'unchanged') {
            const key = { workspaceId: actor.workspace_id, findingId: finding.id };
            // The links stay as they are; a field left on a detached Task is corrected.
            await reconcileFindingExecution(tx, key);
            const current = (await findFindingById(tx, key)) ?? finding;
            const source = await findCreatedFindingSourceLink(tx, key);
            if (recovery)
              await deps.recoveryRecorder?.finish(tx, recovery, actor.actor_id, 'linkTask');
            return { status: 200, body: toDto(current, source) };
          }
          if (transition === 'already_linked') {
            throw new HttpError('validation.failed', 'finding is already linked to a task', {
              fields: [{ path: ['linked_task_id'], code: 'already_linked' }],
            });
          }

          const updated = await updateFindingLinkedTask(tx, {
            workspaceId: actor.workspace_id,
            findingId: finding.id,
            taskId: task.id,
          });
          const source = await findCreatedFindingSourceLink(tx, {
            workspaceId: actor.workspace_id,
            findingId: finding.id,
          });

          const tuple = registeredEntityLinkPairSchema.parse({
            source_type: 'finding',
            target_type: 'task',
            relation_type: 'requested_task',
          });
          const link = await insertActiveEntityLink(tx, {
            workspaceId: actor.workspace_id,
            sourceType: tuple.source_type,
            sourceId: finding.id,
            targetType: tuple.target_type,
            targetId: task.id,
            relationType: tuple.relation_type,
            managedSystemId: finding.primary_managed_system_id,
            createdBy: actor.actor_id,
            visibility: 'internal_only',
          });

          if (link.inserted) {
            await deps.auditService.record(tx, {
              workspace_id: actor.workspace_id,
              actor_id: actor.actor_id,
              event_type: 'entity_link.created',
              subject_type: 'entity_link',
              subject_id: link.row.id,
              summary: 'Entity link created',
              detail: {
                link_id: link.row.id,
                source: { type: 'finding', id: finding.id },
                target: { type: 'task', id: task.id },
                relation_type: 'requested_task',
                visibility: 'internal_only',
              },
            });
          }

          await deps.auditService.record(tx, {
            workspace_id: actor.workspace_id,
            actor_id: actor.actor_id,
            event_type: 'finding_task_linked',
            subject_type: 'finding',
            subject_id: finding.id,
            summary: 'Finding linked to existing Task',
            detail: {
              finding_id: finding.id,
              task_id: task.id,
              primary_managed_system_id: finding.primary_managed_system_id,
            },
          });

          if (recovery)
            await deps.recoveryRecorder?.finish(tx, recovery, actor.actor_id, 'linkTask');
          return { status: 200, body: toDto(updated, source) };
        },
        {
          beforeReplay: async ({ body }) => {
            if (!(await canReadFinding(deps, actor, body.primary_managed_system_id, { tx }))) {
              throw new HttpError('permission.denied', 'finding.read capability required');
            }
          },
        },
      );
    });
  }

  return {
    getFinding,
    getFindingOwnerCandidates,
    listFindings,
    countFindings,
    patchFinding,
    linkTask,
    resolveDisplayId,
  };
}
