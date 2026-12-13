// Slice 3 #12 — deterministic VOC seed fixtures.
//
// 12 VOC rows spanning every reporter_facing_status, triage_state, severity,
// source_context, and owner combination. Three conversation rows per VOC
// (one public_update, one reporter_reply, one internal_comment). Two VOCs
// carry a linkedFinding permission decision in voc_permission_decisions_seed_fixture.
//
// Reconcile current fixtures by workspace and reserved display ID. Retain
// existing VOC scope, workflow and conversation, including retired fixtures
// that may be referenced by other records.
//
// Stable UUIDs for new rows are derived from the workspace UUID and fixture
// label using SHA-1 with the version and variant bits set per RFC 4122.

import { createHash } from 'node:crypto';

import type { ReporterFacingStatus } from '@ap/feature-shared/enums';
import pg from 'pg';
import { and, eq, sql } from 'drizzle-orm';

import type { DbHandle } from '../db/client.js';
import { vocPublicUpdates, vocReporterReplies, vocInternalComments, vocs } from '../db/schema/voc.js';
import { actors, analyticsAreas, managedSystems, teams } from '../db/schema/core.js';

// ── Seed team fixture helper ───────────────────────────────────────────────
/**
 * Ensures the '[seed] VOC owner team' fixture exists in the workspace.
 *
 * Uses the platform_migrate role (DATABASE_URL_MIGRATE) so platform_app never needs
 * INSERT on core.teams — FO ADR-0019 preserved. Idempotent via WHERE NOT EXISTS.
 *
 * Must be called BEFORE seedSlice3Vocs so the team row is present when the
 * VOC fixtures resolve it via SELECT.
 */
export async function ensureSeedTeam(workspaceId: string, migrateUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: migrateUrl });
  try {
    await pool.query(
      `INSERT INTO "core"."teams" ("workspace_id", "name")
       SELECT $1, '[seed] VOC owner team'
       WHERE NOT EXISTS (
         SELECT 1 FROM "core"."teams"
         WHERE workspace_id = $1 AND name = '[seed] VOC owner team' AND archived_at IS NULL
       )`,
      [workspaceId],
    );
  } finally {
    await pool.end();
  }
}

// ── Stable UUID helper ─────────────────────────────────────────────────────
const NAMESPACE = 'fops-slice3-voc';

/**
 * Returns a deterministic UUID v5-style value by SHA-1 hashing the given
 * label scoped to workspaceId. Version nibble (13th hex char) is forced to
 * '5'; variant nibble (17th hex char) is forced to '8' (variant 1,
 * RFC 4122 §4.1.1). Workspace scoping prevents cross-workspace primary-key
 * collisions when the same DB hosts multiple seeded workspaces (e.g. the
 * test-support second workspace).
 */
function stableUuid(workspaceId: string, label: string): string {
  const h = createHash('sha1').update(`${NAMESPACE}:${workspaceId}:${label}`).digest('hex');
  const chars = h.split('');
  // Set version = 5
  chars[12] = '5';
  // Set variant = 8..b (10xx → 8)
  chars[16] = '8';
  return [
    chars.slice(0, 8).join(''),
    chars.slice(8, 12).join(''),
    chars.slice(12, 16).join(''),
    chars.slice(16, 20).join(''),
    chars.slice(20, 32).join(''),
  ].join('-');
}

const SEED_EVALUATED_AT = '2026-05-17T10:00:00.000Z';
const RICH_EMPTY = { type: 'doc', content: [] } as const;

// Natural predecessor for each status, used to seed realistic transitions.
// 'received' maps to itself (no prior state). Sourced from
// docs/design/history/feedbackops-prototype/data.js · REPORTER_STATUS_TRANSITIONS.
const PRIOR_STATUS: Partial<Record<ReporterFacingStatus, ReporterFacingStatus>> = {
  received: 'received',
  reviewing: 'received',
  assigned: 'reviewing',
  progress: 'assigned',
  prep: 'progress',
  resolved: 'progress',
  reopened: 'resolved',
  closed: 'resolved',
};

