// Integration tests for Slice 3 seed determinism + coverage.
//
// Requires DATABASE_URL + DATABASE_URL_MIGRATE + WORKSPACE_ID env vars and a
// live Postgres instance with migration 0010 applied. Tests run seedSlice3Vocs
// by calling runSeed.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';

import { type DbHandle, createDb } from '../../db/client.js';
import { runSeed } from '../index.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

if (!runIntegration) {
  // Visible in vitest output when env is missing — prevents CI silent-green.
  console.warn(
    '[voc-seed] skipping integration suite — set DATABASE_URL, DATABASE_URL_MIGRATE, WORKSPACE_ID to run.',
  );
}

describe.skipIf(!runIntegration)('Slice 3 seed determinism + coverage', () => {
  let handle: DbHandle;

  beforeAll(() => {
    handle = createDb(APP_URL);
  });

  afterAll(async () => {
    if (handle) await handle.pool.end();
  });

  it('produces identical VOC ids on two consecutive runSeed() calls', async () => {
    await runSeed(handle);
    const first = await handle.db.execute(
      sql`SELECT id FROM voc.vocs WHERE display_id LIKE 'VOC-SEED-%' ORDER BY display_id`,
    );
    await runSeed(handle);
    const second = await handle.db.execute(
      sql`SELECT id FROM voc.vocs WHERE display_id LIKE 'VOC-SEED-%' ORDER BY display_id`,
    );
    expect(first.rows.map((r) => (r as { id: string }).id)).toEqual(
      second.rows.map((r) => (r as { id: string }).id),
    );
  });

  it('runs again while another record references a seed VOC, and restores the seed values', async () => {
    await runSeed(handle);
    const seed = await handle.pool.query(
      `select v.id, v.primary_managed_system_id ms, v.reporter_facing_status status, v.reporter_id actor
       from voc.vocs v where v.workspace_id=$1 and v.display_id='VOC-SEED-01'`,
      [WORKSPACE_ID],
    );
    const voc = seed.rows[0] as { id: string; ms: string; status: string; actor: string };
    const cluster = randomUUID();
    const migrate = createDb(MIGRATE_URL);
    try {
      // A [preview] Cluster (ops preview-fixtures.mjs) holds seed VOCs; its member row does not cascade.
      await handle.pool.query(
        `insert into voc_cluster.voc_clusters (id,workspace_id,display_id,title,primary_managed_system_id,created_by)
         values ($1,$2,core.next_display_id($2,'cluster'),'[preview] seed rerun',$3,$4)`,
        [cluster, WORKSPACE_ID, voc.ms, voc.actor],
      );
      await handle.pool.query(
        `insert into voc_cluster.voc_cluster_members (cluster_id,voc_id,added_by) values ($1,$2,$3)`,
        [cluster, voc.id, voc.actor],
      );
      await handle.pool.query(`update voc.vocs set title='changed by a preview' where id=$1`, [voc.id]);

      await runSeed(handle);

      const after = await handle.pool.query(
        `select v.id, v.title, (select count(*)::int from voc_cluster.voc_cluster_members m where m.voc_id=v.id) members
         from voc.vocs v where v.workspace_id=$1 and v.display_id='VOC-SEED-01'`,
        [WORKSPACE_ID],
      );
      expect(after.rows[0]).toEqual({ id: voc.id, title: `[seed] voc-01 ${voc.status}`, members: 1 });
    } finally {
      await migrate.pool.query(`delete from voc_cluster.voc_cluster_members where cluster_id=$1`, [cluster]);
      await migrate.pool.query(`delete from voc_cluster.voc_clusters where id=$1`, [cluster]);
      await migrate.pool.end();
    }
  });

  it('covers every reporter_facing_status (8 values)', async () => {
    const r = await handle.db.execute(
      sql`SELECT reporter_facing_status FROM voc.vocs WHERE display_id LIKE 'VOC-SEED-%' GROUP BY reporter_facing_status`,
    );
    const statuses = r.rows
      .map((x) => (x as { reporter_facing_status: string }).reporter_facing_status)
      .sort();
    expect(statuses).toEqual(
      ['assigned', 'closed', 'prep', 'progress', 'received', 'reopened', 'resolved', 'reviewing'],
    );
  });

  it('covers every triage_state (4 values)', async () => {
    const r = await handle.db.execute(
      sql`SELECT triage_state FROM voc.vocs WHERE display_id LIKE 'VOC-SEED-%' GROUP BY triage_state`,
    );
    const states = r.rows
      .map((x) => (x as { triage_state: string }).triage_state)
      .sort();
    expect(states).toEqual([
      'dismissed_not_actionable',
      'needs_more_information',
      'triaged',
      'untriaged',
    ]);
  });

  it('covers every severity plus at least one NULL', async () => {
    const r = await handle.db.execute(
      sql`SELECT severity, COUNT(*)::int AS n FROM voc.vocs WHERE display_id LIKE 'VOC-SEED-%' GROUP BY severity ORDER BY severity NULLS FIRST`,
    );
    const counts = Object.fromEntries(
      r.rows.map((x) => {
        const row = x as { severity: string | null; n: number };
        return [row.severity ?? 'null', row.n];
      }),
    );
    expect(counts).toMatchObject({
      null: expect.any(Number),
      low: expect.any(Number),
      medium: expect.any(Number),
      high: expect.any(Number),
      critical: expect.any(Number),
    });
  });

  it('covers every source_context (4 values)', async () => {
    const r = await handle.db.execute(
      sql`SELECT source_context FROM voc.vocs WHERE display_id LIKE 'VOC-SEED-%' GROUP BY source_context`,
    );
    const sources = r.rows
      .map((x) => (x as { source_context: string }).source_context)
      .sort();
    expect(sources).toEqual([
      'direct_use',
      'operational_discovery',
      'proxy_report',
      'stakeholder_request',
    ]);
  });

  it('covers user owner, team owner, and null owner forms', async () => {
    const u = await handle.db.execute(
      sql`SELECT COUNT(*)::int AS n FROM voc.vocs WHERE display_id LIKE 'VOC-SEED-%' AND owner_user_id IS NOT NULL`,
    );
    const t = await handle.db.execute(
      sql`SELECT COUNT(*)::int AS n FROM voc.vocs WHERE display_id LIKE 'VOC-SEED-%' AND owner_team_id IS NOT NULL`,
    );
    const n = await handle.db.execute(
      sql`SELECT COUNT(*)::int AS n FROM voc.vocs WHERE display_id LIKE 'VOC-SEED-%' AND owner_user_id IS NULL AND owner_team_id IS NULL`,
    );
    expect((u.rows[0] as { n: number }).n).toBeGreaterThan(0);
    expect((t.rows[0] as { n: number }).n).toBeGreaterThan(0);
    expect((n.rows[0] as { n: number }).n).toBeGreaterThan(0);
  });

  it('seeds exactly three conversation rows per VOC (one of each visibility)', async () => {
    const r = await handle.db.execute(sql`
      SELECT
        v.id,
        (SELECT COUNT(*) FROM voc.voc_public_updates pu WHERE pu.voc_id = v.id)::int AS pu,
        (SELECT COUNT(*) FROM voc.voc_reporter_replies rr WHERE rr.voc_id = v.id)::int AS rr,
        (SELECT COUNT(*) FROM voc.voc_internal_comments ic WHERE ic.voc_id = v.id)::int AS ic
      FROM voc.vocs v
      WHERE v.display_id LIKE 'VOC-SEED-%'
    `);
    for (const row of r.rows as Array<{ pu: number; rr: number; ic: number }>) {
      expect(row.pu).toBe(1);
      expect(row.rr).toBe(1);
      expect(row.ic).toBe(1);
    }
  });

  it('writes exactly two linkedFinding decision fixtures with the correct states', async () => {
    // Scope to seed-owned rows. Concurrent integration tests (e.g. #15 read-tests)
    // may add their own seed_fixture rows for foreign VOCs; we must only assert
    // on the seed's own fixtures (display_id LIKE 'VOC-SEED-%').
    const r = await handle.db.execute(sql`
      SELECT f.envelope
        FROM voc.voc_permission_decisions_seed_fixture f
        JOIN voc.vocs v ON v.id = f.voc_id
       WHERE v.display_id LIKE 'VOC-SEED-%'
    `);
    const envelopes = r.rows.map(
      (row) => (row as { envelope: { linkedFinding?: { state: string } } }).envelope,
    );
    expect(envelopes).toHaveLength(2);
    const states = envelopes.map((e) => e.linkedFinding?.state).sort();
    expect(states).toEqual(['request_access', 'summary_visible']);
  });

  it('decision_ids are stable across re-runs', async () => {
    const ids1 = await handle.db.execute(sql`
      SELECT f.envelope->'linkedFinding'->>'decision_id' AS id
        FROM voc.voc_permission_decisions_seed_fixture f
        JOIN voc.vocs v ON v.id = f.voc_id
       WHERE v.display_id LIKE 'VOC-SEED-%'
       ORDER BY f.voc_id
    `);
    // Precondition: must have exactly 2 rows — empty result must not pass silently.
    expect(ids1.rows).toHaveLength(2);
    await runSeed(handle);
    const ids2 = await handle.db.execute(sql`
      SELECT f.envelope->'linkedFinding'->>'decision_id' AS id
        FROM voc.voc_permission_decisions_seed_fixture f
        JOIN voc.vocs v ON v.id = f.voc_id
       WHERE v.display_id LIKE 'VOC-SEED-%'
       ORDER BY f.voc_id
    `);
    expect(ids2.rows).toHaveLength(2);
    expect(ids1.rows).toEqual(ids2.rows);
  });
});
