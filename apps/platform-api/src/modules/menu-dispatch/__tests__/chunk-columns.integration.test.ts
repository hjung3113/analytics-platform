import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { loadMenuDeclarationSetup } from '../../../menu-declarations.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { defined } from '../../../test-support/defined.js';
import { loginAs } from '../../../test-support/auth.js';
import { uid } from '../../../test-support/ids.js';
import { withMenuSnapshotFile } from '../../../test-support/menu-snapshot.js';
import { createCheckService } from '../../permissions/index.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

const UPSTREAM_TIMEOUT_MS = 10_000;
const LOCK_CLASS_ID = 4934;
const LOCK_OBJ_ID = process.pid & 0x7fffffff;
const applicationName = `syn-chunk-${process.pid}`;
const schema = `syn_chunk_${process.pid}`;
const externalId = uid('syn-chunk');

const PERIOD = { from: '2026-11-01T00:00:00', to: '2026-11-01T08:00:00' };
const FILLED_PART = { from: '2026-11-01T00:00:00', to: '2026-11-01T00:30:00' };
const EMPTY_PART = { from: '2026-11-01T00:30:00', to: '2026-11-01T01:00:00' };

const endpoint = (id: string) => ({
  id: `syn.${id}`,
  menuId: 'syn',
  paramKeys: ['from', 'to', 'version'],
  paramTypes: {
    from: { type: 'string', maxLength: 32 },
    to: { type: 'string', maxLength: 32 },
    version: { type: 'string', maxLength: 200 },
  },
  permission: 'syn:view',
  requiresScope: true,
  context: { time: 'apply', roomNames: 'apply' },
  limits: { maxRows: 20 },
  kinds: ['collection'],
  mergeTimeDomain: false,
  chunk: { maxMinutes: 30 },
  columns: { dictionary: ['state'] },
});

