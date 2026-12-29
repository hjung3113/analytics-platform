// Dedicated-workspace seed & FK-ordered teardown helper for integration suites that invoke
// `runSeed` in non-core modes (`personas`), keeping the shared `WORKSPACE_ID` free of catalog,
// knowledge-item, VOC-reseed, and Recovery projection leftovers (#3443).

import type { DbHandle } from '../db/client.js';
import { type SeedResult, runSeed } from '../seed/index.js';

const SEEDED_WORKSPACE_TABLES = [
  // Recovery projections created by permission requests / decisions (decision.integration.test.ts order).
  'dashboard.recovery_history',
  'dashboard.recovery_presentations',
  'dashboard.recovery_identities',
  // Knowledge items and catalog rows reference the seeded Admin; children before parents (scale-seed order).
  'knowledge.item_link',
  'knowledge.item_assessment_event',
  'knowledge.item_revision_evidence',
  'knowledge.knowledge_item_revision',
  'knowledge.knowledge_item',
  'knowledge.item_counter',
  'knowledge.model_process',
  'knowledge.software_version',
  'knowledge.external_identity_map',
  'knowledge.equipment_model',
  'knowledge.vendor',
  'knowledge.process_category',
  // Findings, Tasks and their links reference Managed Systems and actors.
  'core.entity_links',
  'finding.findings',
  'task.tasks',
  'task_request.task_requests',
  // Slice 3 VOC fixtures (ON DELETE CASCADE removes conversation and seed-decision children).
  'voc.vocs',
  // Permission rows before actors.
  'permission.permission_denies',
  'permission.permission_requests',
  'permission.permission_grants',
  // Actor-referenced core rows (audit_log requires platform_migrate).
  'core.audit_log',
  'core.notifications',
  'core.sessions',
  // Workspace-owned core rows before core.workspaces.
  'core.responsibility_default_failures',
  'core.workspace_settings',
  'core.analytics_areas',
  'core.managed_systems',
  'core.teams',
  'core.actors',
  'core.display_counters',
  'voc.workspace_display_counters',
] as const;

export async function runSeedInWorkspace(
  handle: DbHandle,
  workspaceId: string,
  mode: 'core' | 'personas',
): Promise<SeedResult> {
  const previousWorkspaceId = process.env.WORKSPACE_ID;
  const previousSeedMode = process.env.SEED_MODE;
  process.env.WORKSPACE_ID = workspaceId;
  process.env.SEED_MODE = mode;
  try {
    return await runSeed(handle);
  } finally {
    // Reflect.deleteProperty rather than `delete` — assigning `undefined` coerces to the string "undefined".
    if (previousWorkspaceId === undefined) Reflect.deleteProperty(process.env, 'WORKSPACE_ID');
    else process.env.WORKSPACE_ID = previousWorkspaceId;
    if (previousSeedMode === undefined) Reflect.deleteProperty(process.env, 'SEED_MODE');
    else process.env.SEED_MODE = previousSeedMode;
  }
}

export async function cleanupSeededWorkspace(migrateDb: DbHandle, workspaceId: string): Promise<void> {
  await migrateDb.pool.query(
    `delete from core.idempotency_keys
      where actor_id in (select id from core.actors where workspace_id = $1)`,
    [workspaceId],
  );
  await migrateDb.pool.query(
    `delete from core.rate_limits
      where key in (
        select ($1::uuid)::text || ':' || id::text
          from core.actors
         where workspace_id = $1::uuid
      )`,
    [workspaceId],
  );
  for (const table of SEEDED_WORKSPACE_TABLES) {
    await migrateDb.pool.query(`delete from ${table} where workspace_id = $1`, [workspaceId]);
  }
  await migrateDb.pool.query('delete from core.workspaces where id = $1', [workspaceId]);
}
