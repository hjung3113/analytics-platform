// Seed — invoked by `pnpm --filter @ap/platform-api db:seed`.
//
// Decisions locked by Slice 1 grilling session (Q2, Q4, Q11) and extended
// by Slice 2 grill Q9 (FO ADR-0017 / FO ADR-0018):
//   * Seed is a SEPARATE command, not embedded in a migration. Migrations
//     are for schema; seed is for canonical baseline data so the app boots
//     on a freshly migrated database.
//   * Runs as the platform_app role via DATABASE_URL — proves the app role can
//     write to non-audit tables. Never touches core.audit_log.
//   * Three baseline actors per GLOSSARY.md vocabulary (Slice 1):
//       - mock-admin-1 / admin@platform.local  / admin / internal_member
//       - mock-user-1  / user@platform.local   / user  / internal_member
//       - system       / system@platform.local / admin / system
//   * Slice 2 (#9) extends seed with the Managed System Registry baseline
//     per FO ADR-0017 / grill Q9:
//       - managed_systems: tableau, power-bi (default_owner = mock-admin-1).
//       - analytics_areas: 5 rows under those two MSs.
//       - teams: zero rows (FO ADR-0018 placeholder).
//   * Re-running retains baseline rows and replaces the VOC permission fixtures.

import { and, eq, isNull, sql } from 'drizzle-orm';

import { reportedByQuery } from '../cli/pool.js';
import { loadConfig } from '../config.js';
import { type DbHandle, createDb } from '../db/client.js';
import { actors, analyticsAreas, managedSystems, workspaces } from '../db/schema/core.js';
import { permissionGrants } from '../db/schema/permission.js';
import { databaseFailureLine } from '../lib/db-failure-line.js';
import { runBootstrapSeed } from './bootstrap.js';
import { seedKnowledgeCatalog } from './knowledge-fixtures.js';
import { seedKnowledgeItems } from './knowledge-item-fixtures.js';
import { seedPreviewScale } from './scale-fixtures.js';
import { ensureSeedTeam, seedSlice3Vocs } from './voc-fixtures.js';

const SEED_ACTORS = [
  {
    externalId: 'mock-admin-1',
    email: 'admin@platform.local',
    displayName: 'Mock Admin',
    roleLevel: 'admin',
    actorType: 'internal_member',
  },
  {
    externalId: 'mock-user-1',
    email: 'user@platform.local',
    displayName: 'Mock User',
    roleLevel: 'user',
    actorType: 'internal_member',
  },
  {
    externalId: 'system',
    email: 'system@platform.local',
    displayName: 'System',
    roleLevel: 'admin',
    actorType: 'system',
  },
] as const;

// Slice 2 #9 baseline (FO ADR-0017 + grill Q9). Two managed systems whose
// default owner is the seeded mock-admin-1 actor; five analytics areas
// across them. teams seeded with zero rows per FO ADR-0018.
const SEED_MANAGED_SYSTEMS = [
  { slug: 'tableau', name: 'Tableau' },
  { slug: 'power-bi', name: 'Power BI' },
] as const;

const SEED_ANALYTICS_AREAS: ReadonlyArray<{
  msSlug: 'tableau' | 'power-bi';
  slug: string;
  name: string;
}> = [
  { msSlug: 'tableau', slug: 'permission-management', name: 'Permission Management' },
  { msSlug: 'tableau', slug: 'usage-analytics', name: 'Usage Analytics' },
  { msSlug: 'tableau', slug: 'dashboard-catalog', name: 'Dashboard Catalog' },
  { msSlug: 'power-bi', slug: 'permission-management', name: 'Permission Management' },
  { msSlug: 'power-bi', slug: 'usage-analytics', name: 'Usage Analytics' },
];

