import type { DisplayCounterEntityType } from '@ap/feature-shared/enums';
import type { TaskRequestSourceType, TaskRequestStatus } from '@ap/feature-shared';
import { type SQL, sql } from 'drizzle-orm';
import type { ListCursor } from '../../lib/list-cursor.js';

import type { Db } from '../../db/client.js';
import { stateLiteral } from '../../db/schema/check-values.js';
import type { Tx } from '../../db/tx.js';

/** Pending-review status rule; `statusColumn` is the status column reference. */
export function pendingTaskRequestPredicate(statusColumn: SQL): SQL {
  return sql`${statusColumn} = ${stateLiteral<TaskRequestStatus>('pending_review')}`;
}

export interface TaskRequestRow {
  cursor_timestamp?: string;
  id: string;
  workspace_id: string;
  display_id: string;
  source_type: TaskRequestSourceType;
  source_id: string;
  primary_managed_system_id: string;
  evidence_summary: string;
  requested_outcome: string;
  requester_actor_id: string;
  status: TaskRequestStatus;
  assigned_reviewer_actor_id: string | null;
  assigned_reviewer_team_id: string | null;
  reviewer_actor_id: string | null;
  decision_reason: string | null;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
  source_display_id?: string;
  source_title?: string;
  source_evidence_count?: number;
  source_voc_reporter_id?: string;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

type TaskRequestRowSql = Record<string, unknown> & Pick<TaskRequestRow, 'source_type' | 'status'>;

function mapTaskRequestRow(row: TaskRequestRowSql): TaskRequestRow {
  return {
    ...(row.cursor_timestamp == null ? {} : { cursor_timestamp: String(row.cursor_timestamp) }),
    id: row.id as string,
    workspace_id: row.workspace_id as string,
    display_id: row.display_id as string,
    source_type: row.source_type,
    source_id: row.source_id as string,
    primary_managed_system_id: row.primary_managed_system_id as string,
    evidence_summary: row.evidence_summary as string,
    requested_outcome: row.requested_outcome as string,
    requester_actor_id: row.requester_actor_id as string,
    status: row.status,
    assigned_reviewer_actor_id: (row.assigned_reviewer_actor_id as string | null) ?? null,
    assigned_reviewer_team_id: (row.assigned_reviewer_team_id as string | null) ?? null,
    reviewer_actor_id: (row.reviewer_actor_id as string | null) ?? null,
    decision_reason: (row.decision_reason as string | null) ?? null,
    decided_at:
      row.decided_at === null || row.decided_at === undefined
        ? null
        : toDate(row.decided_at as Date | string),
    created_at: toDate(row.created_at as Date | string),
    updated_at: toDate(row.updated_at as Date | string),
    ...(row.source_display_id == null
      ? {}
      : { source_display_id: row.source_display_id as string }),
    ...(row.source_title == null ? {} : { source_title: row.source_title as string }),
    ...(row.source_evidence_count == null
      ? {}
      : { source_evidence_count: Number(row.source_evidence_count) }),
    ...(row.source_voc_reporter_id == null
      ? {}
      : { source_voc_reporter_id: row.source_voc_reporter_id as string }),
  };
}

/** Set-based insert for the throwaway preview scale seed. */
export async function insertTaskRequestScaleFixture(tx: Tx, insertBody: SQL): Promise<void> {
  await tx.execute(sql`insert into task_request.task_requests ${insertBody}`);
}

/** Align a seeded converted request with the time its Task was created. */
export async function alignConvertedTaskRequestScaleFixtureTimestamp(
  tx: Tx,
  input: { taskRequestId: string; workspaceId: string; taskCreatedAt: string },
): Promise<void> {
  await tx.execute(sql`update task_request.task_requests
        set updated_at=greatest(updated_at, ${input.taskCreatedAt}::timestamptz)
        where id=${input.taskRequestId} and workspace_id=${input.workspaceId}`);
}

export async function insertTaskRequest(
  tx: Tx,
  input: {
    workspaceId: string;
    sourceType: TaskRequestRow['source_type'];
    sourceId: string;
    primaryManagedSystemId: string;
    evidenceSummary: string;
    requestedOutcome: string;
    requesterActorId: string;
    assignedReviewerActorId?: string | null;
    assignedReviewerTeamId?: string | null;
  },
): Promise<TaskRequestRow> {
  const displayRows = await tx.execute<{ v: string }>(sql`
    select core.next_display_id(${input.workspaceId}, ${stateLiteral<DisplayCounterEntityType>('task_request')}) as v
  `);
  const displayId = displayRows.rows[0]?.v;
  if (!displayId) {
    throw new Error('next_display_id returned empty');
  }

  const result = await tx.execute<TaskRequestRowSql>(sql`
    INSERT INTO task_request.task_requests (
      workspace_id, display_id, source_type, source_id, primary_managed_system_id,
      evidence_summary, requested_outcome, requester_actor_id, status, assigned_reviewer_actor_id, assigned_reviewer_team_id
    )
    VALUES (
      ${input.workspaceId}, ${displayId}, ${input.sourceType}, ${input.sourceId},
      ${input.primaryManagedSystemId}, ${input.evidenceSummary},
      ${input.requestedOutcome}, ${input.requesterActorId}, ${stateLiteral<TaskRequestStatus>('pending_review')},
      ${input.assignedReviewerActorId ?? null}, ${input.assignedReviewerTeamId ?? null}
    )
    RETURNING
      id, workspace_id, display_id, source_type, source_id, primary_managed_system_id,
      evidence_summary, requested_outcome, requester_actor_id, status,
      assigned_reviewer_actor_id, assigned_reviewer_team_id, reviewer_actor_id, decision_reason, decided_at,
      created_at, updated_at
  `);
  const row = result.rows[0];
  if (!row) throw new Error('insertTaskRequest returned no row');
  return mapTaskRequestRow(row);
}

export async function findTaskRequestById(
  db: Db | Tx,
  input: { workspaceId: string; taskRequestId: string },
): Promise<TaskRequestRow | null> {
  const result = await (db as Db).execute<TaskRequestRowSql>(sql`
    SELECT
      id, workspace_id, display_id, source_type, source_id, primary_managed_system_id,
      evidence_summary, requested_outcome, requester_actor_id, status,
      assigned_reviewer_actor_id, assigned_reviewer_team_id, reviewer_actor_id, decision_reason, decided_at,
      created_at, updated_at
    FROM task_request.task_requests
    WHERE id = ${input.taskRequestId}
      AND workspace_id = ${input.workspaceId}
    LIMIT 1
  `);
  const row = result.rows[0];
  return row ? mapTaskRequestRow(row) : null;
}

// Display id → id for /nav/resolve (#731). Same row population
// findTaskRequestById reads: no status filter, mirroring the Task Request
// list read the module exposes.
export async function findTaskRequestIdByDisplayId(
  db: Db | Tx,
  input: { workspaceId: string; displayId: string },
): Promise<{ id: string; primary_managed_system_id: string } | null> {
  const result = await (db as Db).execute<Record<string, unknown>>(sql`
    SELECT id, primary_managed_system_id
    FROM task_request.task_requests
    WHERE display_id = ${input.displayId}
      AND workspace_id = ${input.workspaceId}
    LIMIT 1
  `);
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id as string,
    primary_managed_system_id: row.primary_managed_system_id as string,
  };
}

