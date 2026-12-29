// #4174: pre-commit authority judgment for catalog import upload and apply, through the real HTTP routes
// (`POST /api/v1/log-knowledge/imports`, `POST /api/v1/log-knowledge/imports/:jobId/apply`, `POST /api/v1/menu-action`)
// and real PostgreSQL lock waits. Every write transaction is judged as its last statement before COMMIT.

import { randomUUID } from 'node:crypto';

import { sql as drizzleSql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { LOCK_OBSERVATION_MS, verifyRevokedDuringLockWait } from '../../../test-support/lock-wait.js';
import { hashToken } from '../../api-tokens/token-format.js';
import { toCodeKey } from '../domain/code-key.js';
import type { ImportApplyHooks } from '../import-apply-service.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const TAG = `IPJ${randomUUID().slice(0, 6).toUpperCase()}`;

interface Person {
  id: string;
  cookie: string;
  csrf: string;
}

interface ActionAnswer {
  outcome: string;
  data: Record<string, unknown> | null;
  version: string | null;
  fieldErrors: { path: string[]; code: string }[];
  replayed: boolean;
}

interface HttpAnswer {
  statusCode: number;
  body: Record<string, unknown>;
}

const vendorMapping = { vendor_code: 'code', vendor_name: 'name' };

function multipart(fields: Record<string, string>, file: { name: string; content: string | Buffer }): { contentType: string; payload: Buffer } {
  const boundary = `----ap-${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  chunks.push(
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: text/csv\r\n\r\n`),
    Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8'),
    Buffer.from('\r\n'),
  );
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { contentType: `multipart/form-data; boundary=${boundary}`, payload: Buffer.concat(chunks) };
}

