import type { DisplayCounterEntityType } from '@ap/feature-shared/enums';
import { sql } from 'drizzle-orm';

import type {
  EvidenceHighlightImportance,
  EvidenceHighlightSentiment,
  EvidenceHighlightSourceType,
  FindingCommentKind,
  FindingConfidence,
  FindingSeverity,
  FindingSourceType,
  FindingStatus,
} from '@ap/feature-shared';

import type { Db } from '../../db/client.js';
import { stateLiteral } from '../../db/schema/check-values.js';
import { sqlUuidArray } from '../../db/sql-arrays.js';
import type { Tx } from '../../db/tx.js';
import type { FindingReadRow, FindingReadRowSql } from './repo-read.js';
import { mapFindingRow } from './repo-read.js';

export interface InsertFindingInput {
  ownerActorId?: string | null;
  ownerTeamId?: string | null;
  workspaceId: string;
  primaryManagedSystemId: string;
  title: string;
  summary: string;
  sourceType: Extract<FindingSourceType, 'voc' | 'voc_cluster' | 'survey_response'>;
  sourceId: string | null;
  severity: FindingSeverity;
  confidence: FindingConfidence | null;
  analyticsAreaId: string | null;
  createdBy: string;
}

export async function insertFinding(tx: Tx, input: InsertFindingInput): Promise<FindingReadRow> {
  const displayRows = await tx.execute<{ v: string }>(sql`
    select core.next_display_id(${input.workspaceId}, ${stateLiteral<DisplayCounterEntityType>('finding')}) as v
  `);
  const displayId = displayRows.rows[0]?.v;
  if (!displayId) {
    throw new Error('next_display_id returned empty');
  }

  const result = await tx.execute<FindingReadRowSql>(sql`
    INSERT INTO finding.findings (
      workspace_id, display_id, primary_managed_system_id, title, summary, source_type,
      source_id, evidence_count, severity, confidence, status,
      analytics_area_id, created_by, owner_actor_id, owner_team_id
    )
    VALUES (
      ${input.workspaceId}, ${displayId}, ${input.primaryManagedSystemId}, ${input.title},
      ${input.summary}, ${input.sourceType}, ${input.sourceId}, 0, ${input.severity satisfies FindingSeverity},
      ${input.confidence}, ${stateLiteral<FindingStatus>('draft')}, ${input.analyticsAreaId}, ${input.createdBy}, ${input.ownerActorId ?? null}, ${input.ownerTeamId ?? null}
    )
    RETURNING
      id, workspace_id, display_id, primary_managed_system_id, title, summary, source_type,
      source_id, evidence_count, severity, confidence, status, analytics_area_id,
      owner_actor_id, owner_team_id, linked_task_id, linked_milestone_id, created_by, created_at, updated_at
  `);
  const row = result.rows[0];
  if (!row) throw new Error('insertFinding returned no row');
  return mapFindingRow(row);
}