export async function lockTaskRequestById(
  tx: Tx,
  input: { workspaceId: string; taskRequestId: string },
): Promise<TaskRequestRow | null> {
  const result = await tx.execute<TaskRequestRowSql>(sql`
    SELECT
      id, workspace_id, display_id, source_type, source_id, primary_managed_system_id,
      evidence_summary, requested_outcome, requester_actor_id, status,
      assigned_reviewer_actor_id, assigned_reviewer_team_id, reviewer_actor_id, decision_reason, decided_at,
      created_at, updated_at
    FROM task_request.task_requests
    WHERE id = ${input.taskRequestId}
      AND workspace_id = ${input.workspaceId}
    FOR UPDATE
    LIMIT 1
  `);
  const row = result.rows[0];
  return row ? mapTaskRequestRow(row) : null;
}

interface ListInput {
  workspaceId: string;
  status?: TaskRequestRow['status'];
  managedSystemId?: string;
  allowedSystemIds?: string[];
  taskRequestId?: string;
  reviewerActorId?: string;
  reviewerTeamId?: string;
}

interface ListPageInput extends ListInput {
  limit: number;
  cursor?: ListCursor;
}

function listPredicates(input: ListInput) {
  const predicates = [sql`tr.workspace_id = ${input.workspaceId}`];
  if (input.reviewerActorId !== undefined)
    predicates.push(sql`tr.assigned_reviewer_actor_id = ${input.reviewerActorId}`);
  if (input.reviewerTeamId !== undefined)
    predicates.push(sql`tr.assigned_reviewer_team_id = ${input.reviewerTeamId}`);
  if (input.status !== undefined) predicates.push(sql`tr.status = ${input.status satisfies TaskRequestStatus}`);
  if (input.managedSystemId !== undefined) {
    predicates.push(sql`tr.primary_managed_system_id = ${input.managedSystemId}`);
  }
  if (input.allowedSystemIds !== undefined)
    predicates.push(
      sql`tr.primary_managed_system_id = ANY(${sql.param(input.allowedSystemIds)}::uuid[])`,
    );
  if (input.taskRequestId !== undefined) predicates.push(sql`tr.id = ${input.taskRequestId}`);
  return predicates;
}

