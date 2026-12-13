import { stateLiteral } from '../../db/schema/check-values.js';
import { sql, type SQL } from 'drizzle-orm';

import type {
  EntityLinkEntityType,
  EntityLinkRelationType,
  EntityLinkStatus,
  EntityLinkStatusCounts,
  EntityLinkVisibility,
} from '@ap/feature-shared';

import type { Db } from '../../db/client.js';
import { vocs } from '../../db/schema/voc.js';
import { sqlTextArray, sqlUuidArray } from '../../db/sql-arrays.js';
import type { Tx } from '../../db/tx.js';
import { vocFollowUpRootsSql } from '../voc/read-projections.js';

export interface LinkEndpointRow {
  workspace_id: string;
  /** NULL only for an endpoint with no Managed System (ADR-0123: Round, 수동 검증 첨부); every other provider returns it. */
  managed_system_id: string | null;
  reporter_id: string | null;
  /** Owner-defined parent pointer for an endpoint whose read right is its parent's (the 수동 검증 첨부 provider: parent kind and id). */
  parent?: { kind: string; id: string } | undefined;
}

export interface EntityLinkRow {
  id: string;
  workspace_id: string;
  source_type: EntityLinkEntityType;
  source_id: string;
  target_type: EntityLinkEntityType;
  target_id: string;
  relation_type: EntityLinkRelationType;
  visibility: EntityLinkVisibility;
  status: EntityLinkStatus;
  /** NULL only for the registered no-Managed-System tuples (ADR-0123). */
  managed_system_id: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date | null;
  detached_by: string | null;
  detach_reason: string | null;
  detached_at: Date | null;
}

/** A release-time, canonical VOC -> Task link snapshot. */
export interface ReleasedTaskVocLink {
  voc_id: string;
  entity_link_id: string;
}

// This query deliberately lives with Entity Links: it defines a canonical
// relationship, while the Task service only snapshots its result.  The VOC
// join prevents a detached/archived/cross-workspace source from becoming a
// later public-update obligation.
export async function selectEligibleVocLinksForReleasedTask(
  db: Db | Tx,
  input: { workspaceId: string; taskId: string },
): Promise<ReleasedTaskVocLink[]> {
  const result = await (db as Db).execute<Record<string, unknown>>(sql`
    SELECT link.source_id AS voc_id, link.id AS entity_link_id
    FROM core.entity_links_app AS link
    JOIN voc.vocs AS voc
      ON voc.id = link.source_id
     AND voc.workspace_id = link.workspace_id
     AND voc.archived_at IS NULL
    WHERE link.workspace_id = ${input.workspaceId}
      AND link.source_type = 'voc'
      AND link.target_type = 'task'
      AND link.target_id = ${input.taskId}
      AND link.relation_type = 'evidence_of'
      AND link.status = ${stateLiteral<EntityLinkStatus>('active')}
    ORDER BY link.created_at ASC, link.id ASC
  `);
  return result.rows.map((row) => ({
    voc_id: row.voc_id as string,
    entity_link_id: row.entity_link_id as string,
  }));
}

type StoredEntityLinkStates = Pick<EntityLinkRow, 'status' | 'visibility'> & Record<string, unknown>;

function mapEntityLinkRow(row: StoredEntityLinkStates): EntityLinkRow {
  return {
    id: row.id as string,
    workspace_id: row.workspace_id as string,
    source_type: row.source_type as EntityLinkEntityType,
    source_id: row.source_id as string,
    target_type: row.target_type as EntityLinkEntityType,
    target_id: row.target_id as string,
    relation_type: row.relation_type as EntityLinkRelationType,
    visibility: row.visibility,
    status: row.status,
    managed_system_id: (row.managed_system_id as string | null) ?? null,
    created_by: row.created_by as string,
    created_at:
      row.created_at instanceof Date ? row.created_at : new Date(row.created_at as string),
    updated_at:
      row.updated_at === null || row.updated_at === undefined
        ? null
        : row.updated_at instanceof Date
          ? row.updated_at
          : new Date(row.updated_at as string),
    detached_by: (row.detached_by as string | null) ?? null,
    detach_reason: (row.detach_reason as string | null) ?? null,
    detached_at:
      row.detached_at === null || row.detached_at === undefined
        ? null
        : row.detached_at instanceof Date
          ? row.detached_at
          : new Date(row.detached_at as string),
  };
}