interface VocSeedRow {
  label: string;
  displayNum: string; // zero-padded 2-digit number e.g. '01'
  status:
    | 'received'
    | 'reviewing'
    | 'assigned'
    | 'progress'
    | 'prep'
    | 'resolved'
    | 'reopened'
    | 'closed';
  triage: 'untriaged' | 'triaged' | 'needs_more_information' | 'dismissed_not_actionable';
  severity: 'low' | 'medium' | 'high' | 'critical' | null;
  source: 'direct_use' | 'proxy_report' | 'operational_discovery' | 'stakeholder_request';
  owner: 'user' | 'team' | 'none';
  decision?: {
    kind: 'linkedFinding';
    state: 'request_access' | 'summary_visible';
    category: string;
    reason: string;
    required_scope?: string[];
  };
}

const SEED_ROWS: VocSeedRow[] = [
  // 1. received / untriaged / null severity / direct_use / no owner
  { label: 'voc-01', displayNum: '01', status: 'received',  triage: 'untriaged',                severity: null,       source: 'direct_use',            owner: 'none' },
  // 2. reviewing / untriaged / null severity / proxy_report / user owner
  { label: 'voc-02', displayNum: '02', status: 'reviewing', triage: 'untriaged',                severity: null,       source: 'proxy_report',          owner: 'user' },
  // 3. assigned / triaged / low / stakeholder_request / team owner
  { label: 'voc-03', displayNum: '03', status: 'assigned',  triage: 'triaged',                  severity: 'low',      source: 'stakeholder_request',   owner: 'team' },
  // 4. progress / triaged / medium / operational_discovery / user owner
  { label: 'voc-04', displayNum: '04', status: 'progress',  triage: 'triaged',                  severity: 'medium',   source: 'operational_discovery', owner: 'user' },
  // 5. prep / triaged / high / direct_use / team owner
  { label: 'voc-05', displayNum: '05', status: 'prep',      triage: 'triaged',                  severity: 'high',     source: 'direct_use',            owner: 'team' },
  // 6. resolved / triaged / critical / direct_use / user owner
  { label: 'voc-06', displayNum: '06', status: 'resolved',  triage: 'triaged',                  severity: 'critical', source: 'direct_use',            owner: 'user' },
  // 7. reopened / triaged / medium / direct_use / user owner
  { label: 'voc-07', displayNum: '07', status: 'reopened',  triage: 'triaged',                  severity: 'medium',   source: 'direct_use',            owner: 'user' },
  // 8. closed / triaged / low / proxy_report / team owner
  { label: 'voc-08', displayNum: '08', status: 'closed',    triage: 'triaged',                  severity: 'low',      source: 'proxy_report',          owner: 'team' },
  // 9. received / needs_more_information / null severity / direct_use / no owner
  { label: 'voc-09', displayNum: '09', status: 'received',  triage: 'needs_more_information',   severity: null,       source: 'direct_use',            owner: 'none' },
  // 10. received / dismissed_not_actionable / null severity / direct_use / no owner
  { label: 'voc-10', displayNum: '10', status: 'received',  triage: 'dismissed_not_actionable', severity: null,       source: 'direct_use',            owner: 'none' },
  // 11. progress / triaged / high / direct_use / user + request_access linkedFinding
  {
    label: 'voc-11', displayNum: '11', status: 'progress',  triage: 'triaged',                  severity: 'high',     source: 'direct_use',            owner: 'user',
    decision: { kind: 'linkedFinding', state: 'request_access', category: 'Linked Finding · scope outside Managed System', reason: 'developer_outside_managed_system_scope', required_scope: ['tableau'] },
  },
  // 12. resolved / triaged / medium / direct_use / user + summary_visible linkedFinding
  {
    label: 'voc-12', displayNum: '12', status: 'resolved',  triage: 'triaged',                  severity: 'medium',   source: 'direct_use',            owner: 'user',
    decision: { kind: 'linkedFinding', state: 'summary_visible', category: 'Linked Finding · safe summary only', reason: 'restricted_finding_same_managed_system' },
  },
];

