import { randomUUID } from 'node:crypto';
import type { ListTasksResponse, RoleLevel } from '@ap/feature-shared';
import {
  type AssignTaskMilestoneRequest,
  type AssignTaskResponsibilityRequest,
  type ConvertTaskRequestRequest,
  type CreateTaskCommentRequest,
  type LinkExistingTaskRequest,
  type ListTaskCommentsQuery,
  type ListTaskCommentsResponse,
  type ListTasksQuery,
  type PatchTaskStatusRequest,
  type TaskCommentDto,
  type TaskDetailDto,
  type TaskDto,
  type TaskPriority,
  LIST_DEFAULT_LIMIT,
  SHARED_ALLOWLISTS,
  registeredEntityLinkPairSchema,
  splitTaskListTokens,
} from '@ap/feature-shared';
import { sql } from 'drizzle-orm';
import { type PgBoss, fromDrizzle } from 'pg-boss';
import { z } from 'zod';
import { lockRecoveryCommand } from '../../db/recovery-command-lock.js';
import { decodeListCursor, encodeListCursor } from '../../lib/list-cursor.js';
import type { RecoveryRecorder } from '../dashboard/recorder.js';
import {
  canConvertTaskRequest,
  findRequestSourceFindingLink,
  isFindingTaskRequestSource,
  isSameTaskManagedSystem,
  shouldPreserveVocLink,
} from './domain/conversion.js';
import {
  hasTaskResponsibilityChanged,
  taskResponsibilityNotificationActor,
} from './domain/responsibility.js';
import { didTaskEnterReleased, didTaskStatusChange } from './domain/status.js';
import { actorTaskListScope } from './list-scope.js';
import { checkTaskConversionManage, resolveTaskResponsibility } from './responsibility.js';

import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { encodeCommentCursor } from '../../lib/pg-timestamp.js';
import {
  commentMentionErrors,
  findRichContentNodes,
  validateRichContentMentions,
} from '../../lib/rich-content/mentions.js';
import { sanitizeRichContentOrThrow } from '../../lib/rich-content/sanitize-or-throw.js';
import { assertActiveAnalyticsAreaForManagedSystem } from '../analytics-areas/index.js';
import { findWorkspaceActorIds } from '../auth/index.js';
import type { AuditService } from '../core/audit/audit-service.js';
import type { TaskAuditEvent } from './audit-events.js';
import type { IdempotencyService } from '../core/idempotency/idempotency-service.js';
import {
  type EntityLinkRow,
  createEntityLink,
  selectActiveLinksForEndpoint,
} from '../entity-links/commands.js';
import { assertLinkManagedSystemCompatibility } from '../entity-links/service.js';
import { checkFindingManage, findingRoleRequired, hasElevatedFindingRole } from '../findings/authorization.js';
import { linkTaskToFinding } from '../findings/commands.js';
import { lockManagedSystem } from '../managed-systems/index.js';
import { lockMilestone } from '../milestones/index.js';
import type { NotificationNotifier } from '../notifications/index.js';
import type { CheckService } from '../permissions/check-service.js';
import {
  type TaskRequestRow,
  lockTaskRequestForUpdate,
  markTaskRequestConverted,
} from '../task-requests/commands.js';
import {
  type TaskReleasedReviewCandidatesPayload,
  type VocReferenceReader,
  canReadVocAsSource,
  selectEligibleVocLinksForReleasedTask,
  selectVocForUpdate,
  enqueueReleasedTaskReviewCandidates,
} from '../voc/index.js';
import {
  type TaskCommentRow,
  type TaskRow,
  countListRows,
  findTaskById,
  findTaskIdByDisplayId,
  insertTask,
  insertTaskComment,
  listTaskComments as listTaskCommentRows,
  listTasksByWorkspace,
  lockTaskById,
  resolveTaskSource,
  updateTaskMilestone,
  updateTaskResponsibility,
  updateTaskStatus,
} from './repo.js';

export interface TasksActor {
  actor_id: string;
  workspace_id: string;
  role_level: RoleLevel;
}

export interface TasksServiceDeps {
  recoveryRecorder?: RecoveryRecorder;
  db: Db;
  auditService: AuditService<TaskAuditEvent | 'task_created_from_request' | 'task_linked_to_request'>;
  checkService: CheckService;
  idempotencyService: IdempotencyService;
  notify: NotificationNotifier;
  /** Narrow read seam (#378): Task detail resolves its source VOC's visibility
   *  verdict through the canonical VOC read-authority path — never a copied
   *  predicate (see #423) and never a VOC repo import (module-seams guard). */
  vocReadService: VocReferenceReader;
  boss?: PgBoss;
}

function taskToDto(row: TaskRow): TaskDto {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    display_id: row.display_id,
    primary_managed_system_id: row.primary_managed_system_id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    assignee_actor_id: row.assignee_actor_id,
    assignee_team_id: row.assignee_team_id,
    due_date: row.due_date,
    milestone_id: row.milestone_id,
    analytics_area_id: row.analytics_area_id,
    source_task_request_id: row.source_task_request_id,
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const commentCursorSchema = z
  .object({
    createdAt: z.string().datetime({ offset: true }),
    id: z.string().uuid(),
  })
  .strict();
type CommentCursor = z.infer<typeof commentCursorSchema>;

function decodeCommentCursor(raw: string): CommentCursor {
  const fail = () =>
    new HttpError('validation.failed', 'invalid cursor', {
      fields: [{ path: ['cursor'], code: 'invalid_cursor' }],
    });
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  } catch {
    throw fail();
  }
  const result = commentCursorSchema.safeParse(parsed);
  if (!result.success) throw fail();
  return result.data;
}