// Optional black-box test layer. These strings are shared with the mock-login
// picker; keep them stable so a selected actor resolves to this seed row.
const PERSONA_ACTORS = [
  {
    externalId: 'mock-admin-2',
    displayName: 'Mock Admin Two',
    email: 'admin2@platform.local',
    roleLevel: 'admin',
    actorType: 'internal_member',
  },
  {
    externalId: 'mock-user-2',
    displayName: 'Mock User Two',
    email: 'user2@platform.local',
    roleLevel: 'user',
    actorType: 'internal_member',
  },
  {
    externalId: 'mock-developer-1',
    displayName: 'Mock Developer One',
    email: 'dev1@platform.local',
    roleLevel: 'developer',
    actorType: 'internal_member',
  },
  {
    externalId: 'mock-developer-2',
    displayName: 'Mock Developer Two',
    email: 'dev2@platform.local',
    roleLevel: 'developer',
    actorType: 'internal_member',
  },
] as const;

const PERSONA_GRANTS = [
  // Admin roles have implicit decisions (apps/platform-api/src/modules/permissions/check-service.ts:281-292).
  // Their list scope short-circuits to all systems (apps/platform-api/src/modules/permissions/scope-service.ts:52-54), so no Admin grant rows belong here.
  { externalId: 'mock-developer-1', capability: 'workspace.read', msSlug: null },
  // #3443: declared module menu capability (`eqv:view` / `eqv-studio:view`) not held by the developer role,
  // so real-server previews have a revocable/re-grantable menu entry path.
  { externalId: 'mock-developer-1', capability: 'eqv.view', msSlug: null },
  { externalId: 'mock-developer-1', capability: 'voc.read', msSlug: 'tableau' },
  { externalId: 'mock-developer-1', capability: 'voc.triage', msSlug: 'tableau' },
  { externalId: 'mock-developer-1', capability: 'finding.read', msSlug: 'tableau' },
  { externalId: 'mock-developer-1', capability: 'finding.manage', msSlug: 'tableau' },
  { externalId: 'mock-developer-1', capability: 'survey.read', msSlug: 'tableau' },
  { externalId: 'mock-developer-1', capability: 'task_request.self_approve', msSlug: 'tableau' },
  { externalId: 'mock-developer-2', capability: 'workspace.read', msSlug: null },
  { externalId: 'mock-developer-2', capability: 'voc.read', msSlug: 'power-bi' },
  { externalId: 'mock-developer-2', capability: 'voc.triage', msSlug: 'power-bi' },
  { externalId: 'mock-developer-2', capability: 'finding.read', msSlug: 'power-bi' },
  { externalId: 'mock-developer-2', capability: 'survey.read', msSlug: 'power-bi' },
  { externalId: 'mock-developer-2', capability: 'survey.manage', msSlug: 'power-bi' },
] as const;

export interface SeedResult {
  workspaceId: string;
  workspaceInserted: boolean;
  actorsInserted: number;
  managedSystemsInserted: number;
  analyticsAreasInserted: number;
  vocsInserted: number;
  conversationRowsInserted: number;
  permissionFixturesInserted: number;
  personaActorsInserted: number;
  personaGrantsInserted: number;
}

