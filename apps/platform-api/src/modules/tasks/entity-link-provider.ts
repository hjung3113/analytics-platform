import { taskReporterSummarySchema, taskStatusSchema } from '@ap/feature-shared';
import type { EntityLinkTargetSummary, TaskStatus } from '@ap/feature-shared';
import { sql } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import {
  type EntityLinkProvider,
  type ReporterSummaryResult,
  requireEndpointManagedSystemId,
} from '../entity-links/provider-types.js';
import { checkFindingManage, checkFindingRead } from '../findings/authorization.js';
import { type TaskRow, findTaskById } from './repo.js';

function taskToInternalSummary(row: TaskRow): EntityLinkTargetSummary {
  return {
    type: 'task',
    id: row.id,
    display_id: row.display_id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    primary_managed_system_id: row.primary_managed_system_id,
    assignee_actor_id: row.assignee_actor_id,
    due_date: row.due_date,
  };
}

async function resolveTask(db: Db, workspaceId: string, id: string) {
  const task = await findTaskById(db, { workspaceId, taskId: id });
  if (!task) return null;
  return {
    workspace_id: task.workspace_id,
    managed_system_id: task.primary_managed_system_id,
    reporter_id: null,
  };
}

function assertNever(value: never): never {
  throw new Error(`unrecognized Task status in reporter summary: ${String(value)}`);
}

function projectTaskStatusForReporter(status: TaskStatus): string {
  switch (status) {
    case 'backlog':
    case 'todo':
      return '진행 예정';
    case 'doing':
    case 'review':
      return '진행 중';
    case 'done':
      return '해결 준비 중';
    case 'released':
      return '반영됨';
    case 'reopened':
      return '다시 처리 중';
    default:
      return assertNever(status);
  }
}

export function toTaskReporterSummaryResult(task: {
  title: string;
  status: unknown;
}): ReporterSummaryResult {
  const parsedStatus = taskStatusSchema.safeParse(task.status);
  if (!parsedStatus.success) return { available: false };
  return {
    available: true,
    summary: taskReporterSummarySchema.parse({
      target_type: 'task',
      public_title: task.title,
      reporter_facing_status: projectTaskStatusForReporter(parsedStatus.data),
    }),
  };
}

async function getTaskReporterSummary(
  db: Db,
  workspaceId: string,
  taskId: string,
): Promise<ReporterSummaryResult> {
  const result = await db.execute<{ title: string; status: TaskStatus }>(sql`
    SELECT title, status
      FROM task.tasks
     WHERE id = ${taskId}
       AND workspace_id = ${workspaceId}
     LIMIT 1
  `);
  const task = result.rows[0];
  if (!task) return { available: false };

  return toTaskReporterSummaryResult(task);
}

async function getTaskReporterSummaries(
  db: Db,
  workspaceId: string,
  taskIds: readonly string[],
): Promise<Map<string, ReporterSummaryResult>> {
  if (taskIds.length === 0) return new Map();

  const result = await db.execute<{ id: string; title: string; status: TaskStatus }>(sql`
    SELECT id, title, status
      FROM task.tasks
     WHERE workspace_id = ${workspaceId}
       AND id IN (${sql.join(
         taskIds.map((id) => sql`${id}`),
         sql`, `,
       )})
  `);
  return new Map(
    result.rows.map((task) => {
      return [task.id, toTaskReporterSummaryResult(task)];
    }),
  );
}

export const taskEntityLinkProvider: EntityLinkProvider = {
  entityType: 'task',
  assertExists: resolveTask,
  getPermissionSubject: resolveTask,
  canRead: async (deps, actor, subject) => {
    const decision = await checkFindingRead(deps.checkService, actor, requireEndpointManagedSystemId(subject), {
      requireElevatedRole: false,
    });
    return decision.allow;
  },
  canCreateTarget: async (deps, actor, subject) => {
    const decision = await checkFindingManage(deps.checkService, actor, requireEndpointManagedSystemId(subject), {
      requireElevatedRole: false,
    });
    return decision.allow;
  },
  getReporterSummary: getTaskReporterSummary,
  getReporterSummaries: getTaskReporterSummaries,
  getInternalSummary: async (db, workspaceId, id) => {
    const task = await findTaskById(db, { workspaceId, taskId: id });
    return task ? taskToInternalSummary(task) : null;
  },
  listExpectedLinks: async () => [],
};