function taskCommentToDto(row: TaskCommentRow): TaskCommentDto {
  return {
    id: row.id,
    task_id: row.task_id,
    actor_id: row.actor_id,
    kind: row.kind,
    from_status: row.from_status,
    to_status: row.to_status,
    body_rich_content: row.body_rich_content,
    created_at: row.created_at.toISOString(),
  };
}

function sanitizeCommentBody(doc: unknown): unknown {
  return sanitizeRichContentOrThrow({
    allowlist: SHARED_ALLOWLISTS['internal-comment'],
    doc,
    fieldPath: ['body_rich_content'],
  });
}

async function validateCommentMentions(
  tx: Tx,
  workspaceId: string,
  sanitizedBody: unknown,
  mentions: string[] | undefined,
): Promise<string[]> {
  const mentionIds = validateRichContentMentions(sanitizedBody, mentions, commentMentionErrors);

  if (mentionIds.length > 0) {
    const foundActorIds = await findWorkspaceActorIds(tx, workspaceId, mentionIds);
    if (foundActorIds.size !== mentionIds.length) {
      throw new HttpError(
        'validation.failed',
        'one or more mention actor_ids do not belong to this workspace',
        { fields: [{ path: ['mentions'], code: 'cross_workspace' }] },
      );
    }
  }
  return mentionIds;
}

function statusChangeBody(reason: string | undefined): unknown {
  if (reason === undefined) return { type: 'doc', content: [{ type: 'paragraph' }] };
  return sanitizeCommentBody({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: reason }] }],
  });
}

function assertApproved(taskRequest: TaskRequestRow): void {
  if (!canConvertTaskRequest(taskRequest.status)) {
    throw new HttpError('validation.failed', 'task request must be approved before conversion', {
      fields: [{ path: ['status'], code: 'not_approved' }],
    });
  }
}

// Validates the analytics_area_id passed to task conversion (issue #389). The
// DB FK alone cannot scope the area, so mirror assertTargetAnalyticsArea from
// voc-clusters: the area must exist in this workspace, belong to the task
// request's managed system, and not be archived.
async function assertConversionAnalyticsArea(args: {
  tx: Tx;
  workspaceId: string;
  analyticsAreaId: string | null | undefined;
  milestoneId: string | null | undefined;
  managedSystemId: string;
}): Promise<void> {
  if (!args.analyticsAreaId && args.milestoneId == null) return;
  // Lock the Managed System before either child row. When an Analytics Area is
  // present, this matches AA archive (FO ADR-0019 E) and VOC create. When only a
  // Milestone is present, it also keeps the Task insert's Managed System FK
  // KEY SHARE request from inverting the Managed System -> Milestone order.
  await lockManagedSystem(args.tx, args.workspaceId, args.managedSystemId);
  if (!args.analyticsAreaId) return;
  await assertActiveAnalyticsAreaForManagedSystem(
    args.tx,
    args.workspaceId,
    args.managedSystemId,
    args.analyticsAreaId,
  );
}

async function preserveSourceLinks(args: {
  tx: Parameters<TasksServiceDeps['auditService']['record']>[0];
  actor: TasksActor;
  taskRequest: TaskRequestRow;
  task: TaskRow;
}): Promise<EntityLinkRow[]> {
  const preserved: EntityLinkRow[] = [];

  const requestTuple = registeredEntityLinkPairSchema.parse({
    source_type: 'task_request',
    target_type: 'task',
    relation_type: 'converted_to',
  });
  const requestLink = await createEntityLink(args.tx, {
    workspaceId: args.actor.workspace_id,
    sourceType: requestTuple.source_type,
    sourceId: args.taskRequest.id,
    targetType: requestTuple.target_type,
    targetId: args.task.id,
    relationType: requestTuple.relation_type,
    managedSystemId: args.task.primary_managed_system_id,
    createdBy: args.actor.actor_id,
    visibility: 'internal_only',
  });
  preserved.push(requestLink.row);

  const sourceLinks = await selectActiveLinksForEndpoint(args.tx, {
    workspaceId: args.actor.workspace_id,
    endpointType: 'task_request',
    endpointId: args.taskRequest.id,
    side: 'target',
  });
  // #768: propagate only the Finding link that matches the request's own source.
  const findingLink = findRequestSourceFindingLink(args.taskRequest, sourceLinks);
  if (findingLink) {
    // #388: a legacy finding->task_request link created before cross-MS
    // enforcement can still carry a different Managed System than the task
    // it is now being converted into. Refuse to propagate it as a new
    // canonical link rather than silently writing a mismatched MS.
    assertLinkManagedSystemCompatibility(
      findingLink.managed_system_id,
      args.task.primary_managed_system_id,
      { path: ['task_id'] },
    );
    const findingTuple = registeredEntityLinkPairSchema.parse({
      source_type: 'finding',
      target_type: 'task',
      relation_type: 'requested_task',
    });
    const taskFindingLink = await createEntityLink(args.tx, {
      workspaceId: args.actor.workspace_id,
      sourceType: findingTuple.source_type,
      sourceId: findingLink.source_id,
      targetType: findingTuple.target_type,
      targetId: args.task.id,
      relationType: findingTuple.relation_type,
      managedSystemId: args.task.primary_managed_system_id,
      createdBy: args.actor.actor_id,
      visibility: 'internal_only',
    });
    preserved.push(taskFindingLink.row);

    const evidenceLinks = await selectActiveLinksForEndpoint(args.tx, {
      workspaceId: args.actor.workspace_id,
      endpointType: 'finding',
      endpointId: findingLink.source_id,
      side: 'target',
    });
    for (const evidenceLink of evidenceLinks) {
      if (!shouldPreserveVocLink(evidenceLink, 'evidence_of')) {
        continue;
      }
      // #388: same rationale as the finding->task link above — a legacy
      // voc->finding evidence link may predate cross-MS enforcement.
      assertLinkManagedSystemCompatibility(
        evidenceLink.managed_system_id,
        args.task.primary_managed_system_id,
        { path: ['task_id'] },
      );
      const evidenceTuple = registeredEntityLinkPairSchema.parse({
        source_type: 'voc',
        target_type: 'task',
        relation_type: 'evidence_of',
      });
      const taskEvidenceLink = await createEntityLink(args.tx, {
        workspaceId: args.actor.workspace_id,
        sourceType: evidenceTuple.source_type,
        sourceId: evidenceLink.source_id,
        targetType: evidenceTuple.target_type,
        targetId: args.task.id,
        relationType: evidenceTuple.relation_type,
        managedSystemId: args.task.primary_managed_system_id,
        createdBy: args.actor.actor_id,
        visibility: 'summary_visible',
        internalWritePath: 'task_request_conversion',
      });
      preserved.push(taskEvidenceLink.row);
    }
  }

  for (const sourceLink of sourceLinks) {
    if (!shouldPreserveVocLink(sourceLink, 'requested_task')) continue;
    // #388 review follow-up: this direct voc->task_request link (no Finding
    // in between) can also predate cross-MS enforcement — same rationale as
    // the finding->task and voc->finding propagation checks above.
    assertLinkManagedSystemCompatibility(
      sourceLink.managed_system_id,
      args.task.primary_managed_system_id,
      { path: ['task_id'] },
    );
    const tuple = registeredEntityLinkPairSchema.parse({
      source_type: 'voc',
      target_type: 'task',
      relation_type: 'evidence_of',
    });
    const taskEvidenceLink = await createEntityLink(args.tx, {
      workspaceId: args.actor.workspace_id,
      sourceType: tuple.source_type,
      sourceId: sourceLink.source_id,
      targetType: tuple.target_type,
      targetId: args.task.id,
      relationType: tuple.relation_type,
      managedSystemId: args.task.primary_managed_system_id,
      createdBy: args.actor.actor_id,
      visibility: 'summary_visible',
      internalWritePath: 'task_request_conversion',
    });
    preserved.push(taskEvidenceLink.row);
  }

  return preserved;
}