export async function runSeed(handle: DbHandle): Promise<SeedResult> {
  const config = loadConfig();
  if (!config.WORKSPACE_ID) {
    throw new Error(
      'WORKSPACE_ID env var is required. Generate a UUID and reuse it across migrate/seed/app boots so every record binds to the same Workspace per ADR-0006.',
    );
  }

  const { db } = handle;
  const workspaceId = config.WORKSPACE_ID;

  // Operator data: workspace + system actor only, none of the fixtures below.
  if (config.SEED_MODE === 'bootstrap') {
    const boot = await runBootstrapSeed(handle, {
      workspaceId,
      workspaceName: config.WORKSPACE_NAME,
    });
    return {
      workspaceId,
      workspaceInserted: boot.workspaceInserted,
      actorsInserted: boot.actorsInserted,
      managedSystemsInserted: 0,
      analyticsAreasInserted: 0,
      vocsInserted: 0,
      conversationRowsInserted: 0,
      permissionFixturesInserted: 0,
      personaActorsInserted: 0,
      personaGrantsInserted: 0,
    };
  }

  // ── Workspace upsert ────────────────────────────────────────────────
  const wsRows = await db
    .insert(workspaces)
    .values({ id: workspaceId, name: config.WORKSPACE_NAME })
    .onConflictDoNothing({ target: workspaces.id })
    .returning({ id: workspaces.id });
  const workspaceInserted = wsRows.length > 0;

  // ── Actor upsert ────────────────────────────────────────────────────
  let actorsInserted = 0;
  for (const a of SEED_ACTORS) {
    const rows = await db
      .insert(actors)
      .values({
        workspaceId,
        externalId: a.externalId,
        email: a.email,
        displayName: a.displayName,
        roleLevel: a.roleLevel,
        actorType: a.actorType,
      })
      .onConflictDoNothing({ target: [actors.workspaceId, actors.externalId] })
      .returning({ id: actors.id });
    if (rows.length > 0) actorsInserted += 1;
  }

  // ── Resolve mock-admin-1 for default_owner_actor_id ─────────────────
  const adminRows = await db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), eq(actors.externalId, 'mock-admin-1')));
  const adminActorId = adminRows[0]?.id;
  if (!adminActorId) {
    throw new Error('Seed expected mock-admin-1 actor to exist after actor upsert.');
  }

  // ── Managed Systems upsert (FO ADR-0017) ───────────────────────────────
  // Idempotency: partial unique on (workspace_id, slug) WHERE archived_at
  // IS NULL forbids duplicate active rows. We pre-check existence rather
  // than rely on onConflictDoNothing because the index is partial.
  let managedSystemsInserted = 0;
  const msIdBySlug = new Map<string, string>();
  for (const m of SEED_MANAGED_SYSTEMS) {
    const existing = await db
      .select({ id: managedSystems.id })
      .from(managedSystems)
      .where(
        and(
          eq(managedSystems.workspaceId, workspaceId),
          eq(managedSystems.slug, m.slug),
          isNull(managedSystems.archivedAt),
        ),
      );
    let id = existing[0]?.id;
    if (!id) {
      const inserted = await db
        .insert(managedSystems)
        .values({
          workspaceId,
          slug: m.slug,
          name: m.name,
          defaultOwnerActorId: adminActorId,
        })
        .returning({ id: managedSystems.id });
      id = inserted[0]?.id;
      if (id) {
        managedSystemsInserted += 1;
      }
    }
    if (id) msIdBySlug.set(m.slug, id);
  }

  // ── Analytics Areas upsert (FO ADR-0017, grill Q9) ─────────────────────
  let analyticsAreasInserted = 0;
  for (const a of SEED_ANALYTICS_AREAS) {
    const msId = msIdBySlug.get(a.msSlug);
    if (!msId) continue;
    const existing = await db
      .select({ id: analyticsAreas.id })
      .from(analyticsAreas)
      .where(
        and(
          eq(analyticsAreas.workspaceId, workspaceId),
          eq(analyticsAreas.managedSystemId, msId),
          eq(analyticsAreas.slug, a.slug),
          isNull(analyticsAreas.archivedAt),
        ),
      );
    if (existing.length === 0) {
      await db.insert(analyticsAreas).values({
        workspaceId,
        managedSystemId: msId,
        slug: a.slug,
        name: a.name,
      });
      analyticsAreasInserted += 1;
    }
  }

  // ── Slice 3 VOC fixtures ────────────────────────────────────────────────
  // ensureSeedTeam must run BEFORE seedSlice3Vocs so the '[seed] VOC owner
  // team' row exists for VOC fixtures that use a team owner. Uses
  // platform_migrate role (DATABASE_URL_MIGRATE) because platform_app cannot INSERT
  // on core.teams per FO ADR-0019.
  if (!config.DATABASE_URL_MIGRATE) {
    throw new Error(
      'DATABASE_URL_MIGRATE is required for the Slice 3 seed (creates the ' +
      'fixture team that platform_app cannot insert per ADR-0019).',
    );
  }
  await ensureSeedTeam(workspaceId, config.DATABASE_URL_MIGRATE);
  const existingBaseline =
    config.SEED_MODE === 'scale'
      ? await db.execute(sql`select 1 from voc.vocs where workspace_id=${workspaceId}
        and display_id like 'VOC-SEED-%' limit 1`)
      : null;
  const slice3 = existingBaseline?.rows.length
    ? { vocsInserted: 0, conversationRowsInserted: 0, permissionFixturesInserted: 0 }
    : await seedSlice3Vocs(handle, workspaceId);

  let personaActorsInserted = 0;
  let personaGrantsInserted = 0;
  if (config.SEED_MODE === 'personas' || config.SEED_MODE === 'scale') {
    const personaActorIdByExternalId = new Map<string, string>([['mock-admin-1', adminActorId]]);
    for (const actor of PERSONA_ACTORS) {
      const inserted = await db
        .insert(actors)
        .values({
          workspaceId,
          externalId: actor.externalId,
          email: actor.email,
          displayName: actor.displayName,
          roleLevel: actor.roleLevel,
          actorType: actor.actorType,
        })
        .onConflictDoNothing({ target: [actors.workspaceId, actors.externalId] })
        .returning({ id: actors.id });
      if (inserted.length > 0) personaActorsInserted += 1;

      const resolved = inserted[0]?.id
        ? inserted
        : await db
            .select({ id: actors.id })
            .from(actors)
            .where(
              and(eq(actors.workspaceId, workspaceId), eq(actors.externalId, actor.externalId)),
            );
      const actorId = resolved[0]?.id;
      if (!actorId) {
        throw new Error(`Seed expected persona actor '${actor.externalId}' to exist after upsert.`);
      }
      personaActorIdByExternalId.set(actor.externalId, actorId);
    }

    for (const grant of PERSONA_GRANTS) {
      const actorId = personaActorIdByExternalId.get(grant.externalId);
      const managedSystemId = grant.msSlug === null ? null : msIdBySlug.get(grant.msSlug);
      if (!actorId || (grant.msSlug !== null && !managedSystemId)) {
        throw new Error(`Seed could not resolve persona grant '${grant.externalId}:${grant.capability}'.`);
      }
      // Persona grants use only managed_system kinds; preserve the existing
      // capability pre-check rather than targeting a partial index.
      const existing = await db
        .select({ id: permissionGrants.id })
        .from(permissionGrants)
        .where(
          and(
            eq(permissionGrants.scopeKind, 'managed_system'),
            eq(permissionGrants.workspaceId, workspaceId),
            eq(permissionGrants.actorId, actorId),
            eq(permissionGrants.capability, grant.capability),
            isNull(permissionGrants.revokedAt),
            isNull(permissionGrants.supersededAt),
          ),
        );
      if (existing.length > 0) continue;
      await db.insert(permissionGrants).values({
        workspaceId,
        actorId,
        capability: grant.capability,
        managedSystemId,
        grantedByActorId: adminActorId,
      });
      personaGrantsInserted += 1;
    }
  }

  // Synthetic log knowledge catalog (#1194 a): previews only, never the core baseline.
  if (config.SEED_MODE === 'personas' || config.SEED_MODE === 'scale') {
    await seedKnowledgeCatalog(handle, workspaceId, adminActorId);
    await seedKnowledgeItems(handle, workspaceId, adminActorId);
  }

  if (config.SEED_MODE === 'scale') await seedPreviewScale(handle, workspaceId);

  return {
    workspaceId,
    workspaceInserted,
    actorsInserted,
    managedSystemsInserted,
    analyticsAreasInserted,
    vocsInserted: slice3.vocsInserted,
    conversationRowsInserted: slice3.conversationRowsInserted,
    permissionFixturesInserted: slice3.permissionFixturesInserted,
    personaActorsInserted,
    personaGrantsInserted,
  };
}

// ── CLI entry ─────────────────────────────────────────────────────────
const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const config = loadConfig();
  if (!config.DATABASE_URL) {
    console.error('DATABASE_URL is required to run the seed.');
    process.exit(1);
  }
  const handle = createDb(config.DATABASE_URL, { onPoolError: reportedByQuery });
  try {
    await runSeed(handle);
  } catch (error) {
    console.error(databaseFailureLine('seed', error) ?? error);
    process.exitCode = 1;
  } finally {
    await handle.close();
  }
}