describe.skipIf(!runIntegration)('catalog import pre-commit authority judgment (#4174)', () => {
  let app: FastifyInstance;
  let slowApp: FastifyInstance;
  let dbHandle: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  const actorIds: string[] = [];
  const tokenIds: string[] = [];
  let n = 0;

  let hooks: ImportApplyHooks = {};
  const delegating: ImportApplyHooks = {
    beforeRow: (rowNo) => hooks.beforeRow?.(rowNo) ?? Promise.resolve(),
    afterCodeKeyCheck: (rowNo, tx) => hooks.afterCodeKeyCheck?.(rowNo, tx) ?? Promise.resolve(),
    beforeCommit: (rowNo) => hooks.beforeCommit?.(rowNo) ?? Promise.resolve(),
    afterProgressRead: () => hooks.afterProgressRead?.() ?? Promise.resolve(),
  };

  const sql = (text: string, params: unknown[] = []) => migrate.pool.query(text, params);
  const code = (label: string) => `${TAG}-${label}`;
  const key = (label: string) => toCodeKey(code(label));
  const cookieHeader = (cookie: string) => ({ cookie: `${SESSION_COOKIE_NAME}=${cookie}` });

  async function person(roleLevel: 'admin' | 'developer'): Promise<Person> {
    const externalId = `${TAG}-${roleLevel}-${n++}`;
    const { id } = await insertActorRow(dbHandle, { workspaceId: WORKSPACE_ID, externalId, roleLevel });
    actorIds.push(id);
    const cookie = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: cookieHeader(cookie) });
    expect(boot.statusCode, boot.body).toBe(200);
    return { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }

  async function grantImport(actorId: string) {
    await sql(
      `insert into permission.permission_grants (workspace_id, actor_id, capability, managed_system_id, granted_by_actor_id)
       values ($1, $2, 'knowledge.catalog.import', null, $3)`,
      [WORKSPACE_ID, actorId, admin.id],
    );
  }

  async function revokeImport(actorId: string) {
    await sql("delete from permission.permission_grants where actor_id = $1 and capability = 'knowledge.catalog.import'", [actorId]);
  }

  async function issuePersonalToken(actorId: string, scopes: string[]): Promise<{ id: string; value: string }> {
    const prefix = randomUUID().replace(/-/g, '').slice(0, 8);
    const value = `ap_${prefix}_${Buffer.from(randomUUID() + randomUUID()).toString('base64url').slice(0, 43)}`;
    const res = await sql(
      `insert into core.api_tokens (workspace_id, actor_id, kind, name, prefix, secret_hash, scopes, expires_at, revoked_at, created_by)
       values ($1, $2, 'personal', 'import-pre-commit', $3, $4, $5, null, null, $2) returning id`,
      [WORKSPACE_ID, actorId, prefix, hashToken(value), scopes],
    );
    const id = res.rows[0].id as string;
    tokenIds.push(id);
    return { id, value };
  }

  async function seedVendor(label: string, name: string, active = true): Promise<string> {
    const res = await sql(
      `insert into knowledge.vendor (workspace_id, code, code_key, name, active, created_by, updated_by)
       values ($1, $2, $3, $4, $5, $6, $6) returning id`,
      [WORKSPACE_ID, code(label), key(label), name, active, admin.id],
    );
    return res.rows[0].id as string;
  }

  async function uploadCsv(
    who: Person,
    opts: { entityType?: string; fileName: string; content: string; idempotencyKey: string },
  ): Promise<HttpAnswer> {
    const { contentType, payload } = multipart(
      { entityType: opts.entityType ?? 'vendor' },
      { name: opts.fileName, content: opts.content },
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/log-knowledge/imports',
      headers: {
        'content-type': contentType,
        ...cookieHeader(who.cookie),
        'x-csrf-token': who.csrf,
        'idempotency-key': opts.idempotencyKey,
      },
      payload,
    });
    return { statusCode: res.statusCode, body: res.json<Record<string, unknown>>() };
  }

  async function postAction(
    who: Person,
    action: string,
    input: Record<string, unknown>,
    opts: { expectedVersion?: string; idempotencyKey?: string; server?: FastifyInstance } = {},
  ): Promise<{ statusCode: number; body: ActionAnswer }> {
    const res = await (opts.server ?? app).inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { 'content-type': 'application/json', ...cookieHeader(who.cookie), 'x-csrf-token': who.csrf },
      payload: JSON.stringify({
        action: `logKnowledge.${action}`,
        context: {},
        input,
        idempotencyKey: opts.idempotencyKey ?? randomUUID(),
        ...(opts.expectedVersion !== undefined ? { expectedVersion: opts.expectedVersion } : {}),
      }),
    });
    return { statusCode: res.statusCode, body: res.json<ActionAnswer>() };
  }

  async function postTokenAction(
    tokenValue: string,
    action: string,
    input: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<{ statusCode: number; body: Record<string, unknown> }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenValue}` },
      payload: JSON.stringify({ action: `logKnowledge.${action}`, context: {}, input, idempotencyKey }),
    });
    return { statusCode: res.statusCode, body: res.json<Record<string, unknown>>() };
  }

  async function jobRow(jobId: string): Promise<Record<string, unknown>> {
    return (await sql('select * from knowledge.catalog_import_job where id = $1', [jobId])).rows[0] as Record<string, unknown>;
  }

  async function importRows(jobId: string): Promise<Record<string, unknown>[]> {
    return (
      await sql(
        'select row_no, plan_hash, apply_status, apply_error, result_target_id from knowledge.catalog_import_row where job_id = $1 order by row_no',
        [jobId],
      )
    ).rows as Record<string, unknown>[];
  }

  async function auditForJob(jobId: string): Promise<Record<string, unknown>[]> {
    return (
      await sql(
        `select event_type, subject_id, detail->'source'->>'rowNo' as row_no
           from core.audit_log
          where workspace_id = $1 and detail->'source'->>'importJobId' = $2
          order by created_at, event_type`,
        [WORKSPACE_ID, jobId],
      )
    ).rows as Record<string, unknown>[];
  }

  async function vendorByLabel(label: string): Promise<Record<string, unknown>[]> {
    return (
      await sql('select id, code, name, row_version from knowledge.vendor where workspace_id = $1 and code_key = $2', [WORKSPACE_ID, key(label)])
    ).rows as Record<string, unknown>[];
  }

  async function countIdempotency(actorId: string, idempotencyKey: string): Promise<number> {
    const res = await sql('select count(*)::int as n from core.idempotency_keys where actor_id = $1 and key = $2', [actorId, idempotencyKey.toLowerCase()]);
    return Number(res.rows[0]?.n ?? 0);
  }

  async function stageVendorJob(csv: string, owner: Person = admin): Promise<{ jobId: string; planVersion: number }> {
    const up = await uploadCsv(owner, { fileName: `${TAG}-${n++}.csv`, content: csv, idempotencyKey: randomUUID() });
    expect(up.statusCode, JSON.stringify(up.body)).toBe(201);
    const jobId = up.body.jobId as string;
    const mapped = await postAction(owner, 'importMap', { jobId, mapping: vendorMapping }, { expectedVersion: String((await jobRow(jobId)).row_version) });
    expect(mapped.body.outcome, JSON.stringify(mapped.body)).toBe('ok');
    const validated = await postAction(owner, 'importValidate', { jobId }, { expectedVersion: String((await jobRow(jobId)).row_version) });
    expect(validated.body.outcome, JSON.stringify(validated.body)).toBe('ok');
    return { jobId, planVersion: Number((await jobRow(jobId)).plan_version) };
  }

  async function applyRoute(jobId: string, expectedPlanVersion: number, who: Person, server: FastifyInstance = app): Promise<HttpAnswer> {
    const res = await server.inject({
      method: 'POST',
      url: `/api/v1/log-knowledge/imports/${jobId}/apply`,
      headers: { 'content-type': 'application/json', ...cookieHeader(who.cookie), 'x-csrf-token': who.csrf },
      payload: JSON.stringify({ expectedPlanVersion }),
    });
    return { statusCode: res.statusCode, body: res.json<Record<string, unknown>>() };
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle, logKnowledgeImport: { hooks: delegating } });
    slowApp = await buildServer({ config: loadConfig(), dbHandle, logKnowledgeImport: { applyBudgetMs: 0, hooks: delegating } });
    await Promise.all([app.ready(), slowApp.ready()]);
    admin = await person('admin');
  });

  beforeEach(async () => {
    hooks = {};
    admin = await person('admin');
  });

  afterAll(async () => {
    hooks = {};
    await app?.close();
    await slowApp?.close();
    if (migrate) {
      if (actorIds.length > 0) {
        await sql('delete from knowledge.catalog_import_resolution where resolved_by = any($1)', [actorIds]);
        await sql('delete from knowledge.catalog_import_row where job_id in (select id from knowledge.catalog_import_job where created_by = any($1))', [actorIds]);
        await sql('delete from knowledge.catalog_import_job where created_by = any($1)', [actorIds]);
        await sql('delete from knowledge.external_identity_map where created_by = any($1)', [actorIds]);
        await sql('delete from knowledge.model_process where assigned_by = any($1)', [actorIds]);
        for (const table of ['software_version', 'equipment_model', 'process_category', 'vendor']) {
          await sql(`delete from knowledge.${table} where created_by = any($1)`, [actorIds]);
        }
        await sql('delete from core.api_tokens where workspace_id = $1 and (actor_id = any($2) or created_by = any($2))', [WORKSPACE_ID, actorIds]);
        const rateLimitKeys = [
          ...actorIds.map((id) => `${WORKSPACE_ID}:${id}`),
          ...tokenIds.flatMap((id) => [`${WORKSPACE_ID}:token:${id}`, `${WORKSPACE_ID}:token:${id}:mutation`]),
        ];
        if (rateLimitKeys.length > 0) {
          await sql('delete from core.rate_limits where key = any($1)', [rateLimitKeys]);
        }
        await sql('delete from core.idempotency_keys where actor_id = any($1)', [actorIds]);
        await sql('delete from core.audit_log where workspace_id = $1 and actor_id = any($2)', [WORKSPACE_ID, actorIds]);
        await sql('delete from permission.permission_grants where workspace_id = $1 and (actor_id = any($2) or granted_by_actor_id = any($2))', [WORKSPACE_ID, actorIds]);
        await sql('delete from core.sessions where actor_id = any($1)', [actorIds]);
        await sql('delete from core.actors where id = any($1)', [actorIds]);
      }
      await migrate.close();
    }
    await dbHandle?.close();
  });

  describe('import apply: per-transaction pre-commit authority', () => {
    it('apply route: role lowered while middle row waits rolls back that row only, leaves earlier rows committed, and resumes once restored', async () => {
      const caller = await person('admin');
      const vMid = await seedVendor('RT-MID', 'Before Rename');
      const csv = [
        'code,name',
        `${code('RT-1')},Row One`,
        `${code('RT-MID')},After Rename`,
        `${code('RT-3')},Row Three`,
      ].join('\n');
      const { jobId, planVersion } = await stageVendorJob(csv);

      await verifyRevokedDuringLockWait({
        pool: migrate.pool,
        lock: ['select 1 from knowledge.vendor where id = $1 for update', [vMid]],
        call: () => applyRoute(jobId, planVersion, caller),
        revoke: () => sql("update core.actors set role_level = 'developer' where id = $1", [caller.id]),
        restore: () => sql("update core.actors set role_level = 'admin' where id = $1", [caller.id]),
        assertRefused: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(403);
          expect(res.body.code).toBe('permission.denied');
          expect(res.body.counts).toBeUndefined();
          expect(res.body.remaining).toBeUndefined();
          expect(res.body.status).toBeUndefined();

          const currentRows = await importRows(jobId);
          expect(currentRows[0]).toMatchObject({ row_no: 1, apply_status: 'applied', apply_error: null });
          expect(currentRows[1]).toMatchObject({ row_no: 2, apply_status: null, apply_error: null });
          expect(currentRows[2]).toMatchObject({ row_no: 3, apply_status: null, apply_error: null });
          expect((await jobRow(jobId)).status).toBe('applying');

          expect(await vendorByLabel('RT-1')).toHaveLength(1);
          expect((await vendorByLabel('RT-MID'))[0]).toMatchObject({ name: 'Before Rename', row_version: 1 });
          expect(await vendorByLabel('RT-3')).toHaveLength(0);
          expect(await auditForJob(jobId)).toMatchObject([{ event_type: 'knowledge.catalog.created', row_no: '1' }]);
        },
        assertSucceeded: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
          expect(res.body).toMatchObject({ status: 'completed', remaining: 0, counts: { applied: 3, failed: 0 } });
          expect(await vendorByLabel('RT-1')).toHaveLength(1);
          expect((await vendorByLabel('RT-MID'))[0]).toMatchObject({ name: 'After Rename', row_version: 2 });
          expect(await vendorByLabel('RT-3')).toHaveLength(1);
          const audits = await auditForJob(jobId);
          expect(audits.map((a) => a.row_no).sort()).toEqual(['1', '2', '3']);
        },
      });
    });

    it('importApply action: capability revoked while middle row waits refuses with forbidden, leaves row eligible, and completes once restored', async () => {
      const dev = await person('developer');
      await grantImport(dev.id);
      const vMid = await seedVendor('ACT-MID', 'Original');
      const csv = [
        'code,name',
        `${code('ACT-1')},First`,
        `${code('ACT-MID')},Updated`,
        `${code('ACT-3')},Third`,
      ].join('\n');
      const { jobId, planVersion } = await stageVendorJob(csv);
      const idempotencyKey = randomUUID();

      await verifyRevokedDuringLockWait({
        pool: migrate.pool,
        lock: ['select 1 from knowledge.vendor where id = $1 for update', [vMid]],
        call: () => postAction(dev, 'importApply', { jobId, expectedPlanVersion: planVersion }, { idempotencyKey }),
        revoke: () => revokeImport(dev.id),
        restore: () => grantImport(dev.id),
        assertRefused: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
          expect(res.body.outcome).toBe('forbidden');
          expect(res.body.data).toBeNull();
          expect(await countIdempotency(dev.id, idempotencyKey)).toBe(0);

          const currentRows = await importRows(jobId);
          expect(currentRows[0]).toMatchObject({ row_no: 1, apply_status: 'applied', apply_error: null });
          expect(currentRows[1]).toMatchObject({ row_no: 2, apply_status: null, apply_error: null });
          expect(currentRows[2]).toMatchObject({ row_no: 3, apply_status: null, apply_error: null });
          expect((await jobRow(jobId)).status).toBe('applying');

          expect(await vendorByLabel('ACT-1')).toHaveLength(1);
          expect((await vendorByLabel('ACT-MID'))[0]).toMatchObject({ name: 'Original', row_version: 1 });
          expect(await vendorByLabel('ACT-3')).toHaveLength(0);
          expect(await auditForJob(jobId)).toMatchObject([{ event_type: 'knowledge.catalog.created', row_no: '1' }]);
        },
        assertSucceeded: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
          expect(res.body.outcome).toBe('ok');
          expect(res.body.data).toMatchObject({ outcome: 'progress', status: 'completed', remaining: 0, counts: { applied: 3, failed: 0 } });
          expect((await vendorByLabel('ACT-MID'))[0]).toMatchObject({ name: 'Updated', row_version: 2 });
          expect(await vendorByLabel('ACT-3')).toHaveLength(1);
          expect((await auditForJob(jobId)).map((a) => a.row_no).sort()).toEqual(['1', '2', '3']);
        },
      });
    });

    it('importApply action over API token: token revoked while middle row waits answers 401 and rolls back that row', async () => {
      const dev = await person('developer');
      await grantImport(dev.id);
      const token = await issuePersonalToken(dev.id, ['knowledge.catalog.import']);
      const vMid = await seedVendor('TOK-MID', 'Before Token');
      const csv = [
        'code,name',
        `${code('TOK-1')},One`,
        `${code('TOK-MID')},After Token`,
        `${code('TOK-3')},Three`,
      ].join('\n');
      const { jobId, planVersion } = await stageVendorJob(csv);
      const idempotencyKey = randomUUID();

      await verifyRevokedDuringLockWait({
        pool: migrate.pool,
        lock: ['select 1 from knowledge.vendor where id = $1 for update', [vMid]],
        call: () => postTokenAction(token.value, 'importApply', { jobId, expectedPlanVersion: planVersion }, idempotencyKey),
        revoke: () => sql('update core.api_tokens set revoked_at = now() where id = $1', [token.id]),
        restore: () => sql('update core.api_tokens set revoked_at = null where id = $1', [token.id]),
        assertRefused: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(401);
          expect(res.body.code).toBe('auth.token_invalid');
          expect(await countIdempotency(dev.id, idempotencyKey)).toBe(0);

          const currentRows = await importRows(jobId);
          expect(currentRows[0]).toMatchObject({ row_no: 1, apply_status: 'applied', apply_error: null });
          expect(currentRows[1]).toMatchObject({ row_no: 2, apply_status: null, apply_error: null });
          expect(currentRows[2]).toMatchObject({ row_no: 3, apply_status: null, apply_error: null });
          expect((await vendorByLabel('TOK-MID'))[0]).toMatchObject({ name: 'Before Token', row_version: 1 });
          expect(await auditForJob(jobId)).toMatchObject([{ event_type: 'knowledge.catalog.created', row_no: '1' }]);
        },
        assertSucceeded: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
          expect(res.body.outcome).toBe('ok');
          expect(res.body.data).toMatchObject({ outcome: 'progress', status: 'completed', remaining: 0, counts: { applied: 3, failed: 0 } });
          expect((await auditForJob(jobId)).map((a) => a.row_no).sort()).toEqual(['1', '2', '3']);
        },
      });
    });

    it('apply: right lost during seal rolls back the seal and resumes once restored', async () => {
      const caller = await person('admin');
      const { jobId, planVersion } = await stageVendorJob(`code,name\n${code('SL-1')},Seal One\n`);

      await verifyRevokedDuringLockWait({
        pool: migrate.pool,
        lock: ['select 1 from knowledge.catalog_import_job where workspace_id = $1 and id = $2 for update', [WORKSPACE_ID, jobId]],
        call: () => applyRoute(jobId, planVersion, caller),
        revoke: () => sql("update core.actors set role_level = 'developer' where id = $1", [caller.id]),
        restore: () => sql("update core.actors set role_level = 'admin' where id = $1", [caller.id]),
        assertRefused: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(403);
          expect(res.body.code).toBe('permission.denied');
          expect(res.body.counts).toBeUndefined();

          const job = await jobRow(jobId);
          expect(job.status).toBe('validated');
          expect(job.sealed_plan_hash).toBeNull();
          expect(job.apply_pass).toBe(0);
          expect((await importRows(jobId))[0]).toMatchObject({ plan_hash: null, apply_status: null });
          expect(await vendorByLabel('SL-1')).toHaveLength(0);
          expect(await auditForJob(jobId)).toHaveLength(0);
        },
        assertSucceeded: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
          expect(res.body).toMatchObject({ status: 'completed', remaining: 0, counts: { applied: 1, failed: 0 } });
          expect(await vendorByLabel('SL-1')).toHaveLength(1);
          expect(await auditForJob(jobId)).toHaveLength(1);
        },
      });
    });

    it('apply: right lost during finish rolls back finish, answers no progress, and completes once restored', async () => {
      const caller = await person('admin');
      const csv = ['code,name', `${code('FN-1')},One`, `${code('FN-2')},Two`].join('\n');
      const { jobId, planVersion } = await stageVendorJob(csv);

      // Step 1 on budget=0 seals and applies row 1 only, leaving the job `applying` with row 2 remaining.
      const step1 = await applyRoute(jobId, planVersion, admin, slowApp);
      expect(step1.statusCode, JSON.stringify(step1.body)).toBe(200);
      expect(step1.body).toMatchObject({ status: 'applying', remaining: 1 });

      // Holding FOR SHARE on the job lets row 2 (`lockJob(..., 'share')`) commit, then blocks `finish` (`lockJob(..., 'update')`).
      await verifyRevokedDuringLockWait({
        pool: migrate.pool,
        lock: ['select 1 from knowledge.catalog_import_job where workspace_id = $1 and id = $2 for share', [WORKSPACE_ID, jobId]],
        call: () => applyRoute(jobId, planVersion, caller),
        revoke: () => sql("update core.actors set role_level = 'developer' where id = $1", [caller.id]),
        restore: () => sql("update core.actors set role_level = 'admin' where id = $1", [caller.id]),
        assertRefused: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(403);
          expect(res.body.code).toBe('permission.denied');
          expect(res.body.counts).toBeUndefined();
          expect(res.body.status).toBeUndefined();

          const job = await jobRow(jobId);
          expect(job.status).toBe('applying');
          expect(job.applied_at).toBeNull();
          expect((await importRows(jobId)).map((r) => r.apply_status)).toEqual(['applied', 'applied']);
        },
        assertSucceeded: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
          expect(res.body).toMatchObject({ status: 'completed', remaining: 0, counts: { applied: 2, failed: 0 } });
          const job = await jobRow(jobId);
          expect(job.status).toBe('completed');
          expect(job.applied_at).not.toBeNull();
          expect(await auditForJob(jobId)).toHaveLength(2);
        },
      });
    });

    it('preserves RowRefusal and database error outcomes when the right holds, and refuses failure recording when the right is lost', async () => {
      // 1. RowRefusal (`parent_inactive`) with the right kept: row marked `conflict / parent_inactive`.
      const modelCsv = ['설비사명,모델명', `${code('RR-V')},${code('RR-M')}`].join('\n');
      const upRefusal = await uploadCsv(admin, { entityType: 'model', fileName: `${TAG}-rr.csv`, content: modelCsv, idempotencyKey: randomUUID() });
      expect(upRefusal.statusCode, JSON.stringify(upRefusal.body)).toBe(201);
      const refusalJobId = upRefusal.body.jobId as string;
      const valRefusal = await postAction(admin, 'importValidate', { jobId: refusalJobId }, { expectedVersion: String((await jobRow(refusalJobId)).row_version) });
      expect(valRefusal.body.outcome).toBe('ok');
      const refusalPlanVersion = Number((await jobRow(refusalJobId)).plan_version);

      hooks = {
        afterCodeKeyCheck: async () => {
          await seedVendor('RR-V', code('RR-V'), false);
        },
      };
      const refusalRes = await applyRoute(refusalJobId, refusalPlanVersion, admin);
      hooks = {};
      expect(refusalRes.statusCode, JSON.stringify(refusalRes.body)).toBe(200);
      expect(refusalRes.body).toMatchObject({ status: 'partial_failure', counts: { conflict: 1, failed: 0, remaining: 0 } });
      expect((await importRows(refusalJobId))[0]).toMatchObject({ apply_status: 'conflict', apply_error: 'parent_inactive' });
      expect(await auditForJob(refusalJobId)).toHaveLength(0);

      // 2. Database error on a row with the right kept: row rolls back and is recorded `failed / unexpected`.
      const { jobId: errJobId, planVersion: errPlanVersion } = await stageVendorJob(`code,name\n${code('DB-ERR')},Boom\n`);
      hooks = {
        afterCodeKeyCheck: async (_rowNo, tx) => {
          await tx.execute(drizzleSql`select 1 / 0`);
        },
      };
      const errRes = await applyRoute(errJobId, errPlanVersion, admin);
      hooks = {};
      expect(errRes.statusCode, JSON.stringify(errRes.body)).toBe(200);
      expect(errRes.body).toMatchObject({ status: 'partial_failure', counts: { failed: 1, conflict: 0, remaining: 0 } });
      expect((await importRows(errJobId))[0]).toMatchObject({ apply_status: 'failed', apply_error: 'unexpected' });
      expect(await vendorByLabel('DB-ERR')).toHaveLength(0);
      expect(await auditForJob(errJobId)).toHaveLength(0);

      // 3. Database error on a row when the right is lost while the separate failure-record transaction waits on
      //    the row lock: row stays eligible (non-final) and completes once restored.
      const caller = await person('admin');
      const { jobId: lostJobId, planVersion: lostPlanVersion } = await stageVendorJob(`code,name\n${code('DB-LOST')},Retryable\n`);
      const locker = await migrate.pool.connect();
      let lockerInTx = false;
      let lockerLocked: Promise<void> | null = null;
      let revoked = false;
      try {
        await locker.query('begin');
        lockerInTx = true;
        const lockerPid = Number((await locker.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid);
        hooks = {
          afterCodeKeyCheck: async (_rowNo, tx) => {
            // Queue a table lock that conflicts with the ROW SHARE lock of applyRowTx's `lockApplyRow`. PostgreSQL grants a
            // queued table lock as part of the holder's release, so the failure-record transaction always meets it in its
            // own `lockApplyRow`. A queued row lock has no such order: a newcomer can take the row before the waiter wakes.
            lockerLocked = locker
              .query('lock table knowledge.catalog_import_row in exclusive mode')
              .then(() => undefined);
            await vi.waitFor(
              async () => {
                const blocked = await migrate.pool.query<{ n: number }>(
                  'select coalesce(cardinality(pg_blocking_pids($1::int)), 0)::int as n',
                  [lockerPid],
                );
                expect(blocked.rows[0]?.n, 'locker queued behind applyRowTx').toBeGreaterThan(0);
              },
              { timeout: LOCK_OBSERVATION_MS, interval: 20 },
            );
            await tx.execute(drizzleSql`select 1 / 0`);
          },
        };
        const pending = applyRoute(lostJobId, lostPlanVersion, caller);
        pending.catch(() => undefined);
        await vi.waitFor(() => expect(lockerLocked).not.toBeNull(), { timeout: LOCK_OBSERVATION_MS, interval: 20 });
        await lockerLocked;
        await vi.waitFor(
          async () => {
            const waiting = await migrate.pool.query<{ count: number }>(
              `with recursive blocked(pid) as (
                select $1::int union
                select a.pid from pg_stat_activity a join blocked b on b.pid = any(pg_blocking_pids(a.pid))
              ) select (count(*) - 1)::int as count from blocked`,
              [lockerPid],
            );
            expect(waiting.rows[0]?.count, 'failure-record transaction blocked on row lock').toBe(1);
          },
          { timeout: LOCK_OBSERVATION_MS, interval: 20 },
        );
        await sql("update core.actors set role_level = 'developer' where id = $1", [caller.id]);
        revoked = true;
        await locker.query('rollback');
        lockerInTx = false;

        const refused = await pending;
        expect(refused.statusCode, JSON.stringify(refused.body)).toBe(403);
        expect(refused.body.code).toBe('permission.denied');
        expect(refused.body.counts).toBeUndefined();
        expect((await importRows(lostJobId))[0]).toMatchObject({ apply_status: null, apply_error: null });
        expect((await jobRow(lostJobId)).status).toBe('applying');
      } finally {
        hooks = {};
        if (lockerInTx) await locker.query('rollback').catch(() => undefined);
        locker.release();
        if (revoked) await sql("update core.actors set role_level = 'admin' where id = $1", [caller.id]);
      }
      const resumed = await applyRoute(lostJobId, lostPlanVersion, caller);
      expect(resumed.statusCode, JSON.stringify(resumed.body)).toBe(200);
      expect(resumed.body).toMatchObject({ status: 'completed', counts: { applied: 1, failed: 0 } });
    });

    it('apply route: right lost after finish commits and before progress answer refuses with 403, leaves rows applied, and returns completed progress once restored', async () => {
      const caller = await person('admin');
      const { jobId, planVersion } = await stageVendorJob(`code,name\n${code('PF-1')},Post Finish\n`);
      let revoked = false;
      hooks = {
        afterProgressRead: async () => {
          expect((await jobRow(jobId)).status).toBe('completed');
          expect((await importRows(jobId))[0]).toMatchObject({ apply_status: 'applied' });
          await sql("update core.actors set role_level = 'developer' where id = $1", [caller.id]);
          revoked = true;
        },
      };
      try {
        const refused = await applyRoute(jobId, planVersion, caller);
        expect(refused.statusCode, JSON.stringify(refused.body)).toBe(403);
        expect(refused.body.code).toBe('permission.denied');
        expect(refused.body.counts).toBeUndefined();
        expect(refused.body.remaining).toBeUndefined();
        expect(refused.body.status).toBeUndefined();

        const job = await jobRow(jobId);
        expect(job.status).toBe('completed');
        expect(job.applied_at).not.toBeNull();
        expect((await importRows(jobId))[0]).toMatchObject({ apply_status: 'applied', apply_error: null });
        expect(await vendorByLabel('PF-1')).toHaveLength(1);
        expect(await auditForJob(jobId)).toHaveLength(1);
      } finally {
        hooks = {};
        if (revoked) await sql("update core.actors set role_level = 'admin' where id = $1", [caller.id]);
      }
      const resumed = await applyRoute(jobId, planVersion, caller);
      expect(resumed.statusCode, JSON.stringify(resumed.body)).toBe(200);
      expect(resumed.body).toMatchObject({ status: 'completed', remaining: 0, counts: { applied: 1, failed: 0 } });
      expect(await vendorByLabel('PF-1')).toHaveLength(1);
      expect(await auditForJob(jobId)).toHaveLength(1);
    });

    it('apply route: already completed job refuses with 403 when right is lost before progress answer, and returns completed progress once restored', async () => {
      const caller = await person('admin');
      const { jobId, planVersion } = await stageVendorJob(`code,name\n${code('AC-1')},Already Done\n`);
      const done = await applyRoute(jobId, planVersion, admin);
      expect(done.statusCode, JSON.stringify(done.body)).toBe(200);
      expect(done.body).toMatchObject({ status: 'completed', remaining: 0, counts: { applied: 1, failed: 0 } });

      let revoked = false;
      hooks = {
        afterProgressRead: async () => {
          await sql("update core.actors set role_level = 'developer' where id = $1", [caller.id]);
          revoked = true;
        },
      };
      try {
        const refused = await applyRoute(jobId, planVersion, caller);
        expect(refused.statusCode, JSON.stringify(refused.body)).toBe(403);
        expect(refused.body.code).toBe('permission.denied');
        expect(refused.body.counts).toBeUndefined();
        expect(refused.body.remaining).toBeUndefined();
        expect(refused.body.status).toBeUndefined();
      } finally {
        hooks = {};
        if (revoked) await sql("update core.actors set role_level = 'admin' where id = $1", [caller.id]);
      }
      const resumed = await applyRoute(jobId, planVersion, caller);
      expect(resumed.statusCode, JSON.stringify(resumed.body)).toBe(200);
      expect(resumed.body).toMatchObject({ status: 'completed', remaining: 0, counts: { applied: 1, failed: 0 } });
    });
  });

  describe('import upload: pre-commit authority on first run and matched replay', () => {
    it('refuses a first upload when the right is lost while the insert waits, leaving no job or idempotency row', async () => {
      const caller = await person('admin');
      const fileName = `${TAG}-upload-insert.csv`;
      const idempotencyKey = randomUUID();
      const content = `code,name\n${code('UP-1')},Upload One\n`;

      const jobCount = async () =>
        Number((await sql('select count(*)::int as n from knowledge.catalog_import_job where workspace_id = $1 and file_name = $2', [WORKSPACE_ID, fileName])).rows[0]?.n ?? 0);

      // `catalog_import_job.workspace_id` references `core.workspaces(id)`: holding FOR UPDATE on the workspace
      // blocks `insertJob` inside `work(tx)` without blocking the session lookup or `core.actors` role update.
      await verifyRevokedDuringLockWait({
        pool: migrate.pool,
        lock: ['select 1 from core.workspaces where id = $1 for update', [WORKSPACE_ID]],
        call: () => uploadCsv(caller, { fileName, content, idempotencyKey }),
        revoke: () => sql("update core.actors set role_level = 'developer' where id = $1", [caller.id]),
        restore: () => sql("update core.actors set role_level = 'admin' where id = $1", [caller.id]),
        assertRefused: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(403);
          expect(res.body.code).toBe('permission.denied');
          expect(res.body.jobId).toBeUndefined();
          expect(await jobCount()).toBe(0);
          expect(await countIdempotency(caller.id, idempotencyKey)).toBe(0);
        },
        assertSucceeded: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(201);
          expect(typeof res.body.jobId).toBe('string');
          expect(await jobCount()).toBe(1);
          expect(await countIdempotency(caller.id, idempotencyKey)).toBe(1);
        },
      });
    });

    it('refuses a matched upload replay when the role is lowered during the replay visibility read', async () => {
      const caller = await person('admin');
      const fileName = `${TAG}-upload-replay.csv`;
      const idempotencyKey = randomUUID();
      const content = `code,name\n${code('UP-2')},Upload Replay\n`;

      const first = await uploadCsv(caller, { fileName, content, idempotencyKey });
      expect(first.statusCode, JSON.stringify(first.body)).toBe(201);
      const createdJobId = first.body.jobId as string;

      // Holding ACCESS EXCLUSIVE on `catalog_import_job` lets the idempotency lock, `authorize` and replay lookup
      // run, then blocks `getVisibleJob` inside `beforeReplay` before the final pre-commit authority judgment.
      await verifyRevokedDuringLockWait({
        pool: migrate.pool,
        lock: ['lock table knowledge.catalog_import_job in access exclusive mode', []],
        call: () => uploadCsv(caller, { fileName, content, idempotencyKey }),
        revoke: () => sql("update core.actors set role_level = 'developer' where id = $1", [caller.id]),
        restore: () => sql("update core.actors set role_level = 'admin' where id = $1", [caller.id]),
        assertRefused: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(403);
          expect(res.body.code).toBe('permission.denied');
          expect(res.body.jobId).toBeUndefined();
        },
        assertSucceeded: async (res) => {
          expect(res.statusCode, JSON.stringify(res.body)).toBe(201);
          expect(res.body.jobId).toBe(createdJobId);
          const count = Number(
            (await sql('select count(*)::int as n from knowledge.catalog_import_job where workspace_id = $1 and file_name = $2', [WORKSPACE_ID, fileName])).rows[0]?.n ?? 0,
          );
          expect(count).toBe(1);
        },
      });
    });
  });
});
