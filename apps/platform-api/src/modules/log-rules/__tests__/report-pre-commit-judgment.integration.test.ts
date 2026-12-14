// #4174: pre-commit authority judgment for `POST /api/v1/validation-catalog/report` through the real HTTP route
// and real PostgreSQL lock waits. Every transaction (accepted, rejected, replayed) is judged as its last statement before COMMIT.

import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { type Lock, verifyRevokedDuringLockWait } from '../../../test-support/lock-wait.js';
import { hashToken } from '../../api-tokens/token-format.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const TAG = `RPJ${randomUUID().slice(0, 6).toUpperCase()}`;
const REPORT_URL = '/api/v1/validation-catalog/report';
const CAPABILITY = 'validation.catalog.report';

interface Token {
  id: string;
  value: string;
}

interface HttpAnswer {
  statusCode: number;
  body: Record<string, unknown>;
}

describe.skipIf(!runIntegration)('validation catalog report pre-commit authority judgment (#4174)', () => {
  let app: FastifyInstance;
  let dbHandle: DbHandle;
  let migrate: DbHandle;
  let adminId: string;
  const actorIds: string[] = [];
  const tokenIds: string[] = [];
  let seq = 0;

  const sql = (text: string, params: unknown[] = []) => migrate.pool.query(text, params);
  const reportLock = (): Lock => ['select pg_advisory_xact_lock(hashtextextended($1, 0))', [`log_rules.report:${WORKSPACE_ID}`]];

  async function grant(actorId: string) {
    await sql(
      `insert into permission.permission_grants (workspace_id, actor_id, capability, managed_system_id, granted_by_actor_id)
       values ($1, $2, $3, null, $4)`,
      [WORKSPACE_ID, actorId, CAPABILITY, adminId],
    );
  }

  async function createReporter(): Promise<{ actorId: string; token: Token }> {
    const externalId = `${TAG}-sys-${seq++}`;
    const actorRes = await sql(
      `insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type)
       values ($1, $2, $3, $2, 'user', 'system') returning id`,
      [WORKSPACE_ID, externalId, `${externalId}@local`],
    );
    const actorId = actorRes.rows[0].id as string;
    actorIds.push(actorId);
    await grant(actorId);

    const prefix = randomUUID().replace(/-/g, '').slice(0, 8);
    const value = `ap_${prefix}_${Buffer.from(randomUUID() + randomUUID()).toString('base64url').slice(0, 43)}`;
    const tokenRes = await sql(
      `insert into core.api_tokens (workspace_id, actor_id, kind, name, prefix, secret_hash, scopes, expires_at, revoked_at, created_by)
       values ($1, $2, 'service', 'report-pre-commit', $3, $4, $5, null, null, $6) returning id`,
      [WORKSPACE_ID, actorId, prefix, hashToken(value), [CAPABILITY], adminId],
    );
    const tokenId = tokenRes.rows[0].id as string;
    tokenIds.push(tokenId);
    return { actorId, token: { id: tokenId, value } };
  }

  async function postReport(token: Token, payload: string): Promise<HttpAnswer> {
    const res = await app.inject({
      method: 'POST',
      url: REPORT_URL,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token.value}` },
      payload,
    });
    return { statusCode: res.statusCode, body: res.json<Record<string, unknown>>() };
  }

  const validReportPayload = (label: string) =>
    JSON.stringify({
      sourceSystem: `${TAG}-${label}`,
      validatorVersion: '0.0-synthetic',
      ruleSets: [
        {
          ruleSetKey: `rs-${label}`,
          revision: '1',
          status: 'active',
          rules: [{ ruleKey: 'r1', title: `${TAG} rule`, summary: 'synthetic summary', support: 'supported' }],
        },
      ],
    });

  async function countsFor(actorId: string) {
    const res = await sql(
      `select
         (select count(*) from log_rules.catalog_report where reported_by_actor_id = $1)::int as reports,
         (select count(*) from log_rules.rule_set_revision where report_id in (select id from log_rules.catalog_report where reported_by_actor_id = $1))::int as revisions,
         (select count(*) from log_rules.rule where rule_set_revision_id in (select id from log_rules.rule_set_revision where report_id in (select id from log_rules.catalog_report where reported_by_actor_id = $1)))::int as rules,
         (select count(*) from core.audit_log where workspace_id = $2 and actor_id = $1 and subject_type = 'catalog_report')::int as audits`,
      [actorId, WORKSPACE_ID],
    );
    return res.rows[0] as { reports: number; revisions: number; rules: number; audits: number };
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle });
    await app.ready();
    adminId = (await insertActorRow(dbHandle, { workspaceId: WORKSPACE_ID, externalId: `${TAG}-admin`, roleLevel: 'admin' })).id;
    actorIds.push(adminId);
  });

  beforeEach(async () => {
    if (tokenIds.length > 0) {
      await sql('delete from core.rate_limits where key like any($1)', [tokenIds.map((id) => `${WORKSPACE_ID}:token:${id}%`)]);
    }
  });

  afterAll(async () => {
    await app?.close();
    if (migrate) {
      if (actorIds.length > 0) {
        const client = await migrate.pool.connect();
        try {
          await client.query('begin');
          for (const [table, trigger] of [
            ['rule_target', 'rule_target_append_only'],
            ['rule', 'rule_append_only'],
            ['rule_set_revision', 'rule_set_revision_append_only'],
            ['catalog_report', 'catalog_report_no_delete'],
            ['catalog_report', 'catalog_report_guard'],
          ] as const) {
            await client.query(`alter table log_rules.${table} disable trigger ${trigger}`);
          }
          const mine = '(select id from log_rules.catalog_report where reported_by_actor_id = any($1))';
          await client.query(
            `delete from log_rules.rule_target where rule_id in (select id from log_rules.rule where rule_set_revision_id in (select id from log_rules.rule_set_revision where report_id in ${mine}))`,
            [actorIds],
          );
          await client.query(
            `delete from log_rules.rule where rule_set_revision_id in (select id from log_rules.rule_set_revision where report_id in ${mine})`,
            [actorIds],
          );
          await client.query(`delete from log_rules.rule_set_revision where report_id in ${mine}`, [actorIds]);
          await client.query('delete from log_rules.catalog_report where reported_by_actor_id = any($1)', [actorIds]);
          for (const [table, trigger] of [
            ['rule_target', 'rule_target_append_only'],
            ['rule', 'rule_append_only'],
            ['rule_set_revision', 'rule_set_revision_append_only'],
            ['catalog_report', 'catalog_report_no_delete'],
            ['catalog_report', 'catalog_report_guard'],
          ] as const) {
            await client.query(`alter table log_rules.${table} enable trigger ${trigger}`);
          }
          await client.query('commit');
        } catch (error) {
          await client.query('rollback');
          throw error;
        } finally {
          client.release();
        }
        await sql('delete from core.api_tokens where workspace_id = $1 and (actor_id = any($2) or created_by = any($2))', [WORKSPACE_ID, actorIds]);
        const rateLimitKeys = [
          ...actorIds.map((id) => `${WORKSPACE_ID}:${id}`),
          ...tokenIds.flatMap((id) => [`${WORKSPACE_ID}:token:${id}`, `${WORKSPACE_ID}:token:${id}:mutation`]),
        ];
        if (rateLimitKeys.length > 0) {
          await sql('delete from core.rate_limits where key = any($1)', [rateLimitKeys]);
        }
        await sql('delete from core.audit_log where workspace_id = $1 and actor_id = any($2)', [WORKSPACE_ID, actorIds]);
        await sql('delete from permission.permission_grants where workspace_id = $1 and (actor_id = any($2) or granted_by_actor_id = any($2))', [WORKSPACE_ID, actorIds]);
        await sql('delete from core.sessions where actor_id = any($1)', [actorIds]);
        await sql('delete from core.actors where id = any($1)', [actorIds]);
      }
      await migrate.close();
    }
    await dbHandle?.close();
  });

  it('accepted report: token revoked while waiting answers 401 and writes no report or audit row', async () => {
    const { actorId, token } = await createReporter();
    const payload = validReportPayload('acc-tok');

    await verifyRevokedDuringLockWait({
      pool: migrate.pool,
      lock: reportLock(),
      call: () => postReport(token, payload),
      revoke: () => sql('update core.api_tokens set revoked_at = now() where id = $1', [token.id]),
      restore: () => sql('update core.api_tokens set revoked_at = null where id = $1', [token.id]),
      assertRefused: async (res) => {
        expect(res.statusCode, JSON.stringify(res.body)).toBe(401);
        expect(res.body.code).toBe('auth.token_invalid');
        expect(res.body.reportId).toBeUndefined();
        expect(await countsFor(actorId)).toEqual({ reports: 0, revisions: 0, rules: 0, audits: 0 });
      },
      assertSucceeded: async (res) => {
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body).toMatchObject({ outcome: 'accepted', replayed: false, current: true });
        expect(await countsFor(actorId)).toEqual({ reports: 1, revisions: 1, rules: 1, audits: 1 });
      },
    });
  });

  it('accepted report: capability revoked while waiting answers 403 and writes no report or audit row', async () => {
    const { actorId, token } = await createReporter();
    const payload = validReportPayload('acc-cap');

    await verifyRevokedDuringLockWait({
      pool: migrate.pool,
      lock: reportLock(),
      call: () => postReport(token, payload),
      revoke: () => sql('delete from permission.permission_grants where actor_id = $1 and capability = $2', [actorId, CAPABILITY]),
      restore: () => grant(actorId),
      assertRefused: async (res) => {
        expect(res.statusCode, JSON.stringify(res.body)).toBe(403);
        expect(res.body.code).toBe('permission.denied');
        expect(res.body.detail).toEqual({ capability: CAPABILITY });
        expect(res.body.reportId).toBeUndefined();
        expect(await countsFor(actorId)).toEqual({ reports: 0, revisions: 0, rules: 0, audits: 0 });
      },
      assertSucceeded: async (res) => {
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body).toMatchObject({ outcome: 'accepted', replayed: false, current: true });
        expect(await countsFor(actorId)).toEqual({ reports: 1, revisions: 1, rules: 1, audits: 1 });
      },
    });
  });

  it('rejected report: token revoked while waiting answers 401 and writes no rejection or audit row', async () => {
    const { actorId, token } = await createReporter();
    const payload = `{invalid-json-${TAG}`;

    await verifyRevokedDuringLockWait({
      pool: migrate.pool,
      lock: reportLock(),
      call: () => postReport(token, payload),
      revoke: () => sql('update core.api_tokens set revoked_at = now() where id = $1', [token.id]),
      restore: () => sql('update core.api_tokens set revoked_at = null where id = $1', [token.id]),
      assertRefused: async (res) => {
        expect(res.statusCode, JSON.stringify(res.body)).toBe(401);
        expect(res.body.code).toBe('auth.token_invalid');
        expect(await countsFor(actorId)).toEqual({ reports: 0, revisions: 0, rules: 0, audits: 0 });
      },
      assertSucceeded: async (res) => {
        expect(res.statusCode, JSON.stringify(res.body)).toBe(422);
        expect(res.body.code).toBe('validation.failed');
        expect(typeof (res.body.detail as { report_id?: unknown })?.report_id).toBe('string');
        expect(await countsFor(actorId)).toEqual({ reports: 1, revisions: 0, rules: 0, audits: 1 });
      },
    });
  });

  it('replayed report: token revoked while waiting answers 401 and discloses no reportId', async () => {
    const { actorId, token } = await createReporter();
    const payload = validReportPayload('replay-tok');

    const first = await postReport(token, payload);
    expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
    const reportId = first.body.reportId as string;

    await verifyRevokedDuringLockWait({
      pool: migrate.pool,
      lock: reportLock(),
      call: () => postReport(token, payload),
      revoke: () => sql('update core.api_tokens set revoked_at = now() where id = $1', [token.id]),
      restore: () => sql('update core.api_tokens set revoked_at = null where id = $1', [token.id]),
      assertRefused: async (res) => {
        expect(res.statusCode, JSON.stringify(res.body)).toBe(401);
        expect(res.body.code).toBe('auth.token_invalid');
        expect(res.body.reportId).toBeUndefined();
        expect(await countsFor(actorId)).toEqual({ reports: 1, revisions: 1, rules: 1, audits: 1 });
      },
      assertSucceeded: async (res) => {
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body).toMatchObject({ reportId, outcome: 'accepted', replayed: true, current: true });
        expect(await countsFor(actorId)).toEqual({ reports: 1, revisions: 1, rules: 1, audits: 1 });
      },
    });
  });
});
