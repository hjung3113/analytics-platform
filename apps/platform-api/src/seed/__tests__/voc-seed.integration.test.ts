// Integration tests for Slice 3 seed determinism + coverage.
//
// Requires DATABASE_URL + DATABASE_URL_MIGRATE + WORKSPACE_ID env vars and a
// live Postgres instance with migration 0010 applied. Tests run seedSlice3Vocs
// by calling runSeed.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';

import { loadConfig } from '../../config.js';
import { type DbHandle, createDb } from '../../db/client.js';
import { hashToken } from '../../lib/token-hash.js';
import { buildServer } from '../../server.js';
import { loginAs, SESSION_COOKIE_NAME } from '../../test-support/auth.js';
import { defined } from '../../test-support/defined.js';
import { paragraphDoc } from '../../test-support/rich-content-fixtures.js';
import { cleanupSeededWorkspace, runSeedInWorkspace } from '../../test-support/seeded-workspace.js';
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
  const sessionIds: string[] = [];

  beforeAll(() => {
    handle = createDb(APP_URL);
  });

  afterAll(async () => {
    try {
      if (sessionIds.length > 0) {
        const migrate = createDb(MIGRATE_URL);
        try {
          await migrate.pool.query('delete from core.sessions where id=any($1::text[])', [sessionIds]);
        } finally {
          await migrate.close();
        }
      }
    } finally {
      if (handle) await handle.pool.end();
    }
  });

  async function loginAsAdmin(app: Awaited<ReturnType<typeof buildServer>>) {
    const cookie = await loginAs(app, 'mock-admin-1');
    const sessionId = hashToken(cookie);
    sessionIds.push(sessionId);
    return { cookie, sessionId };
  }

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

  async function seedVoc() {
    const result = await handle.pool.query<{
      id: string;
      reporter_id: string;
      primary_managed_system_id: string;
      analytics_area_id: string | null;
      title: string;
    }>(
      `select id, reporter_id, primary_managed_system_id, analytics_area_id, title
       from voc.vocs where workspace_id=$1 and display_id='VOC-SEED-01'`,
      [WORKSPACE_ID],
    );
    return defined(result.rows[0], 'VOC-SEED-01');
  }

  async function withPreviewCluster(vocId: string, run: (clusterId: string) => Promise<void>) {
    const clusterId = randomUUID();
    const migrate = createDb(MIGRATE_URL);
    try {
      await handle.pool.query(
        `insert into voc_cluster.voc_clusters (id,workspace_id,display_id,title,primary_managed_system_id,created_by)
         select $1,workspace_id,core.next_display_id(workspace_id,'cluster'),
                '[preview] seed reconciliation',primary_managed_system_id,reporter_id
         from voc.vocs where id=$2`,
        [clusterId, vocId],
      );
      await handle.pool.query(
        `insert into voc_cluster.voc_cluster_members (cluster_id,voc_id,added_by)
         select $1,id,reporter_id from voc.vocs where id=$2`,
        [clusterId, vocId],
      );
      await run(clusterId);
    } finally {
      try {
        await migrate.pool.query('delete from voc_cluster.voc_cluster_members where cluster_id=$1', [clusterId]);
        await migrate.pool.query('delete from voc_cluster.voc_clusters where id=$1', [clusterId]);
      } finally {
        await migrate.close();
      }
    }
  }

  it('preserves scope, repairs the Reporter Reply, and keeps the Cluster member visible', async () => {
    const voc = await seedVoc();
    const migrate = createDb(MIGRATE_URL);
    const app = await buildServer({ config: loadConfig(), dbHandle: handle });
    const actor = defined((await migrate.pool.query<{ id: string; created_at: string }>(
      `select id, created_at::text from core.actors where workspace_id=$1 and id<>$2
       and external_id in ('mock-admin-1','mock-user-1') order by external_id limit 1`,
      [WORKSPACE_ID, voc.reporter_id],
    )).rows[0], 'alternate Reporter');
    const system = defined((await migrate.pool.query<{ id: string; created_at: string }>(
      `select id, created_at::text from core.managed_systems where workspace_id=$1
       and id<>$2 and archived_at is null order by slug limit 1`,
      [WORKSPACE_ID, voc.primary_managed_system_id],
    )).rows[0], 'alternate Managed System');
    try {
      await withPreviewCluster(voc.id, async (clusterId) => {
        const { cookie } = await loginAsAdmin(app);
        const readCluster = () => app.inject({
          method: 'GET',
          url: `/voc-clusters/${clusterId}`,
          headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}`, 'workspace-id': WORKSPACE_ID },
        });
        const before = await readCluster();
        expect(before.statusCode).toBe(200);
        expect(before.json()).toMatchObject({ members: [{ voc_id: voc.id }] });

        await migrate.pool.query("update core.actors set created_at='1900-01-01' where id=$1", [actor.id]);
        await migrate.pool.query("update core.managed_systems set created_at='1900-01-01' where id=$1", [system.id]);
        const deleted = await migrate.pool.query<{ id: string }>(
          'delete from voc.voc_reporter_replies where voc_id=$1 returning id',
          [voc.id],
        );
        const reply = defined(deleted.rows[0], 'seed Reporter Reply');

        await runSeed(handle);

        const after = await readCluster();
        const repaired = await handle.pool.query(
          'select id, actor_id from voc.voc_reporter_replies where voc_id=$1',
          [voc.id],
        );
        expect.soft(await seedVoc()).toEqual(voc);
        expect.soft(repaired.rows).toEqual([{ id: reply.id, actor_id: voc.reporter_id }]);
        expect(after.statusCode).toBe(200);
        expect(after.json()).toMatchObject({ members: [{ voc_id: voc.id }] });
      });
    } finally {
      try {
        await migrate.pool.query('update core.actors set created_at=$2 where id=$1', [actor.id, actor.created_at]);
        await migrate.pool.query('update core.managed_systems set created_at=$2 where id=$1', [system.id, system.created_at]);
      } finally {
        await app.close();
        await migrate.close();
      }
    }
  });

  it('preserves the status established by a posted Public Update', async () => {
    const voc = await seedVoc();
    const app = await buildServer({ config: loadConfig(), dbHandle: handle });
    const migrate = createDb(MIGRATE_URL);
    const key = randomUUID();
    let updateId: string | undefined;
    let createdStatusAuditIds: string[] = [];
    try {
      const { cookie, sessionId } = await loginAsAdmin(app);
      const readStatusAuditIds = async () => (await migrate.pool.query<{ id: string }>(
        `select id from core.audit_log
         where workspace_id=$1 and subject_type='voc' and subject_id=$2
           and actor_id=(select actor_id from core.sessions where id=$3)
           and event_type='reporter_facing_status_changed' and detail->>'from'='received' and detail->>'to'='reviewing'`,
        [WORKSPACE_ID, voc.id, sessionId],
      )).rows.map(({ id }) => id);
      const preexistingStatusAuditIds = new Set(await readStatusAuditIds());
      const posted = await app.inject({
        method: 'POST',
        url: `/vocs/${voc.id}/public-updates`,
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${cookie}`,
          'idempotency-key': key,
          'workspace-id': WORKSPACE_ID,
        },
        payload: {
          skip_public_update: false,
          next_reporter_facing_status: 'reviewing',
          body_rich_content: paragraphDoc('Review started'),
        },
      });
      expect(posted.statusCode).toBe(201);
      const body = posted.json<{ public_update: { id: string }; voc: { reporter_facing_status: string } }>();
      updateId = body.public_update.id;
      createdStatusAuditIds = (await readStatusAuditIds()).filter((id) => !preexistingStatusAuditIds.has(id));
      expect(body.voc.reporter_facing_status).toBe('reviewing');

      await runSeed(handle);

      const result = await handle.pool.query(
        `select v.reporter_facing_status current_status, p.reporter_facing_status_before before,
                p.reporter_facing_status_after after
         from voc.vocs v join voc.voc_public_updates p on p.voc_id=v.id where v.id=$1 and p.id=$2`,
        [voc.id, updateId],
      );
      expect(result.rows).toEqual([{ current_status: 'reviewing', before: 'received', after: 'reviewing' }]);
      const audit = await migrate.pool.query(
        `select event_type from core.audit_log
         where subject_id=$1 and detail->>'public_update_id'=$2`,
        [voc.id, updateId],
      );
      expect(audit.rows).toEqual([{ event_type: 'public_update_created' }]);
    } finally {
      try {
        if (updateId) {
          await migrate.pool.query('delete from voc.voc_public_updates where id=$1', [updateId]);
          await migrate.pool.query(
            `delete from core.audit_log where subject_id=$1 and
             ((event_type='public_update_created' and detail->>'public_update_id'=$2) or id=any($3::uuid[]))`,
            [voc.id, updateId, createdStatusAuditIds],
          );
          await migrate.pool.query(
            `delete from core.notifications where subject_id=$1 and event_type='voc.public_update_posted'
             and detail->>'public_update_id'=$2`,
            [voc.id, updateId],
          );
          await handle.pool.query("update voc.vocs set reporter_facing_status='received' where id=$1", [voc.id]);
        }
        await migrate.pool.query('delete from core.idempotency_keys where key=$1', [key]);
      } finally {
        await app.close();
        await migrate.close();
      }
    }
  });

  it('retains a retired fixture referenced by a Cluster and refreshes current fixtures', async () => {
    const voc = await seedVoc();
    const retiredId = randomUUID();
    const migrate = createDb(MIGRATE_URL);
    try {
      await handle.pool.query(
        `insert into voc.vocs
         (id,workspace_id,display_id,primary_managed_system_id,reporter_id,title,description_rich_content,source_context)
         select $1,workspace_id,'VOC-SEED-99',primary_managed_system_id,reporter_id,
                '[seed] retired VOC',description_rich_content,source_context
         from voc.vocs where id=$2`,
        [retiredId, voc.id],
      );
      await withPreviewCluster(retiredId, async (clusterId) => {
        await handle.pool.query("update voc.vocs set title='modified title' where id=$1", [voc.id]);

        await runSeed(handle);

        expect(await seedVoc()).toEqual(voc);
        const retired = await handle.pool.query(
          `select v.id, v.display_id from voc.vocs v
           join voc_cluster.voc_cluster_members m on m.voc_id=v.id where m.cluster_id=$1`,
          [clusterId],
        );
        expect(retired.rows).toEqual([{ id: retiredId, display_id: 'VOC-SEED-99' }]);
      });
    } finally {
      try {
        await handle.pool.query('update voc.vocs set title=$2 where id=$1 and title<>$2', [voc.id, voc.title]);
        await migrate.pool.query('delete from voc.vocs where id=$1', [retiredId]);
      } finally {
        await migrate.close();
      }
    }
  });

  it('clears a stored permission envelope when the current fixture omits a decision', async () => {
    const voc = await seedVoc();
    try {
      const stale = await handle.pool.query(
        `insert into voc.voc_permission_decisions_seed_fixture (voc_id,envelope)
         select $1,envelope from voc.voc_permission_decisions_seed_fixture f
         join voc.vocs v on f.voc_id=v.id where v.workspace_id=$2 and v.display_id='VOC-SEED-11'`,
        [voc.id, WORKSPACE_ID],
      );

      expect(stale.rowCount).toBe(1);

      await runSeed(handle);

      const result = await handle.pool.query(
        'select envelope from voc.voc_permission_decisions_seed_fixture where voc_id=$1',
        [voc.id],
      );
      expect(result.rows).toEqual([]);
    } finally {
      await handle.pool.query('delete from voc.voc_permission_decisions_seed_fixture where voc_id=$1', [voc.id]);
    }
  });

  it('counts only inserts on a partial replay and a complete replay', async () => {
    const voc = await seedVoc();
    const migrate = createDb(MIGRATE_URL);
    try {
      const result = await migrate.pool.query('delete from voc.voc_reporter_replies where voc_id=$1', [voc.id]);
      expect(result.rowCount).toBe(1);
    } finally {
      await migrate.close();
    }

    expect(await runSeed(handle)).toMatchObject({ vocsInserted: 0, conversationRowsInserted: 1 });
    expect(await runSeed(handle)).toMatchObject({ vocsInserted: 0, conversationRowsInserted: 0 });
  });

  it('keeps legacy fixture and conversation IDs while repairing one missing conversation row', async () => {
    const workspaceId = randomUUID();
    const legacyVocId = randomUUID();
    const publicUpdateId = randomUUID();
    const reporterReplyId = randomUUID();
    const migrate = createDb(MIGRATE_URL);
    const replay = () => runSeedInWorkspace(handle, workspaceId, 'core');
    try {
      await replay();
      const canonical = defined((await migrate.pool.query<{ id: string }>(
        `update voc.vocs set display_id='VOC-SEED-99'
         where workspace_id=$1 and display_id='VOC-SEED-01' returning id`,
        [workspaceId],
      )).rows[0], 'canonical VOC-SEED-01');

      // Model data from before UUID normalization, retaining the original seed bodies.
      await migrate.pool.query(
        `insert into voc.vocs
         (id,workspace_id,display_id,primary_managed_system_id,analytics_area_id,reporter_id,title,description_rich_content,source_context)
         select $1,workspace_id,'VOC-SEED-01',primary_managed_system_id,analytics_area_id,reporter_id,title,description_rich_content,source_context
         from voc.vocs where id=$2`,
        [legacyVocId, canonical.id],
      );
      await migrate.pool.query(
        `insert into voc.voc_public_updates
         (id,voc_id,actor_id,body_rich_content,reporter_facing_status_before,reporter_facing_status_after)
         select $1,$2,actor_id,body_rich_content,reporter_facing_status_before,reporter_facing_status_after
         from voc.voc_public_updates where voc_id=$3`,
        [publicUpdateId, legacyVocId, canonical.id],
      );
      await migrate.pool.query(
        `insert into voc.voc_reporter_replies (id,voc_id,actor_id,body_rich_content)
         select $1,$2,actor_id,body_rich_content from voc.voc_reporter_replies where voc_id=$3`,
        [reporterReplyId, legacyVocId, canonical.id],
      );
      await migrate.pool.query('delete from voc.vocs where id=$1', [canonical.id]);

      await withPreviewCluster(legacyVocId, async (clusterId) => {
        const readFixture = async () => defined((await handle.pool.query<{
          id: string;
          member: boolean;
          public_updates: string[];
          reporter_replies: string[];
          internal_comments: string[];
        }>(
          `select v.id,
                  exists(select 1 from voc_cluster.voc_cluster_members m where m.voc_id=v.id and m.cluster_id=$2) member,
                  array(select id from voc.voc_public_updates where voc_id=v.id order by id) public_updates,
                  array(select id from voc.voc_reporter_replies where voc_id=v.id order by id) reporter_replies,
                  array(select id from voc.voc_internal_comments where voc_id=v.id order by id) internal_comments
           from voc.vocs v where v.workspace_id=$1 and v.display_id='VOC-SEED-01'`,
          [workspaceId, clusterId],
        )).rows[0], 'legacy VOC-SEED-01');
        const original = {
          id: legacyVocId,
          member: true,
          public_updates: [publicUpdateId],
          reporter_replies: [reporterReplyId],
        };
        expect(legacyVocId).not.toBe(canonical.id);
        expect(await readFixture()).toEqual({ ...original, internal_comments: [] });

        const repaired = await replay();
        const after = await readFixture();
        expect(after).toMatchObject(original);
        expect(after.internal_comments).toHaveLength(1);
        expect(repaired).toMatchObject({ vocsInserted: 0, conversationRowsInserted: 1 });

        expect(await replay()).toMatchObject({ vocsInserted: 0, conversationRowsInserted: 0 });
        expect(await readFixture()).toEqual(after);
      });
    } finally {
      try {
        await cleanupSeededWorkspace(migrate, workspaceId);
      } finally {
        await migrate.close();
      }
    }
  });
});
