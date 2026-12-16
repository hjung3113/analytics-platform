// Read side of the log knowledge catalog: `knowledge.*` tables only, every statement scoped to the
// session's workspace. Paging is `{ rows, total }`; every sort ends in `id` so a page never repeats
// or skips a row between requests.

import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { type SQL, and, asc, desc, eq, exists, ilike, inArray, like, not, notInArray, or, sql } from 'drizzle-orm';

import {
  equipmentModels,
  knowledgeItems,
  modelProcesses,
  processCategories,
  softwareVersions,
  vendors,
} from '../../../db/schema/knowledge.js';
import type { DrizzleTx, Tx } from '../../../db/tx.js';
import type { FilterCondition, FilterConditions } from '../../../lib/list-params/catalog-filters.js';
import type { ListQuery, Page, PageSort } from '../../../lib/list-params/types.js';
import { toCodeKey } from '../domain/code-key.js';
import { type Viewer, ref, visibleItemSql, visibleModelSql, visibleSoftwareSql } from './access-visibility.js';
import type { CatalogKind } from './catalog-write.js';

export type { ListQuery, Page, PageSort };

/** Check the submitted targets in one snapshot, without taking catalog write locks. */
export async function allCatalogTargetsVisible(tx: Tx, viewer: Viewer, kind: CatalogKind, ids: readonly string[]): Promise<boolean> {
  const unique = [...new Set(ids.map(id => id.toLowerCase()))];
  if (unique.length === 0) return true;
  const table = { model: equipmentModels, software: softwareVersions, vendor: vendors, process: processCategories }[kind];
  const visible = kind === 'model' ? visibleModelSql(viewer, ref(table.id))
    : kind === 'software' ? visibleSoftwareSql(viewer, ref(table.id)) : undefined;
  const rows = await tx.select({ id: table.id }).from(table)
    .where(and(eq(table.workspaceId, viewer.workspaceId), inArray(table.id, unique), visible));
  return rows.length === unique.length;
}

interface Stamps {
  id: string;
  code: string;
  name: string;
  active: boolean;
  version: string;
  createdAt: string;
  updatedAt: string;
}
export interface VendorRow extends Stamps {
  modelCount: number;
}
export interface ProcessRow extends Stamps {
  modelCount: number;
}
export interface ModelRow extends Stamps {
  vendorId: string;
  vendorName: string;
  processes: { id: string; name: string }[];
  softwareCount: number;
  /** Label of the newest active software version (highest created_at, then id); null when none. */
  latestSoftwareLabel: string | null;
  /** Only on the explore-models read: published items owned directly by the model (ADR-0109). */
  modelItemCount?: number;
}
export interface SoftwareRow extends Stamps {
  modelId: string;
  versionLabel: string;
  /** Position in the model's release order (1 = first); not unique, a later action may swap two. */
  releaseOrder: number;
}

export const VENDOR_SORT_IDS = ['code', 'name', 'active', 'modelCount', 'createdAt', 'updatedAt'] as const;
export const PROCESS_SORT_IDS = VENDOR_SORT_IDS;
export const MODEL_SORT_IDS = ['code', 'name', 'vendorName', 'active', 'softwareCount', 'createdAt', 'updatedAt'] as const;
export const SOFTWARE_SORT_IDS = ['versionLabel', 'name', 'releaseOrder', 'active', 'createdAt', 'updatedAt'] as const;

/** LIKE metacharacters in user text are literals. */
export const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (c) => `\\${c}`);

const iso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();

export function textFilter(
  codeKeyColumn: AnyPgColumn,
  nameColumn: AnyPgColumn,
  q: string | null,
): SQL | undefined {
  if (q === null) return undefined;
  const key = toCodeKey(q);
  if (key === '' && q.trim() === '') return undefined;
  return or(
    like(codeKeyColumn, `${escapeLike(key)}%`),
    ilike(nameColumn, `%${escapeLike(q.trim())}%`),
  );
}

/** `in` / `notIn` over a not-null column of values. */
function columnFilter(column: AnyPgColumn, condition: FilterCondition | undefined, as: (v: string) => unknown = (v) => v): SQL | undefined {
  if (!condition) return undefined;
  const values = condition.values.map(as);
  return condition.op === 'notIn' ? notInArray(column, values) : inArray(column, values);
}

const activeFilter = (column: AnyPgColumn, conditions: FilterConditions): SQL | undefined =>
  columnFilter(column, conditions.active, (v) => v === 'true');

const order = (expr: SQL | AnyPgColumn, descending: boolean): SQL =>
  descending ? desc(expr) : asc(expr);

