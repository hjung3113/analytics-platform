// Lifecycle ownership joins compose the knowledge module's single object predicate.
import { type SQL, sql } from 'drizzle-orm';
import type { Viewer } from '../../log-knowledge/index.js';
import { lockOwnerAccess } from '../../log-knowledge/index.js';
import type { Tx } from '../../../db/tx.js';
import { visibleModelSql, visibleSoftwareSql } from '../../log-knowledge/index.js';

export function projectVisibleSql(viewer: Viewer, projectId: SQL): SQL {
  return sql`exists (select 1 from log_lifecycle.development_project acl_p where acl_p.workspace_id = ${viewer.workspaceId}::uuid and acl_p.id = ${projectId} and ${visibleModelSql(viewer, sql`acl_p.model_id`)} and (acl_p.software_id is null or ${visibleSoftwareSql(viewer, sql`acl_p.software_id`)}))`;
}
export async function projectVisible(tx: Tx, viewer: Viewer, projectId: string): Promise<boolean> {
  const result = await tx.execute<{ visible: boolean }>(sql`select ${projectVisibleSql(viewer, sql`${projectId}::uuid`)} as visible`);
  return result.rows[0]?.visible === true;
}

export function roundVisibleSql(viewer: Viewer, roundId: SQL): SQL {
  return sql`exists (
    select 1 from log_lifecycle.validation_round acl_r
    where acl_r.workspace_id = ${viewer.workspaceId}::uuid and acl_r.id = ${roundId} and (
      (acl_r.owner_model_id is not null
        and ${visibleModelSql(viewer, sql`acl_r.owner_model_id`)}
        and (acl_r.owner_software_id is null or ${visibleSoftwareSql(viewer, sql`acl_r.owner_software_id`)}))
      or (acl_r.owner_model_id is null
        and exists (select 1 from core.actors acl_admin where acl_admin.workspace_id = ${viewer.workspaceId}::uuid
          and acl_admin.id = ${viewer.actorId}::uuid and acl_admin.role_level = 'admin')
        and exists (select 1 from log_lifecycle.development_project legacy_p where legacy_p.workspace_id = acl_r.workspace_id
          and legacy_p.id = acl_r.project_id and ${visibleModelSql(viewer, sql`legacy_p.model_id`)}))
    )
  )`;
}
export function requestVisibleSql(viewer: Viewer, requestId: SQL): SQL {
  return sql`exists (select 1 from log_lifecycle.execution_request acl_q where acl_q.workspace_id = ${viewer.workspaceId}::uuid and acl_q.id = ${requestId} and ${roundVisibleSql(viewer, sql`acl_q.round_id`)})`;
}

export async function vfRequestVisible(tx: Tx, viewer: Viewer, requestId: string): Promise<boolean> {
  const result = await tx.execute(sql`select ${requestVisibleSql(viewer, sql`${requestId}::uuid`)} as visible`);
  return result.rows[0]?.visible === true;
}

export async function vfRequestsVisible(tx: Tx, viewer: Viewer, requestIds: Iterable<string>): Promise<boolean> {
  const ids = [...requestIds];
  if (ids.length === 0) return true;
  const { rows } = await tx.execute<{ visible: boolean }>(sql`select not exists (
    select 1 from unnest(${sql.param(ids)}::uuid[]) as target(id)
    where not ${requestVisibleSql(viewer, sql`target.id`)}
  ) as visible`);
  return rows[0]?.visible === true;
}

/** Workers also process suite requests, which carry pinned samples and have no knowledge parent. Human reads use requestVisibleSql. */
export function workerRequestVisibleSql(viewer: Viewer, requestId: SQL): SQL {
  return sql`(${requestVisibleSql(viewer, requestId)} or exists (select 1 from log_lifecycle.execution_request worker_q where worker_q.workspace_id = ${viewer.workspaceId}::uuid and worker_q.id = ${requestId} and worker_q.round_id is null and worker_q.suite_run_item_id is not null))`;
}
export function attemptVisibleSql(viewer: Viewer, attemptId: SQL): SQL {
  return sql`exists (select 1 from log_lifecycle.execution_attempt acl_a where acl_a.workspace_id = ${viewer.workspaceId}::uuid and acl_a.id = ${attemptId} and ${requestVisibleSql(viewer, sql`acl_a.request_id`)})`;
}

/** Stabilize the parent ACL for commands and rejudge it in a new statement after all lock waits. */
export async function lockRoundOwner(tx: Tx, viewer: Viewer, roundId: string): Promise<boolean> {
  // Rejudge after waits, using only the immutable owner. Unknown legacy owners are admin-only.
  const found = await tx.execute(sql`select r.owner_model_id, r.owner_software_id, p.model_id as legacy_model_id from log_lifecycle.validation_round r join log_lifecycle.development_project p on p.workspace_id = r.workspace_id and p.id = r.project_id where r.workspace_id = ${viewer.workspaceId}::uuid and r.id = ${roundId}::uuid and ${roundVisibleSql(viewer, sql`r.id`)}`);
  const row = found.rows[0] as { owner_model_id: string | null; owner_software_id: string | null; legacy_model_id: string } | undefined;
  if (!row) return false;
  return lockOwnerAccess(tx, viewer, { ownerModelId: row.owner_model_id ?? row.legacy_model_id, ownerSoftwareId: row.owner_software_id });
}
