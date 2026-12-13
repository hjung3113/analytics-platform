import { OPEN_PERMISSION_REQUEST_STATUS_VALUES, type PermissionRequestStatus } from '@ap/feature-shared/enums';
import { stateLiteral } from '../../db/schema/check-values.js';
import { type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { sqlTextArray } from '../../db/sql-arrays.js';
import { workspaceActorDisplayNameSql } from '../auth/index.js';
import { type ActorContext, type CheckService, capabilitiesOf } from './check-service.js';

export const RECOVERY_PERMISSION_ACTIVE_STATUSES = OPEN_PERMISSION_REQUEST_STATUS_VALUES;
export function permissionRecoveryPredicate(): SQL {
  return sql`p.status = ANY(${sqlTextArray([...RECOVERY_PERMISSION_ACTIVE_STATUSES] satisfies PermissionRequestStatus[])})`;
}
export async function permissionRecoveryProjection(
  check: CheckService,
  actor: ActorContext,
  sourceId?: string,
): Promise<{ query: SQL; allowed: boolean }> {
  const allowed = (
    await check.checkCapability(actor, 'workspace.admin', { workspace_id: actor.workspace_id })
  ).allow;
  return {
    allowed,
    query: sql`SELECT p.id AS source_id, NULL::uuid AS system_id, NULL::text AS display_id,
    COALESCE(NULLIF(btrim(${workspaceActorDisplayNameSql(sql`p.workspace_id`, sql`p.requester_actor_id`)}), ''), 'Permission Request') AS title, (${permissionRecoveryPredicate()}) AS active,
    p.status = ${stateLiteral<PermissionRequestStatus>('cancelled')} AS withdrawn, NULL::uuid AS actor_id, NULL::uuid AS team_id,
    CASE WHEN p.requested_capability = ANY(${sqlTextArray([...capabilitiesOf(check).names()])}) THEN p.id END AS repair_id,
    NULL::uuid AS repair_system_id
    FROM permission.permission_requests p WHERE p.requested_scope_kind = 'managed_system' AND p.workspace_id = ${actor.workspace_id}::uuid
      AND ${allowed} AND ${sourceId ? sql`p.id = ${sourceId}::uuid` : sql`true`}`,
  };
}
export async function countRecoveryPermissionRequests(
  db: Db,
  check: CheckService,
  actor: ActorContext,
) {
  const allowed = (
    await check.checkCapability(actor, 'workspace.admin', { workspace_id: actor.workspace_id })
  ).allow;
  if (!allowed) return undefined;
  const result = await db.execute<{ count: number }>(sql`SELECT count(*)::int AS count
    FROM permission.permission_requests p WHERE p.requested_scope_kind = 'managed_system' AND p.workspace_id = ${actor.workspace_id}::uuid
    AND ${permissionRecoveryPredicate()}`);
  return Number(result.rows[0]?.count ?? 0);
}

/** Actor-independent transition truth; no request detail or access decision is returned. */
export function permissionRecoveryTruth(workspaceId: string, sourceId?: string): SQL {
  return sql`SELECT p.id AS source_id,NULL::uuid AS system_id,
    (${permissionRecoveryPredicate()}) AS active,p.status=${stateLiteral<PermissionRequestStatus>('cancelled')} AS withdrawn
    FROM permission.permission_requests p WHERE p.requested_scope_kind = 'managed_system' AND p.workspace_id=${workspaceId}::uuid AND ${sourceId ? sql`p.id=${sourceId}::uuid` : sql`true`}`;
}