export async function resolveVocEndpoint(
  db: Db | Tx,
  workspaceId: string,
  vocId: string,
): Promise<(LinkEndpointRow & { managed_system_id: string }) | null> {
  const result = await (db as Db).execute<Record<string, unknown>>(sql`
    SELECT workspace_id, primary_managed_system_id AS managed_system_id, reporter_id
    FROM ${vocs}
    WHERE id = ${vocId}
      AND workspace_id = ${workspaceId}
      AND archived_at IS NULL
  `);
  const row = result.rows[0];
  if (!row) return null;
  return {
    workspace_id: row.workspace_id as string,
    managed_system_id: row.managed_system_id as string,
    reporter_id: row.reporter_id as string,
  };
}

export async function insertActiveEntityLink(
  tx: Tx,
  input: {
    workspaceId: string;
    sourceType: EntityLinkEntityType;
    sourceId: string;
    targetType: EntityLinkEntityType;
    targetId: string;
    relationType: EntityLinkRelationType;
    /** NULL only for the registered no-Managed-System tuples (ADR-0123); the DB check refuses any other mix. */
    managedSystemId: string | null;
    createdBy: string;
    visibility: Extract<EntityLinkVisibility, 'internal_only' | 'summary_visible'>;
    /**
     * Capability for the sole non-public creation path allowed to persist a
     * reporter summary token. This is intentionally not inferred from tuple
     * shape: direct POST /entity-links must remain internal_only.
     */
    internalWritePath?: 'task_request_conversion';
  },
): Promise<{ row: EntityLinkRow; inserted: boolean }> {
  const isConversionSummaryLink =
    input.visibility === 'summary_visible' &&
    input.internalWritePath === 'task_request_conversion' &&
    input.sourceType === 'voc' &&
    input.targetType === 'task' &&
    input.relationType === 'evidence_of';
  if (input.visibility !== 'internal_only' && !isConversionSummaryLink) {
    throw new Error('summary_visible requires the task-request conversion write path');
  }

  // Views have no unique indexes for ON CONFLICT inference. Serialize the
  // owning seam's tuple before lookup/INSERT; raw-table access stays revoked.
  await tx.execute(sql`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    ${JSON.stringify(
      [
        input.workspaceId,
        input.sourceType,
        input.sourceId,
        input.targetType,
        input.targetId,
        input.relationType,
      ].map((value) => value.toLowerCase()),
    )}::text, 740))`);
  const existing = await selectActiveEntityLink(tx, input);
  if (existing) return { row: existing, inserted: false };

  const inserted = await (tx as Db).execute<StoredEntityLinkStates>(sql`
    INSERT INTO core.entity_links_app (
      workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by
    )
    VALUES (
      ${input.workspaceId}, ${input.sourceType}, ${input.sourceId}, ${input.targetType}, ${input.targetId},
      ${input.relationType}, ${input.visibility satisfies EntityLinkVisibility}, ${stateLiteral<EntityLinkStatus>('active')}, ${input.managedSystemId}, ${input.createdBy}
    )
    RETURNING
      id, workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by,
      created_at, updated_at, detached_by, detach_reason, detached_at
  `);
  const insertedRow = inserted.rows[0];
  if (insertedRow) return { row: mapEntityLinkRow(insertedRow), inserted: true };

  throw new Error('entity link insert did not return a row');
}

export async function selectActiveEntityLink(
  db: Db | Tx,
  input: {
    workspaceId: string;
    sourceType: EntityLinkEntityType;
    sourceId: string;
    targetType: EntityLinkEntityType;
    targetId: string;
    relationType: EntityLinkRelationType;
  },
): Promise<EntityLinkRow | null> {
  const result = await (db as Db).execute<StoredEntityLinkStates>(sql`
    SELECT
      id, workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by,
      created_at, updated_at, detached_by, detach_reason, detached_at
    FROM core.entity_links_app
    WHERE workspace_id = ${input.workspaceId}
      AND source_type = ${input.sourceType}
      AND source_id = ${input.sourceId}
      AND target_type = ${input.targetType}
      AND target_id = ${input.targetId}
      AND relation_type = ${input.relationType}
      AND status = ${stateLiteral<EntityLinkStatus>('active')}
    LIMIT 1
  `);
  const row = result.rows[0];
  return row ? mapEntityLinkRow(row) : null;
}

