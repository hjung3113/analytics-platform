// Workspace-scoped actor-by-id lookup (#514 A7).
//
// Auth owns the actor identity surface (see list-actors-routes.ts header), so
// the core.actors SELECT lives here. Modules that validate a workspace-scoped
// actor id import through '../auth/index.js' — never a repo, and never their
// own copy of the SQL.

import { type SQL, and, eq, inArray, sql } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import { stateLiteral } from '../../db/schema/check-values.js';
import { actors } from '../../db/schema/core.js';
import type { Tx } from '../../db/tx.js';
import type { ActorType, RoleLevel } from '@ap/feature-shared/core';

export interface WorkspaceActor {
  id: string;
  role_level: RoleLevel;
  actor_type: ActorType;
}

export async function findWorkspaceActor(
  db: Db | Tx,
  input: { workspaceId: string; actorId: string },
): Promise<WorkspaceActor | null> {
  const rows = await db
    .select({ id: actors.id, role_level: actors.roleLevel, actor_type: actors.actorType })
    .from(actors)
    .where(and(eq(actors.workspaceId, input.workspaceId), eq(actors.id, input.actorId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.role_level !== 'admin' && row.role_level !== 'developer' && row.role_level !== 'user') {
    throw new Error(`unexpected role_level for actor ${row.id}: ${row.role_level}`);
  }
  if (row.actor_type !== 'internal_member' && row.actor_type !== 'system') {
    throw new Error(`unexpected actor_type for actor ${row.id}: ${row.actor_type}`);
  }
  return { id: row.id, role_level: row.role_level, actor_type: row.actor_type };
}

export async function listWorkspaceAdminActorIds(tx: Tx, workspaceId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), eq(actors.roleLevel, 'admin')));
  return rows.map((row) => row.id);
}

export async function findWorkspaceActorIds(
  tx: Tx,
  workspaceId: string,
  actorIds: readonly string[],
): Promise<Set<string>> {
  if (actorIds.length === 0) return new Set();

  const rows = await tx
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), inArray(actors.id, [...actorIds])));
  return new Set(rows.map((row) => row.id));
}

/** The default serializes recipient writes. Key share waits for role changes and allows recipient writes. */
export async function lockWorkspaceActor(
  tx: Tx,
  input: { workspaceId: string; actorId: string },
  strength: 'no key update' | 'key share' = 'no key update',
): Promise<WorkspaceActor | null> {
  const rows = await tx
    .select({ id: actors.id, role_level: actors.roleLevel, actor_type: actors.actorType })
    .from(actors)
    .where(and(eq(actors.workspaceId, input.workspaceId), eq(actors.id, input.actorId)))
    .for(strength);
  const row = rows[0];
  if (!row) return null;
  if (row.role_level !== 'admin' && row.role_level !== 'developer' && row.role_level !== 'user') {
    throw new Error(`unexpected role_level for actor ${row.id}: ${row.role_level}`);
  }
  if (row.actor_type !== 'internal_member' && row.actor_type !== 'system') {
    throw new Error(`unexpected actor_type for actor ${row.id}: ${row.actor_type}`);
  }
  return { id: row.id, role_level: row.role_level, actor_type: row.actor_type };
}

/** Selected review identity projection. Never exposes the Actor email or Actor type. */
export async function findWorkspaceActorDisplay(
  db: Db | Tx,
  input: { workspaceId: string; actorId: string },
): Promise<(Omit<WorkspaceActor, 'actor_type'> & { display_name: string }) | null> {
  const rows = await db
    .select({
      id: actors.id,
      role_level: actors.roleLevel,
      actor_type: actors.actorType,
      display_name: actors.displayName,
    })
    .from(actors)
    .where(and(eq(actors.workspaceId, input.workspaceId), eq(actors.id, input.actorId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.role_level !== 'admin' && row.role_level !== 'developer' && row.role_level !== 'user') {
    throw new Error('unexpected requester Role Level');
  }
  if (row.actor_type !== 'internal_member' && row.actor_type !== 'system') {
    throw new Error(`unexpected actor_type for actor ${row.id}: ${row.actor_type}`);
  }
  // Callers place this projection in strict DTOs: keep it to the shipped identity fields.
  return { id: row.id, role_level: row.role_level, display_name: row.display_name };
}

/** Bounded display-only SQL for authorized projections; caller owns disclosure gating. */
export function workspaceActorDisplayNameSql(workspaceId: SQL, actorId: SQL): SQL {
  return sql`(SELECT requester.display_name FROM core.actors requester
    WHERE requester.workspace_id = ${workspaceId} AND requester.id = ${actorId} LIMIT 1)`;
}

/** Workspace internal members plus a retained current owner, with no private identity fields. */
export async function listWorkspaceResponsibilityActors(
  tx: Tx,
  workspaceId: string,
  currentActorId: string | null,
): Promise<{ id: string; display_name: string }[]> {
  return tx
    .select({ id: actors.id, display_name: actors.displayName })
    .from(actors)
    .where(
      and(
        eq(actors.workspaceId, workspaceId),
        currentActorId
          ? sql`(${actors.actorType} = ${stateLiteral<ActorType>('internal_member')} OR ${actors.id} = ${currentActorId})`
          : eq(actors.actorType, 'internal_member'),
      ),
    )
    .orderBy(actors.displayName, actors.id);
}

export interface WorkspaceMember {
  id: string;
  display_name: string;
  role_level: RoleLevel;
}

/** Internal members of a workspace (system actors are not people), for directory-style reads. */
export async function listWorkspaceInternalMembers(
  db: Db | Tx,
  workspaceId: string,
): Promise<WorkspaceMember[]> {
  const rows = await db
    .select({ id: actors.id, display_name: actors.displayName, role_level: actors.roleLevel })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), eq(actors.actorType, 'internal_member')));
  return rows;
}

/** Auth contexts needed by a same-workspace permission scope check. System actors are not people. */
export async function listWorkspaceInternalActorContexts(
  tx: Tx,
  workspaceId: string,
): Promise<Array<{ id: string; role_level: RoleLevel }>> {
  const rows = await tx
    .select({ id: actors.id, role_level: actors.roleLevel })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), eq(actors.actorType, 'internal_member')));
  return rows.map((row) => {
    if (row.role_level !== 'admin' && row.role_level !== 'developer' && row.role_level !== 'user') {
      throw new Error(`unexpected role_level for actor ${row.id}: ${row.role_level}`);
    }
    return { id: row.id, role_level: row.role_level };
  });
}
