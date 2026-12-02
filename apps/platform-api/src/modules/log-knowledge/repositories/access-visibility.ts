// The visibility rule of the log knowledge objects as SQL (#1504 S-a, ADR-0124): the ONE place the rule is written for the
// database. Every read and every write that reaches a model, a SW version or an Item through this module goes through an
// expression or a function here; the pure twin is `domain/access-visibility.ts`. The expressions evaluate the CURRENT rule
// rows in the request's own statement, so a revocation takes effect with the next request and nothing is cached.
//
// Rule: no active deny on any level of the chain Model → SW → Item, and every level `internal` or holding an active allow for
// the viewing actor. No admin or service shortcut. An id that is hidden answers exactly like an id that does not exist:
// callers treat `false` as «not found», never as «forbidden».
//
// Outer columns: pass them through `ref()` (always qualified). A bare drizzle column renders unqualified in a single-table
// select and would bind to this subquery's own table.

import { type SQL, Table, and, eq, getTableName, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';

import { equipmentModels, softwareVersions } from '../../../db/schema/knowledge.js';
import type { Tx } from '../../../db/tx.js';
import { uuidParam } from './search-sql.js';

/** Who is looking: the workspace of the session and the actor. */
export interface Viewer {
  workspaceId: string;
  actorId: string;
}

/** The viewer of an acting session or token. */
export const viewerOf = (actor: { workspace_id: string; actor_id: string }): Viewer => ({ workspaceId: actor.workspace_id, actorId: actor.actor_id });

/** A column of the OUTER query, always written with its table (or alias) so it cannot bind to this subquery's tables. */
export function ref(column: AnyPgColumn): SQL {
  const table = column.table as unknown as PgTable;
  const record = table as unknown as Record<symbol, unknown>;
  const symbols = (Table as unknown as { Symbol: { IsAlias: symbol; Schema: symbol } }).Symbol;
  const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
  const name = getTableName(table);
  const isAlias = record[symbols.IsAlias] === true;
  const schema = record[symbols.Schema];
  const prefix = !isAlias && typeof schema === 'string' ? `${q(schema)}.` : '';
  return sql.raw(`${prefix}${q(name)}.${q(column.name)}`);
}

/** The level test for one table alias holding `id` and `access_mode`: no active deny, and `internal` or an active allow. */
function level(alias: string, kind: 'model' | 'software' | 'item', viewer: Viewer): SQL {
  const a = sql.raw(alias);
  const rule = (effect: 'allow' | 'deny') =>
    sql`exists (select 1 from knowledge.object_access_rule acc_r where acc_r.workspace_id = ${uuidParam(viewer.workspaceId)} and acc_r.grantee_kind = 'actor' and acc_r.grantee_id = ${uuidParam(viewer.actorId)} and acc_r.target_kind = ${kind} and acc_r.target_id = ${a}.id and acc_r.effect = ${effect} and acc_r.revoked_at is null and (acc_r.valid_until is null or acc_r.valid_until > statement_timestamp()))`;
  return sql`(not ${rule('deny')} and (${a}.access_mode = 'internal' or ${rule('allow')}))`;
}

/** The model `modelId` (an SQL uuid expression) exists in the workspace and the viewer may see it. */
export function visibleModelSql(viewer: Viewer, modelId: SQL): SQL {
  return sql`exists (select 1 from knowledge.equipment_model acc_m where acc_m.workspace_id = ${uuidParam(viewer.workspaceId)} and acc_m.id = ${modelId} and ${level('acc_m', 'model', viewer)})`;
}

/** The SW version `softwareId` exists and the viewer may see it AND its model. */
export function visibleSoftwareSql(viewer: Viewer, softwareId: SQL): SQL {
  return sql`exists (select 1 from knowledge.software_version acc_s join knowledge.equipment_model acc_m on acc_m.workspace_id = acc_s.workspace_id and acc_m.id = acc_s.model_id where acc_s.workspace_id = ${uuidParam(viewer.workspaceId)} and acc_s.id = ${softwareId} and ${level('acc_s', 'software', viewer)} and ${level('acc_m', 'model', viewer)})`;
}

/** The Item `itemId` exists and the viewer may see it AND (when SW-owned) its SW version AND the model. */
export function visibleItemSql(viewer: Viewer, itemId: SQL): SQL {
  return sql`exists (select 1 from knowledge.knowledge_item acc_i left join knowledge.software_version acc_s on acc_s.workspace_id = acc_i.workspace_id and acc_s.id = acc_i.owner_software_id join knowledge.equipment_model acc_m on acc_m.workspace_id = acc_i.workspace_id and acc_m.id = coalesce(acc_i.owner_model_id, acc_s.model_id) where acc_i.workspace_id = ${uuidParam(viewer.workspaceId)} and acc_i.id = ${itemId} and ${level('acc_i', 'item', viewer)} and (acc_s.id is null or ${level('acc_s', 'software', viewer)}) and ${level('acc_m', 'model', viewer)})`;
}

/**
 * The ids of the workspace's Items the viewer may see, as one SELECT whose owner matching stays near-linear whatever plan
 * the planner picks (#3416): the same rule as `visibleItemSql`, but owner visibility is propagated by two keyed window passes instead of
 * a probe or an array test per row. Pass 1: the visible models (computed once) are put beside the SW rows and each SW row
 * learns whether its model is visible (`bool_or` over a partition by model id). Pass 2: the visible owners (models and SW
 * versions) are put beside the Item rows and each Item learns whether its owner is visible (partition by owner kind and id).
 * A window partition costs at most a sort, never a join, so neither stale statistics nor a large owner set multiplies the
 * work by the number of Items. The access-rule checks of `level()` are still per-target lookups (keyed by target id);
 * their stale-statistics plan is #3441. Use it where a statement judges a whole workspace. `where` narrows the Items (a condition on
 * `acc_i`). An Item has exactly one owner (`knowledge_item_owner_xor`): a model-owned Item needs its model, a SW-owned one
 * its SW version and that version's model.
 */
export function visibleItemIdsSql(viewer: Viewer, where: SQL = sql`true`): SQL {
  const ws = uuidParam(viewer.workspaceId);
  return sql`with acc_vm as materialized (
    select acc_m.id from knowledge.equipment_model acc_m where acc_m.workspace_id = ${ws} and ${level('acc_m', 'model', viewer)}
  ), acc_vs as materialized (
    select acc_sw.id from (
      select acc_u.id, acc_u.row_kind, acc_u.own_ok, bool_or(acc_u.row_kind = 'model') over (partition by acc_u.model_id) as model_ok
      from (
        select acc_s.id, 'software' as row_kind, acc_s.model_id, ${level('acc_s', 'software', viewer)} as own_ok
        from knowledge.software_version acc_s where acc_s.workspace_id = ${ws}
        union all
        select null::uuid, 'model', acc_vm.id, true from acc_vm
      ) acc_u
    ) acc_sw where acc_sw.row_kind = 'software' and acc_sw.own_ok and acc_sw.model_ok
  ) select acc_it.id from (
    select acc_o.id, acc_o.row_kind, acc_o.own_ok, bool_or(acc_o.row_kind = 'owner') over (partition by acc_o.owner_kind, acc_o.owner_id) as owner_ok
    from (
      select acc_i.id, 'item' as row_kind,
        case when acc_i.owner_software_id is not null then 'software' else 'model' end as owner_kind,
        coalesce(acc_i.owner_software_id, acc_i.owner_model_id) as owner_id, ${level('acc_i', 'item', viewer)} as own_ok
      from knowledge.knowledge_item acc_i where acc_i.workspace_id = ${ws} and ${where}
      union all
      select null::uuid, 'owner', 'model', acc_vm.id, true from acc_vm
      union all
      select null::uuid, 'owner', 'software', acc_vs.id, true from acc_vs
    ) acc_o
  ) acc_it where acc_it.row_kind = 'item' and acc_it.own_ok and acc_it.owner_ok`;
}

/** The viewer's visibility of the owner of a draft or a new item: a model id, or a SW id. */
export function visibleOwnerSql(viewer: Viewer, owner: { modelId: SQL | null; softwareId: SQL | null }): SQL {
  if (owner.softwareId) return visibleSoftwareSql(viewer, owner.softwareId);
  if (owner.modelId) return visibleModelSql(viewer, owner.modelId);
  return sql`false`;
}

async function judge(tx: Tx, expression: SQL): Promise<boolean> {
  const [row] = await tx.select({ ok: sql<boolean>`${expression}` }).from(sql`(select 1) as acc_one`);
  return row?.ok === true;
}

export const canSeeModel = (tx: Tx, viewer: Viewer, modelId: string): Promise<boolean> => judge(tx, visibleModelSql(viewer, uuidParam(modelId)));
export const canSeeSoftware = (tx: Tx, viewer: Viewer, softwareId: string): Promise<boolean> => judge(tx, visibleSoftwareSql(viewer, uuidParam(softwareId)));
export const canSeeItem = (tx: Tx, viewer: Viewer, itemId: string): Promise<boolean> => judge(tx, visibleItemSql(viewer, uuidParam(itemId)));

/** Stabilizes the owner chain against mode changes, deny additions and allow revocations until commit. */
export async function lockOwnerAccess(tx: Tx, viewer: Viewer, owner: { ownerModelId: string | null; ownerSoftwareId: string | null }): Promise<boolean> {
  if (owner.ownerSoftwareId) {
    if (!(await canSeeSoftware(tx, viewer, owner.ownerSoftwareId))) return false;
    const [software] = await tx.select({ modelId: softwareVersions.modelId }).from(softwareVersions).where(and(eq(softwareVersions.workspaceId, viewer.workspaceId), eq(softwareVersions.id, owner.ownerSoftwareId)));
    if (!software) return false;
    await tx.select({ id: equipmentModels.id }).from(equipmentModels).where(and(eq(equipmentModels.workspaceId, viewer.workspaceId), eq(equipmentModels.id, software.modelId))).for('share');
    await tx.select({ id: softwareVersions.id }).from(softwareVersions).where(and(eq(softwareVersions.workspaceId, viewer.workspaceId), eq(softwareVersions.id, owner.ownerSoftwareId))).for('share');
    return canSeeSoftware(tx, viewer, owner.ownerSoftwareId);
  }
  if (!owner.ownerModelId || !(await canSeeModel(tx, viewer, owner.ownerModelId))) return false;
  await tx.select({ id: equipmentModels.id }).from(equipmentModels).where(and(eq(equipmentModels.workspaceId, viewer.workspaceId), eq(equipmentModels.id, owner.ownerModelId))).for('share');
  return canSeeModel(tx, viewer, owner.ownerModelId);
}