export function createTasksService(deps: TasksServiceDeps) {
  async function getTask(args: {
    actor: TasksActor;
    taskId: string;
  }): Promise<TaskDetailDto> {
    if (!hasElevatedFindingRole(args.actor)) {
      throw new HttpError('permission.denied', 'finding.manage capability required');
    }

    const row = await findTaskById(deps.db, {
      workspaceId: args.actor.workspace_id,
      taskId: args.taskId,
    });
    if (!row) throw new HttpError('not_found.record', 'task not found');

    const canManage = (
      await checkFindingManage(deps.checkService, args.actor, row.primary_managed_system_id, {
        requireElevatedRole: true,
      })
    ).allow;
    if (!canManage) {
      throw new HttpError('permission.denied', 'finding.manage capability required');
    }

    const resolved = row.source_task_request_id
      ? await resolveTaskSource(deps.db, {
          workspaceId: args.actor.workspace_id,
          sourceTaskRequestId: row.source_task_request_id,
        })
      : null;
    await attachSourceVoc(args.actor, resolved);
    return { ...taskToDto(row), source: resolved?.source ?? null };
  }

  // Display id → id for /nav/resolve (#731). Same read authority as getTask
  // above, in the same order: elevated Finding role gate, workspace row, then
  // checkFindingManage; missing and unreadable both map to null so the route
  // answers a single identical 404.
  async function resolveDisplayId(args: {
    actor: TasksActor;
    displayId: string;
  }): Promise<{ id: string } | null> {
    if (!hasElevatedFindingRole(args.actor)) return null;
    const row = await findTaskIdByDisplayId(deps.db, {
      workspaceId: args.actor.workspace_id,
      displayId: args.displayId,
    });
    if (!row) return null;
    const canManage = (
      await checkFindingManage(deps.checkService, args.actor, row.primary_managed_system_id, {
        requireElevatedRole: true,
      })
    ).allow;
    if (!canManage) return null;
    return { id: row.id };
  }

  async function getTaskComments(args: {
    actor: TasksActor;
    taskId: string;
    query: ListTaskCommentsQuery;
  }): Promise<ListTaskCommentsResponse> {
    if (!hasElevatedFindingRole(args.actor)) {
      throw new HttpError('permission.denied', 'finding.manage capability required');
    }

    const task = await findTaskById(deps.db, {
      workspaceId: args.actor.workspace_id,
      taskId: args.taskId,
    });
    if (!task) throw new HttpError('not_found.record', 'task not found');

    const canManage = (
      await checkFindingManage(deps.checkService, args.actor, task.primary_managed_system_id, {
        requireElevatedRole: true,
      })
    ).allow;
    if (!canManage) {
      throw new HttpError('permission.denied', 'finding.manage capability required');
    }

    const cursor = args.query.cursor ? decodeCommentCursor(args.query.cursor) : undefined;
    const result = await listTaskCommentRows(deps.db, {
      workspaceId: args.actor.workspace_id,
      taskId: task.id,
      ...(cursor ? { cursor } : {}),
      limit: args.query.limit,
    });
    const last = result.rows[result.rows.length - 1];
    return {
      items: result.rows.map(taskCommentToDto),
      page: {
        ...(result.hasMore && last
          ? { cursor: encodeCommentCursor({ createdAt: last.created_at_raw, id: last.id }) }
          : {}),
        has_more: result.hasMore,
      },
    };
  }

  async function createTaskComment(args: {
    actor: TasksActor;
    taskId: string;
    input: CreateTaskCommentRequest;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ status: number; body: { comment: TaskCommentDto } }> {
    if (!hasElevatedFindingRole(args.actor)) {
      throw new HttpError('permission.denied', 'finding.manage capability required');
    }
    return deps.db.transaction(async (tx) => {
      return deps.idempotencyService.runIdempotent(
        tx,
        args.actor.actor_id,
        args.idempotencyKey,
        args.requestHash,
        async () => {
          const task = await lockTaskById(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: args.taskId,
          });
          if (!task) throw new HttpError('not_found.record', 'task not found');

          const managedSystem = await lockManagedSystem(
            tx,
            args.actor.workspace_id,
            task.primary_managed_system_id,
          );
          if (!managedSystem) throw new HttpError('not_found.record', 'managed system not found');
          if (managedSystem.archived_at !== null) {
            throw new HttpError('conflict.parent_archived', 'parent managed system is archived', {
              fields: [{ path: ['primary_managed_system_id'], code: 'parent_archived' }],
            });
          }

          const canManage = (
            await checkFindingManage(
              deps.checkService,
              args.actor,
              task.primary_managed_system_id,
              { requireElevatedRole: true },
              { tx },
            )
          ).allow;
          if (!canManage) {
            throw new HttpError('permission.denied', 'finding.manage capability required');
          }

          const sanitizedBody = sanitizeCommentBody(args.input.body_rich_content);
          const mentionIds = await validateCommentMentions(
            tx,
            args.actor.workspace_id,
            sanitizedBody,
            args.input.mentions,
          );
          if (findRichContentNodes(sanitizedBody, 'attachmentRef').length > 0) {
            throw new HttpError('validation.failed', 'attachments are not supported for comments', {
              fields: [{ path: ['body_rich_content'], code: 'attachment_not_supported' }],
            });
          }

          const row = await insertTaskComment(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: task.id,
            actorId: args.actor.actor_id,
            kind: 'note',
            fromStatus: null,
            toStatus: null,
            bodyRichContent: sanitizedBody,
          });
          await deps.auditService.record(tx, {
            workspace_id: args.actor.workspace_id,
            actor_id: args.actor.actor_id,
            event_type: 'task_comment_created',
            subject_type: 'task',
            subject_id: task.id,
            summary: 'Task comment created',
            detail: {
              task_id: task.id,
              comment_id: row.id,
              actor_id: args.actor.actor_id,
              mentions: mentionIds,
            },
          });

          return { status: 201, body: { comment: taskCommentToDto(row) } };
        },
        {
          beforeReplay: async () => {
            const task = await findTaskById(tx, { workspaceId: args.actor.workspace_id, taskId: args.taskId });
            if (!task) throw new HttpError('not_found.record', 'task not found');
            const decision = await checkFindingManage(deps.checkService, args.actor, task.primary_managed_system_id, { requireElevatedRole: true }, { tx });
            if (!decision.allow) throw new HttpError('permission.denied', 'finding.manage capability required');
          },
        },
      );
    });
  }

  // #378: the source VOC ships only as a backend visibility verdict
  // (FO ADR-0023). Seeing the Task does not imply seeing its source VOC; a
  // `hidden` verdict omits the key entirely so existence is not revealed.
  // Unexpected read failures propagate — they carry no id and must not be
  // swallowed into a synthetic state. Shared by GET and PATCH so both
  // responses carry the same source projection.
  async function attachSourceVoc(
    actor: TasksActor,
    resolved: Awaited<ReturnType<typeof resolveTaskSource>> | null,
  ): Promise<void> {
    if (!resolved?.vocId) return;
    const voc = await deps.vocReadService.resolveVocReference({
      actor,
      vocId: resolved.vocId,
    });
    if (voc.visibility_state !== 'hidden') {
      resolved.source.voc = voc;
    }
  }

  async function convertTaskRequest(args: {
    actor: TasksActor;
    taskRequestId: string;
    input: ConvertTaskRequestRequest;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ status: number; body: TaskDto }> {
    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, args.actor.workspace_id);
      return deps.idempotencyService.runIdempotent(
        tx,
        args.actor.actor_id,
        args.idempotencyKey,
        args.requestHash,
        async () => {
          const recovery = await deps.recoveryRecorder?.capture(tx, args.actor.workspace_id, [
            { type: 'task_request', id: args.taskRequestId },
          ]);
          const taskRequest = await lockTaskRequestForUpdate(tx, {
            workspaceId: args.actor.workspace_id,
            taskRequestId: args.taskRequestId,
          });
          if (!taskRequest) throw new HttpError('not_found.record', 'task request not found');

          const canManage = (
            await checkTaskConversionManage(
              deps.checkService,
              args.actor,
              taskRequest.primary_managed_system_id,
              { tx },
            )
          ).allow;
          if (!canManage) {
            throw new HttpError('permission.denied', 'finding.manage capability required');
          }
          assertApproved(taskRequest);

          await assertConversionAnalyticsArea({
            tx,
            workspaceId: args.actor.workspace_id,
            analyticsAreaId: args.input.analytics_area_id,
            milestoneId: args.input.milestone_id,
            managedSystemId: taskRequest.primary_managed_system_id,
          });

          // #514 A10 — validate milestone_id before insertTask. Unknown or
          // foreign-workspace: not_found; cross-MS: out_of_scope. Status does
          // not gate Task assignment or conversion (FO ADR-0050 Decision 5).
          if (args.input.milestone_id != null) {
            const milestone = await lockMilestone(tx, {
              workspaceId: args.actor.workspace_id,
              milestoneId: args.input.milestone_id,
            });
            if (!milestone) {
              throw new HttpError('not_found.record', 'milestone not found');
            }
            if (!isSameTaskManagedSystem(
              taskRequest.primary_managed_system_id,
              milestone.primary_managed_system_id,
            )) {
              throw new HttpError(
                'validation.failed',
                'milestone does not belong to the task request managed system',
                { fields: [{ path: ['milestone_id'], code: 'out_of_scope' }] },
              );
            }
          }

          const responsibility = await resolveTaskResponsibility({
            tx,
            checkService: deps.checkService,
            workspaceId: args.actor.workspace_id,
            managedSystemId: taskRequest.primary_managed_system_id,
            workflow: 'task',
            analyticsAreaId: args.input.analytics_area_id ?? null,
            ...(args.input.assignee_actor_id === undefined
              ? {}
              : { actorId: args.input.assignee_actor_id }),
            ...(args.input.assignee_team_id === undefined
              ? {}
              : { teamId: args.input.assignee_team_id }),
          });

          const task = await insertTask(tx, {
            workspaceId: args.actor.workspace_id,
            primaryManagedSystemId: taskRequest.primary_managed_system_id,
            title: args.input.title,
            priority: args.input.priority,
            assigneeActorId: responsibility.actorId,
            assigneeTeamId: responsibility.teamId,
            dueDate: args.input.due_date ?? null,
            milestoneId: args.input.milestone_id ?? null,
            analyticsAreaId: args.input.analytics_area_id ?? null,
            sourceTaskRequestId: taskRequest.id,
            createdBy: args.actor.actor_id,
          });

          const preservedLinks = await preserveSourceLinks({
            tx,
            actor: args.actor,
            taskRequest,
            task,
          });

          if (isFindingTaskRequestSource(taskRequest.source_type)) {
            await linkTaskToFinding(tx, {
              workspaceId: args.actor.workspace_id,
              findingId: taskRequest.source_id,
              taskId: task.id,
            });
          }

          await markTaskRequestConverted(tx, {
            workspaceId: args.actor.workspace_id,
            taskRequestId: taskRequest.id,
          });

          await deps.auditService.record(tx, {
            workspace_id: args.actor.workspace_id,
            actor_id: args.actor.actor_id,
            event_type: 'task_created_from_request',
            subject_type: 'task',
            subject_id: task.id,
            summary: 'Task created from approved Task Request',
            detail: {
              task_id: task.id,
              source_task_request_id: taskRequest.id,
              primary_managed_system_id: task.primary_managed_system_id,
              preserved_links: preservedLinks.map((link) => link.id),
              default_resolved: responsibility.default_resolved,
              source_rule: responsibility.source_rule,
              managed_system_id: responsibility.managed_system_id,
              assignee_actor_id: task.assignee_actor_id,
              assignee_team_id: task.assignee_team_id,
            },
          });

          const recipient = taskResponsibilityNotificationActor(null, task.assignee_actor_id);
          if (recipient) {
            await deps.notify(tx, 'task.assigned_to_me', {
              workspace_id: args.actor.workspace_id,
              actor_ids: [recipient],
              subject_id: task.id,
              correlation_id: randomUUID(),
              detail: {
                task_id: task.id,
                primary_managed_system_id: task.primary_managed_system_id,
                source_task_request_id: taskRequest.id,
                actor_id: args.actor.actor_id,
                status: task.status,
              },
              params: {},
            });
          }

          if (recovery)
            await deps.recoveryRecorder?.finish(
              tx,
              recovery,
              args.actor.actor_id,
              'convertTaskRequest',
            );
          return {
            status: 201,
            body: {
              ...taskToDto(task),
              default_resolved: responsibility.default_resolved,
              source_rule: responsibility.source_rule,
              managed_system_id: responsibility.managed_system_id,
            },
          };
        },
        {
          beforeReplay: async ({ body }) => {
            const decision = await checkFindingManage(deps.checkService, args.actor, body.primary_managed_system_id, { requireElevatedRole: true }, { tx });
            if (!decision.allow) throw new HttpError('permission.denied', 'finding.manage capability required');
          },
        },
      );
    });
  }

  async function linkExistingTask(args: {
    actor: TasksActor;
    taskRequestId: string;
    input: LinkExistingTaskRequest;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ status: number; body: TaskDto }> {
    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, args.actor.workspace_id);
      return deps.idempotencyService.runIdempotent(
        tx,
        args.actor.actor_id,
        args.idempotencyKey,
        args.requestHash,
        async () => {
          const recovery = await deps.recoveryRecorder?.capture(tx, args.actor.workspace_id, [
            { type: 'task_request', id: args.taskRequestId },
            { type: 'task', id: args.input.task_id },
          ]);
          const taskRequest = await lockTaskRequestForUpdate(tx, {
            workspaceId: args.actor.workspace_id,
            taskRequestId: args.taskRequestId,
          });
          if (!taskRequest) throw new HttpError('not_found.record', 'task request not found');

          const canManage = (
            await checkFindingManage(
              deps.checkService,
              args.actor,
              taskRequest.primary_managed_system_id,
              { requireElevatedRole: true },
              { tx },
            )
          ).allow;
          if (!canManage) {
            throw new HttpError('permission.denied', 'finding.manage capability required');
          }
          assertApproved(taskRequest);

          const task = await lockTaskById(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: args.input.task_id,
          });
          if (!task) throw new HttpError('not_found.record', 'task not found');
          if (!isSameTaskManagedSystem(
            taskRequest.primary_managed_system_id,
            task.primary_managed_system_id,
          )) {
            throw new HttpError('permission.denied', 'task is outside task request scope');
          }

          const tuple = registeredEntityLinkPairSchema.parse({
            source_type: 'task_request',
            target_type: 'task',
            relation_type: 'converted_to',
          });
          await createEntityLink(tx, {
            workspaceId: args.actor.workspace_id,
            sourceType: tuple.source_type,
            sourceId: taskRequest.id,
            targetType: tuple.target_type,
            targetId: task.id,
            relationType: tuple.relation_type,
            managedSystemId: task.primary_managed_system_id,
            createdBy: args.actor.actor_id,
            visibility: 'internal_only',
          });

          await markTaskRequestConverted(tx, {
            workspaceId: args.actor.workspace_id,
            taskRequestId: taskRequest.id,
          });

          await deps.auditService.record(tx, {
            workspace_id: args.actor.workspace_id,
            actor_id: args.actor.actor_id,
            event_type: 'task_linked_to_request',
            subject_type: 'task',
            subject_id: task.id,
            summary: 'Existing Task linked to approved Task Request',
            detail: {
              task_id: task.id,
              task_request_id: taskRequest.id,
            },
          });

          if (recovery)
            await deps.recoveryRecorder?.finish(
              tx,
              recovery,
              args.actor.actor_id,
              'linkExistingTask',
            );
          return { status: 200, body: taskToDto(task) };
        },
        {
          beforeReplay: async ({ body }) => {
            const decision = await checkFindingManage(deps.checkService, args.actor, body.primary_managed_system_id, { requireElevatedRole: true }, { tx });
            if (!decision.allow) throw new HttpError('permission.denied', 'finding.manage capability required');
          },
        },
      );
    });
  }

  async function patchTaskStatus(args: {
    actor: TasksActor;
    taskId: string;
    ifMatch: string;
    input: PatchTaskStatusRequest;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ status: number; body: TaskDetailDto }> {
    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, args.actor.workspace_id);
      return deps.idempotencyService.runIdempotent(
        tx,
        args.actor.actor_id,
        args.idempotencyKey,
        args.requestHash,
        async () => {
          const recovery = await deps.recoveryRecorder?.capture(tx, args.actor.workspace_id, [
            { type: 'task', id: args.taskId },
          ]);
          const task = await lockTaskById(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: args.taskId,
          });
          if (!task) throw new HttpError('not_found.record', 'task not found');

          const canManage = (
            await checkFindingManage(
              deps.checkService,
              args.actor,
              task.primary_managed_system_id,
              { requireElevatedRole: true },
              { tx },
            )
          ).allow;
          if (!canManage) {
            throw new HttpError('permission.denied', 'finding.manage capability required');
          }

          if (task.updated_at.toISOString() !== args.ifMatch) {
            throw new HttpError('conflict.stale_write', 'task updated_at does not match If-Match', {
              current_updated_at: task.updated_at.toISOString(),
            });
          }

          if (!didTaskStatusChange(task.status, args.input.status)) {
            const resolved = task.source_task_request_id
              ? await resolveTaskSource(tx, {
                  workspaceId: args.actor.workspace_id,
                  sourceTaskRequestId: task.source_task_request_id,
                })
              : null;
            await attachSourceVoc(args.actor, resolved);
            if (recovery)
              await deps.recoveryRecorder?.finish(
                tx,
                recovery,
                args.actor.actor_id,
                'patchTaskStatus',
              );
            return { status: 200, body: { ...taskToDto(task), source: resolved?.source ?? null } };
          }

          const updatedTask = await updateTaskStatus(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: task.id,
            status: args.input.status,
          });
          await insertTaskComment(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: task.id,
            actorId: args.actor.actor_id,
            kind: 'status_change',
            fromStatus: task.status,
            toStatus: updatedTask.status,
            bodyRichContent: statusChangeBody(args.input.reason),
          });
          if (didTaskEnterReleased(task.status, updatedTask.status)) {
            if (!deps.boss) {
              throw new Error('pg-boss is required to publish released Task review candidates');
            }
            const linkedVocs = await selectEligibleVocLinksForReleasedTask(tx, {
              workspaceId: args.actor.workspace_id,
              taskId: updatedTask.id,
            });
            if (linkedVocs.length > 0) {
              const payload: TaskReleasedReviewCandidatesPayload = {
                workspace_id: args.actor.workspace_id,
                task_id: updatedTask.id,
                release_event_id: randomUUID(),
                correlation_id: args.idempotencyKey,
                triggered_by_actor_id: args.actor.actor_id,
                linked_vocs: linkedVocs.map((link) => ({
                  voc_id: link.voc_id,
                  entity_link_id: link.entity_link_id,
                })),
              };
              await enqueueReleasedTaskReviewCandidates(deps.boss, payload, {
                db: fromDrizzle(tx, sql),
              });
            }
          }
          const detail: Record<string, unknown> = {
            from: task.status,
            to: updatedTask.status,
          };
          if (args.input.reason !== undefined) detail.reason = args.input.reason;
          await deps.auditService.record(tx, {
            workspace_id: args.actor.workspace_id,
            actor_id: args.actor.actor_id,
            event_type: 'task_status_changed',
            subject_type: 'task',
            subject_id: task.id,
            summary: 'Task status changed',
            detail,
          });
          const resolved = updatedTask.source_task_request_id
            ? await resolveTaskSource(tx, {
                workspaceId: args.actor.workspace_id,
                sourceTaskRequestId: updatedTask.source_task_request_id,
              })
            : null;
          await attachSourceVoc(args.actor, resolved);
          if (recovery)
            await deps.recoveryRecorder?.finish(
              tx,
              recovery,
              args.actor.actor_id,
              'patchTaskStatus',
            );
          return {
            status: 200,
            body: { ...taskToDto(updatedTask), source: resolved?.source ?? null },
          };
        },
        {
          beforeReplay: async ({ body }) => {
            const decision = await checkFindingManage(deps.checkService, args.actor, body.primary_managed_system_id, { requireElevatedRole: true }, { tx });
            if (!decision.allow) throw new HttpError('permission.denied', 'finding.manage capability required');
            if (body.source?.voc?.visibility_state === 'allowed') {
              const source = await selectVocForUpdate(tx, args.actor.workspace_id, body.source.voc.id);
              if (!source || !(await canReadVocAsSource(deps.checkService, args.actor, {
                managedSystemId: source.primaryManagedSystemId, reporterId: source.reporterId,
              }, { tx }))) throw new HttpError('not_found.record', 'voc not found');
            }
          },
        },
      );
    });
  }

  async function assignTaskMilestone(args: {
    actor: TasksActor;
    taskId: string;
    ifMatch: string;
    input: AssignTaskMilestoneRequest;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ status: number; body: TaskDto }> {
    return deps.db.transaction(async (tx) => {
      return deps.idempotencyService.runIdempotent(
        tx,
        args.actor.actor_id,
        args.idempotencyKey,
        args.requestHash,
        async () => {
          const task = await lockTaskById(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: args.taskId,
          });
          if (!task) throw new HttpError('not_found.record', 'task not found');

          const canManage = (
            await checkFindingManage(
              deps.checkService,
              args.actor,
              task.primary_managed_system_id,
              { requireElevatedRole: true },
              { tx },
            )
          ).allow;
          if (!canManage) {
            throw new HttpError('permission.denied', 'finding.manage capability required');
          }

          if (task.updated_at.toISOString() !== args.ifMatch) {
            throw new HttpError('conflict.stale_write', 'task updated_at does not match If-Match', {
              current_updated_at: task.updated_at.toISOString(),
            });
          }

          // FO ADR-0050 Decision 5: assigning or unassigning a Task does not
          // consult Milestone status. Existence, workspace, and Managed System
          // checks stay, so a released Milestone in the caller's workspace on
          // the Task's Managed System is a successful assign.
          if (args.input.milestone_id != null) {
            const milestone = await lockMilestone(tx, {
              workspaceId: args.actor.workspace_id,
              milestoneId: args.input.milestone_id,
            });
            if (!milestone) {
              throw new HttpError('not_found.record', 'milestone not found');
            }
            if (!isSameTaskManagedSystem(
              task.primary_managed_system_id,
              milestone.primary_managed_system_id,
            )) {
              throw new HttpError(
                'validation.failed',
                'milestone does not belong to the task managed system',
                { fields: [{ path: ['milestone_id'], code: 'out_of_scope' }] },
              );
            }
          }

          const updatedTask = await updateTaskMilestone(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: task.id,
            milestoneId: args.input.milestone_id,
          });

          await deps.auditService.record(tx, {
            workspace_id: args.actor.workspace_id,
            actor_id: args.actor.actor_id,
            event_type: 'task_milestone_assigned',
            subject_type: 'task',
            subject_id: task.id,
            summary: 'Task milestone assigned',
            detail: {
              from_milestone_id: task.milestone_id,
              to_milestone_id: updatedTask.milestone_id,
            },
          });

          return { status: 200, body: taskToDto(updatedTask) };
        },
        {
          beforeReplay: async ({ body }) => {
            const decision = await checkFindingManage(deps.checkService, args.actor, body.primary_managed_system_id, { requireElevatedRole: true }, { tx });
            if (!decision.allow) throw new HttpError('permission.denied', 'finding.manage capability required');
          },
        },
      );
    });
  }

  async function listTasks(args: {
    actor: TasksActor;
    query: Omit<ListTasksQuery, 'priority'> & { priorities?: TaskPriority[] };
  }): Promise<ListTasksResponse> {
    if (!hasElevatedFindingRole(args.actor)) {
      throw findingRoleRequired('open the Task list');
    }
    const assigneeTokens =
      args.query.assignee === undefined ? [] : splitTaskListTokens(args.query.assignee);
    const assigneeActorIds = [
      ...new Set(
        assigneeTokens
          .filter((token) => token !== 'unassigned')
          .map((token) => (token === 'me' ? args.actor.actor_id : token)),
      ),
    ];
    const milestoneTokens =
      args.query.milestone_id === undefined ? [] : splitTaskListTokens(args.query.milestone_id);
    const milestoneIds = milestoneTokens.filter((token) => token !== 'any' && token !== 'none');
    const managedSystemId =
      args.query.managed_system_id && args.query.managed_system_id !== 'all'
        ? args.query.managed_system_id
        : undefined;
    const cursor =
      args.query.cursor === undefined ? undefined : decodeListCursor(args.query.cursor);
    const scope = await actorTaskListScope(deps.db, deps.checkService, args.actor, managedSystemId);
    const allowedSystemIds = scope.kind === 'all' ? undefined : scope.managedSystemIds;
    const input = {
      workspaceId: args.actor.workspace_id,
      ...(args.query.q === undefined ? {} : { q: args.query.q }),
      ...(args.query.status !== undefined ? { status: args.query.status } : {}),
      ...(assigneeActorIds.length > 0 ? { assigneeActorIds } : {}),
      ...(assigneeTokens.includes('unassigned') ? { assigneeUnassigned: true } : {}),
      ...(args.query.priorities === undefined ? {} : { priorities: args.query.priorities }),
      ...(args.query.assignee_team_id === undefined
        ? {}
        : { assigneeTeamId: args.query.assignee_team_id }),
      ...(managedSystemId !== undefined ? { managedSystemId } : {}),
      ...(args.query.analytics_area_id === undefined
        ? {}
        : { analyticsAreaId: args.query.analytics_area_id }),
      ...(args.query.status_group === undefined ? {} : { statusGroup: args.query.status_group }),
      ...(args.query.overdue === undefined ? {} : { overdue: args.query.overdue }),
      ...(args.query.reporter_update === undefined
        ? {}
        : { reporterUpdate: args.query.reporter_update }),
      ...(args.query.public_update !== undefined ? { publicUpdate: args.query.public_update } : {}),
      ...(milestoneIds.length > 0 ? { milestoneIds } : {}),
      ...(milestoneTokens.includes('any') ? { milestoneAny: true } : {}),
      ...(milestoneTokens.includes('none') ? { milestoneNone: true } : {}),
      ...(allowedSystemIds === undefined ? {} : { allowedSystemIds }),
    };
    const empty = allowedSystemIds?.length === 0;
    const limit = args.query.limit ?? LIST_DEFAULT_LIMIT;
    const rows = empty
      ? []
      : await listTasksByWorkspace(deps.db, {
          ...input,
          limit,
          ...(cursor === undefined ? {} : { cursor }),
        });
    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);

    const items = pageRows.map((row) => taskToDto(row));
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
        ...(args.query.cursor === undefined
          ? { total: empty ? 0 : await countListRows(deps.db, input) }
          : {}),
      },
    };
  }

  async function assignResponsibility(args: {
    actor: TasksActor;
    taskId: string;
    input: AssignTaskResponsibilityRequest;
    idempotencyKey: string;
    requestHash: string;
    ifMatch: string;
  }): Promise<{ status: number; body: TaskDto }> {
    return deps.db.transaction(async (tx) =>
      deps.idempotencyService.runIdempotent(
        tx,
        args.actor.actor_id,
        args.idempotencyKey,
        args.requestHash,
        async () => {
          const row = await lockTaskById(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: args.taskId,
          });
          if (!row) throw new HttpError('not_found.record', 'task not found');
          const allowed = await checkFindingManage(
            deps.checkService,
            args.actor,
            row.primary_managed_system_id,
            { requireElevatedRole: true },
            { tx },
          );
          if (!allowed.allow)
            throw new HttpError('permission.denied', 'finding.manage capability required');
          if (row.updated_at.toISOString() !== args.ifMatch) {
            throw new HttpError('conflict.stale_write', 'task updated_at does not match If-Match', {
              current_updated_at: row.updated_at.toISOString(),
            });
          }
          const responsibility = await resolveTaskResponsibility({
            tx,
            checkService: deps.checkService,
            workspaceId: args.actor.workspace_id,
            managedSystemId: row.primary_managed_system_id,
            workflow: 'task',
            actorId: args.input.assignee_actor_id,
            teamId: args.input.assignee_team_id,
          });
          if (!hasTaskResponsibilityChanged(
            { actorId: row.assignee_actor_id, teamId: row.assignee_team_id },
            responsibility,
          )) {
            return { status: 200, body: taskToDto(row) };
          }
          const updated = await updateTaskResponsibility(tx, {
            workspaceId: args.actor.workspace_id,
            taskId: row.id,
            actorId: responsibility.actorId,
            teamId: responsibility.teamId,
          });
          await deps.auditService.record(tx, {
            workspace_id: args.actor.workspace_id,
            actor_id: args.actor.actor_id,
            event_type: 'task_responsibility_assigned',
            subject_type: 'task',
            subject_id: row.id,
            summary: 'Responsibility assigned',
            detail: {
              from_actor_id: row.assignee_actor_id,
              from_team_id: row.assignee_team_id,
              to_actor_id: updated.assignee_actor_id,
              to_team_id: updated.assignee_team_id,
            },
          });
          const recipient = taskResponsibilityNotificationActor(
            row.assignee_actor_id,
            updated.assignee_actor_id,
          );
          if (recipient) {
            await deps.notify(tx, 'task.assigned_to_me', {
              workspace_id: args.actor.workspace_id,
              actor_ids: [recipient],
              subject_id: updated.id,
              correlation_id: randomUUID(),
              detail: {
                task_id: updated.id,
                primary_managed_system_id: updated.primary_managed_system_id,
                actor_id: args.actor.actor_id,
                status: updated.status,
              },
              params: {},
            });
          }
          return { status: 200, body: taskToDto(updated) };
        },
        {
          beforeReplay: async ({ body }) => {
            const decision = await checkFindingManage(deps.checkService, args.actor, body.primary_managed_system_id, { requireElevatedRole: true }, { tx });
            if (!decision.allow) throw new HttpError('permission.denied', 'finding.manage capability required');
          },
        },
      ),
    );
  }

  return {
    assignResponsibility,
    getTask,
    getTaskComments,
    createTaskComment,
    convertTaskRequest,
    linkExistingTask,
    patchTaskStatus,
    assignTaskMilestone,
    listTasks,
    resolveDisplayId,
  };
}

export type TasksService = ReturnType<typeof createTasksService>;