function endpointSidePredicate(input: {
  endpointType: EntityLinkEntityType;
  endpointId: string;
  side?: 'source' | 'target';
}) {
  if (input.side === 'source')
    return sql`source_type = ${input.endpointType} AND source_id = ${input.endpointId}`;
  if (input.side === 'target')
    return sql`target_type = ${input.endpointType} AND target_id = ${input.endpointId}`;
  return sql`(
    (source_type = ${input.endpointType} AND source_id = ${input.endpointId})
    OR (target_type = ${input.endpointType} AND target_id = ${input.endpointId})
  )`;
}

/** Every active link of the endpoint (internal callers that need the complete set). */
export async function selectActiveLinksForEndpoint(
  db: Db | Tx,
  input: {
    workspaceId: string;
    endpointType: EntityLinkEntityType;
    endpointId: string;
    side?: 'source' | 'target';
  },
): Promise<EntityLinkRow[]> {
  const sidePredicate = endpointSidePredicate(input);
  const result = await (db as Db).execute<StoredEntityLinkStates>(sql`
    SELECT
      id, workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by,
      created_at, updated_at, detached_by, detach_reason, detached_at
    FROM core.entity_links_app
    WHERE workspace_id = ${input.workspaceId}
      AND status = ${stateLiteral<EntityLinkStatus>('active')}
      AND ${sidePredicate}
    ORDER BY created_at DESC, id DESC
  `);
  return result.rows.map(mapEntityLinkRow);
}