export interface EvidenceHighlightRow {
  id: string;
  workspace_id: string;
  finding_id: string;
  primary_managed_system_id: string;
  source_type: EvidenceHighlightSourceType;
  source_id: string | null;
  approved_excerpt_id: string | null;
  quote_or_summary: string | null;
  analytics_area_id: string | null;
  sentiment: EvidenceHighlightSentiment | null;
  importance: EvidenceHighlightImportance | null;
  created_by: string;
  created_at: Date;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

export interface FindingCommentRow {
  id: string;
  finding_id: string;
  actor_id: string;
  kind: FindingCommentKind;
  from_status: FindingStatus | null;
  to_status: FindingStatus | null;
  body_rich_content: unknown;
  created_at: Date;
  // Postgres text-cast timestamp (microsecond precision) — JS Date only
  // keeps millisecond precision, which silently drops comments across a
  // cursor page boundary when two rows share the same millisecond.
  created_at_raw: string;
}

type FindingCommentRowSql = Record<string, unknown> &
  Pick<FindingCommentRow, 'kind' | 'from_status' | 'to_status'>;

function mapFindingCommentRow(row: FindingCommentRowSql): FindingCommentRow {
  return {
    id: row.id as string,
    finding_id: row.finding_id as string,
    actor_id: row.actor_id as string,
    kind: row.kind,
    from_status: row.from_status ?? null,
    to_status: row.to_status ?? null,
    body_rich_content: row.body_rich_content,
    created_at: toDate(row.created_at as Date | string),
    created_at_raw: String(row.created_at_raw ?? row.created_at),
  };
}

type EvidenceHighlightRowSql = Record<string, unknown> &
  Pick<EvidenceHighlightRow, 'source_type' | 'sentiment' | 'importance'>;

export function mapEvidenceHighlightRow(row: EvidenceHighlightRowSql): EvidenceHighlightRow {
  return {
    id: row.id as string,
    workspace_id: row.workspace_id as string,
    finding_id: row.finding_id as string,
    primary_managed_system_id: row.primary_managed_system_id as string,
    source_type: row.source_type,
    source_id: (row.source_id as string | null) ?? null,
    approved_excerpt_id: (row.approved_excerpt_id as string | null) ?? null,
    quote_or_summary: (row.quote_or_summary as string | null) ?? null,
    analytics_area_id: (row.analytics_area_id as string | null) ?? null,
    sentiment: row.sentiment ?? null,
    importance: row.importance ?? null,
    created_by: row.created_by as string,
    created_at: toDate(row.created_at as Date | string),
  };
}

export async function lockFindingById(
  tx: Tx,
  input: { workspaceId: string; findingId: string },
): Promise<FindingReadRow | null> {
  const result = await tx.execute<FindingReadRowSql>(sql`
    SELECT
      id, workspace_id, display_id, primary_managed_system_id, title, summary, source_type,
      source_id, evidence_count, severity, confidence, status, analytics_area_id,
      owner_actor_id, owner_team_id, linked_task_id, linked_milestone_id, created_by, created_at, updated_at
    FROM finding.findings
    WHERE id = ${input.findingId}
      AND workspace_id = ${input.workspaceId}
    FOR UPDATE
  `);
  const row = result.rows[0];
  return row ? mapFindingRow(row) : null;
}

export async function insertEvidenceHighlight(
  tx: Tx,
  input: {
    workspaceId: string;
    findingId: string;
    primaryManagedSystemId: string;
    sourceType: EvidenceHighlightSourceType;
    sourceId: string | null;
    approvedExcerptId: string | null;
    quoteOrSummary: string | null;
    analyticsAreaId: string | null;
    sentiment: EvidenceHighlightSentiment | null;
    importance: EvidenceHighlightImportance | null;
    createdBy: string;
  },
): Promise<EvidenceHighlightRow> {
  const result = await tx.execute<EvidenceHighlightRowSql>(sql`
    INSERT INTO finding.evidence_highlights (
      workspace_id, finding_id, primary_managed_system_id, source_type,
      source_id, approved_excerpt_id, quote_or_summary, analytics_area_id, sentiment, importance, created_by
    )
    VALUES (
      ${input.workspaceId}, ${input.findingId}, ${input.primaryManagedSystemId},
      ${input.sourceType}, ${input.sourceId}, ${input.approvedExcerptId}, ${input.quoteOrSummary}, ${input.analyticsAreaId},
      ${input.sentiment}, ${input.importance}, ${input.createdBy}
    )
    RETURNING
      id, workspace_id, finding_id, primary_managed_system_id, source_type,
      source_id, approved_excerpt_id, quote_or_summary, analytics_area_id, sentiment, importance,
      created_by, created_at
  `);
  const row = result.rows[0];
  if (!row) throw new Error('insertEvidenceHighlight returned no row');
  return mapEvidenceHighlightRow(row);
}

export async function incrementFindingEvidenceCount(
  tx: Tx,
  input: { workspaceId: string; findingId: string },
): Promise<number> {
  const result = await tx.execute<{ evidence_count: number }>(sql`
    UPDATE finding.findings
    SET evidence_count = evidence_count + 1,
        updated_at = now()
    WHERE id = ${input.findingId}
      AND workspace_id = ${input.workspaceId}
    RETURNING evidence_count
  `);
  const row = result.rows[0];
  if (!row) throw new Error('incrementFindingEvidenceCount returned no row');
  return Number(row.evidence_count);
}

export async function updateFindingStatus(
  tx: Tx,
  input: {
    workspaceId: string;
    findingId: string;
    status: FindingReadRow['status'];
  },
): Promise<FindingReadRow> {
  const result = await tx.execute<FindingReadRowSql>(sql`
    UPDATE finding.findings
    SET status = ${input.status satisfies FindingStatus},
        updated_at = now()
    WHERE id = ${input.findingId}
      AND workspace_id = ${input.workspaceId}
    RETURNING
      id, workspace_id, display_id, primary_managed_system_id, title, summary, source_type,
      source_id, evidence_count, severity, confidence, status, analytics_area_id,
      owner_actor_id, owner_team_id, linked_task_id, linked_milestone_id, created_by, created_at, updated_at
  `);
  const row = result.rows[0];
  if (!row) throw new Error('updateFindingStatus returned no row');
  return mapFindingRow(row);
}

export async function insertFindingComment(
  tx: Tx,
  input: {
    workspaceId: string;
    findingId: string;
    actorId: string;
    kind: FindingCommentKind;
    fromStatus: FindingStatus | null;
    toStatus: FindingStatus | null;
    bodyRichContent: unknown;
  },
): Promise<FindingCommentRow> {
  const result = await tx.execute<FindingCommentRowSql>(sql`
    INSERT INTO finding.finding_comments (
      workspace_id, finding_id, actor_id, kind, from_status, to_status, body_rich_content
    )
    VALUES (
      ${input.workspaceId}, ${input.findingId}, ${input.actorId}, ${input.kind},
      ${input.fromStatus satisfies FindingStatus | null}, ${input.toStatus satisfies FindingStatus | null},
      ${JSON.stringify(input.bodyRichContent)}::jsonb
    )
    RETURNING id, finding_id, actor_id, kind, from_status, to_status, body_rich_content,
      created_at, created_at::text AS created_at_raw
  `);
  const row = result.rows[0];
  if (!row) throw new Error('insertFindingComment returned no row');
  return mapFindingCommentRow(row);
}

export async function listFindingComments(
  db: Db | Tx,
  input: {
    workspaceId: string;
    findingId: string;
    cursor?: { createdAt: string; id: string };
    limit: number;
  },
): Promise<{ rows: FindingCommentRow[]; hasMore: boolean }> {
  const cursorPredicate = input.cursor
    ? sql`
        AND (
          created_at < ${input.cursor.createdAt}::timestamptz
          OR (created_at = ${input.cursor.createdAt}::timestamptz AND id < ${input.cursor.id}::uuid)
        )
      `
    : sql``;
  const result = await (db as Db).execute<FindingCommentRowSql>(sql`
    SELECT id, finding_id, actor_id, kind, from_status, to_status, body_rich_content,
      created_at, created_at::text AS created_at_raw
    FROM finding.finding_comments
    WHERE workspace_id = ${input.workspaceId}
      AND finding_id = ${input.findingId}
      ${cursorPredicate}
    ORDER BY created_at DESC, id DESC
    LIMIT ${input.limit + 1}
  `);
  const hasMore = result.rows.length > input.limit;
  return {
    rows: result.rows.slice(0, input.limit).map(mapFindingCommentRow),
    hasMore,
  };
}

export async function updateFindingLinkedTask(
  tx: Tx,
  input: { workspaceId: string; findingId: string; taskId: string | null },
): Promise<FindingReadRow> {
  const result = await tx.execute<FindingReadRowSql>(sql`
    UPDATE finding.findings
    SET linked_task_id = ${input.taskId},
        updated_at = now()
    WHERE id = ${input.findingId}
      AND workspace_id = ${input.workspaceId}
    RETURNING
      id, workspace_id, display_id, primary_managed_system_id, title, summary, source_type,
      source_id, evidence_count, severity, confidence, status, analytics_area_id,
      owner_actor_id, owner_team_id, linked_task_id, linked_milestone_id, created_by, created_at, updated_at
  `);
  const row = result.rows[0];
  if (!row) throw new Error('updateFindingLinkedTask returned no row');
  return mapFindingRow(row);
}

export async function listEvidenceHighlightsByFinding(
  db: Db | Tx,
  input: { workspaceId: string; findingId: string },
): Promise<EvidenceHighlightRow[]> {
  const result = await (db as Db).execute<EvidenceHighlightRowSql>(sql`
    SELECT
      id, workspace_id, finding_id, primary_managed_system_id, source_type,
      source_id, approved_excerpt_id, quote_or_summary, analytics_area_id, sentiment, importance,
      created_by, created_at
    FROM finding.evidence_highlights
    WHERE workspace_id = ${input.workspaceId}
      AND finding_id = ${input.findingId}
    ORDER BY created_at DESC, id DESC
  `);
  return result.rows.map(mapEvidenceHighlightRow);
}

export interface VocSourceMetaRow {
  id: string;
  title: string;
  display_id: string;
}

function mapVocSourceMetaRow(row: Record<string, unknown>): VocSourceMetaRow {
  return {
    id: row.id as string,
    title: row.title as string,
    display_id: row.display_id as string,
  };
}

export async function findVocSourceMeta(
  db: Db | Tx,
  input: { workspaceId: string; vocId: string },
): Promise<VocSourceMetaRow | null> {
  const result = await (db as Db).execute<Record<string, unknown>>(sql`
    SELECT id, title, display_id
    FROM voc.vocs
    WHERE workspace_id = ${input.workspaceId}
      AND id = ${input.vocId}
    LIMIT 1
  `);
  const row = result.rows[0];
  return row ? mapVocSourceMetaRow(row) : null;
}

export async function listVocSourceMeta(
  db: Db | Tx,
  input: { workspaceId: string; vocIds: string[] },
): Promise<VocSourceMetaRow[]> {
  if (input.vocIds.length === 0) return [];
  const result = await (db as Db).execute<Record<string, unknown>>(sql`
    SELECT id, title, display_id
    FROM voc.vocs
    WHERE workspace_id = ${input.workspaceId}
      AND id = ANY(${sqlUuidArray(input.vocIds)})
  `);
  return result.rows.map(mapVocSourceMetaRow);
}

export { findFindingById } from './repo-read.js';
export type { FindingReadRow } from './repo-read.js';

export async function updateFindingOwner(
  tx: Tx,
  input: {
    workspaceId: string;
    findingId: string;
    ownerActorId: string | null;
    ownerTeamId: string | null;
  },
): Promise<FindingReadRow> {
  const result = await tx.execute<FindingReadRowSql>(sql`
    UPDATE finding.findings SET owner_actor_id=${input.ownerActorId}, owner_team_id=${input.ownerTeamId}, updated_at=now()
    WHERE workspace_id=${input.workspaceId} AND id=${input.findingId}
    RETURNING *
  `);
  const row = result.rows[0];
  if (!row) throw new Error('updateFindingOwner returned no row');
  return mapFindingRow(row);
}
