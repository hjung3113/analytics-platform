// #3252 N-1 rollback check (ADR-0177): a backend and console schema reading a database that already holds Space grant rows
// (`saved_view.approve`, scope_kind 'space') must list the whole grant list and revoke such a row with its audit.
// Self-contained on purpose: it imports only modules that exist since v0.51.0, so the same file runs in a checkout of the
// rollback target tag against the N-schema database (procedure: ADR-0177, «공간 부여»). Do not import newer helpers here.
import { listPermissionGrantsResponseSchema } from '@ap/feature-shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../config.js';
import { type DbHandle, createDb } from '../db/client.js';
import { buildServer } from '../server.js';
import { insertActorRow } from '../test-support/actor-fixtures.js';
import { loginAs, SESSION_COOKIE_NAME } from '../test-support/auth.js';
import { defined } from '../test-support/defined.js';
import { randomUUID, uid } from '../test-support/ids.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const PREFIX = uid('it-space-rollback');
const CAPABILITY = 'saved_view.approve';
const SPACE = 'rollback-space';
const GRANTS = '/permissions/grants';

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('Space grant rows on a rolled-back backend (#3252, ADR-0177)', () => {
  let db: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  const actorIds: string[] = [];

  async function account(role: 'admin' | 'user') {
    const externalId = `${PREFIX}-${role}-${randomUUID()}`;
    const { id } = await insertActorRow(db, { workspaceId: WORKSPACE, externalId, roleLevel: role });
    actorIds.push(id);
    return { id, cookie: await loginAs(app, externalId) };
  }

  beforeAll(async () => {
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    // The release's own defaults: on a rolled-back stack nothing turns Space grant writes on.
    app = await buildServer({ config: loadConfig(), dbHandle: db, menuSpaces: new Map([['rollback-menu', SPACE]]) });
    await app.ready();
  });

  afterAll(async () => {
    try {
      if (migrate && actorIds.length > 0) {
        await migrate.pool.query('delete from core.audit_log where actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from permission.permission_grants where actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from core.sessions where actor_id = any($1::uuid[])', [actorIds]);
        await migrate.pool.query('delete from core.actors where id = any($1::uuid[])', [actorIds]);
      }
    } finally {
      await app?.close();
      await db?.close();
      await migrate?.close();
    }
  });

  it('lists the whole grant list in the console schema and revokes a Space row with its audit', async () => {
    const admin = await account('admin');
    const recipient = await account('user');
    const headers = { cookie: `${SESSION_COOKIE_NAME}=${admin.cookie}` };
    // A row as a newer release with the switch on writes it; this backend never wrote it.
    const inserted = await migrate.pool.query<{ id: string }>(
      `insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id, scope_kind, scope_space)
       values ($1, $2, $3, $4, 'space', $5) returning id`,
      [WORKSPACE, recipient.id, CAPABILITY, admin.id, SPACE],
    );
    const id = defined(inserted.rows[0]).id;

    // Unfiltered: the console validates the whole list with this schema, so one row it cannot read fails every row.
    const list = await app.inject({ method: 'GET', url: GRANTS, headers });
    expect(list.statusCode, list.body).toBe(200);
    expect(listPermissionGrantsResponseSchema.parse(list.json()).items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, capability: CAPABILITY, scope_kind: 'space', scope_space: SPACE })]),
    );

    const revoke = await app.inject({ method: 'POST', url: `${GRANTS}/${id}/revoke`, headers, payload: { reason: 'Rollback check' } });
    expect(revoke.statusCode, revoke.body).toBe(200);
    const audit = await migrate.pool.query<{ detail: unknown }>(
      "select detail from core.audit_log where subject_id = $1 and event_type = 'permission_revoked'", [id],
    );
    expect(audit.rows.map((row) => row.detail)).toEqual([
      expect.objectContaining({ grant_id: id, capability: CAPABILITY, scope_kind: 'space', scope_space: SPACE }),
    ]);
  });
});