export async function listTaskRequestsByWorkspace(
  db: Db | Tx,
  input: ListPageInput,
): Promise<TaskRequestRow[]> {
  const predicates = listPredicates(input);
  if (input.cursor !== undefined)
    predicates.push(
      sql`(tr.created_at, tr.id) < (${input.cursor.timestamp}::timestamptz, ${input.cursor.id}::uuid)`,
    );
  const result = await (db as Db).execute<TaskRequestRowSql>(sql`
    SELECT
      tr.created_at::text AS cursor_timestamp,
      tr.id, tr.workspace_id, tr.display_id, tr.source_type, tr.source_id,
      tr.primary_managed_system_id, tr.evidence_summary, tr.requested_outcome,
      tr.requester_actor_id, tr.status, tr.assigned_reviewer_actor_id, tr.assigned_reviewer_team_id, tr.reviewer_actor_id, tr.decision_reason,
      tr.decided_at, tr.created_at, tr.updated_at,
      COALESCE(f.display_id, v.display_id, c.display_id) AS source_display_id,
      COALESCE(f.title, v.title, c.title) AS source_title,
      f.evidence_count AS source_evidence_count,
      v.reporter_id AS source_voc_reporter_id
    FROM task_request.task_requests tr
    LEFT JOIN finding.findings f
      ON tr.source_type = ${stateLiteral<TaskRequestSourceType>('finding')}
     AND f.id = tr.source_id
     AND f.workspace_id = tr.workspace_id
     AND f.primary_managed_system_id = tr.primary_managed_system_id
    LEFT JOIN voc.vocs v
      ON tr.source_type = ${stateLiteral<TaskRequestSourceType>('voc')}
     AND v.id = tr.source_id
     AND v.workspace_id = tr.workspace_id
     AND v.primary_managed_system_id = tr.primary_managed_system_id
     AND v.archived_at IS NULL
    LEFT JOIN voc_cluster.voc_clusters c
      ON tr.source_type = ${stateLiteral<TaskRequestSourceType>('voc_cluster')}
     AND c.id = tr.source_id
     AND c.workspace_id = tr.workspace_id
     AND c.primary_managed_system_id = tr.primary_managed_system_id
    WHERE ${sql.join(predicates, sql` AND `)}
    ORDER BY tr.created_at DESC, tr.id DESC
    LIMIT ${input.limit + 1}
  `);
  return result.rows.map(mapTaskRequestRow);
}
export async function countListRows(db: Db | Tx, input: ListInput): Promise<number> {
  const result = await (db as Db).execute<{ total: number }>(sql`
    SELECT count(*)::int AS total FROM task_request.task_requests tr
    WHERE ${sql.join(listPredicates(input), sql` AND `)}
  `);
  return Number(result.rows[0]?.total ?? 0);
}

