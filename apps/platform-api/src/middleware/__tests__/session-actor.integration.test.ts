import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { VALIDATION_CATALOG_REPORT_PATH } from '@ap/contract-schemas';
import { loadConfig } from '../../config.js';
import { type DbHandle, createDb } from '../../db/client.js';
import { generateToken } from '../../modules/api-tokens/token-format.js';
import { buildServer } from '../../server.js';
import { insertActorRow } from '../../test-support/actor-fixtures.js';
import { defined } from '../../test-support/defined.js';
import { SESSION_COOKIE_NAME } from '../require-session.js';

// #4342: a feature request may name the Actor its screen belongs to. The server compares it with the Actor of the cookie session.

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

describe.skipIf(!runIntegration)('the Actor a request names (#4342)', () => {
  let app: FastifyInstance;
  let appDb: DbHandle;
  let migrateDb: DbHandle;
  let actorId: string;
  let otherId: string;
  let notificationId: string;
  const sid = randomUUID();
  const cookie = `${SESSION_COOKIE_NAME}=${sid}`;

  const readAt = async () =>
    defined((await migrateDb.pool.query<{ read_at: Date | null }>('select read_at from core.notifications where id = $1', [notificationId])).rows[0]).read_at;
  const read = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/notifications', headers: { cookie, ...headers } });
  const write = (headers: Record<string, string>) => app.inject({ method: 'POST', url: `/notifications/${notificationId}/read`, headers: { cookie, ...headers } });

  beforeAll(async () => {
    appDb = createDb(APP_URL);
    migrateDb = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: appDb });
    await app.ready();
    const prefix = `session-actor-${randomUUID().slice(0, 8)}`;
    actorId = (await insertActorRow(migrateDb, { workspaceId: WORKSPACE_ID, externalId: `${prefix}-first`, roleLevel: 'user' })).id;
    otherId = (await insertActorRow(migrateDb, { workspaceId: WORKSPACE_ID, externalId: `${prefix}-second`, roleLevel: 'user' })).id;
    await migrateDb.pool.query(
      `insert into core.sessions (id, actor_id, workspace_id, expires_at, last_seen_at, created_at, created_user_agent_summary)
       values (encode(sha256(convert_to($1, 'UTF8')), 'hex'),$2,$3, now() + interval '1 hour', now(), now(), 'itest')`,
      [sid, actorId, WORKSPACE_ID],
    );
    notificationId = defined((await migrateDb.pool.query<{ id: string }>(
      `insert into core.notifications (id, workspace_id, actor_id, event_type, subject_type, subject_id, summary, detail, correlation_id, created_at)
       values ($1,$2,$3,'voc.reporter_replied','voc',$4,'x','{}'::jsonb,$5, now()) returning id`,
      [randomUUID(), WORKSPACE_ID, actorId, randomUUID(), randomUUID()],
    )).rows[0]).id;
  });

  afterAll(async () => {
    await app?.close();
    const ids = [actorId, otherId].filter(Boolean);
    for (const table of ['api_tokens', 'notifications', 'audit_log', 'sessions']) {
      await migrateDb.pool.query(`delete from core.${table} where actor_id = any($1::uuid[])`, [ids]);
    }
    await migrateDb.pool.query('delete from core.rate_limits where key like any($1::text[])', [ids.map((id) => `%${id}%`)]);
    await migrateDb.pool.query('delete from core.actors where id = any($1::uuid[])', [ids]);
    await appDb?.close();
    await migrateDb?.close();
  });

  it('refuses a read and a write that name another Actor, and writes nothing', async () => {
    const headers = { 'x-ap-session-actor': otherId };
    for (const response of [await read(headers), await write(headers)]) {
      expect(response.statusCode).toBe(401);
      expect(response.json().code).toBe('auth.session_invalid');
    }
    expect(await readAt()).toBeNull();
  });

  it('serves a read and a write that name the user id bootstrap answered, or none', async () => {
    const bootstrap = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    const userId = (bootstrap.json() as { session: { user: { id: string } } }).session.user.id;
    expect(userId).toBe(actorId);

    expect((await read({})).statusCode).toBe(200);
    expect((await read({ 'x-ap-session-actor': userId })).statusCode).toBe(200);
    expect((await write({ 'x-ap-session-actor': userId })).statusCode).toBe(200);
    expect(await readAt()).not.toBeNull();
  });

  it('answers a bearer-token call the same with and without a named Actor', async () => {
    const token = generateToken();
    await migrateDb.pool.query(
      `insert into core.api_tokens (workspace_id, actor_id, kind, name, prefix, secret_hash, scopes, created_by)
       values ($1,$2,'personal','itest',$3,$4,$5,$2)`,
      [WORKSPACE_ID, actorId, token.prefix, token.hash, []],
    );
    const call = (headers: Record<string, string>) =>
      app.inject({ method: 'POST', url: VALIDATION_CATALOG_REPORT_PATH, headers: { authorization: `Bearer ${token.value}`, ...headers }, payload: {} });
    // The token carries no scope, so the handler's own capability check answers: the guard let both calls through.
    for (const response of [await call({}), await call({ 'x-ap-session-actor': otherId })]) {
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('permission.denied');
    }
  });
});
