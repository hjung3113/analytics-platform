// apps/platform-api/src/modules/voc/repo.ts
// Slim repo layer for the VOC module. Owns reads/writes on voc.vocs only —
// other voc.* tables stay behind their own repos. Mirrors the AA module
// shape so callers can be reviewed against the same template.

import type { VocScreenContext } from '@ap/feature-shared';
import type { VocSeverity, VocSourceContext, VocTriageState } from '@ap/feature-shared/enums';
import { type SQL, and, count, eq, sql } from 'drizzle-orm';

import {
  vocInternalComments,
  vocPublicUpdates,
  vocReporterReplies,
  vocs,
} from '../../db/schema/voc.js';
import type { Tx } from '../../db/tx.js';
import type { ReporterFacingStatus } from './transitions.js';

// ── selectVocForUpdate ─────────────────────────────────────────────────────
// Acquires a FOR UPDATE row lock on voc.vocs for the PATCH triage flow.
// Returns null when no matching row exists (caller throws not_found).
// Same SELECT … FOR UPDATE shape; those two lock helpers live in their owning modules.

export interface LockedVoc {
  id: string;
  workspaceId: string;
  primaryManagedSystemId: string;
  analyticsAreaId: string | null;
  reporterId: string;
  displayId: string;
  title: string;
  descriptionRichContent: unknown;
  severity: VocSeverity | null;
  reporterFacingStatus: ReporterFacingStatus;
  triageState: VocTriageState;
  triageStateReviewPostponedAt: Date | null;
  ownerUserId: string | null;
  ownerTeamId: string | null;
  sourceContext: VocSourceContext;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function selectVocForUpdate(
  tx: Tx,
  workspaceId: string,
  vocId: string,
): Promise<LockedVoc | null> {
  const rows = await tx.execute<{
    id: string;
    workspace_id: string;
    primary_managed_system_id: string;
    analytics_area_id: string | null;
    reporter_id: string;
    display_id: string;
    title: string;
    description_rich_content: unknown;
    severity: VocSeverity | null;
    reporter_facing_status: ReporterFacingStatus;
    triage_state: VocTriageState;
    triage_state_review_postponed_at: Date | string | null;
    owner_user_id: string | null;
    owner_team_id: string | null;
    source_context: VocSourceContext;
    archived_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(sql`
    select
      id, workspace_id, primary_managed_system_id, analytics_area_id, reporter_id,
      display_id, title, description_rich_content, severity, reporter_facing_status,
      triage_state, triage_state_review_postponed_at,
      owner_user_id, owner_team_id, source_context,
      archived_at, created_at, updated_at
    from ${vocs}
    where id = ${vocId}
      and workspace_id = ${workspaceId}
    for update
  `);
  const row = rows.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    primaryManagedSystemId: row.primary_managed_system_id,
    analyticsAreaId: row.analytics_area_id,
    reporterId: row.reporter_id,
    displayId: row.display_id,
    title: row.title,
    descriptionRichContent: row.description_rich_content,
    severity: row.severity,
    reporterFacingStatus: row.reporter_facing_status,
    triageState: row.triage_state,
    triageStateReviewPostponedAt: toDateOrNull(row.triage_state_review_postponed_at),
    ownerUserId: row.owner_user_id,
    ownerTeamId: row.owner_team_id,
    sourceContext: row.source_context,
    archivedAt: toDateOrNull(row.archived_at),
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

// node-pg returns timestamptz as a Date by default, but drizzle `tx.execute`
// raw rows may surface ISO strings depending on type-parser registration.
// Normalise to Date so callers can call `.toISOString()` without guarding.
function toDate(v: Date | string): Date {
  return v instanceof Date ? v : new Date(v);
}
function toDateOrNull(v: Date | string | null): Date | null {
  if (v === null) return null;
  return v instanceof Date ? v : new Date(v);
}

export interface InsertVocInput {
  ownerUserId?: string | null;
  ownerTeamId?: string | null;
  workspaceId: string;
  primaryManagedSystemId: string;
  analyticsAreaId: string | null;
  reporterId: string;
  title: string;
  descriptionRichContent: unknown;
  sourceContext: VocSourceContext;
  traceId?: string | null;
  screenContext?: VocScreenContext | null;
}

/** Set-based insert for the throwaway preview scale seed. */
export async function insertVocScaleFixture(tx: Tx, insertBody: SQL): Promise<void> {
  await tx.execute(sql`insert into voc.vocs ${insertBody}`);
}

// ── insertPublicUpdate ─────────────────────────────────────────────────────
// Appends one row to voc.voc_public_updates. DB CHECK (C1 migration 0012)
// enforces the skip-invariants so callers do not need to duplicate them.

export async function insertPublicUpdate(
  tx: Tx,
  args: {
    vocId: string;
    actorId: string;
    body: unknown | null;
    statusBefore: ReporterFacingStatus;
    statusAfter: ReporterFacingStatus;
    skip: boolean;
    skipReason: string | null;
  },
): Promise<{ id: string; created_at: Date }> {
  const rows = await tx
    .insert(vocPublicUpdates)
    .values({
      vocId: args.vocId,
      actorId: args.actorId,
      bodyRichContent: args.body as object | null,
      reporterFacingStatusBefore: args.statusBefore,
      reporterFacingStatusAfter: args.statusAfter,
      skipPublicUpdate: args.skip,
      skipReason: args.skipReason,
    })
    .returning({ id: vocPublicUpdates.id, createdAt: vocPublicUpdates.createdAt });
  const row = rows[0];
  if (!row) throw new Error('insertPublicUpdate returned no row');
  return { id: row.id, created_at: row.createdAt };
}

export async function countPublicUpdatesForVoc(tx: Tx, vocId: string): Promise<number> {
  const rows = await tx
    .select({ value: count() })
    .from(vocPublicUpdates)
    .where(and(eq(vocPublicUpdates.vocId, vocId), eq(vocPublicUpdates.skipPublicUpdate, false)));
  return rows[0]?.value ?? 0;
}

// ── insertReporterReply ────────────────────────────────────────────────────
// Appends one row to voc.voc_reporter_replies. The DB BEFORE INSERT trigger
// `enforce_reporter_reply_actor` (migration 0010) is defense-in-depth; the
// service layer must already have verified actor === reporter.

export async function insertReporterReply(
  tx: Tx,
  args: {
    vocId: string;
    actorId: string;
    body: unknown;
  },
): Promise<{ id: string; created_at: Date }> {
  const rows = await tx
    .insert(vocReporterReplies)
    .values({
      vocId: args.vocId,
      actorId: args.actorId,
      bodyRichContent: args.body as object,
    })
    .returning({ id: vocReporterReplies.id, createdAt: vocReporterReplies.createdAt });
  const row = rows[0];
  if (!row) throw new Error('insertReporterReply returned no row');
  return { id: row.id, created_at: row.createdAt };
}

// ── insertInternalComment ──────────────────────────────────────────────────
// Appends one row to voc.voc_internal_comments.

export async function insertInternalComment(
  tx: Tx,
  args: {
    vocId: string;
    actorId: string;
    body: unknown;
  },
): Promise<{ id: string; created_at: Date }> {
  const rows = await tx
    .insert(vocInternalComments)
    .values({
      vocId: args.vocId,
      actorId: args.actorId,
      bodyRichContent: args.body as object,
    })
    .returning({ id: vocInternalComments.id, createdAt: vocInternalComments.createdAt });
  const row = rows[0];
  if (!row) throw new Error('insertInternalComment returned no row');
  return { id: row.id, created_at: row.createdAt };
}

export type VocTriagePatch = {
  severity?: VocSeverity | null;
  ownerUserId?: string | null;
  ownerTeamId?: string | null;
  analyticsAreaId?: string | null;
  triageState?: VocTriageState;
  triageStateReviewPostponedAt?: ReturnType<typeof sql> | null;
};

export async function updateVocTriage(
  tx: Tx,
  workspaceId: string,
  vocId: string,
  patch: VocTriagePatch,
) {
  const updatedRows = await tx
    .update(vocs)
    .set({ ...patch, updatedAt: sql`NOW()` })
    .where(and(eq(vocs.id, vocId), eq(vocs.workspaceId, workspaceId)))
    .returning();
  return updatedRows[0];
}

// ── updateVocReporterStatus ────────────────────────────────────────────────
// Bumps reporter_facing_status and updated_at on voc.vocs.
// Caller must have already locked the row via selectVocForUpdate within the
// same transaction. workspace_id filter is defense-in-depth (cycle-2 B2 fix —
// guards against future regressions where a caller skips the pre-validation).

export async function updateVocReporterStatus(
  tx: Tx,
  args: {
    workspaceId: string;
    vocId: string;
    nextStatus: ReporterFacingStatus;
  },
): Promise<void> {
  await tx.execute(sql`
    UPDATE ${vocs}
    SET reporter_facing_status = ${args.nextStatus satisfies ReporterFacingStatus},
        updated_at = now()
    WHERE id = ${args.vocId}
      AND workspace_id = ${args.workspaceId}
  `);
}

// ── updateVocDescriptionFields ─────────────────────────────────────────────
// Applies a non-empty set of description field changes to a voc row within
// the calling transaction. Caller MUST NOT invoke this if all 3 fields are
// absent (defensive throw enforces the invariant).
// workspace_id filter is defense-in-depth (cycle-2 B2 — guards cross-ws).

export interface UpdateVocDescriptionFieldsInput {
  tx: Tx;
  vocId: string;
  workspaceId: string;
  title: string | undefined;
  descriptionRichContent: unknown;
}

export async function updateVocDescriptionFields(
  input: UpdateVocDescriptionFieldsInput,
): Promise<LockedVoc> {
  const { tx, vocId, workspaceId, title, descriptionRichContent } = input;

  if (title === undefined && descriptionRichContent === undefined) {
    throw new Error(
      'updateVocDescriptionFields: called with empty diff — caller must not invoke on no-op',
    );
  }

  // Build SET clause for non-undefined fields only.
  const setClauses: ReturnType<typeof sql>[] = [sql`updated_at = now()`];
  if (title !== undefined) {
    setClauses.push(sql`title = ${title}`);
  }
  if (descriptionRichContent !== undefined) {
    setClauses.push(sql`description_rich_content = ${descriptionRichContent as object}::jsonb`);
  }

  // Combine SET clauses
  const setClause = sql.join(setClauses, sql`, `);

  const rows = await tx.execute<{
    id: string;
    workspace_id: string;
    primary_managed_system_id: string;
    analytics_area_id: string | null;
    reporter_id: string;
    display_id: string;
    title: string;
    description_rich_content: unknown;
    severity: VocSeverity | null;
    reporter_facing_status: ReporterFacingStatus;
    triage_state: VocTriageState;
    triage_state_review_postponed_at: Date | string | null;
    owner_user_id: string | null;
    owner_team_id: string | null;
    source_context: VocSourceContext;
    archived_at: Date | string | null;
    created_at: Date | string;
    updated_at: Date | string;
  }>(sql`
    UPDATE ${vocs}
    SET ${setClause}
    WHERE id = ${vocId}
      AND workspace_id = ${workspaceId}
    RETURNING
      id, workspace_id, primary_managed_system_id, analytics_area_id, reporter_id,
      display_id, title, description_rich_content, severity, reporter_facing_status,
      triage_state, triage_state_review_postponed_at,
      owner_user_id, owner_team_id, source_context,
      archived_at, created_at, updated_at
  `);

  const row = rows.rows[0];
  if (!row) {
    throw new Error('updateVocDescriptionFields: UPDATE returned no row');
  }

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    primaryManagedSystemId: row.primary_managed_system_id,
    analyticsAreaId: row.analytics_area_id,
    reporterId: row.reporter_id,
    displayId: row.display_id,
    title: row.title,
    descriptionRichContent: row.description_rich_content,
    severity: row.severity,
    reporterFacingStatus: row.reporter_facing_status,
    triageState: row.triage_state,
    triageStateReviewPostponedAt: toDateOrNull(row.triage_state_review_postponed_at),
    ownerUserId: row.owner_user_id,
    ownerTeamId: row.owner_team_id,
    sourceContext: row.source_context,
    archivedAt: toDateOrNull(row.archived_at),
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

export async function insertVoc(tx: Tx, input: InsertVocInput) {
  // next_voc_display_id is a SECURITY DEFINER function from migration 0010
  // (#12). It assigns the next VOC-#### slug for the workspace under an
  // advisory lock; we obtain it before the INSERT to keep the SQL surface
  // small (one round trip is fine in a transaction).
  const displayRows = await tx.execute<{ next_voc_display_id: string }>(sql`
    select voc.next_voc_display_id(${input.workspaceId}) as next_voc_display_id
  `);
  const displayId = displayRows.rows[0]?.next_voc_display_id;
  if (!displayId) {
    throw new Error('next_voc_display_id returned empty');
  }

  const inserted = await tx
    .insert(vocs)
    .values({
      workspaceId: input.workspaceId,
      displayId,
      primaryManagedSystemId: input.primaryManagedSystemId,
      analyticsAreaId: input.analyticsAreaId,
      reporterId: input.reporterId,
      title: input.title,
      descriptionRichContent: input.descriptionRichContent as object,
      sourceContext: input.sourceContext,
      traceId: input.traceId ?? null,
      screenContext: input.screenContext ?? null,
      ownerUserId: input.ownerUserId ?? null,
      ownerTeamId: input.ownerTeamId ?? null,
      // defaults handle: severity=null, reporterFacingStatus='received',
      // triageState='untriaged'; responsibility was resolved by the command
    })
    .returning();
  return inserted[0];
}

export async function selectVocScreenContext(
  tx: Tx,
  workspaceId: string,
  vocId: string,
): Promise<VocScreenContext | null> {
  const rows = await tx.execute<{ screen_context: VocScreenContext | null }>(sql`
    select screen_context
    from ${vocs}
    where id = ${vocId}
      and workspace_id = ${workspaceId}
    limit 1
  `);
  return rows.rows[0]?.screen_context ?? null;
}