export async function listPrimaryManagedSystemIds(
  db: Db | Tx,
  input: { workspaceId: string; managedSystemId?: string },
): Promise<string[]> {
  const result = await (db as Db).execute<{ id: string }>(sql`
    SELECT DISTINCT primary_managed_system_id AS id FROM task_request.task_requests
    WHERE workspace_id = ${input.workspaceId}
    ${input.managedSystemId === undefined ? sql`` : sql`AND primary_managed_system_id = ${input.managedSystemId}`}
  `);
  return result.rows.map((row) => row.id);
}

export async function countListStatuses(
  db: Db | Tx,
  input: ListInput,
): Promise<Record<TaskRequestRow['status'], number>> {
  const counts = {
    pending_review: 0,
    approved: 0,
    rejected: 0,
    needs_more_evidence: 0,
    converted: 0,
  };
  const result = await (db as Db).execute<{ status: TaskRequestRow['status']; total: number }>(sql`
    SELECT tr.status, count(*)::int AS total FROM task_request.task_requests tr
    WHERE ${sql.join(listPredicates(input), sql` AND `)} GROUP BY tr.status
  `);
  for (const row of result.rows) counts[row.status] = Number(row.total);
  return counts;
}

export async function updateTaskRequestDecision(
  tx: Tx,
  input: {
    workspaceId: string;
    taskRequestId: string;
    status: TaskRequestRow['status'];
    reviewerActorId: string;
    decisionReason: string | null;
  },
): Promise<TaskRequestRow> {
  const result = await tx.execute<TaskRequestRowSql>(sql`
    UPDATE task_request.task_requests
       SET status = ${input.status satisfies TaskRequestStatus},
           reviewer_actor_id = ${input.reviewerActorId},
           decision_reason = ${input.decisionReason},
           decided_at = now(),
           updated_at = now()
     WHERE id = ${input.taskRequestId}
       AND workspace_id = ${input.workspaceId}
    RETURNING
      id, workspace_id, display_id, source_type, source_id, primary_managed_system_id,
      evidence_summary, requested_outcome, requester_actor_id, status,
      assigned_reviewer_actor_id, assigned_reviewer_team_id, reviewer_actor_id, decision_reason, decided_at,
      created_at, updated_at
  `);
  const row = result.rows[0];
  if (!row) throw new Error('updateTaskRequestDecision returned no row');
  return mapTaskRequestRow(row);
}

// Moved from tasks/repo.ts (#391): task-requests owns task_request.task_requests.
export async function markTaskRequestConverted(
  tx: Tx,
  input: { workspaceId: string; taskRequestId: string },
): Promise<void> {
  await tx.execute(sql`
    UPDATE task_request.task_requests
       SET status = ${stateLiteral<TaskRequestStatus>('converted')},
           updated_at = now()
     WHERE id = ${input.taskRequestId}
       AND workspace_id = ${input.workspaceId}
  `);
}

export async function updateAssignedReviewer(
  tx: Tx,
  input: {
    workspaceId: string;
    taskRequestId: string;
    actorId: string | null;
    teamId: string | null;
  },
): Promise<TaskRequestRow> {
  await tx.execute(sql`UPDATE task_request.task_requests SET
    assigned_reviewer_actor_id = ${input.actorId}, assigned_reviewer_team_id = ${input.teamId}, updated_at = GREATEST(now(), updated_at + INTERVAL '1 millisecond')
    WHERE workspace_id = ${input.workspaceId} AND id = ${input.taskRequestId}`);
  const row = await findTaskRequestById(tx, input);
  if (!row) throw new Error('updateAssignedReviewer returned no row');
  return row;
}