/** One keyset page (`created_at DESC, id DESC`) of the endpoint's active links. */
export async function selectActiveLinksForEndpointPage(
  db: Db | Tx,
  input: {
    workspaceId: string;
    endpointType: EntityLinkEntityType;
    endpointId: string;
    side?: 'source' | 'target';
    limit: number;
    cursor?: { createdAt: string; id: string };
  },
): Promise<{
  items: EntityLinkRow[];
  hasMore: boolean;
  nextCursor?: { createdAtRaw: string; id: string };
}> {
  const predicates = [
    sql`workspace_id = ${input.workspaceId}`,
    sql`status = ${stateLiteral<EntityLinkStatus>('active')}`,
    endpointSidePredicate(input),
  ];
  if (input.cursor !== undefined) {
    predicates.push(sql`(created_at, id) < (
      ${input.cursor.createdAt}::timestamptz, ${input.cursor.id}::uuid
    )`);
  }
  const result = await (db as Db).execute<StoredEntityLinkStates>(sql`
    SELECT
      id, workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by,
      created_at, created_at::text AS cursor_created_at,
      updated_at, detached_by, detach_reason, detached_at
    FROM core.entity_links_app
    WHERE ${sql.join(predicates, sql` AND `)}
    ORDER BY created_at DESC, id DESC
    LIMIT ${input.limit + 1}
  `);
  const hasMore = result.rows.length > input.limit;
  const pageRows = result.rows.slice(0, input.limit);
  const last = pageRows.at(-1);
  const nextCursor =
    hasMore && last
      ? { createdAtRaw: last.cursor_created_at as string, id: last.id as string }
      : undefined;
  return {
    items: pageRows.map(mapEntityLinkRow),
    hasMore,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

export async function selectActiveLinksForEndpoints(
  db: Db | Tx,
  input: {
    workspaceId: string;
    endpointType: EntityLinkEntityType;
    endpointIds: string[];
    side: 'target';
  },
): Promise<EntityLinkRow[]> {
  if (input.endpointIds.length === 0) return [];
  const result = await (db as Db).execute<StoredEntityLinkStates>(sql`
    SELECT
      id, workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by,
      created_at, updated_at, detached_by, detach_reason, detached_at
    FROM core.entity_links_app
    WHERE workspace_id = ${input.workspaceId}
      AND status = ${stateLiteral<EntityLinkStatus>('active')}
      AND target_type = ${input.endpointType}
      AND target_id = ANY(${sqlUuidArray(input.endpointIds)})
    ORDER BY created_at DESC, id DESC
  `);
  return result.rows.map(mapEntityLinkRow);
}

export async function selectLinksByWorkspace(
  db: Db | Tx,
  input: {
    workspaceId: string;
    limit: number;
    cursor?: { createdAt: string; id: string };
    statuses?: EntityLinkRow['status'][];
    relationType?: EntityLinkRow['relation_type'];
    managedSystemId?: string;
  },
): Promise<{
  items: EntityLinkRow[];
  hasMore: boolean;
  nextCursor?: { createdAtRaw: string; id: string };
  statusCounts?: EntityLinkStatusCounts;
}> {
  const { summary: statusCountPredicates, page: predicates } = inventoryPredicates(input);

  const pageQuery = (db as Db).execute<StoredEntityLinkStates>(sql`
    SELECT
      id, workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by,
      created_at, created_at::text AS cursor_created_at,
      updated_at, detached_by, detach_reason, detached_at
    FROM core.entity_links_app
    WHERE ${sql.join(predicates, sql` AND `)}
    ORDER BY created_at DESC, id DESC
    LIMIT ${input.limit + 1}
  `);
  const statusCountsQuery =
    input.cursor === undefined && input.statuses === undefined
      ? (db as Db).execute<Record<string, unknown>>(sql`
          SELECT
            COUNT(*) FILTER (WHERE status = ${stateLiteral<EntityLinkStatus>('active')}) AS active,
            COUNT(*) FILTER (WHERE status = ${stateLiteral<EntityLinkStatus>('stale')}) AS stale,
            COUNT(*) FILTER (WHERE status = ${stateLiteral<EntityLinkStatus>('detached')}) AS detached,
            COUNT(*) FILTER (WHERE status = ${stateLiteral<EntityLinkStatus>('revoked')}) AS revoked
          FROM core.entity_links_app
          WHERE ${sql.join(statusCountPredicates, sql` AND `)}
        `)
      : undefined;
  const [result, statusCountsResult] = await Promise.all([
    pageQuery,
    statusCountsQuery ?? Promise.resolve(undefined),
  ]);
  const hasMore = result.rows.length > input.limit;
  const pageRows = result.rows.slice(0, input.limit);
  const last = pageRows.at(-1);
  const nextCursor =
    hasMore && last
      ? { createdAtRaw: last.cursor_created_at as string, id: last.id as string }
      : undefined;
  const statusCountsRow = statusCountsResult?.rows[0];
  const statusCounts = statusCountsRow
    ? {
        active: Number(statusCountsRow.active),
        stale: Number(statusCountsRow.stale),
        detached: Number(statusCountsRow.detached),
        revoked: Number(statusCountsRow.revoked),
      }
    : undefined;
  return {
    items: pageRows.map(mapEntityLinkRow),
    hasMore,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
    ...(statusCounts !== undefined ? { statusCounts } : {}),
  };
}

type InventoryPredicateInput = {
  workspaceId: string;
  cursor?: { createdAt: string; id: string };
  statuses?: EntityLinkRow['status'][];
  relationType?: EntityLinkRow['relation_type'];
  managedSystemId?: string;
};

/**
 * The one definition of which links the inventory may show (FO ADR-0064 Survey read boundary: no Survey-response source in
 * any status; cluster evidence for a finding is hidden) and how the filters narrow them. The list page, its status
 * counts and the `q` scan batches all use it, so a change here moves them together. `summary` ignores status and cursor
 * (the counts), `page` adds both.
 */
function inventoryPredicates(input: InventoryPredicateInput): { summary: SQL[]; page: SQL[] } {
  const summary = [sql`workspace_id = ${input.workspaceId}`];
  if (input.relationType !== undefined) {
    summary.push(sql`relation_type = ${input.relationType}`);
  }
  if (input.managedSystemId !== undefined) {
    summary.push(sql`managed_system_id = ${input.managedSystemId}`);
  }
  summary.push(
    sql`source_type <> 'survey_response'`,
    // ADR-0123: no-Managed-System tuples are command-only; the workspace inventory never lists them.
    sql`source_type <> 'manual_validation_attachment'`,
    sql`NOT (
      source_type = 'voc_cluster'
      AND target_type = 'finding'
      AND relation_type = 'evidence_of'
    )`,
  );
  const page = [...summary];
  if (input.statuses !== undefined && input.statuses.length > 0) {
    page.push(sql`status::text = ANY(${sqlTextArray(input.statuses satisfies EntityLinkStatus[])})`);
  }
  if (input.cursor !== undefined) {
    page.push(sql`(created_at, id) < (
      ${input.cursor.createdAt}::timestamptz, ${input.cursor.id}::uuid
    )`);
  }
  return { summary, page };
}

/**
 * One keyset batch of the inventory scan behind the `q` search: the same filters and ordering as
 * `selectLinksByWorkspace`, starting after `cursor`, and each row keeps the raw timestamp text so a
 * page cursor built from it never loses sub-millisecond precision. No status counts.
 */
export async function selectLinkScanBatch(
  db: Db | Tx,
  input: {
    workspaceId: string;
    limit: number;
    cursor?: { createdAt: string; id: string };
    statuses?: EntityLinkRow['status'][];
    relationType?: EntityLinkRow['relation_type'];
    managedSystemId?: string;
  },
): Promise<{
  rows: { row: EntityLinkRow; createdAtRaw: string }[];
  exhausted: boolean;
}> {
  const { page: predicates } = inventoryPredicates(input);
  const result = await (db as Db).execute<StoredEntityLinkStates>(sql`
    SELECT
      id, workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by,
      created_at, created_at::text AS cursor_created_at,
      updated_at, detached_by, detach_reason, detached_at
    FROM core.entity_links_app
    WHERE ${sql.join(predicates, sql` AND `)}
    ORDER BY created_at DESC, id DESC
    LIMIT ${input.limit}
  `);
  return {
    rows: result.rows.map((row) => ({
      row: mapEntityLinkRow(row),
      createdAtRaw: row.cursor_created_at as string,
    })),
    exhausted: result.rows.length < input.limit,
  };
}

export async function selectEntityLinkById(
  db: Db | Tx,
  input: { workspaceId: string; linkId: string },
): Promise<EntityLinkRow | null> {
  const result = await (db as Db).execute<StoredEntityLinkStates>(sql`
    SELECT
      id, workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by,
      created_at, updated_at, detached_by, detach_reason, detached_at
    FROM core.entity_links_app
    WHERE workspace_id = ${input.workspaceId}
      AND id = ${input.linkId}
    LIMIT 1
  `);
  const row = result.rows[0];
  return row ? mapEntityLinkRow(row) : null;
}

export async function detachEntityLink(
  tx: Tx,
  input: {
    workspaceId: string;
    linkId: string;
    actorId: string;
    reason: string;
  },
): Promise<EntityLinkRow | null> {
  const updated = await (tx as Db).execute<StoredEntityLinkStates>(sql`
    UPDATE core.entity_links_app
    SET
      status = ${stateLiteral<EntityLinkStatus>('detached')},
      detached_by = ${input.actorId},
      detach_reason = ${input.reason},
      detached_at = now(),
      updated_at = now()
    WHERE workspace_id = ${input.workspaceId}
      AND id = ${input.linkId}
      AND status = ${stateLiteral<EntityLinkStatus>('active')}
    RETURNING
      id, workspace_id, source_type, source_id, target_type, target_id,
      relation_type, visibility, status, managed_system_id, created_by,
      created_at, updated_at, detached_by, detach_reason, detached_at
  `);
  const row = updated.rows[0];
  return row ? mapEntityLinkRow(row) : null;
}

/** Owner-backed roots for VOC detail; includes command-only Cluster evidence_of. */
export async function selectVocFollowUpRoots(
  db: Tx,
  workspaceId: string,
  vocId: string,
): Promise<EntityLinkRow[]> {
  const result = await db.execute<StoredEntityLinkStates>(sql`
    ${vocFollowUpRootsSql(workspaceId, vocId)} ORDER BY el.created_at, el.id
  `);
  return result.rows.map(mapEntityLinkRow);
}