export interface VocSeedResult {
  vocsInserted: number;
  conversationRowsInserted: number;
  permissionFixturesInserted: number;
}

export async function seedSlice3Vocs(handle: DbHandle, workspaceId: string): Promise<VocSeedResult> {
  return handle.db.transaction(async (tx) => {
    // ── Resolve first managed system ──────────────────────────────────────
    const [ms] = await tx
      .select({ id: managedSystems.id })
      .from(managedSystems)
      .where(
        and(
          eq(managedSystems.workspaceId, workspaceId),
          sql`${managedSystems.archivedAt} IS NULL`,
        ),
      )
      .orderBy(managedSystems.createdAt, managedSystems.id)
      .limit(1);
    if (!ms) throw new Error('seedSlice3Vocs: no managed_systems row for workspace');

    // ── Resolve a matching analytics area (optional) ─────────────────────
    const [aa] = await tx
      .select({ id: analyticsAreas.id })
      .from(analyticsAreas)
      .where(
        and(
          eq(analyticsAreas.workspaceId, workspaceId),
          eq(analyticsAreas.managedSystemId, ms.id),
          sql`${analyticsAreas.archivedAt} IS NULL`,
        ),
      )
      .limit(1);

    // ── Resolve first actor in workspace (used as reporter + user owner) ──
    const [reporter] = await tx
      .select({ id: actors.id })
      .from(actors)
      .where(eq(actors.workspaceId, workspaceId))
      .orderBy(actors.createdAt, actors.externalId)
      .limit(1);
    if (!reporter) throw new Error('seedSlice3Vocs: no actors row for workspace');

    // ── Resolve seed team (created by ensureSeedTeam via platform_migrate) ───────
    // FO ADR-0019: platform_app has no INSERT on core.teams. The '[seed] VOC owner
    // team' row is created by ensureSeedTeam (called from seed/index.ts before
    // this function) using DATABASE_URL_MIGRATE. Only SELECT needed here.
    const SEED_TEAM_NAME = '[seed] VOC owner team';
    const [existingTeam] = await tx
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.workspaceId, workspaceId), eq(teams.name, SEED_TEAM_NAME)))
      .limit(1);
    if (!existingTeam) {
      throw new Error(
        `seed: missing [seed] VOC owner team for workspace ${workspaceId}. ` +
        `ensureSeedTeam should have created it; check DATABASE_URL_MIGRATE is set.`,
      );
    }
    const seedTeamId = existingTeam.id;

    const seedWorkspaceId = workspaceId.toLowerCase();
    let vocsInserted = 0;
    let convRows = 0;
    let fixtureRows = 0;

    for (const row of SEED_ROWS) {
      const seedId = stableUuid(seedWorkspaceId, row.label);
      const displayId = `VOC-SEED-${row.displayNum}`;
      const title = `[seed] ${row.label} ${row.status}`;
      const identity = and(eq(vocs.workspaceId, workspaceId), eq(vocs.displayId, displayId));
      const storedColumns = { id: vocs.id, reporterId: vocs.reporterId, title: vocs.title };

      const [inserted] = await tx.insert(vocs).values({
        id: seedId,
        workspaceId,
        // Bypass next_voc_display_id() — fixture rows use deterministic slugs
        // so seed is stable across DB resets. Production CREATE route still
        // calls next_voc_display_id().
        displayId,
        primaryManagedSystemId: ms.id,
        analyticsAreaId: aa?.id ?? null,
        reporterId: reporter.id,
        title,
        descriptionRichContent: RICH_EMPTY,
        severity: row.severity,
        reporterFacingStatus: row.status,
        triageState: row.triage,
        ownerUserId: row.owner === 'user' ? reporter.id : null,
        ownerTeamId: row.owner === 'team' ? seedTeamId : null,
        sourceContext: row.source,
      }).onConflictDoNothing({ target: [vocs.workspaceId, vocs.displayId] }).returning(storedColumns);
      if (inserted) vocsInserted += 1;

      // Lock retained VOCs to serialize conversation repairs and fixture decisions.
      const voc = inserted ?? (await tx.select(storedColumns).from(vocs).where(identity).for('update'))[0];
      if (!voc) throw new Error(`seedSlice3Vocs: could not resolve ${displayId} in workspace ${workspaceId}`);
      if (voc.title !== title) {
        await tx.update(vocs).set({ title }).where(eq(vocs.id, voc.id));
      }
      const vocId = voc.id;

      // Legacy UUIDs may have been hashed from a differently cased workspace
      // ID. Their exact empty document identifies seed entries: conversation
      // commands reject empty documents, and skipped updates store SQL NULL.
      const emptyDoc = sql`${JSON.stringify(RICH_EMPTY)}::jsonb`;
      const legacyHistory = vocId === seedId ? undefined : (await tx.execute<{
        public_update: boolean;
        reporter_reply: boolean;
        internal_comment: boolean;
      }>(sql`
        SELECT
          EXISTS (SELECT 1 FROM voc.voc_public_updates
                  WHERE voc_id = ${vocId} AND body_rich_content = ${emptyDoc}) AS public_update,
          EXISTS (SELECT 1 FROM voc.voc_reporter_replies
                  WHERE voc_id = ${vocId} AND body_rich_content = ${emptyDoc}) AS reporter_reply,
          EXISTS (SELECT 1 FROM voc.voc_internal_comments
                  WHERE voc_id = ${vocId} AND body_rich_content = ${emptyDoc}) AS internal_comment
      `)).rows[0];

      if (!legacyHistory?.public_update) {
        const publicUpdates = await tx.insert(vocPublicUpdates).values({
          id: stableUuid(seedWorkspaceId, `${row.label}:public-update-1`),
          vocId,
          actorId: voc.reporterId,
          bodyRichContent: RICH_EMPTY,
          reporterFacingStatusBefore: PRIOR_STATUS[row.status] ?? row.status,
          reporterFacingStatusAfter: row.status,
        }).onConflictDoNothing().returning({ id: vocPublicUpdates.id });
        convRows += publicUpdates.length;
      }
      if (!legacyHistory?.reporter_reply) {
        // The Reporter Reply trigger requires the VOC's stored Reporter.
        const reporterReplies = await tx.insert(vocReporterReplies).values({
          id: stableUuid(seedWorkspaceId, `${row.label}:reporter-reply-1`),
          vocId,
          actorId: voc.reporterId,
          bodyRichContent: RICH_EMPTY,
        }).onConflictDoNothing().returning({ id: vocReporterReplies.id });
        convRows += reporterReplies.length;
      }
      if (!legacyHistory?.internal_comment) {
        const internalComments = await tx.insert(vocInternalComments).values({
          id: stableUuid(seedWorkspaceId, `${row.label}:internal-comment-1`),
          vocId,
          actorId: voc.reporterId,
          bodyRichContent: RICH_EMPTY,
        }).onConflictDoNothing().returning({ id: vocInternalComments.id });
        convRows += internalComments.length;
      }

      // ── Insert permission decision fixture (voc-11, voc-12 only) ────────
      await tx.execute(sql`DELETE FROM voc.voc_permission_decisions_seed_fixture WHERE voc_id = ${vocId}`);
      if (row.decision) {
        const linkedFinding: Record<string, unknown> = {
          decision_id: stableUuid(seedWorkspaceId, `${row.label}:decision:linkedFinding`),
          state: row.decision.state,
          category: row.decision.category,
          evaluated_at: SEED_EVALUATED_AT,
          reason: row.decision.reason,
        };
        if (row.decision.required_scope) {
          linkedFinding.required_scope = row.decision.required_scope;
        }
        const envelope = { linkedFinding };
        await tx.execute(
          sql`
            INSERT INTO voc.voc_permission_decisions_seed_fixture (voc_id, envelope)
            VALUES (${vocId}, ${JSON.stringify(envelope)}::jsonb)
          `,
        );
        fixtureRows += 1;
      }
    }

    return {
      vocsInserted,
      conversationRowsInserted: convRows,
      permissionFixturesInserted: fixtureRows,
    };
  });
}