export async function listVendors(tx: Tx, q: ListQuery, viewer: Viewer): Promise<Page<VendorRow>> {
  const where = and(
    eq(vendors.workspaceId, q.workspaceId),
    activeFilter(vendors.active, q.conditions),
    columnFilter(vendors.id, q.conditions.id),
    textFilter(vendors.codeKey, vendors.name, q.q),
  );
  // Outer columns are written qualified: a single-table select renders `${vendors.id}` unqualified, which
  // would bind to the subquery's own table.
  const modelCount = sql<number>`(select count(*)::int from ${equipmentModels} m where m.workspace_id = "knowledge"."vendor"."workspace_id" and m.vendor_id = "knowledge"."vendor"."id" and m.active and ${visibleModelSql(viewer, sql`m.id`)})`;
  const sortable: Record<string, SQL | AnyPgColumn> = {
    code: vendors.codeKey,
    name: vendors.name,
    active: vendors.active,
    modelCount,
    createdAt: vendors.createdAt,
    updatedAt: vendors.updatedAt,
  };
  const orderBy = [
    ...q.sorting.map((s) => order(sortable[s.id] as SQL | AnyPgColumn, s.desc)),
    asc(vendors.id),
  ];
  const rows = await tx
    .select({ row: vendors, modelCount })
    .from(vendors)
    .where(where)
    .orderBy(...orderBy)
    .limit(q.pageSize)
    .offset(q.page * q.pageSize);
  const [totalRow] = await tx.select({ n: sql<number>`count(*)::int` }).from(vendors).where(where);
  return {
    total: totalRow?.n ?? 0,
    rows: rows.map(({ row, modelCount: count }) => ({ ...stamps(row), modelCount: count })),
  };
}