describe.skipIf(!runIntegration)('chunk and columns over postgres through production setup and HTTP', () => {
  let db: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let actorId: string | undefined;
  let dir: string;
  let cookie: string;
  let readerRole = '';
  let schemaCreated = false;
  let grants: { site: string; rooms: string[] }[];
  const logs: unknown[] = [];

  const query = (
    id: string,
    params: { from: string; to: string; version: string; key?: string },
    rooms: string[] | null = ['RA1'],
  ) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      payload: {
        endpoint: `syn.${id}`,
        context: { scopeId: 'SITE-A', ...PERIOD, roomNames: rooms },
        params,
      },
    });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    dir = await mkdtemp(join(tmpdir(), 'syn-chunk-it-'));

    readerRole = decodeURIComponent(new URL(APP_URL).username);
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(readerRole)) {
      throw new Error('invalid synthetic reader role');
    }

    await migrate.pool.query(`CREATE SCHEMA ${schema}`);
    schemaCreated = true;
    await migrate.pool.query(
      `CREATE TABLE ${schema}.part_versions (site text NOT NULL, part_from text NOT NULL, part_to text NOT NULL, ver text NOT NULL, PRIMARY KEY (site, part_from, part_to))`,
    );
    await migrate.pool.query(
      `CREATE TABLE ${schema}.records (site text NOT NULL, room text NOT NULL, seq integer NOT NULL, ts timestamp(6) NOT NULL, state text NOT NULL)`,
    );
    await migrate.pool.query(
      `CREATE TABLE ${schema}.spans (site text NOT NULL, room text NOT NULL, id text NOT NULL, start_ts timestamp(6) NOT NULL, end_ts timestamp(6) NOT NULL)`,
    );

    await migrate.pool.query(
      `INSERT INTO ${schema}.part_versions (site, part_from, part_to, ver) VALUES ($1, $2, $3, $4), ($1, $5, $6, $4)`,
      ['SITE-A', FILLED_PART.from, FILLED_PART.to, 'v1', EMPTY_PART.from, EMPTY_PART.to],
    );
    await migrate.pool.query(
      `INSERT INTO ${schema}.records (site, room, seq, ts, state) VALUES
        ('SITE-A', 'RA1', 1, '2026-11-01 00:05:00.123456', 'RUN'),
        ('SITE-A', 'RA1', 2, '2026-11-01 00:10:00.999900', 'IDLE'),
        ('SITE-A', 'RA1', 3, '2026-11-01 00:15:00.000000', 'RUN'),
        ('SITE-A', 'RA2', 4, '2026-11-01 00:20:00.500000', 'SECRET_OTHER_ROOM_STATE')`,
    );
    await migrate.pool.query(
      `INSERT INTO ${schema}.spans (site, room, id, start_ts, end_ts) VALUES
        ('SITE-A', 'RA1', 'at-from', '2026-11-01 00:00:00.000000', '2026-11-01 00:05:00.000000'),
        ('SITE-A', 'RA1', 'inside', '2026-11-01 00:10:00.123456', '2026-11-01 00:15:00.654321'),
        ('SITE-A', 'RA1', 'crossing', '2026-11-01 00:25:00.250000', '2026-11-01 00:40:00.750000'),
        ('SITE-A', 'RA1', 'at-border', '2026-11-01 00:30:00.000000', '2026-11-01 00:45:00.000000'),
        ('SITE-A', 'RA1', 'at-border-instant', '2026-11-01 00:30:00.000000', '2026-11-01 00:30:00.000000'),
        ('SITE-A', 'RA2', 'other-room', '2026-11-01 00:20:00.000000', '2026-11-01 00:50:00.000000')`,
    );
    await migrate.pool.query(`GRANT USAGE ON SCHEMA ${schema} TO ${readerRole}`);
    await migrate.pool.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ${readerRole}`);

    const secretFile = join(dir, 'secret-pg');
    await writeFile(secretFile, APP_URL, { mode: 0o600 });

    const targets = {
      'tgt-1': { kind: 'sql', dialect: 'postgres', connectionFile: secretFile, applicationName },
    };
    const route = [{ sites: ['SITE-A'], targets: ['tgt-1'] }];
    const scopeCheck = { mode: 'verify-rows', siteField: '/site', roomField: '/room' };
    const versionCheck = {
      lookup: {
        statement: `SELECT ver FROM ${schema}.part_versions WHERE site = :site AND part_from = :from AND part_to = :to`,
        params: { site: 'scope.site', from: 'params.from', to: 'params.to' },
      },
      field: '/ver',
    };
    const response = {
      fields: {
        ts: { from: '/ts', type: 'wallclockMs' },
        state: { from: '/state', type: 'string' },
      },
    };
    const spanResponse = {
      fields: {
        id: { from: '/id', type: 'string' },
        start: { from: '/start_ts', type: 'wallclockMs' },
        end: { from: '/end_ts', type: 'wallclockMs' },
      },
    };
    const baseParams = { site: 'scope.site', rooms: 'scope.rooms', from: 'params.from', to: 'params.to' };

    const bundleFile = join(dir, 'bundle.json');
    await writeFile(bundleFile, JSON.stringify({
      endpoints: [
        { ...endpoint('chunk'), kinds: ['collection', 'coverage'] },
        endpoint('chunkLocked'),
        endpoint('chunkUnfiltered'),
        { ...endpoint('chunkSpans'), columns: { dictionary: [] } },
        {
          ...endpoint('chunkKeyLocked'),
          paramKeys: ['from', 'to', 'version', 'key'],
          paramTypes: { ...endpoint('chunkKeyLocked').paramTypes, key: { type: 'string' } },
        },
      ],
      actions: [],
      permissions: [{ permission: 'syn:view', capability: 'workspace.read' }],
      targets,
      endpointOwners: {
        'syn.chunk': {
          routes: route,
          call: {
            statement: `SELECT site, room, ts, state FROM ${schema}.records WHERE site = :site AND room = ANY(:rooms::text[]) AND ts >= :from::timestamp AND ts < :to::timestamp ORDER BY seq`,
            params: baseParams,
            response,
          },
          scopeCheck,
          versionCheck,
        },
        'syn.chunkLocked': {
          routes: route,
          call: {
            statement: `SELECT site, room, ts, state, pg_advisory_xact_lock_shared(${LOCK_CLASS_ID}, ${LOCK_OBJ_ID}) AS _gate FROM ${schema}.records WHERE site = :site AND room = ANY(:rooms::text[]) AND ts >= :from::timestamp AND ts < :to::timestamp ORDER BY seq`,
            params: baseParams,
            response,
          },
          scopeCheck,
          versionCheck,
        },
        'syn.chunkKeyLocked': {
          routes: route,
          call: {
            statement: `SELECT ts, state FROM ${schema}.records WHERE site = :site AND seq = :key::integer AND ts >= :from::timestamp AND ts < :to::timestamp`,
            params: { site: 'scope.site', key: 'params.key', from: 'params.from', to: 'params.to' },
            response,
          },
          scopeCheck: {
            mode: 'resolve-keys', keys: 'params.key', siteField: '/site', roomField: '/room',
            lookup: {
              statement: `SELECT site, room, pg_advisory_xact_lock_shared(${LOCK_CLASS_ID}, ${LOCK_OBJ_ID}) AS _gate FROM ${schema}.records WHERE seq = :key::integer`,
              params: { key: 'params.key' },
            },
          },
          versionCheck,
        },
        'syn.chunkUnfiltered': {
          routes: route,
          call: {
            statement: `SELECT site, room, ts, state FROM ${schema}.records WHERE site = :site AND cardinality(:rooms::text[]) > 0 AND ts >= :from::timestamp AND ts < :to::timestamp ORDER BY seq`,
            params: baseParams,
            response,
          },
          scopeCheck,
          versionCheck,
        },
        'syn.chunkSpans': {
          routes: route,
          call: {
            statement: `SELECT site, room, id, start_ts, end_ts FROM ${schema}.spans WHERE site = :site AND room = ANY(:rooms::text[]) AND start_ts < :to::timestamp AND (start_ts >= :from::timestamp OR end_ts > :from::timestamp) ORDER BY start_ts, id`,
            params: baseParams,
            response: spanResponse,
          },
          scopeCheck,
          versionCheck,
        },
      },
    }));

    const config = {
      ...loadConfig(),
      MENU_DECLARATIONS_FILE: bundleFile,
      MENU_SCOPE_GRANT_SERVICE_URL: 'https://grants.test',
      MENU_UPSTREAM_TIMEOUT_MS: UPSTREAM_TIMEOUT_MS,
    };
    const setup = await loadMenuDeclarationSetup(withMenuSnapshotFile(config), {
      checkService: createCheckService({ db: db.db }),
      fetch: (async () => new Response(JSON.stringify(grants))) as typeof fetch,
      log: (entry) => logs.push(entry),
    });
    if (!setup) throw new Error('missing setup');

    app = await buildServer({
      config,
      dbHandle: db,
      menuDispatch: setup.menuDispatch,
      ...(setup.scopeResolver ? { scopeResolver: setup.scopeResolver } : {}),
    });
    await app.ready();

    actorId = (await insertActorRow(db, {
      workspaceId: WORKSPACE_ID,
      externalId,
      displayName: 'Synthetic Chunk User',
      roleLevel: 'user',
    })).id;
    cookie = await loginAs(app, externalId);
  });

  beforeEach(() => {
    logs.length = 0;
    grants = [{ site: 'SITE-A', rooms: ['RA1'] }];
  });

  afterAll(async () => {
    await app?.close();
    if (migrate) {
      await db.pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [applicationName]);
      if (schemaCreated && readerRole) {
        await migrate.pool.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM ${readerRole}`);
        await migrate.pool.query(`REVOKE ALL ON SCHEMA ${schema} FROM ${readerRole}`);
        await migrate.pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      }
      if (actorId) {
        for (const table of [
          'core.idempotency_keys',
          'platform.usage_events',
          'platform.client_errors',
          'core.audit_log',
          'permission.permission_grants',
          'permission.permission_denies',
          'core.sessions',
        ]) {
          await migrate.pool.query(`delete from ${table} where actor_id = $1`, [actorId]);
        }
        await migrate.pool.query('delete from core.actors where id = $1', [actorId]);
      }
    }
    await db?.close();
    await migrate?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('answers columns with whole ms truncated from timestamp(6)', async () => {
    const hit = await query('chunk', { ...FILLED_PART, version: 'v1' });
    expect(hit.statusCode).toBe(200);
    expect(hit.json()).toMatchObject({
      outcome: 'ok',
      assessments: [
        { kind: 'collection', state: 'unknown', reason: 'source_unavailable' },
        { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' },
      ],
      data: {
        count: 3,
        columns: {
          ts: [
            Date.UTC(2026, 10, 1, 0, 5, 0, 123),
            Date.UTC(2026, 10, 1, 0, 10, 0, 999),
            Date.UTC(2026, 10, 1, 0, 15, 0, 0),
          ],
          state: { values: ['RUN', 'IDLE'], at: [0, 1, 0] },
        },
      },
    });
  });

  it('answers chunk_version_changed without rows when version is stale', async () => {
    const hit = await query('chunk', { ...FILLED_PART, version: 'v0' });
    expect(hit.statusCode).toBe(200);
    const body = hit.json();
    expect(body).toMatchObject({ outcome: 'error', data: null, message: 'chunk_version_changed' });
    expect(body.recovery).toBeUndefined();
    expect(hit.body).not.toContain('RUN');
  });

  it('answers chunk_version_changed without rows when version changes between the first and second check', async () => {
    const lockConn = new pg.Client({ connectionString: MIGRATE_URL });
    await lockConn.connect();
    let inTx = false;
    try {
      await lockConn.query('BEGIN');
      inTx = true;
      await lockConn.query('SELECT pg_advisory_xact_lock($1, $2)', [LOCK_CLASS_ID, LOCK_OBJ_ID]);

      const pending = query('chunkLocked', { ...FILLED_PART, version: 'v1' });

      // Wait deterministically until the first version check has passed and the data query is blocked on the advisory lock.
      await expect.poll(async () => {
        const waiting = await migrate.pool.query(
          `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = $1 AND objid = $2 AND NOT granted`,
          [LOCK_CLASS_ID, LOCK_OBJ_ID],
        );
        return waiting.rows.length;
      }).toBeGreaterThan(0);

      await lockConn.query(
        `UPDATE ${schema}.part_versions SET ver = 'v2' WHERE site = 'SITE-A' AND part_from = $1 AND part_to = $2`,
        [FILLED_PART.from, FILLED_PART.to],
      );
      await lockConn.query('COMMIT');
      inTx = false;

      const hit = await pending;
      expect(hit.statusCode).toBe(200);
      const body = hit.json();
      expect(body).toMatchObject({ outcome: 'error', data: null, message: 'chunk_version_changed' });
      expect(body.recovery).toBeUndefined();
      expect(hit.body).not.toContain('RUN');
    } finally {
      if (inTx) await lockConn.query('ROLLBACK').catch(() => {});
      await migrate.pool.query(
        `UPDATE ${schema}.part_versions SET ver = 'v1' WHERE site = 'SITE-A' AND part_from = $1 AND part_to = $2`,
        [FILLED_PART.from, FILLED_PART.to],
      );
      await lockConn.end();
    }
  });

  it('includes key resolution in the version window when a key changes rooms', async () => {
    const lockConn = new pg.Client({ connectionString: MIGRATE_URL });
    await lockConn.connect();
    let pending: ReturnType<typeof query> | undefined;
    try {
      await lockConn.query('BEGIN');
      await lockConn.query('SELECT pg_advisory_xact_lock($1, $2)', [LOCK_CLASS_ID, LOCK_OBJ_ID]);
      pending = query('chunkKeyLocked', { ...FILLED_PART, key: '1', version: 'v2' });
      await expect.poll(async () => {
        const waiting = await migrate.pool.query(
          `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = $1 AND objid = $2 AND NOT granted`,
          [LOCK_CLASS_ID, LOCK_OBJ_ID],
        );
        return waiting.rows.length;
      }).toBeGreaterThan(0);
      await lockConn.query(`UPDATE ${schema}.records SET room = 'RA2' WHERE seq = 1`);
      await lockConn.query(`UPDATE ${schema}.part_versions SET ver = 'v2' WHERE site = $1 AND part_from = $2 AND part_to = $3`,
        ['SITE-A', FILLED_PART.from, FILLED_PART.to]);
      await lockConn.query('COMMIT');

      const changed = await pending;
      expect(changed.statusCode).toBe(200);
      expect(changed.json()).toMatchObject({ outcome: 'error', data: null, message: 'chunk_version_changed' });
      const denied = await query('chunkKeyLocked', { ...FILLED_PART, key: '1', version: 'v1' });
      expect(denied.statusCode).toBe(200);
      expect(denied.json()).toMatchObject({ outcome: 'forbidden', data: null });
    } finally {
      await lockConn.end();
      await pending?.catch(() => {});
      await migrate.pool.query(`UPDATE ${schema}.records SET room = 'RA1' WHERE seq = 1`);
      await migrate.pool.query(`UPDATE ${schema}.part_versions SET ver = 'v1' WHERE site = $1 AND part_from = $2 AND part_to = $3`,
        ['SITE-A', FILLED_PART.from, FILLED_PART.to]);
    }
  });

  it('judges Scope and permission afresh for every part of one HTTP session', async () => {
    const first = await query('chunk', { ...FILLED_PART, version: 'v1' });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ outcome: 'ok', data: { count: 3 } });
    expect(logs).toHaveLength(1);

    logs.length = 0;
    grants = [];
    const scopeDenied = await query('chunk', { from: '2026-11-01T00:05:00', to: FILLED_PART.to, version: 'v1' });
    expect(scopeDenied.statusCode).toBe(200);
    expect(scopeDenied.json()).toMatchObject({ outcome: 'forbidden', data: null });
    expect(logs).toHaveLength(0);

    grants = [{ site: 'SITE-A', rooms: ['RA1'] }];
    const actor = defined(actorId);
    const deny = await migrate.pool.query<{ id: string }>(
      `INSERT INTO permission.permission_denies (workspace_id, actor_id, capability, reason, created_by_actor_id)
       VALUES ($1, $2, 'workspace.read', 'Synthetic chunk permission withdrawal', $2) RETURNING id`,
      [WORKSPACE_ID, actor],
    );
    const denyId = defined(deny.rows[0]).id;
    try {
      const permissionDenied = await query('chunk', { from: '2026-11-01T00:10:00', to: FILLED_PART.to, version: 'v1' });
      expect(permissionDenied.statusCode).toBe(200);
      expect(permissionDenied.json()).toMatchObject({ outcome: 'forbidden', data: null });
      expect(logs).toHaveLength(0);
    } finally {
      await migrate.pool.query('DELETE FROM permission.permission_denies WHERE id = $1', [denyId]);
    }

    const restored = await query('chunk', { ...EMPTY_PART, version: 'v1' });
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ outcome: 'empty', data: { count: 0, columns: {} } });
    expect(logs).toHaveLength(1);
  });

  it('answers empty for a part with zero rows and the right version', async () => {
    const hit = await query('chunk', { ...EMPTY_PART, version: 'v1' });
    expect(hit.statusCode).toBe(200);
    expect(hit.json()).toMatchObject({
      outcome: 'empty',
      data: { count: 0, columns: {} },
    });
  });

  it('fails the whole part when a row of another room is returned, without leaking row values', async () => {
    const hit = await query('chunkUnfiltered', { ...FILLED_PART, version: 'v1' }, ['RA1']);
    expect(hit.statusCode).toBe(502);
    expect(hit.json()).toMatchObject({ code: 'upstream.unavailable' });
    expect(hit.body + JSON.stringify(logs)).not.toContain('RA2');
    expect(hit.body + JSON.stringify(logs)).not.toContain('SECRET_OTHER_ROOM_STATE');
  });

  it('keeps every record starting in a chunk and preserves crossing spans across neighbouring chunks', async () => {
    type SpanColumns = { id: string[]; start: number[]; end: number[] };
    const first = await query('chunkSpans', { ...FILLED_PART, version: 'v1' });
    const second = await query('chunkSpans', { ...EMPTY_PART, version: 'v1' });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);

    const firstBody = first.json<{ outcome: string; data: { count: number; columns: SpanColumns } }>();
    const secondBody = second.json<{ outcome: string; data: { count: number; columns: SpanColumns } }>();

    expect(firstBody).toMatchObject({
      outcome: 'ok',
      data: {
        count: 3,
        columns: {
          id: ['at-from', 'inside', 'crossing'],
          start: [
            Date.UTC(2026, 10, 1, 0, 0, 0, 0),
            Date.UTC(2026, 10, 1, 0, 10, 0, 123),
            Date.UTC(2026, 10, 1, 0, 25, 0, 250),
          ],
          end: [
            Date.UTC(2026, 10, 1, 0, 5, 0, 0),
            Date.UTC(2026, 10, 1, 0, 15, 0, 654),
            Date.UTC(2026, 10, 1, 0, 40, 0, 750),
          ],
        },
      },
    });

    expect(secondBody).toMatchObject({
      outcome: 'ok',
      data: {
        count: 3,
        columns: {
          id: ['crossing', 'at-border', 'at-border-instant'],
          start: [
            Date.UTC(2026, 10, 1, 0, 25, 0, 250),
            Date.UTC(2026, 10, 1, 0, 30, 0, 0),
            Date.UTC(2026, 10, 1, 0, 30, 0, 0),
          ],
          end: [
            Date.UTC(2026, 10, 1, 0, 40, 0, 750),
            Date.UTC(2026, 10, 1, 0, 45, 0, 0),
            Date.UTC(2026, 10, 1, 0, 30, 0, 0),
          ],
        },
      },
    });

    const firstCross = firstBody.data.columns.id.indexOf('crossing');
    const secondCross = secondBody.data.columns.id.indexOf('crossing');
    expect(firstCross).toBeGreaterThanOrEqual(0);
    expect(secondCross).toBeGreaterThanOrEqual(0);
    expect({
      id: secondBody.data.columns.id[secondCross],
      start: secondBody.data.columns.start[secondCross],
      end: secondBody.data.columns.end[secondCross],
    }).toEqual({
      id: firstBody.data.columns.id[firstCross],
      start: firstBody.data.columns.start[firstCross],
      end: firstBody.data.columns.end[firstCross],
    });

    expect(first.body).not.toContain('other-room');
    expect(second.body).not.toContain('other-room');
  });
});