export async function listProcesses(tx: Tx, q: ListQuery, viewer: Viewer): Promise<Page<ProcessRow>> {
  const t = processCategories;
  const where = and(
    eq(t.workspaceId, q.workspaceId),
    activeFilter(t.active, q.conditions),
    columnFilter(t.id, q.conditions.id),
    textFilter(t.codeKey, t.name, q.q),
  );
  const modelCount = sql<number>`(select count(*)::int from ${modelProcesses} mp join ${equipmentModels} m on m.workspace_id = mp.workspace_id and m.id = mp.model_id where mp.workspace_id = "knowledge"."process_category"."workspace_id" and mp.process_id = "knowledge"."process_category"."id" and m.active and ${visibleModelSql(viewer, sql`m.id`)})`;
  const sortable: Record<string, SQL | AnyPgColumn> = {
    code: t.codeKey,
    name: t.name,
    active: t.active,
    modelCount,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
  const rows = await tx
    .select({ row: t, modelCount })
    .from(t)
    .where(where)
    .orderBy(...q.sorting.map((s) => order(sortable[s.id] as SQL | AnyPgColumn, s.desc)), asc(t.id))
    .limit(q.pageSize)
    .offset(q.page * q.pageSize);
  const [totalRow] = await tx.select({ n: sql<number>`count(*)::int` }).from(t).where(where);
  return {
    total: totalRow?.n ?? 0,
    rows: rows.map(({ row, modelCount: count }) => ({ ...stamps(row), modelCount: count })),
  };
}


/**
 * The `processes` condition of the models read (an array cell: the model's mapped processes). EXISTS / NOT EXISTS,
 * never a join: a model in two processes still appears once.
 */
function processFilter(
  tx: Tx,
  condition: FilterCondition | undefined,
  workspaceId: AnyPgColumn,
  modelId: AnyPgColumn,
): SQL | undefined {
  if (!condition) return undefined;
  const mapped = (processIds?: readonly string[]) =>
    exists(
      tx
        .select({ one: sql`1` })
        .from(modelProcesses)
        .where(
          and(
            eq(modelProcesses.workspaceId, workspaceId),
            eq(modelProcesses.modelId, modelId),
            processIds ? inArray(modelProcesses.processId, [...processIds]) : undefined,
          ),
        ),
    );
  switch (condition.op) {
    case 'in':
      return mapped(condition.values);
    case 'notIn':
      return and(mapped(), not(mapped(condition.values)));
    case 'isEmpty':
      return not(mapped());
    case 'isNotEmpty':
      return mapped();
  }
}

export function listModels(tx: DrizzleTx, q: ListQuery, viewer: Viewer): Promise<Page<ModelRow>> {
  return listModelPage(tx, q, viewer, false, () => ({}));
}

export function listExploreModels(tx: DrizzleTx, q: ListQuery, viewer: Viewer) {
  return listModelPage(tx, q, viewer, true, (modelItemCount) => ({ modelItemCount }));
}

async function listModelPage<CountFields extends object>(
  tx: DrizzleTx,
  q: ListQuery,
  viewer: Viewer,
  withItemCount: boolean,
  countFields: (modelItemCount: number) => CountFields,
) {
  const t = equipmentModels;
  const where = and(
    eq(t.workspaceId, q.workspaceId),
    visibleModelSql(viewer, ref(t.id)),
    activeFilter(t.active, q.conditions),
    columnFilter(t.id, q.conditions.id),
    textFilter(t.codeKey, t.name, q.q),
    columnFilter(t.vendorId, q.conditions.vendorId),
    processFilter(tx, q.conditions.processes, t.workspaceId, t.id),
  );
  const softwareCount = sql<number>`(select count(*)::int from ${softwareVersions} s where s.workspace_id = ${t.workspaceId} and s.model_id = ${t.id} and s.active and ${visibleSoftwareSql(viewer, sql`s.id`)})`;
  const latestSoftwareLabel = sql<string | null>`(select s.version_label from ${softwareVersions} s where s.workspace_id = ${t.workspaceId} and s.model_id = ${t.id} and s.active and ${visibleSoftwareSql(viewer, sql`s.id`)} order by s.created_at desc, s.id desc limit 1)`;
  const modelItemCount = sql<number>`(select count(*)::int from ${knowledgeItems} ki where ki.workspace_id = ${t.workspaceId} and ki.owner_model_id = ${t.id} and ki.publication_state = 'published' and ${visibleItemSql(viewer, sql`ki.id`)})`;
  const sortable: Record<string, SQL | AnyPgColumn> = {
    code: t.codeKey,
    name: t.name,
    vendorName: vendors.name,
    active: t.active,
    softwareCount,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
  const rows = await tx
    .select({ row: t, vendorName: vendors.name, softwareCount, latestSoftwareLabel, modelItemCount: withItemCount ? modelItemCount : sql<number>`0` })
    .from(t)
    .innerJoin(vendors, and(eq(vendors.workspaceId, t.workspaceId), eq(vendors.id, t.vendorId)))
    .where(where)
    .orderBy(...q.sorting.map((s) => order(sortable[s.id] as SQL | AnyPgColumn, s.desc)), asc(t.id))
    .limit(q.pageSize)
    .offset(q.page * q.pageSize);
  const [totalRow] = await tx.select({ n: sql<number>`count(*)::int` }).from(t).where(where);
  const ids = rows.map((r) => r.row.id);
  const mapped =
    ids.length === 0
      ? []
      : await tx
          .select({
            modelId: modelProcesses.modelId,
            id: processCategories.id,
            name: processCategories.name,
          })
          .from(modelProcesses)
          .innerJoin(
            processCategories,
            and(
              eq(processCategories.workspaceId, modelProcesses.workspaceId),
              eq(processCategories.id, modelProcesses.processId),
            ),
          )
          .where(and(eq(modelProcesses.workspaceId, q.workspaceId), inArray(modelProcesses.modelId, ids)))
          .orderBy(asc(processCategories.name), asc(processCategories.id));
  return {
    total: totalRow?.n ?? 0,
    rows: rows.map(({ row, vendorName, softwareCount: count, latestSoftwareLabel: latest, modelItemCount: items }) => ({
      ...stamps(row),
      vendorId: row.vendorId,
      vendorName,
      processes: mapped.filter((m) => m.modelId === row.id).map(({ id, name }) => ({ id, name })),
      softwareCount: count,
      latestSoftwareLabel: latest,
      ...countFields(items),
    })),
  };
}

export async function listSoftwareVersions(tx: DrizzleTx, q: ListQuery, viewer: Viewer): Promise<Page<SoftwareRow>> {
  const t = softwareVersions;
  const where = and(
    eq(t.workspaceId, q.workspaceId),
    visibleSoftwareSql(viewer, ref(t.id)),
    activeFilter(t.active, q.conditions),
    columnFilter(t.id, q.conditions.id),
    textFilter(t.versionKey, t.name, q.q),
    columnFilter(t.modelId, q.conditions.modelId),
  );
  const sortable: Record<string, SQL | AnyPgColumn> = {
    versionLabel: t.versionKey,
    name: t.name,
    releaseOrder: t.releaseOrder,
    active: t.active,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
  const rows = await tx
    .select()
    .from(t)
    .where(where)
    .orderBy(...q.sorting.map((s) => order(sortable[s.id] as SQL | AnyPgColumn, s.desc)), asc(t.id))
    .limit(q.pageSize)
    .offset(q.page * q.pageSize);
  const [totalRow] = await tx.select({ n: sql<number>`count(*)::int` }).from(t).where(where);
  return {
    total: totalRow?.n ?? 0,
    rows: rows.map((row) => ({
      id: row.id,
      code: row.versionLabel,
      versionLabel: row.versionLabel,
      name: row.name,
      active: row.active,
      version: String(row.rowVersion),
      modelId: row.modelId,
      releaseOrder: row.releaseOrder,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    })),
  };
}

function stamps(row: {
  id: string;
  code: string;
  name: string;
  active: boolean;
  rowVersion: number;
  createdAt: Date;
  updatedAt: Date;
}): Stamps {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    active: row.active,
    version: String(row.rowVersion),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}
