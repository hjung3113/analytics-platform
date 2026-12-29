// #1445 d — the validation request queue (ADR-0117): register / cancel (menu-action), claim / heartbeat / result / fail
// (token REST), lease expiry, idempotent results, verdicts, run window, immediate limit, excerpt read right, audit and the
// DB walls, through the real `buildServer` against a real Postgres (throwaway DB only;
// `pnpm --filter @ap/platform-api test:integration`; app as platform_app, fixtures and cleanup as platform_migrate).
// Needs migration 0108 (`log_lifecycle.execution_request` …). The worker is the 합성 fixture reference worker
// (`tooling/scripts/validation-worker-mock.mjs`), not a real Validator.

import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

import { roundWorkspaceSchema } from '@ap/contract-schemas';
import { sql as sqlExpr } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';

import { runMockWorker } from '../../../../../../tooling/scripts/validation-worker-mock.mjs';
import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { executionRequests } from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { hashToken } from '../../api-tokens/token-format.js';
import { SHIPPED_AUDIT_ACTIONS } from '../../../test-support/shipped-audit-events.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import { purgeExpiredExcerpts } from '../excerpt-purge-job.js';
import { sampleManifestDigest } from '../domain/sample-set.js';
import { LIFECYCLE_GATE_PERMISSION } from '../gate-actions.js';
import { createQueueService } from '../queue-service.js';
import { afterLockWait } from './vf-test-locks.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const TAG = `RQ${randomUUID().slice(0, 6).toUpperCase()}`;
const H = (c: string) => c.repeat(64);
const Q = '/api/v1/validation-queue';
const SATURDAY_NOON = new Date('2026-11-14T12:00:00+09:00'); // inside the default run window (weekend, Asia/Seoul)
/** Tables the lifecycle and knowledge visibility predicates read (#1850). */
const VISIBILITY_TABLES = [
  'core.actors',
  'knowledge.equipment_model',
  'knowledge.software_version',
  'knowledge.object_access_rule',
  'log_lifecycle.development_project',
  'log_lifecycle.validation_round',
  'log_lifecycle.execution_request',
  'log_lifecycle.execution_attempt',
  'log_lifecycle.rule_result',
  'log_lifecycle.rule_result_evidence',
];
const TUESDAY_NOON = new Date('2026-11-10T12:00:00+09:00'); // outside it

interface Person {
  id: string;
  cookie: string;
  csrf: string;
}
interface Answer {
  outcome: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- wire JSON read by path in assertions
  data: any;
  version: string | null;
  fieldErrors: { path: string[]; code: string }[];
}
type Row = Record<string, unknown>;

const FILES = (n = 2) => Array.from({ length: n }, (_v, i) => ({ fileRef: `s3://${TAG}/f${i + 1}.log`, order: i + 1, sha256: H('a') }));
const SAMPLE = (n = 2, sourceOwner = `${TAG}-fab`) => ({ files: FILES(n), sourceOwner });

// 30 s per test, raised from the 5 s default of #2153's time: on a shared CI runner the DB-bound reads here took 5 s+ while 0.3 s locally (#1850),
// and one timeout turned main red. A test that needs more than 30 s is a real regression, not runner noise.
describe.skipIf(!runIntegration)('validation request queue (#1445 d)', { timeout: 30_000 }, () => {
  let app: FastifyInstance;
  let dbHandle: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let user: Person;
  let manager: Person; // developer with lifecycle.round.manage
  let gateDecider: Person;
  let reader: Person; // developer, excerpt reader of SOURCE
  let owner: Person;
  let systemA = '';
  let systemB = '';
  let workerA = '';
  let workerB = '';
  let noScopeToken = '';
  let vendorId = '';
  let clock: Date = SATURDAY_NOON;
  let foreignWorkspaceId = '';
  const SOURCE = `${TAG}-fab`;
  const actorIds: string[] = [];
  let n = 0;

  const sql = (text: string, params: unknown[] = []) => migrate.pool.query(text, params);
  const cookieHeader = (cookie: string) => ({ cookie: `${SESSION_COOKIE_NAME}=${cookie}` });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const fe = (a: Answer) => a.fieldErrors.map((e) => `${e.path.join('.')}:${e.code}`);

  async function person(roleLevel: 'admin' | 'developer' | 'user'): Promise<Person> {
    const externalId = `${TAG}-${roleLevel}-${n++}`;
    const { id } = await insertActorRow(dbHandle, { workspaceId: WORKSPACE_ID, externalId, roleLevel });
    actorIds.push(id);
    const cookie = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: cookieHeader(cookie) });
    return { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }

  async function act(action: string, input: Record<string, unknown>, opts: { who?: Person; token?: string; expectedVersion?: string; key?: string } = {}): Promise<Answer> {
    const who = opts.who ?? admin;
    const headers = opts.token
      ? { 'content-type': 'application/json', ...bearer(opts.token) }
      : { 'content-type': 'application/json', ...cookieHeader(who.cookie), 'x-csrf-token': who.csrf };
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers,
      payload: JSON.stringify({ action: `logLifecycle.${action}`, context: {}, input, idempotencyKey: opts.key ?? randomUUID(), ...(opts.expectedVersion === undefined ? {} : { expectedVersion: opts.expectedVersion }) }),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }
  async function read(endpoint: string, params: Record<string, unknown>, who: Person = admin, token?: string): Promise<Answer> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { 'content-type': 'application/json', ...(token ? bearer(token) : cookieHeader(who.cookie)) },
      payload: JSON.stringify({ endpoint: `logLifecycle.${endpoint}`, context: {}, params }),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Answer>();
  }
  const post = (token: string | null, path: string, payload: unknown = {}, cookie?: string) =>
    app.inject({ method: 'POST', url: `${Q}${path}`, headers: token ? bearer(token) : cookie ? cookieHeader(cookie) : {}, payload: payload as object });
  const claim = (token = workerA) => post(token, '/claim');
  const issueServiceToken = async (actorId: string, scopes: string[]) => {
    const res = await app.inject({ method: 'POST', url: '/api-tokens/service', headers: cookieHeader(admin.cookie), payload: { name: `${TAG}-svc-${n++}`, scopes, actorId } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ token: string }>().token;
  };

  const catalog = async (table: string, code: string, extra: Record<string, unknown> = {}) => {
    const cols = { workspace_id: WORKSPACE_ID, code, code_key: toCodeKey(code), name: code, created_by: admin.id, updated_by: admin.id, ...extra };
    const { rows } = await sql(`insert into knowledge.${table} (${Object.keys(cols).join(',')}) values (${Object.keys(cols).map((_, i) => `$${i + 1}`).join(',')}) returning id`, Object.values(cols));
    return rows[0].id as string;
  };

  /** A fresh model → project → open round (samples from the user's list) → ids. */
  async function makeRound(sample = SAMPLE()) {
    const modelId = await catalog('equipment_model', `${TAG}-m${n++}`, { vendor_id: vendorId });
    const p = await act('projectCreate', { modelId, kind: 'new', ownerActorId: owner.id });
    expect(p.outcome, JSON.stringify(p)).toBe('ok');
    const r = await act('roundOpen', { projectId: p.data.projectId, sampleSet: sample });
    expect(r.outcome, JSON.stringify(r)).toBe('ok');
    return { projectId: p.data.projectId as string, roundId: r.data.roundId as string, projectVersion: p.data.version as string, modelId, digest: sampleManifestDigest(sample) };
  }
  async function approveKickoff(roundId: string, expectedVersion: string) {
    const result = await act('gateDecide', { roundId, targetStage: 'kickoff', decision: 'approved', reason: 'verified' }, { who: gateDecider, expectedVersion });
    expect(result.outcome, JSON.stringify(result)).toBe('ok');
  }
  /** Registers a request and returns its id. */
  async function makeRequest(roundId: string, over: Record<string, unknown> = {}, who: Person = admin) {
    const a = await act('requestCreate', { roundId, priority: 1, ...over }, { who });
    expect(a.outcome, JSON.stringify(a)).toBe('ok');
    return { id: a.data.requestId as string, version: a.data.version as string };
  }
  const requestRow = async (id: string) => (await sql('select * from log_lifecycle.execution_request where id = $1', [id])).rows[0] as Row;
  const attempts = async (id: string) => (await sql('select * from log_lifecycle.execution_attempt where request_id = $1 order by attempt_no', [id])).rows as Row[];
  const audit = async (id: string) =>
    (await sql('select event_type, subject_type, actor_id, detail from core.audit_log where subject_id = $1 order by created_at, id', [id])).rows as { event_type: string; actor_id: string; detail: Row }[];
  const expireLease = (id: string) =>
    sql("update log_lifecycle.execution_request set lease_expires_at = now() - interval '1 minute', row_version = row_version + 1 where id = $1", [id]);
  const resultBody = (claimBody: { request: { sampleManifestDigest: string; sampleSet: { files: { fileRef: string; sha256: string }[] } }; attempt: { attemptNo: number } }, rules: Row[]) => ({
    attemptNo: claimBody.attempt.attemptNo,
    inputManifestDigest: claimBody.request.sampleManifestDigest,
    results: rules,
  });
  const rule = (ruleId: string, result: string, required = true, extra: Row = {}) => ({ ruleId, result, required, ...extra });

  beforeEach(async () => {
    clock = SATURDAY_NOON;
    await sql('delete from core.rate_limits');
    // Requests left by an earlier test would be claimed first: end every open one (the guard allows queued/claimed -> cancelled).
    await sql(
      `update log_lifecycle.execution_request set state = 'cancelled', claimed_by_actor_id = null, lease_expires_at = null, ended_at = now(), row_version = row_version + 1
        where workspace_id = $1 and state in ('queued','claimed')`,
      [WORKSPACE_ID],
    );
    await sql('delete from log_lifecycle.queue_settings where workspace_id = $1', [WORKSPACE_ID]);
    // A fresh CI database has no planner statistics until autovacuum's first pass (about a minute in), and this file often runs
    // first. Without them `workspace_id = $1` looks selective although every row shares the one workspace, so the visibility
    // predicate's semi-joins scan the whole workspace once per outer row: an evidenceLinks read grew to 1–10 s as the file added
    // rows and timed the test out (#1850). Fresh statistics give the planner the real row counts.
    await sql(`analyze ${VISIBILITY_TABLES.join(', ')}`);
  });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle, validationQueueClock: () => clock });
    await app.ready();
    admin = await person('admin');
    user = await person('user');
    manager = await person('developer');
    gateDecider = await person('developer');
    reader = await person('developer');
    owner = await person('developer');
    await sql(
      `insert into permission.permission_grants (workspace_id, actor_id, capability, managed_system_id, granted_by_actor_id) values ($1, $2, 'lifecycle.round.manage', null, $3)`,
      [WORKSPACE_ID, manager.id, admin.id],
    );
    await sql(
      `insert into permission.permission_grants (workspace_id, actor_id, capability, managed_system_id, granted_by_actor_id) values ($1, $2, 'lifecycle.project.manage', null, $3)`,
      [WORKSPACE_ID, owner.id, admin.id],
    );
    await sql(
      `insert into permission.permission_grants (workspace_id, actor_id, capability, managed_system_id, granted_by_actor_id) values ($1, $2, $3, null, $4)`,
      [WORKSPACE_ID, gateDecider.id, LIFECYCLE_GATE_PERMISSION, admin.id],
    );
    systemA = (await sql("select id from core.actors where workspace_id = $1 and external_id = 'system'", [WORKSPACE_ID])).rows[0].id as string;
    systemB = (
      await sql(`insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type) values ($1,$2,$3,$2,'user','system') returning id`, [WORKSPACE_ID, `${TAG}-system-b`, `${TAG}-system-b@local`])
    ).rows[0].id as string;
    actorIds.push(systemB);
    vendorId = await catalog('vendor', `${TAG}-v`);
    workerA = await issueServiceToken(systemA, ['validation.worker']);
    workerB = await issueServiceToken(systemB, ['validation.worker']);
    noScopeToken = await issueServiceToken(systemA, ['lifecycle.round.manage']);
    await act('excerptAccessSet', { sourceOwner: SOURCE, actorId: reader.id, allowed: true });
  }, 60_000);

  afterAll(async () => {
    const owned = `(select id from log_lifecycle.execution_request where requested_by_actor_id = any($1) or workspace_id = $2)`;
    // The excerpt table refuses every DELETE (guard trigger): fixtures are removed with the trigger off, like development_event below.
    const cleaner = await migrate.pool.connect();
    try {
      await cleaner.query('begin');
      await cleaner.query('alter table log_lifecycle.rule_result_excerpt disable trigger rule_result_excerpt_no_delete');
      await cleaner.query('delete from log_lifecycle.rule_result_excerpt where workspace_id = $1', [WORKSPACE_ID]);
      await cleaner.query('alter table log_lifecycle.rule_result_excerpt enable trigger rule_result_excerpt_no_delete');
      await cleaner.query('commit');
    } catch (error) {
      await cleaner.query('rollback');
      throw error;
    } finally {
      cleaner.release();
    }
    // The evidence side table is append-only (guard trigger): fixtures go with the trigger off, before their rule results.
    const evidenceCleaner = await migrate.pool.connect();
    try {
      await evidenceCleaner.query('begin');
      await evidenceCleaner.query('alter table log_lifecycle.rule_result_evidence disable trigger rule_result_evidence_append_only');
      await evidenceCleaner.query('delete from log_lifecycle.rule_result_evidence where workspace_id = $1', [WORKSPACE_ID]);
      await evidenceCleaner.query('alter table log_lifecycle.rule_result_evidence enable trigger rule_result_evidence_append_only');
      await evidenceCleaner.query('commit');
    } catch (error) {
      await evidenceCleaner.query('rollback');
      throw error;
    } finally {
      evidenceCleaner.release();
    }
    if (foreignWorkspaceId) {
      const foreign = await migrate.pool.connect();
      try {
        await foreign.query('begin');
        await foreign.query('alter table log_lifecycle.rule_result_evidence disable trigger rule_result_evidence_append_only');
        for (const table of ['rule_result_evidence', 'rule_result', 'execution_attempt', 'execution_request', 'validation_round']) {
          await foreign.query(`delete from log_lifecycle.${table} where workspace_id = $1`, [foreignWorkspaceId]);
        }
        await foreign.query('alter table log_lifecycle.rule_result_evidence enable trigger rule_result_evidence_append_only');
        await foreign.query('commit');
      } catch (error) {
        await foreign.query('rollback');
        throw error;
      } finally {
        foreign.release();
      }
      await sql('delete from log_lifecycle.development_project where workspace_id = $1', [foreignWorkspaceId]);
    }
    await sql(`delete from log_lifecycle.rule_result where workspace_id = $1`, [WORKSPACE_ID]);
    await sql(`delete from log_lifecycle.execution_attempt where request_id in ${owned}`, [actorIds, WORKSPACE_ID]);
    await sql(`delete from log_lifecycle.execution_request where id in ${owned}`, [actorIds, WORKSPACE_ID]);
    await sql('delete from log_lifecycle.excerpt_reader where workspace_id = $1', [WORKSPACE_ID]);
    await sql('delete from log_lifecycle.queue_settings where workspace_id = $1', [WORKSPACE_ID]);
    const client = await migrate.pool.connect();
    try {
      await client.query('begin');
      await client.query('alter table log_lifecycle.gate_decision disable trigger gate_decision_append_only');
      await client.query('delete from log_lifecycle.gate_decision where actor_id = $1', [gateDecider.id]);
      await client.query('alter table log_lifecycle.gate_decision enable trigger gate_decision_append_only');
      await client.query('alter table log_lifecycle.development_event disable trigger development_event_append_only');
      await client.query('delete from log_lifecycle.development_event where actor_id = any($1)', [actorIds]);
      await client.query('alter table log_lifecycle.development_event enable trigger development_event_append_only');
      await client.query('delete from log_lifecycle.validation_round where created_by = any($1)', [actorIds]);
      await client.query('delete from log_lifecycle.development_project where created_by = any($1)', [actorIds]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    await sql('delete from knowledge.software_version where workspace_id = $1 and created_by = any($2)', [WORKSPACE_ID, actorIds]);
    await sql('delete from knowledge.equipment_model where workspace_id = $1 and created_by = any($2)', [WORKSPACE_ID, actorIds]);
    await sql('delete from knowledge.vendor where workspace_id = $1 and created_by = any($2)', [WORKSPACE_ID, actorIds]);
    await sql('delete from core.api_tokens where workspace_id = $1 and (created_by = any($2) or actor_id = any($2))', [WORKSPACE_ID, actorIds]);
    for (const [table, column] of [
      ['core.idempotency_keys', 'actor_id'],
      ['core.audit_log', 'actor_id'],
      ['permission.permission_grants', 'actor_id'],
      ['core.sessions', 'actor_id'],
      ['core.actors', 'id'],
    ]) {
      await sql(`delete from ${table} where ${column} = any($1)`, [actorIds]);
    }
    if (foreignWorkspaceId) await sql('delete from core.workspaces where id = $1', [foreignWorkspaceId]);
    await app?.close();
    await dbHandle?.close();
    await migrate?.close();
  });

  describe('screen projections (#1447)', () => {
    it('returns the current queue settings and a server timestamp to a reader', async () => {
      await sql('insert into log_lifecycle.queue_settings (workspace_id, run_window, immediate_limit, updated_by) values ($1,$2::jsonb,3,$3)', [WORKSPACE_ID, JSON.stringify({ timezone: 'UTC', weekday: { fromHour: 1, toHour: 2 }, weekendAllDay: false }), admin.id]);
      const result = await read('queueStatus', {}, user);
      expect(result.data).toMatchObject({ runWindow: { timezone: 'UTC', weekday: { fromHour: 1, toHour: 2 }, weekendAllDay: false }, immediateLimit: 3 });
      expect(Number.isFinite(Date.parse(result.data.serverAt))).toBe(true);
      const stored = await sql('select immediate_limit from log_lifecycle.queue_settings where workspace_id = $1', [WORKSPACE_ID]);
      expect(stored.rows[0]?.immediate_limit).toBe(3);
    });
    it('projects current validation and request counts, sorts rule results before paging, and counts only required unchecked rules', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const modelBefore = await read('models', { filters: [{ id: 'id', op: 'in', value: [round.modelId] }] });
      expect(modelBefore.data.rows[0]).toMatchObject({ validation: 'queued', pendingRequests: 1 });
      const claimed = (await claim()).json();
      const saved = await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule('A', 'PASS'), rule('B', 'ERROR'), rule('C', 'NOT_CHECKED', false)]));
      expect(saved.statusCode).toBe(200);
      const sorted = await read('ruleResults', { attemptId: claimed.attempt.id, pageSize: 1, sorting: [{ id: 'ruleId', desc: true }] });
      expect(sorted.data.rows.map((r: Row) => r.ruleId)).toEqual(['C']);
      expect(sorted.data.total).toBe(3);
      const detail = await read('requestDetail', { requestId: request.id });
      expect(detail.data).toMatchObject({ modelCode: expect.any(String), roundSeq: 1, softwareLabel: null });
      expect(detail.data.attempts[0]).toMatchObject({ requiredUnchecked: 1, verdict: 'incomplete' });
      const after = await read('models', { filters: [{ id: 'id', op: 'in', value: [round.modelId] }] });
      expect(after.data.rows[0]).toMatchObject({ validation: 'incomplete', pendingRequests: 0 });
      expect((await read('rounds', { projectId: round.projectId })).data.rows[0]).toMatchObject({ validation: 'incomplete', gateDecision: null });
    });
  });

  it.each([
    [{ kind: 'ap_deadbeef_abcdefghijklmnopqrst' }, 'kind'],
    [{ kind: 'validator', name: 'password=example' }, 'name'],
  ])('rejects secret-pattern worker identity on %s before claiming', async (worker, field) => {
    const { roundId } = await makeRound();
    const { id } = await makeRequest(roundId);
    const response = await post(workerA, '/claim', { worker });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'validation.failed', detail: {
      fields: [{ path: ['worker', field], code: 'secret_detected' }],
    } });
    expect(await requestRow(id)).toMatchObject({ state: 'queued', attempt_count: 0 });
    expect(await attempts(id)).toEqual([]);
  });

  it('returns the published workspace for a running attempt with no completed result yet', async () => {
    const { projectId, roundId } = await makeRound();
    await makeRequest(roundId);
    const claimed = await claim();
    expect(claimed.statusCode, claimed.body).toBe(200);
    const workspace = await read('roundWorkspace', { projectId }, user);
    expect(workspace.outcome).toBe('ok');
    expect(roundWorkspaceSchema.parse(workspace.data)).toMatchObject({
      project: { id: projectId, nextRoundSeq: null }, materials: { rows: [] },
      rounds: [{
        id: roundId, latestRequestCreatedAt: expect.any(String), latestAttempt: {
          id: claimed.json().attempt.id, outcome: 'running', endedAt: null, verdict: null,
        },
        latestCompletedVerdict: null, latestCompletedRequiredUnchecked: null,
        latestCompletedRequiredUncheckedSubject: null, vfSnapshot: null,
      }],
    });
  });

  it('denies the Lifecycle reads to a token without workspace.read', async () => {
    const { projectId, roundId } = await makeRound();
    const targets = {
      hierarchy: { op: 'children' }, models: {}, projectMaterials: { projectId },
      projectEvents: { projectId }, roundWorkspace: { projectId }, roundEvidence: { roundId },
    };
    for (const [name, params] of Object.entries(targets)) {
      expect(await read(name, params, user), name).toMatchObject({ outcome: 'ok' });
      expect(await read(name, params, user, workerA), name).toMatchObject({ outcome: 'forbidden', data: null });
    }
  });

  it('stores cleaned worker identity and displays it alongside the accepted result', async () => {
    const { projectId, roundId } = await makeRound();
    const { id } = await makeRequest(roundId);
    const response = await post(workerA, '/claim', { worker: { kind: 'validator', name: '  Worker\t One  ' } });
    expect(response.statusCode).toBe(200);
    expect(await attempts(id)).toMatchObject([{ worker_kind: 'validator', worker_name: 'Worker One' }]);
    const result = await post(workerA, `/requests/${id}/result`, {
      ...resultBody(response.json(), [rule('R1', 'PASS')]), executorVersion: '1.2',
    });
    expect(result.statusCode).toBe(200);
    expect(result.json().verdict).toBe('pass');
    const workspace = await read('roundWorkspace', { projectId });
    expect(workspace).toMatchObject({ outcome: 'ok', data: { project: { id: projectId }, rounds: [{
      id: roundId, latestAttempt: { workerKind: 'validator', workerName: 'Worker One', executorVersion: '1.2', verdict: 'pass' },
      roundLogFiles: { roundId, seq: 1, rows: [] }, latestOpinions: [], vfSnapshot: null, ruleChanges: null,
    }] } });
  });

  it('reads workspace Gate availability for a granted human on a one-connection pool', async () => {
    const { projectId } = await makeRound();
    const who = await person('developer');
    await sql(
      `insert into permission.permission_grants (workspace_id, actor_id, capability, managed_system_id, granted_by_actor_id)
       values ($1, $2, $3, null, $4)`,
      [WORKSPACE_ID, who.id, LIFECYCLE_GATE_PERMISSION, admin.id],
    );
    const acquireTimeoutMs = 3000;
    const single = createDb(APP_URL, { budgets: {
      poolMax: 1, acquireTimeoutMs, statementTimeoutMs: 30_000, lockTimeoutMs: 10_000, idleInTransactionTimeoutMs: 30_000,
    } });
    try {
      const singleApp = await buildServer({ config: loadConfig(), dbHandle: single });
      try {
        const response = await singleApp.inject({
          method: 'POST', url: '/api/v1/menu-query', headers: cookieHeader(who.cookie),
          payload: { endpoint: 'logLifecycle.roundWorkspace', context: {}, params: { projectId } },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json<Answer>()).toMatchObject({ outcome: 'ok', data: {
          project: { id: projectId, gateAvailability: { allowed: true, reasons: [] } },
        } });
      } finally {
        await singleApp.close();
      }
    } finally {
      await single.close();
    }
  });

  it('keeps the previous completed verdict in a workspace response with a newer running attempt', async () => {
    const { projectId, roundId } = await makeRound();
    const first = await makeRequest(roundId);
    const completed = (await claim()).json();
    const saved = await post(workerA, `/requests/${first.id}/result`, resultBody(completed, [rule('R1', 'FAIL')]));
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ verdict: 'fail' });
    const newer = await makeRequest(roundId);
    const running = await claim();
    expect(running.statusCode, running.body).toBe(200);
    expect(running.json()).toMatchObject({ request: { id: newer.id } });

    expect(await read('roundWorkspace', { projectId })).toMatchObject({ outcome: 'ok', data: {
      project: { gateAvailability: { allowed: true, reasons: [] } },
      rounds: [{
        id: roundId, latestAttempt: { id: running.json().attempt.id, outcome: 'running', verdict: null }, latestCompletedVerdict: 'fail',
      }],
    } });
  });

  it.each([
    { name: 'mixed rule buckets', results: [
      rule('required-error', 'ERROR'), rule('required-not-checked', 'NOT_CHECKED'), rule('required-skipped', 'SKIPPED'),
      rule('optional-error', 'ERROR', false), rule('optional-not-checked', 'NOT_CHECKED', false),
      rule('optional-skipped', 'SKIPPED', false), rule('required-fail', 'FAIL'), rule('required-pass', 'PASS'),
    ], count: 3 },
    { name: 'no outstanding rules', results: [rule('required-pass', 'PASS')], count: 0 },
    { name: 'an empty accepted submission', results: [], count: 0 },
  ])('matches request detail required unchecked counts for $name', async ({ results, count }) => {
    const { projectId, roundId } = await makeRound();
    const { id: requestId } = await makeRequest(roundId);
    const claimed = (await claim()).json();
    const saved = await post(workerA, `/requests/${requestId}/result`, resultBody(claimed, results));
    expect(saved.statusCode, saved.body).toBe(200);

    const detail = await read('requestDetail', { requestId }, user);
    expect(detail).toMatchObject({ outcome: 'ok', data: { attempts: [{
      id: claimed.attempt.id, outcome: 'succeeded', requiredUnchecked: count,
    }] } });
    expect(await read('roundWorkspace', { projectId }, user)).toMatchObject({ outcome: 'ok', data: { rounds: [{
      id: roundId, latestCompletedVerdict: detail.data.attempts[0].verdict,
      latestCompletedRequiredUnchecked: detail.data.attempts[0].requiredUnchecked,
    }] } });
  });

  it('keeps the count and verdict on the same successful attempt through a newer queued, running and failed request', async () => {
    const { projectId, roundId } = await makeRound();
    const first = await makeRequest(roundId);
    const completed = (await claim()).json();
    const saved = await post(workerA, `/requests/${first.id}/result`, resultBody(completed, [rule('R1', 'SKIPPED')]));
    expect(saved.statusCode, saved.body).toBe(200);
    const newer = await makeRequest(roundId);
    const queued = await read('roundWorkspace', { projectId });
    const running = await claim();
    expect(running.statusCode, running.body).toBe(200);
    const { request, attempt } = running.json();
    expect(request.id).toBe(newer.id);
    const claimed = await read('roundWorkspace', { projectId });
    const failed = await post(workerA, `/requests/${newer.id}/fail`, { attemptNo: attempt.attemptNo });
    expect(failed.statusCode, failed.body).toBe(200);
    const ended = await read('roundWorkspace', { projectId });

    expect(queued.data.rounds[0].latestAttempt).toMatchObject({ id: completed.attempt.id, outcome: 'succeeded' });
    expect(claimed.data.rounds[0].latestAttempt).toMatchObject({ id: attempt.id, outcome: 'running' });
    expect(ended.data.rounds[0].latestAttempt).toMatchObject({ id: attempt.id, outcome: 'failed' });
    for (const [state, response] of Object.entries({ queued, running: claimed, failed: ended })) {
      expect(response, state).toMatchObject({ outcome: 'ok', data: { rounds: [{
        id: roundId, latestCompletedVerdict: 'incomplete', latestCompletedRequiredUnchecked: 1,
      }] } });
    }
  });

  it('returns a null required unchecked count without a successful attempt', async () => {
    const { projectId, roundId } = await makeRound();
    await makeRequest(roundId);
    const running = await claim();
    expect(running.statusCode, running.body).toBe(200);
    expect(await read('roundWorkspace', { projectId })).toMatchObject({ outcome: 'ok', data: { rounds: [{
      id: roundId, latestAttempt: { id: running.json().attempt.id, outcome: 'running' },
      latestCompletedVerdict: null, latestCompletedRequiredUnchecked: null,
    }] } });
  });

  it.each(['admitted', 'absent'] as const)('workspace count and subject match the admitted Round detail (%s)', async state => {
    const { projectId, roundId } = await makeRound();
    if (state === 'admitted') {
      const { id } = await makeRequest(roundId);
      const claimed = (await claim()).json();
      const saved = await post(workerA, `/requests/${id}/result`, resultBody(claimed, [rule('R1', 'ERROR')]));
      expect(saved.statusCode, saved.body).toBe(200);
    }
    const round = await read('roundDetail', { roundId }, user);
    expect(round).toMatchObject({ outcome: 'ok', data: { id: roundId } });
    const basis = round.data.gateAvailability.basis;
    const workspace = await read('roundWorkspace', { projectId }, user);
    if (state === 'absent') {
      expect(basis.decisiveAttemptId).toBeNull();
      expect(workspace).toMatchObject({ outcome: 'ok', data: { rounds: [{
        id: roundId, latestCompletedRequiredUnchecked: null, latestCompletedRequiredUncheckedSubject: null,
      }] } });
      return;
    }
    const subject = basis.attempts.find((item: { attemptId: string }) => item.attemptId === basis.decisiveAttemptId);
    expect(subject).toBeDefined();
    const { requestId, attemptId } = subject;
    const detail = await read('requestDetail', { requestId }, user);
    expect(detail).toMatchObject({ outcome: 'ok', data: { id: requestId, roundId, attempts: [
      { id: attemptId, outcome: 'succeeded', requiredUnchecked: 1 },
    ] } });
    expect(workspace).toMatchObject({ outcome: 'ok', data: { rounds: [{
      id: roundId, latestCompletedRequiredUnchecked: detail.data.attempts[0].requiredUnchecked,
      latestCompletedRequiredUncheckedSubject: { requestId, attemptId },
    }] } });
  });

  it('conceals a completed count when the Round pinned software is restricted but the project stays visible', async () => {
    const modelId = await catalog('equipment_model', `${TAG}-m${n++}`, { vendor_id: vendorId });
    const { rows: [software] } = await sql(
      `insert into knowledge.software_version (workspace_id, model_id, version_label, version_key, name, created_by, updated_by)
       values ($1, $2, '1.0', '1.0', '1.0', $3, $3) returning id`,
      [WORKSPACE_ID, modelId, admin.id],
    );
    const created = await act('projectCreate', { modelId, softwareId: software.id, kind: 'new', ownerActorId: owner.id });
    expect(created.outcome, JSON.stringify(created)).toBe('ok');
    const projectId = created.data.projectId as string;
    const opened = await act('roundOpen', { projectId, sampleSet: SAMPLE() });
    expect(opened.outcome, JSON.stringify(opened)).toBe('ok');
    const roundId = opened.data.roundId as string;
    const { id: requestId } = await makeRequest(roundId);
    const claimed = (await claim()).json();
    const saved = await post(workerA, `/requests/${requestId}/result`, resultBody(claimed, [rule('R1', 'ERROR')]));
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await act('roundClose', { id: roundId }, { expectedVersion: '1' })).outcome).toBe('ok');
    expect((await act('projectUpdate', { id: projectId, softwareId: null }, { expectedVersion: '1' })).outcome).toBe('ok');

    const visible = await read('roundWorkspace', { projectId }, user);
    await sql("update knowledge.software_version set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [software.id]);
    expect(await read('roundWorkspace', { projectId }, user)).toMatchObject({
      outcome: 'ok', data: { project: { id: projectId }, rounds: [] },
    });
    expect(await read('roundDetail', { roundId }, user)).toMatchObject({ outcome: 'ok', data: null });
    expect(await read('requestDetail', { requestId }, user)).toMatchObject({ outcome: 'ok', data: null });
    expect(await read('ruleResults', { attemptId: claimed.attempt.id }, user)).toMatchObject({
      outcome: 'ok', data: { total: 0, rows: [] },
    });
    expect(visible).toMatchObject({ outcome: 'ok', data: { rounds: [{ id: roundId, latestCompletedRequiredUnchecked: 1 }] } });
    expect(visible.data.rounds[0]).toHaveProperty('latestCompletedRequiredUncheckedSubject', { requestId, attemptId: claimed.attempt.id });
  });

  it.each([
    { name: 'pass', result: 'PASS', moveStage: false, allowed: true },
    { name: 'fail', result: 'FAIL', moveStage: false, allowed: true },
    { name: 'stage mismatch', result: 'PASS', moveStage: true, allowed: false },
  ])('agrees with the Round Detail Gate for $name', async ({ result, moveStage, allowed }) => {
    const { projectId, roundId, projectVersion } = await makeRound();
    const { id } = await makeRequest(roundId);
    const claimed = (await claim()).json();
    const saved = await post(workerA, `/requests/${id}/result`, resultBody(claimed, [rule('R1', result)]));
    expect(saved.statusCode, saved.body).toBe(200);
    if (moveStage) {
      await approveKickoff(roundId, projectVersion);
    }

    const workspace = await read('roundWorkspace', { projectId });
    const detail = await read('roundDetail', { roundId });
    expect(detail.outcome).toBe('ok');
    const decisions: Record<string, { allowed: boolean }> = detail.data.gateAvailability.decisions;
    expect(Object.values(decisions).some(decision => decision.allowed)).toBe(allowed);
    expect(workspace).toMatchObject({ outcome: 'ok', data: { project: { gateAvailability: { allowed } } } });
  });

  it('reports a blocked Gate on an open Round without a VF snapshot', async () => {
    const { projectId, roundId, projectVersion } = await makeRound();
    const { id } = await makeRequest(roundId);
    const claimed = (await claim()).json();
    const saved = await post(workerA, `/requests/${id}/result`, resultBody(claimed, [rule('R1', 'PASS')]));
    expect(saved.statusCode).toBe(200);
    await approveKickoff(roundId, projectVersion);
    expect(await read('roundWorkspace', { projectId })).toMatchObject({ outcome: 'ok', data: {
      project: { gateAvailability: { allowed: false, reasons: ['round_stage_mismatch'] } },
      rounds: [{ id: roundId, vfSnapshot: null, latestCompletedVerdict: 'pass' }],
    } });
  });

  it('conceals hidden and foreign projects in roundWorkspace', async () => {
    const { projectId, modelId } = await makeRound();
    await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
    if (!foreignWorkspaceId) {
      foreignWorkspaceId = randomUUID();
      await sql('insert into core.workspaces (id, name) values ($1, $2)', [foreignWorkspaceId, `${TAG}-foreign`]);
    }
    const foreignId = randomUUID();
    await sql(`insert into log_lifecycle.development_project
      (id, workspace_id, model_id, kind, owner_actor_id, created_by, updated_by)
      values ($1, $2, $3, 'new', $4, $4, $4)`, [foreignId, foreignWorkspaceId, randomUUID(), admin.id]);
    for (const id of [projectId, foreignId, randomUUID()]) {
      expect(await read('roundWorkspace', { projectId: id }, user)).toMatchObject({ outcome: 'ok', data: null });
    }
  });

  it('reports nextRoundSeq for Round managers across hidden Rounds and returns null for viewers', async () => {
    const modelId = await catalog('equipment_model', `${TAG}-m${n++}`, { vendor_id: vendorId });
    const { rows: [sw] } = await sql(
      `insert into knowledge.software_version (workspace_id, model_id, version_label, version_key, name, created_by, updated_by)
       values ($1, $2, '1.0', '1.0', '1.0', $3, $3) returning id`,
      [WORKSPACE_ID, modelId, admin.id],
    );
    const created = await act('projectCreate', { modelId, softwareId: sw.id, kind: 'new', ownerActorId: owner.id });
    expect(created.outcome, JSON.stringify(created)).toBe('ok');
    const projectId = created.data.projectId as string;
    const r1 = await act('roundOpen', { projectId, sampleSet: SAMPLE() });
    expect(r1.outcome, JSON.stringify(r1)).toBe('ok');
    expect((await act('roundClose', { id: r1.data.roundId }, { expectedVersion: '1' })).outcome).toBe('ok');
    expect((await act('projectUpdate', { id: projectId, softwareId: null }, { expectedVersion: '1' })).outcome).toBe('ok');
    await sql("update knowledge.software_version set access_mode = 'restricted', row_version = row_version + 1 where id = $1", [sw.id]);

    // Round 1 is hidden: visible rounds is empty, yet the next allocated sequence is 2.
    expect(await read('roundWorkspace', { projectId }, manager)).toMatchObject({
      outcome: 'ok', data: { project: { id: projectId, nextRoundSeq: 2 }, rounds: [] },
    });
    expect(await read('roundWorkspace', { projectId }, user)).toMatchObject({
      outcome: 'ok', data: { project: { id: projectId, nextRoundSeq: null }, rounds: [] },
    });

    const r2 = await act('roundOpen', { projectId, sampleSet: SAMPLE() }, { who: manager });
    expect(r2).toMatchObject({ outcome: 'ok', data: { seq: 2 } });
    expect((await act('roundClose', { id: r2.data.roundId }, { who: manager, expectedVersion: '1' })).outcome).toBe('ok');

    // Only Round 2 is visible (count + 1 = 2), while max(seq) + 1 = 3.
    const workspace = await read('roundWorkspace', { projectId }, manager);
    expect(workspace).toMatchObject({
      outcome: 'ok', data: { project: { id: projectId, nextRoundSeq: 3 }, rounds: [{ id: r2.data.roundId, seq: 2 }] },
    });
    expect(await read('roundWorkspace', { projectId }, user)).toMatchObject({
      outcome: 'ok', data: { project: { id: projectId, nextRoundSeq: null }, rounds: [{ id: r2.data.roundId, seq: 2 }] },
    });
    const r3 = await act('roundOpen', { projectId, sampleSet: SAMPLE() }, { who: manager });
    expect(r3).toMatchObject({ outcome: 'ok', data: { seq: workspace.data.project.nextRoundSeq } });
  });

  it('compares consecutive Rounds by rule and counts only FAIL evidence', async () => {
    const { projectId, roundId } = await makeRound();
    const first = await makeRequest(roundId);
    const firstClaim = (await claim()).json();
    const sample = firstClaim.request.sampleSet.files[0];
    const location = (line: number) => ({ fileRef: sample.fileRef, fileSha256: sample.sha256, line });
    const finish = (id: string, claimed: Parameters<typeof resultBody>[0], results: Row[]) =>
      post(workerA, `/requests/${id}/result`, resultBody(claimed, results));
    expect((await finish(first.id, firstClaim, [
      rule('same', 'FAIL', true, { evidence: [location(1), location(2)] }),
      rule('resolved', 'FAIL', true, { evidence: [location(3)] }),
    ])).statusCode).toBe(200);
    expect((await act('roundClose', { id: roundId }, { expectedVersion: '1' })).outcome).toBe('ok');
    const nextRound = await act('roundOpen', { projectId, sampleSet: SAMPLE() });
    const nextId = nextRound.data.roundId as string;
    const second = await makeRequest(nextId);
    const secondClaim = (await claim()).json();
    expect((await finish(second.id, secondClaim, [
      rule('same', 'FAIL', true, { evidence: [location(1)] }),
      rule('new', 'FAIL', true, { evidence: [location(4), location(5)] }),
      rule('ignored', 'PASS', true, { evidence: [location(6)] }),
    ])).statusCode).toBe(200);
    expect(await read('roundWorkspace', { projectId })).toMatchObject({ outcome: 'ok', data: { rounds: [
      { id: nextId, seq: 2, failureCount: 3, ruleChanges: [
        { ruleId: 'new', failDelta: 2 }, { ruleId: 'resolved', failDelta: -1 }, { ruleId: 'same', failDelta: -1 },
      ] },
      { id: roundId, seq: 1, failureCount: 3, ruleChanges: null },
    ] } });
  });

  describe('unclaimed execution profiles (#3524)', () => {
    let profile: string;
    const openWindow = { timezone: 'UTC', weekday: { fromHour: 0, toHour: 24 }, weekendAllDay: true };

    async function seedQueued(roundId: string, ref: string | null, ageSeconds = 601, delaySeconds = 0) {
      return (await sql(`
        insert into log_lifecycle.execution_request
          (workspace_id, round_id, requested_by_actor_id, idempotency_key, priority, request_digest, engine_profile_ref,
           created_at, updated_at, not_before)
        values ($1, $2, $3, $4, 1, $5, $6, now() - make_interval(secs => $7),
          now() - make_interval(secs => $7), now() + make_interval(secs => $8))
        returning id
      `, [WORKSPACE_ID, roundId, admin.id, randomUUID(), H('a'), ref, ageSeconds, delaySeconds])).rows[0].id as string;
    }

    async function status() {
      return (await read('queueStatus', {}, user)).data.unclaimedProfiles;
    }

    beforeEach(async () => {
      profile = `${TAG} VF ${n++}`;
      expect(await act('queueSettingsUpdate', { runWindow: openWindow, leaseSeconds: 300 })).toMatchObject({ outcome: 'ok' });
    });

    it('lists an old eligible request with no prior claim', async () => {
      const { roundId } = await makeRound();
      await seedQueued(roundId, profile);
      expect(await status()).toEqual([profile]);
    });

    it('suppresses the exact profile of a recent worker claim', async () => {
      const { roundId } = await makeRound();
      const id = await seedQueued(roundId, profile, 900);
      await seedQueued(roundId, profile);
      const claimed = await post(workerA, '/claim', { engineProfiles: [profile] });
      expect(claimed.statusCode, claimed.body).toBe(200);
      expect(claimed.json().request.id).toBe(id);
      expect(await status()).toEqual([]);
    });

    // A request of the profile that failed after its worker started it `minutesAgo` minutes ago: no lease left, only the attempt remains.
    async function seedFinishedAttempt(roundId: string, minutesAgo: number) {
      await sql(`
        with historical_request as (
          insert into log_lifecycle.execution_request
            (workspace_id, round_id, requested_by_actor_id, idempotency_key, priority, request_digest,
             engine_profile_ref, state, attempt_count, created_at, updated_at, ended_at)
          values ($1, $2, $3, $4, 1, $5, $6, 'failed', 1, now() - make_interval(mins => $8 + 1), now(), now())
          returning id
        )
        insert into log_lifecycle.execution_attempt
          (workspace_id, request_id, attempt_no, worker_actor_id, input_manifest_digest, outcome, started_at, ended_at)
        select $1, id, 1, $7, $5, 'failed', now() - make_interval(mins => $8), now() from historical_request
      `, [WORKSPACE_ID, roundId, admin.id, randomUUID(), H('a'), profile, systemA, minutesAgo]);
    }

    it('suppresses the profile while the most recent finished claim is inside the lookback', async () => {
      const { roundId } = await makeRound();
      await seedQueued(roundId, profile);
      await seedFinishedAttempt(roundId, 9);
      expect(await status()).toEqual([]);
    });

    it('lists the profile again after the most recent claim ages out', async () => {
      const { roundId } = await makeRound();
      await seedQueued(roundId, profile);
      await seedFinishedAttempt(roundId, 11);
      expect(await status()).toEqual([profile]);
    });

    it('stays quiet while a worker holds a live lease on the profile, but not once the lease is gone', async () => {
      const { roundId } = await makeRound();
      await seedQueued(roundId, profile);
      // A long run: the attempt started before the lookback but the lease is still being renewed.
      const seedLeased = async (leaseSeconds: number) => sql(`
        with leased as (
          insert into log_lifecycle.execution_request
            (workspace_id, round_id, requested_by_actor_id, idempotency_key, priority, request_digest, engine_profile_ref,
             state, attempt_count, claimed_by_actor_id, lease_expires_at, created_at, updated_at)
          values ($1, $2, $3, $4, 1, $5, $6, 'claimed', 1, $7, now() + make_interval(secs => $8),
            now() - interval '40 minutes', now())
          returning id
        )
        insert into log_lifecycle.execution_attempt
          (workspace_id, request_id, attempt_no, worker_actor_id, input_manifest_digest, started_at)
        select $1, id, 1, $7, $5, now() - interval '30 minutes' from leased
      `, [WORKSPACE_ID, roundId, admin.id, randomUUID(), H('a'), profile, systemA, leaseSeconds]);
      await seedLeased(120);
      expect(await status()).toEqual([]);
      await sql(`update log_lifecycle.execution_request set lease_expires_at = now() - interval '1 minute', row_version = row_version + 1
        where workspace_id = $1 and engine_profile_ref = $2 and state = 'claimed'`, [WORKSPACE_ID, profile]);
      expect(await status()).toEqual([profile]);
    });

    it('allows a new request time to be claimed', async () => {
      await seedQueued((await makeRound()).roundId, profile, 450);
      expect(await status()).toEqual([]);
    });

    it('suppresses a request outside the run window', async () => {
      expect(await act('queueSettingsUpdate', { runWindow: { ...openWindow, weekday: { fromHour: 0, toHour: 0 }, weekendAllDay: false } })).toMatchObject({ outcome: 'ok' });
      await seedQueued((await makeRound()).roundId, profile);
      expect(await status()).toEqual([]);
    });

    it('suppresses a request before its due time', async () => {
      await seedQueued((await makeRound()).roundId, profile, 900, 300);
      expect(await status()).toEqual([]);
    });

    it('suppresses a request whose round is closed', async () => {
      const { roundId } = await makeRound();
      await seedQueued(roundId, profile);
      expect((await act('roundClose', { id: roundId }, { expectedVersion: '1' })).outcome).toBe('ok');
      expect(await status()).toEqual([]);
    });

    it('does not disclose the profile of a Round the viewer cannot see', async () => {
      const { roundId, modelId } = await makeRound();
      await seedQueued(roundId, profile);
      expect(await status()).toEqual([profile]);
      await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
      expect(await status()).toEqual([]);
    });

    it('excludes unprofiled requests', async () => {
      await seedQueued((await makeRound()).roundId, null);
      expect(await status()).toEqual([]);
    });

    it('compares profile case and whitespace exactly', async () => {
      const { roundId } = await makeRound();
      await seedQueued(roundId, profile);
      const claimed = await post(workerA, '/claim', { engineProfiles: [profile] });
      expect(claimed.statusCode, claimed.body).toBe(200);
      await seedQueued(roundId, profile.toLowerCase());
      await seedQueued(roundId, ` ${profile} `);
      const result = await status();
      expect(result).toHaveLength(2);
      expect(result).toEqual(expect.arrayContaining([profile.toLowerCase(), ` ${profile} `]));
    });

    it('caps distinct profiles and keeps the longest waits first', async () => {
      const { roundId } = await makeRound();
      await Promise.all(Array.from({ length: 51 }, (_, index) => seedQueued(roundId, `${profile}-${index}`, 1_200 - 10 * index)));
      await seedQueued(roundId, `${profile}-0`, 1_201);
      expect(await status()).toEqual(Array.from({ length: 50 }, (_, index) => `${profile}-${index}`));
    });
  });

  describe('Round validation summaries (SER-25)', () => {
    async function summaries(round: Awaited<ReturnType<typeof makeRound>>, expected: string) {
      const models = await read('models', { filters: [{ id: 'id', op: 'in', value: [round.modelId] }] });
      const rounds = await read('rounds', { projectId: round.projectId });
      expect(models.data.rows[0].validation).toBe(expected);
      expect(rounds.data.rows[0].validation).toBe(expected);
    }

    it('keeps the completed verdict after a newer request is cancelled without an attempt', async () => {
      const round = await makeRound();
      const first = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      expect((await post(workerA, `/requests/${first.id}/result`, resultBody(claimed, [rule('SYN-PASS', 'PASS')]))).statusCode).toBe(200);
      const second = await makeRequest(round.roundId);
      await summaries(round, 'queued');
      expect((await act('requestCancel', { id: second.id, reason: 'synthetic cancellation' }, { expectedVersion: second.version })).outcome).toBe('ok');
      await summaries(round, 'pass');
    });

    it('uses the last completed successful attempt when priority reverses request order', async () => {
      const round = await makeRound();
      const first = await makeRequest(round.roundId, { priority: 0 });
      const second = await makeRequest(round.roundId, { priority: 2 });
      const high = (await claim()).json();
      expect(high.request.id).toBe(second.id);
      expect((await post(workerA, `/requests/${second.id}/result`, resultBody(high, [rule('SYN-FAIL', 'FAIL')]))).statusCode).toBe(200);
      const low = (await claim()).json();
      expect(low.request.id).toBe(first.id);
      expect((await post(workerA, `/requests/${first.id}/result`, resultBody(low, [rule('SYN-PASS', 'PASS')]))).statusCode).toBe(200);
      await summaries(round, 'pass');
    });
    it('uses completion order when two workers finish in the reverse of their start order', async () => {
      const round = await makeRound();
      const first = await makeRequest(round.roundId);
      const older = (await claim()).json();
      const second = await makeRequest(round.roundId);
      const newer = (await claim(workerB)).json();
      expect(newer.request.id).toBe(second.id);
      expect((await post(workerB, `/requests/${second.id}/result`, resultBody(newer, [rule('SYN-FAIL', 'FAIL')]))).statusCode).toBe(200);
      expect((await post(workerA, `/requests/${first.id}/result`, resultBody(older, [rule('SYN-PASS', 'PASS')]))).statusCode).toBe(200);
      await summaries(round, 'pass');
    });
  });

  describe('register and cancel (human side)', () => {
    it('registers a request on an open round with the right, audits it, and lists it', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId, { priority: 2 }, manager);
      const row = await requestRow(request.id);
      expect(row).toMatchObject({ state: 'queued', priority: 2, immediate: false, attempt_count: 0, max_attempts: 3, round_id: round.roundId, requested_by_actor_id: manager.id });
      expect(row.request_digest).toMatch(/^[0-9a-f]{64}$/);
      const events = await audit(request.id);
      expect(events.map((e) => e.event_type)).toEqual(['lifecycle.request.created']);
      expect(events[0]?.detail).toEqual({ roundId: round.roundId, priority: 2, immediate: false, maxAttempts: 3 });

      const list = await read('requests', { roundId: round.roundId });
      expect(list.outcome).toBe('ok');
      expect(list.data.rows.map((r: Row) => r.id)).toEqual([request.id]);
      expect(list.data.rows[0]).toMatchObject({ state: 'queued', priority: 2, immediate: false, modelId: round.modelId, latestVerdict: null });
      const detail = await read('requestDetail', { requestId: request.id });
      expect(detail.data).toMatchObject({ id: request.id, attempts: [], round: { id: round.roundId, status: 'open', sourceOwner: SOURCE } });
    });

    it.each([
      ['a user without the right', () => user],
      ['a developer without the right', () => reader],
    ])('refuses %s', async (_label, who) => {
      const round = await makeRound();
      const a = await act('requestCreate', { roundId: round.roundId, priority: 1 }, { who: who() });
      expect(a.outcome).toBe('forbidden');
    });

    it('refuses an unknown round, a closed round and a foreign-workspace id; validates priority', async () => {
      expect(fe(await act('requestCreate', { roundId: randomUUID(), priority: 1 }))).toEqual(['roundId:not_found']);
      const round = await makeRound();
      expect(fe(await act('requestCreate', { roundId: round.roundId, priority: 3 }))).toEqual(['priority:malformed']);
      expect(fe(await act('requestCreate', { roundId: round.roundId }))).toEqual(['priority:required']);
      const closed = await act('roundClose', { id: round.roundId }, { expectedVersion: '1' });
      expect(closed.outcome).toBe('ok');
      expect(fe(await act('requestCreate', { roundId: round.roundId, priority: 1 }))).toEqual(['roundId:round_closed']);
    });

    it('a token carrying lifecycle.round.manage registers a request; the audit row names the token', async () => {
      const round = await makeRound();
      const a = await act('requestCreate', { roundId: round.roundId, priority: 0 }, { token: noScopeToken });
      expect(a.outcome, JSON.stringify(a)).toBe('ok');
      const [created] = await audit(a.data.requestId);
      expect(created?.actor_id).toBe(systemA);
      expect(created?.detail.api_token_id).toEqual(expect.any(String));
    });

    it('cancels a queued request, keeps the state final, and refuses a stale version', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const stale = await act('requestCancel', { id: request.id, reason: 'no longer needed' }, { expectedVersion: '99' });
      expect(stale.outcome).toBe('conflict');
      const ok = await act('requestCancel', { id: request.id, reason: 'no longer needed' }, { expectedVersion: request.version });
      expect(ok.outcome).toBe('ok');
      expect(ok.data).toEqual({ requestId: request.id, version: '2' });
      expect(ok.version).toBe('2');
      expect((await requestRow(request.id)).row_version).toBe(2);
      expect(await requestRow(request.id)).toMatchObject({ state: 'cancelled', cancel_reason: 'no longer needed' });
      const again = await act('requestCancel', { id: request.id, reason: 'again' }, { expectedVersion: ok.version as string });
      expect(fe(again)).toEqual(['id:illegal_transition']);
      expect(fe(await act('requestCancel', { id: request.id, reason: '  ' }, { expectedVersion: ok.version as string }))).toEqual(['reason:required']);
      expect((await audit(request.id)).map((e) => e.event_type)).toEqual(['lifecycle.request.created', 'lifecycle.request.cancelled']);
    });

    it('a cancelled claimed request loses its lease: the worker next call is lease_lost', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      expect(claimed.request.id).toBe(request.id);
      const c = await act('requestCancel', { id: request.id, reason: 'stop' }, { expectedVersion: String((await requestRow(request.id)).row_version) });
      expect(c.outcome).toBe('ok');
      expect((await post(workerA, `/requests/${request.id}/heartbeat`, { attemptNo: 1 })).statusCode).toBe(409);
      const late = await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule('R1', 'PASS')]));
      expect(late.statusCode).toBe(409);
      expect(late.json().code).toBe('queue.lease_lost');
      expect((await attempts(request.id))[0]?.outcome).toBe('lease_expired');
    });
  });

  describe('restore', () => {
    async function cancelQueued(id: string, expectedVersion: string, reason?: string) {
      const answer = await act('requestCancel', { id, ...(reason === undefined ? {} : { reason }) }, { expectedVersion });
      expect(answer).toMatchObject({ outcome: 'ok', version: '2', data: { requestId: id, version: '2' } });
      return '2';
    }

    it('records queued cancellation and allows an omitted reason but rejects a blank reason', async () => {
      const { roundId } = await makeRound();
      const { id, version } = await makeRequest(roundId);
      expect(fe(await act('requestCancel', { id, reason: '  ' }, { expectedVersion: version }))).toEqual(['reason:required']);
      await cancelQueued(id, version);
      expect(await requestRow(id)).toMatchObject({ state: 'cancelled', cancelled_from: 'queued', cancel_reason: null });
    });

    it('requires the post-claim version and a reason, then records claimed cancellation and refuses restore', async () => {
      const { roundId } = await makeRound();
      const { id, version } = await makeRequest(roundId);
      expect((await claim()).json()).toMatchObject({ request: { id } });
      const claimedVersion = String((await requestRow(id)).row_version);
      expect(await act('requestCancel', { id }, { expectedVersion: version })).toMatchObject({ outcome: 'conflict', version: claimedVersion });
      expect(fe(await act('requestCancel', { id }, { expectedVersion: claimedVersion }))).toEqual(['reason:required']);
      const cancelled = await act('requestCancel', { id, reason: 'stop' }, { expectedVersion: claimedVersion });
      expect(cancelled).toMatchObject({ outcome: 'ok', version: '3', data: { requestId: id, version: '3' } });
      expect(cancelled.data).toEqual({ requestId: id, version: '3' });
      const before = await requestRow(id);
      expect(before.row_version).toBe(3);
      expect(before).toMatchObject({ state: 'cancelled', cancelled_from: 'claimed', cancel_reason: 'stop' });
      expect(fe(await act('requestRestore', { id }, { expectedVersion: '3' }))).toEqual(['id:illegal_transition']);
      expect(await requestRow(id)).toEqual(before);
      expect((await audit(id)).map((e) => e.event_type)).not.toContain('lifecycle.request.restored');
    });

    it('restores queue position, clears cancellation fields, and makes the original request claimable again', async () => {
      const { roundId } = await makeRound();
      const { id, version } = await makeRequest(roundId, { priority: 2, maxAttempts: 4 });
      const original = await requestRow(id);
      const cancelledVersion = await cancelQueued(id, version, 'sample replaced');
      expect(await requestRow(id)).toMatchObject({ cancelled_from: 'queued', cancel_reason: 'sample replaced', ended_at: expect.any(Date) });
      expect((await claim()).statusCode).toBe(204);
      await makeRequest(roundId, { priority: 2 });
      expect(await act('requestRestore', { id }, { expectedVersion: cancelledVersion })).toMatchObject({
        outcome: 'ok', data: { requestId: id, version: '3' }, version: '3',
      });
      expect(await requestRow(id)).toMatchObject({
        state: 'queued', cancelled_from: null, cancel_reason: null, ended_at: null, row_version: 3,
        attempt_count: original.attempt_count, created_at: original.created_at, priority: original.priority,
        not_before: original.not_before, max_attempts: original.max_attempts,
      });
      expect((await claim()).json()).toMatchObject({ request: { id } });
    });

    it('keeps the engine profile and needs no catalog entry', async () => {
      const { roundId } = await makeRound();
      const profile = 'VF stable', otherProfile = 'VF canary';
      expect((await act('queueSettingsUpdate', { engineProfiles: [profile, otherProfile] })).outcome).toBe('ok');
      const { id, version } = await makeRequest(roundId, { engineProfileRef: profile });
      const cancelledVersion = await cancelQueued(id, version);
      expect((await act('queueSettingsUpdate', { engineProfiles: [otherProfile] })).outcome).toBe('ok');
      expect(await act('requestRestore', { id }, { expectedVersion: cancelledVersion })).toMatchObject({ outcome: 'ok', version: '3' });
      expect(await requestRow(id)).toMatchObject({ state: 'queued', engine_profile_ref: profile });
      expect((await audit(id)).map((e) => e.event_type)).toEqual(['lifecycle.request.created', 'lifecycle.request.cancelled', 'lifecycle.request.restored']);
      const claimFor = (engineProfiles: string[]) => post(workerA, '/claim', { engineProfiles });
      expect((await claimFor([otherProfile])).statusCode).toBe(204);
      const claimed = await claimFor([profile]);
      expect(claimed.statusCode, claimed.body).toBe(200);
      expect(claimed.json().request.id).toBe(id);
    });

    it('refuses restore of a legacy cancellation with NULL provenance', async () => {
      const { roundId } = await makeRound();
      const { id } = await makeRequest(roundId);
      await dbHandle.pool.query("update log_lifecycle.execution_request set state = 'cancelled', ended_at = now(), row_version = row_version + 1 where id = $1", [id]);
      const before = await requestRow(id);
      expect(before).toMatchObject({ state: 'cancelled', cancelled_from: null });
      expect(fe(await act('requestRestore', { id }, { expectedVersion: '2' }))).toEqual(['id:illegal_transition']);
      expect(await requestRow(id)).toEqual(before);
      expect((await audit(id)).map((e) => e.event_type)).toEqual(['lifecycle.request.created']);
    });

    it('judges a stale version before state and rejects a second restore at the matching version', async () => {
      const { roundId } = await makeRound();
      const { id, version } = await makeRequest(roundId);
      const cancelledVersion = await cancelQueued(id, version);
      expect(await act('requestRestore', { id }, { expectedVersion: version })).toMatchObject({ outcome: 'conflict', version: cancelledVersion });
      expect((await act('requestRestore', { id }, { expectedVersion: cancelledVersion })).outcome).toBe('ok');
      expect(fe(await act('requestRestore', { id }, { expectedVersion: '3' }))).toEqual(['id:illegal_transition']);
    });

    it('refuses restore after the Round closes', async () => {
      const { roundId } = await makeRound();
      const { id, version } = await makeRequest(roundId);
      const cancelledVersion = await cancelQueued(id, version);
      expect((await act('roundClose', { id: roundId }, { expectedVersion: '1' })).outcome).toBe('ok');
      expect(fe(await act('requestRestore', { id }, { expectedVersion: cancelledVersion }))).toEqual(['roundId:round_closed']);
    });

    it('charges the original requester when a different manager restores an immediate request', async () => {
      const { roundId } = await makeRound();
      expect((await act('queueSettingsUpdate', { immediateLimit: 1 })).outcome).toBe('ok');
      const cancelled = await makeRequest(roundId, { immediate: true }, manager);
      const cancelledVersion = await cancelQueued(cancelled.id, cancelled.version);
      const replacement = await makeRequest(roundId, { immediate: true }, manager);
      const restore = () => act('requestRestore', { id: cancelled.id }, { expectedVersion: cancelledVersion });
      expect(fe(await restore())).toEqual(['immediate:queue.immediate_limit']);
      await cancelQueued(replacement.id, replacement.version);
      expect((await restore()).outcome).toBe('ok');
    });

    it('requires the Round manage right and hides an inaccessible Round', async () => {
      const { roundId, modelId } = await makeRound();
      const { id, version } = await makeRequest(roundId);
      const expectedVersion = await cancelQueued(id, version);
      for (const who of [user, reader]) {
        expect((await act('requestRestore', { id }, { who, expectedVersion })).outcome).toBe('forbidden');
      }
      await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
      expect((await act('requestRestore', { id }, { who: manager, expectedVersion })).outcome).toBe('not_found');
      expect(await requestRow(id)).toMatchObject({ state: 'cancelled', row_version: 2 });
    });

    it('treats a cancelled suite-subject request as missing', async () => {
      const id = randomUUID();
      const sample = SAMPLE();
      const digest = sampleManifestDigest(sample);
      // Suite item and run identities are external to the request table and have no cross-schema FK.
      await dbHandle.pool.query(
        `insert into log_lifecycle.execution_request (
          id, workspace_id, suite_run_item_id, suite_run_id, subject_sample_set, subject_sample_manifest_digest,
          priority, state, request_digest, requested_by_actor_id, idempotency_key, cancelled_from, ended_at
        ) values ($1, $2, $3, $4, $5, $6, 0, 'cancelled', $6, $7, $8, 'queued', now())`,
        [id, WORKSPACE_ID, randomUUID(), randomUUID(), sample, digest, admin.id, randomUUID()],
      );
      expect((await act('requestRestore', { id }, { expectedVersion: '1' })).outcome).toBe('not_found');
      expect(await requestRow(id)).toMatchObject({ state: 'cancelled', cancelled_from: 'queued', row_version: 1 });
    });

    it('restores with a token carrying lifecycle.round.manage', async () => {
      const { roundId } = await makeRound();
      const { id, version } = await makeRequest(roundId);
      const expectedVersion = await cancelQueued(id, version);
      expect(await act('requestRestore', { id }, { token: noScopeToken, expectedVersion })).toMatchObject({ outcome: 'ok', version: '3' });
    });

    it('replays the same receipt once and rejects a reused key for another id', async () => {
      const { roundId } = await makeRound();
      const { id, version } = await makeRequest(roundId);
      const other = await makeRequest(roundId);
      const expectedVersion = await cancelQueued(id, version);
      await cancelQueued(other.id, other.version);
      const opts = { expectedVersion, key: randomUUID() };
      const answer = { outcome: 'ok', version: '3', data: { requestId: id, version: '3' } };
      const original = await act('requestRestore', { id }, opts);
      expect(original).toMatchObject({ ...answer, replayed: false });
      expect(original.data).toEqual(answer.data);
      const replay = await act('requestRestore', { id }, opts);
      expect(replay).toMatchObject({ ...answer, replayed: true });
      expect(replay).toEqual({ ...original, replayed: true, correlationId: expect.any(String) });
      expect(await act('requestRestore', { id: other.id }, opts)).toMatchObject({ outcome: 'error', message: 'idempotency_key_reuse' });
      expect(await requestRow(id)).toMatchObject({ row_version: 3 });
      expect(await requestRow(other.id)).toMatchObject({ state: 'cancelled', row_version: 2 });
      expect((await audit(id)).filter((e) => e.event_type === 'lifecycle.request.restored')).toHaveLength(1);
    });

    it('records the restore in request audit history and keeps it outside the admin projection', async () => {
      const { roundId } = await makeRound();
      const { id, version } = await makeRequest(roundId);
      const expectedVersion = await cancelQueued(id, version);
      expect((await act('requestRestore', { id }, { expectedVersion })).outcome).toBe('ok');
      const trail = await audit(id);
      expect(trail.map((e) => e.event_type)).toEqual(['lifecycle.request.created', 'lifecycle.request.cancelled', 'lifecycle.request.restored']);
      expect(trail[2]).toEqual({ event_type: 'lifecycle.request.restored', subject_type: 'execution_request', actor_id: admin.id, detail: { roundId } });
      const { rows } = await dbHandle.pool.query(
        `select audit_id, total from core.platform_audit_events($1, null, $2, null, null, null, null, null, $3::jsonb, 'at', true, 200, 0)`,
        [WORKSPACE_ID, id, JSON.stringify(SHIPPED_AUDIT_ACTIONS)],
      );
      // An empty projection still answers one all-null row carrying `total`.
      expect(rows.filter((r) => r.audit_id !== null)).toEqual([]);
      expect(Number(rows[0]?.total ?? 0)).toBe(0);
    });
  });

  describe('immediate limit and run window', () => {
    it('allows five immediate requests per user (setting), refuses the sixth with queue.immediate_limit, frees a slot on cancel', async () => {
      const round = await makeRound();
      const made: { id: string; version: string }[] = [];
      for (let i = 0; i < 5; i += 1) made.push(await makeRequest(round.roundId, { immediate: true }, manager));
      const sixth = await act('requestCreate', { roundId: round.roundId, priority: 1, immediate: true }, { who: manager });
      expect(sixth.outcome).toBe('invalid');
      expect(fe(sixth)).toEqual(['immediate:queue.immediate_limit']);
      // Not immediate: no limit. Another user: own count.
      await makeRequest(round.roundId, {}, manager);
      await makeRequest(round.roundId, { immediate: true }, admin);
      const first = made[0] as { id: string; version: string };
      expect((await act('requestCancel', { id: first.id, reason: 'free a slot' }, { who: manager, expectedVersion: first.version })).outcome).toBe('ok');
      expect((await act('requestCreate', { roundId: round.roundId, priority: 1, immediate: true }, { who: manager })).outcome).toBe('ok');
    });

    it('the limit is the workspace setting, changed by an admin only and audited', async () => {
      const round = await makeRound();
      expect((await act('queueSettingsUpdate', { immediateLimit: 1 }, { who: manager })).outcome).toBe('forbidden');
      const set = await act('queueSettingsUpdate', { immediateLimit: 1 });
      expect(set.outcome, JSON.stringify(set)).toBe('ok');
      expect(set.data.changed).toEqual(['immediateLimit']);
      await makeRequest(round.roundId, { immediate: true }, manager);
      expect(fe(await act('requestCreate', { roundId: round.roundId, priority: 1, immediate: true }, { who: manager }))).toEqual(['immediate:queue.immediate_limit']);
      const events = await sql("select detail from core.audit_log where event_type = 'lifecycle.queue_settings.updated' and workspace_id = $1 order by created_at desc limit 1", [WORKSPACE_ID]);
      expect(events.rows[0]?.detail).toEqual({ changed: ['immediateLimit'] });
      expect(fe(await act('queueSettingsUpdate', { runWindow: { timezone: 'Nope/Zone' } }))).toEqual(['runWindow:malformed']);
    });

    it('returns an empty change list for the same setting and leaves the existing row and audit unchanged', async () => {
      expect((await act('queueSettingsUpdate', { immediateLimit: 2 })).outcome).toBe('ok');
      const input = { immediateLimit: 1 };
      const set = await act('queueSettingsUpdate', input);
      expect(set).toMatchObject({ outcome: 'ok', version: null, replayed: false });
      expect(set.data).toEqual({ changed: ['immediateLimit'] });
      const settings = async () => (await dbHandle.pool.query(
        'select immediate_limit, updated_at, updated_by from log_lifecycle.queue_settings where workspace_id = $1',
        [WORKSPACE_ID],
      )).rows;
      const settingsEvents = async () => (await audit(WORKSPACE_ID)).filter(e => e.event_type === 'lifecycle.queue_settings.updated');
      const before = await settings();
      const events = await settingsEvents();
      expect(before).toEqual([{ immediate_limit: 1, updated_at: expect.any(Date), updated_by: admin.id }]);
      expect(events.at(-1)?.detail).toEqual({ changed: ['immediateLimit'] });

      const unchanged = await act('queueSettingsUpdate', input);
      expect(unchanged).toMatchObject({ outcome: 'ok', version: null, replayed: false });
      expect(unchanged.data).toEqual({ changed: [] });
      expect(await settingsEvents()).toEqual(events);
      expect(await settings()).toEqual(before);
    });

    it('two concurrent first settings updates on a workspace without a row both survive', async () => {
      expect((await sql('select 1 from log_lifecycle.queue_settings where workspace_id = $1', [WORKSPACE_ID])).rows).toEqual([]);
      const [one, two] = await Promise.all([act('queueSettingsUpdate', { leaseSeconds: 60 }), act('queueSettingsUpdate', { immediateLimit: 1 })]);
      expect([one.outcome, two.outcome]).toEqual(['ok', 'ok']);
      const row = (await sql('select lease_seconds, immediate_limit, excerpt_retention_days from log_lifecycle.queue_settings where workspace_id = $1', [WORKSPACE_ID])).rows[0];
      expect(row).toEqual({ lease_seconds: 60, immediate_limit: 1, excerpt_retention_days: 90 });
    });

    it('outside the run window claim answers 204; an immediate request is still handed out; inside the window both are', async () => {
      const round = await makeRound();
      const normal = await makeRequest(round.roundId);
      clock = TUESDAY_NOON;
      expect((await claim()).statusCode).toBe(204);
      expect((await requestRow(normal.id)).state).toBe('queued');
      const immediate = await makeRequest(round.roundId, { immediate: true });
      const got = await claim();
      expect(got.statusCode).toBe(200);
      expect(got.json().request.id).toBe(immediate.id);
      expect(got.json().request.immediate).toBe(true);
      clock = SATURDAY_NOON;
      const inside = await claim();
      expect(inside.statusCode).toBe(200);
      expect(inside.json().request.id).toBe(normal.id);
    });

    it('the window is a workspace setting: moving it closes a weekend', async () => {
      const round = await makeRound();
      await makeRequest(round.roundId);
      const set = await act('queueSettingsUpdate', { runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 22, toHour: 6 }, weekendAllDay: false } });
      expect(set.outcome, JSON.stringify(set)).toBe('ok');
      expect((await claim()).statusCode).toBe(204); // Saturday noon, weekend no longer open
    });
  });

  describe('worker authentication (token-only, validation.worker)', () => {
    it('refuses a cookie session, no credentials, a token without the scope, and a personal token carrying the scope', async () => {
      const human = await post(null, '/claim', {}, admin.cookie);
      expect(human.statusCode).toBe(403);
      expect(human.json().code).toBe('permission.denied');
      expect((await post(null, '/claim')).statusCode).toBe(401);
      const noScope = await claim(noScopeToken);
      expect(noScope.statusCode).toBe(403);
      expect(noScope.json().code).toBe('permission.denied');
      const personal = await app.inject({ method: 'POST', url: '/api-tokens', headers: cookieHeader(manager.cookie), payload: { name: 'p', scopes: ['validation.worker'] } });
      expect(personal.statusCode).toBe(422);
      expect(personal.json().detail.fields).toEqual([{ path: ['scopes', 0], code: 'service_only' }]);
      expect((await post('ap_00000000_' + 'x'.repeat(43), '/claim')).statusCode).toBe(401);
    });

    it('the human menu ports never accept the worker scope as a capability right: a worker token cannot register a request', async () => {
      const round = await makeRound();
      const a = await act('requestCreate', { roundId: round.roundId, priority: 1 }, { token: workerA });
      expect(a.outcome).toBe('forbidden');
    });
  });

  describe('claim, lease and heartbeat', () => {
    it('answers 204 on an empty queue, then hands out the highest priority, oldest request with its samples', async () => {
      expect((await claim()).statusCode).toBe(204);
      const round = await makeRound();
      const low = await makeRequest(round.roundId, { priority: 0 });
      const high = await makeRequest(round.roundId, { priority: 2 });
      const first = await claim();
      expect(first.statusCode).toBe(200);
      const body = first.json();
      expect(body.request).toMatchObject({ id: high.id, roundId: round.roundId, priority: 2, attemptNo: 1, maxAttempts: 3, sampleManifestDigest: round.digest });
      expect(body.request.sampleSet.files.map((f: { fileRef: string }) => f.fileRef)).toEqual(FILES().map((f) => f.fileRef));
      expect(new Date(body.leaseExpiresAt).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000); // default lease 5 minutes
      expect(await requestRow(high.id)).toMatchObject({ state: 'claimed', attempt_count: 1, claimed_by_actor_id: systemA });
      expect((await attempts(high.id))[0]).toMatchObject({ attempt_no: 1, outcome: 'running', worker_actor_id: systemA, input_manifest_digest: round.digest });
      expect((await claim()).json().request.id).toBe(low.id);
      expect((await claim()).statusCode).toBe(204);
      expect((await audit(high.id)).map((e) => e.event_type)).toEqual(['lifecycle.request.created', 'lifecycle.request.claimed']);
    });

    it('two simultaneous claims never get the same request', async () => {
      const round = await makeRound();
      const a = await makeRequest(round.roundId);
      const b = await makeRequest(round.roundId);
      const [one, two] = await Promise.all([claim(workerA), claim(workerB)]);
      expect([one.statusCode, two.statusCode]).toEqual([200, 200]);
      expect(new Set([one.json().request.id, two.json().request.id])).toEqual(new Set([a.id, b.id]));
    });

    it('one request, two simultaneous claims: exactly one 200 and one 204', async () => {
      const round = await makeRound();
      await makeRequest(round.roundId);
      const results = await Promise.all([claim(workerA), claim(workerB), claim(workerA), claim(workerB)]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 204, 204, 204]);
    });

    it('a heartbeat moves the lease to now + lease; another worker or an unknown attempt cannot', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      await claim();
      await sql("update log_lifecycle.execution_request set lease_expires_at = now() + interval '10 seconds', row_version = row_version + 1 where id = $1", [request.id]);
      const beat = await post(workerA, `/requests/${request.id}/heartbeat`, { attemptNo: 1 });
      expect(beat.statusCode).toBe(200);
      expect(new Date(beat.json().leaseExpiresAt).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
      const other = await post(workerB, `/requests/${request.id}/heartbeat`, { attemptNo: 1 });
      expect(other.statusCode).toBe(409);
      expect(other.json().code).toBe('queue.lease_lost');
      expect((await post(workerA, `/requests/${request.id}/heartbeat`, { attemptNo: 7 })).statusCode).toBe(404);
      expect((await post(workerA, `/requests/${request.id}/heartbeat`, {})).statusCode).toBe(422);
      expect((await post(workerA, `/requests/${randomUUID()}/heartbeat`, { attemptNo: 1 })).statusCode).toBe(404);
    });

    it('the lease length is the workspace setting', async () => {
      const round = await makeRound();
      await makeRequest(round.roundId);
      expect((await act('queueSettingsUpdate', { leaseSeconds: 60 })).outcome).toBe('ok');
      const body = (await claim()).json();
      const left = new Date(body.leaseExpiresAt).getTime() - Date.now();
      expect(left).toBeGreaterThan(30_000);
      expect(left).toBeLessThan(70_000);
    });

    it('an expired lease goes back to the queue on the next claim; the old worker is lease_lost; the attempt number rises', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const first = (await claim(workerA)).json();
      await expireLease(request.id);
      const second = await claim(workerB);
      expect(second.statusCode).toBe(200);
      expect(second.json().request).toMatchObject({ id: request.id, attemptNo: 2 });
      expect((await attempts(request.id)).map((a) => [a.attempt_no, a.outcome])).toEqual([[1, 'lease_expired'], [2, 'running']]);
      expect((await post(workerA, `/requests/${request.id}/heartbeat`, { attemptNo: 1 })).json().code).toBe('queue.lease_lost');
      const late = await post(workerA, `/requests/${request.id}/result`, resultBody(first, [rule('R1', 'PASS')]));
      expect(late.statusCode).toBe(409);
      expect(late.json().code).toBe('queue.lease_lost');
      expect((await audit(request.id)).map((e) => e.event_type)).toContain('lifecycle.request.lease_expired');
    });

    it('max_attempts used up: the request expires and is not handed out again', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId, { maxAttempts: 1 });
      await claim();
      await expireLease(request.id);
      expect((await claim()).statusCode).toBe(204);
      expect(await requestRow(request.id)).toMatchObject({ state: 'expired', claimed_by_actor_id: null, lease_expires_at: null });
      expect((await audit(request.id)).find((e) => e.event_type === 'lifecycle.request.lease_expired')?.detail).toMatchObject({ attemptNo: 1, to: 'expired' });
    });

    it('a request of a closed round is not handed out', async () => {
      const round = await makeRound();
      await makeRequest(round.roundId);
      const closed = await act('roundClose', { id: round.roundId }, { expectedVersion: '1' });
      expect(closed.outcome).toBe('ok');
      expect((await claim()).statusCode).toBe(204);
    });
  });

  describe('claim by engine profile (#3521)', () => {
    const claimFor = (engineProfiles: unknown, token = workerA) => post(token, '/claim', { engineProfiles });
    const claimedId = async (res: Awaited<ReturnType<typeof claim>>) => {
      expect(res.statusCode, res.body).toBe(200);
      return res.json().request.id as string;
    };

    const profile = 'VF stable';
    const otherProfile = 'VF canary';

    it('reads the catalog and default, through the audited admin action (#3952)', async () => {
      expect((await read('queueStatus', {}, manager)).data).toMatchObject({ engineProfiles: [], defaultEngineProfile: null });
      const input = { engineProfiles: [profile, otherProfile], defaultEngineProfile: profile };
      expect((await act('queueSettingsUpdate', input, { who: manager })).outcome).toBe('forbidden');
      expect(await act('queueSettingsUpdate', input)).toMatchObject({ outcome: 'ok', data: { changed: ['engineProfiles', 'defaultEngineProfile'] } });
      expect((await read('queueStatus', {}, manager)).data).toMatchObject(input);
      expect((await audit(WORKSPACE_ID)).filter(e => e.event_type === 'lifecycle.queue_settings.updated').at(-1)?.detail).toMatchObject({ changed: ['engineProfiles', 'defaultEngineProfile'] });
      expect(fe(await act('queueSettingsUpdate', { engineProfiles: [] }))).toEqual(['defaultEngineProfile:unknown_engine_profile']);
      expect(await act('queueSettingsUpdate', { engineProfiles: [], defaultEngineProfile: null })).toMatchObject({ outcome: 'ok' });
    });

    it.each([
      { list: ['duplicate', 'duplicate'], defaultRef: null },
      { list: [''], defaultRef: null },
      { list: [null], defaultRef: null },
      { list: ['p'.repeat(201)], defaultRef: null },
      { list: Array.from({ length: 21 }, (_, i) => String(i)), defaultRef: null },
      { list: [profile], defaultRef: otherProfile },
    ])('enforces the migrated catalog check in Postgres ($list)', async ({ list, defaultRef }) => {
      expect((await act('queueSettingsUpdate', { immediateLimit: 1 })).outcome).toBe('ok');
      expect((await sql('select engine_profiles, default_engine_profile from log_lifecycle.queue_settings where workspace_id = $1', [WORKSPACE_ID])).rows).toEqual([{ engine_profiles: [], default_engine_profile: null }]);
      await expect(sql('update log_lifecycle.queue_settings set engine_profiles = $2, default_engine_profile = $3 where workspace_id = $1', [WORKSPACE_ID, list, defaultRef])).rejects.toMatchObject({ code: '23514' });
    });

    it('stores and reads exact, default and null profiles with the resolved digest (#3952)', async () => {
      const round = await makeRound();
      expect((await act('queueSettingsUpdate', { engineProfiles: [profile, otherProfile], defaultEngineProfile: otherProfile })).outcome).toBe('ok');
      const listed = await makeRequest(round.roundId, { engineProfileRef: profile });
      const inherited = await makeRequest(round.roundId);
      const plain = await makeRequest(round.roundId, { engineProfileRef: null });
      const digests = new Set<string>();
      for (const [id, ref] of [[listed.id, profile], [inherited.id, otherProfile], [plain.id, null]] as const) {
        const stored = await requestRow(id);
        expect(stored.engine_profile_ref).toBe(ref);
        expect(stored.request_digest).toMatch(/^[0-9a-f]{64}$/);
        digests.add(String(stored.request_digest));
        expect((await read('requestDetail', { requestId: id })).data).toMatchObject({ engineProfileRef: ref });
      }
      expect(digests.size).toBe(3);
      expect((await read('requests', { roundId: round.roundId })).data.rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: listed.id, engineProfileRef: profile }),
        expect.objectContaining({ id: plain.id, engineProfileRef: null }),
      ]));
    });

    it('replays the original request after removing the default profile from the catalog (#3952)', async () => {
      const { roundId } = await makeRound();
      const input = { roundId, priority: 1 };
      const key = randomUUID();
      expect((await act('queueSettingsUpdate', { engineProfiles: [profile], defaultEngineProfile: profile })).outcome).toBe('ok');
      const original = await act('requestCreate', input, { key });
      expect(original.outcome).toBe('ok');
      const id = original.data.requestId as string;
      expect(id).toEqual(expect.any(String));
      expect(original.data).toEqual({ requestId: id, version: '1' });
      expect(original).toMatchObject({ version: null, replayed: false });
      const before = await requestRow(id);
      expect(before).toMatchObject({ engine_profile_ref: profile, idempotency_key: key });
      expect(before.request_digest).toMatch(/^[0-9a-f]{64}$/);

      expect((await act('queueSettingsUpdate', { engineProfiles: [otherProfile], defaultEngineProfile: otherProfile })).outcome).toBe('ok');
      const replay = await act('requestCreate', input, { key });
      expect(replay).toMatchObject({ outcome: 'ok', data: { requestId: id } });
      expect(replay).toEqual({ ...original, replayed: true, correlationId: expect.any(String) });
      expect(await requestRow(id)).toMatchObject({ engine_profile_ref: profile, request_digest: before.request_digest, idempotency_key: key });
      expect((await read('requests', { roundId })).data.rows).toHaveLength(1);
      expect((await audit(id)).filter(event => event.event_type === 'lifecycle.request.created')).toHaveLength(1);
    });

    it('refuses an unknown profile with and without a catalog (#3952)', async () => {
      const round = await makeRound();
      const input = { roundId: round.roundId, priority: 1, engineProfileRef: ` ${profile} ` };
      expect(fe(await act('requestCreate', input))).toEqual(['engineProfileRef:unknown_engine_profile']);
      expect((await act('queueSettingsUpdate', { engineProfiles: [profile] })).outcome).toBe('ok');
      expect(fe(await act('requestCreate', input))).toEqual(['engineProfileRef:unknown_engine_profile']);
      expect((await read('requests', { roundId: round.roundId })).data.rows).toEqual([]);
    });

    it('routes a profiled Round request only to a worker declaring the exact profile (#3952)', async () => {
      const round = await makeRound();
      expect((await act('queueSettingsUpdate', { engineProfiles: [profile, otherProfile], defaultEngineProfile: profile })).outcome).toBe('ok');
      const paddedProfile = ` ${profile} `;
      expect(fe(await act('queueSettingsUpdate', { engineProfiles: [paddedProfile] }))).toEqual(['engineProfiles.0:malformed']);
      const profiled = await makeRequest(round.roundId, { engineProfileRef: profile });
      expect((await claim()).statusCode).toBe(204);
      expect((await claimFor([otherProfile])).statusCode).toBe(204);
      expect((await claimFor([paddedProfile])).statusCode).toBe(204);
      const plain = await makeRequest(round.roundId, { engineProfileRef: null });
      const send = async (method: 'POST', path: string, body: unknown) => {
        const res = await app.inject({ method, url: path, headers: bearer(workerA), payload: body as object });
        return { status: res.statusCode, body: res.statusCode === 204 ? null : res.json() };
      };
      const vfWorker = await runMockWorker({ send, engineProfiles: [profile] });
      expect(vfWorker.request?.id).toBe(profiled.id);
      expect(vfWorker.result?.status).toBe(200);
      expect((await claimFor([profile, otherProfile])).statusCode).toBe(204);
      expect(await claimedId(await claim())).toBe(plain.id);
    });

    it('a worker gets only the profiles it declares, by priority then age; without a declaration only unprofiled requests', async () => {
      const A = `${TAG}-engine-a`;
      const B = `${TAG}-engine-b`;
      expect((await act('queueSettingsUpdate', { engineProfiles: [A, B] })).outcome).toBe('ok');
      const round = await makeRound();
      const a1 = await makeRequest(round.roundId, { priority: 0, engineProfileRef: A });
      const b1 = await makeRequest(round.roundId, { priority: 1, engineProfileRef: B });
      const a2 = await makeRequest(round.roundId, { priority: 2, engineProfileRef: A });
      const b2 = await makeRequest(round.roundId, { priority: 2, engineProfileRef: B });
      const plain = await makeRequest(round.roundId, { priority: 0 });
      // Equal priority across the two declared profiles: the older one first.
      expect(await claimedId(await claimFor([A, B]))).toBe(a2.id);
      // Only A, although B requests of a higher priority are waiting.
      expect(await claimedId(await claimFor([A]))).toBe(a1.id);
      // The unprofiled request stays out of a filtered claim.
      expect((await claimFor([A])).statusCode).toBe(204);
      // No declaration: the unprofiled request, although profiled requests of a higher priority are waiting.
      expect(await claimedId(await claim())).toBe(plain.id);
      expect((await claim()).statusCode).toBe(204);
      expect(await claimedId(await claimFor([A, B]))).toBe(b2.id);
      expect(await claimedId(await claimFor([B, A]))).toBe(b1.id);
      expect((await claimFor([A, B])).statusCode).toBe(204);
      expect(await requestRow(b1.id)).toMatchObject({ state: 'claimed', engine_profile_ref: B, claimed_by_actor_id: systemA });
    });

    it('takes the boundary values: 20 profiles, a 200-character profile; an unknown body field keeps today\'s handling', async () => {
      const long = 'p'.repeat(200);
      expect((await act('queueSettingsUpdate', { engineProfiles: [long] })).outcome).toBe('ok');
      const round = await makeRound();
      const request = await makeRequest(round.roundId, { engineProfileRef: long });
      expect((await post(workerA, '/claim', { other: 1 })).statusCode).toBe(204);
      const twenty = [...Array.from({ length: 19 }, (_v, i) => `${TAG}-none-${i}`), long];
      expect(await claimedId(await post(workerA, '/claim', { engineProfiles: twenty, other: 1 }))).toBe(request.id);
    });

    it('a refused claim body is answered before the transaction: an expired lease stays as it was until the next valid claim', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      expect(await claimedId(await claim())).toBe(request.id);
      await expireLease(request.id);
      const before = await requestRow(request.id);
      const refused = await claimFor([]);
      expect(refused.statusCode, refused.body).toBe(422);
      expect(await requestRow(request.id)).toEqual(before);
      expect((await attempts(request.id)).map((x) => [x.attempt_no, x.outcome])).toEqual([[1, 'running']]);
      expect((await audit(request.id)).map((e) => e.event_type)).not.toContain('lifecycle.request.lease_expired');
      const next = await claim();
      expect(next.statusCode, next.body).toBe(200);
      expect(next.json().request).toMatchObject({ id: request.id, attemptNo: 2 });
      expect((await attempts(request.id)).map((x) => [x.attempt_no, x.outcome])).toEqual([[1, 'lease_expired'], [2, 'running']]);
      expect((await audit(request.id)).map((e) => e.event_type)).toContain('lifecycle.request.lease_expired');
    });

    it('the 합성 fixture reference worker declares the profiles it is given', async () => {
      const round = await makeRound();
      expect((await act('queueSettingsUpdate', { engineProfiles: [`${TAG}-engine-mock`] })).outcome).toBe('ok');
      const request = await makeRequest(round.roundId, { engineProfileRef: `${TAG}-engine-mock` });
      const send = async (method: 'POST', path: string, body: unknown) => {
        const res = await app.inject({ method, url: path, headers: bearer(workerA), payload: body as object });
        return { status: res.statusCode, body: res.statusCode === 204 ? null : res.json() };
      };
      expect((await runMockWorker({ send })).claimed).toBe(false);
      const out = await runMockWorker({ send, engineProfiles: [`${TAG}-engine-mock`] });
      expect(out.request?.id).toBe(request.id);
      expect(out.result?.status).toBe(200);
    });

    it.each([
      ['an empty list', [], 'engineProfiles:malformed'],
      ['not a list', 'engine-a', 'engineProfiles:malformed'],
      ['null', null, 'engineProfiles:malformed'],
      ['a non-string entry', ['engine-a', 7], 'engineProfiles.1:malformed'],
      ['an empty entry', [''], 'engineProfiles.0:malformed'],
      ['a NUL entry', ['engine-a', 'bad\u0000ref'], 'engineProfiles.1:malformed'],
      ['a lone-surrogate entry', ['engine-a', 'bad\ud800ref'], 'engineProfiles.1:malformed'],
      ['a duplicate entry', ['engine-a', 'engine-b', 'engine-a'], 'engineProfiles.2:duplicate'],
      ['21 entries', Array.from({ length: 21 }, (_v, i) => `engine-${i}`), 'engineProfiles:too_many'],
      ['a 201-character entry', ['x'.repeat(201)], 'engineProfiles.0:too_long'],
    ])('refuses %s with 422 validation.failed and claims nothing', async (_label, engineProfiles, field) => {
      const round = await makeRound();
      expect((await act('queueSettingsUpdate', { engineProfiles: ['engine-a'] })).outcome).toBe('ok');
      const request = await makeRequest(round.roundId, { engineProfileRef: 'engine-a' });
      const res = await claimFor(engineProfiles);
      expect(res.statusCode, res.body).toBe(422);
      const body = res.json();
      expect(body.code).toBe('validation.failed');
      expect(body.detail.fields.map((f: { path: (string | number)[]; code: string }) => `${f.path.join('.')}:${f.code}`)).toEqual([field]);
      expect(await requestRow(request.id)).toMatchObject({ state: 'queued', attempt_count: 0 });
    });
  });

  describe('late results (lease expired, nobody else took the request)', () => {
    it.each([
      { action: 'result', maxAttempts: 1 },
      { action: 'fail', maxAttempts: 1 },
      { action: 'result', maxAttempts: 3 },
      { action: 'fail', maxAttempts: 3 },
    ] as const)('SER-27: keeps final attempt $maxAttempts via $action, but never reclaims its heartbeat', async ({ action, maxAttempts }) => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId, { maxAttempts });
      let claimed = (await claim(workerA)).json();
      for (let attemptNo = 1; attemptNo < maxAttempts; attemptNo += 1) {
        await expireLease(request.id);
        claimed = (await claim(workerA)).json();
      }
      await expireLease(request.id);
      expect((await claim(workerB)).statusCode).toBe(204);
      expect((await requestRow(request.id)).state).toBe('expired');
      const path = `/requests/${request.id}/${action}`;
      const body = action === 'result' ? resultBody(claimed, [rule('R1', 'PASS')]) : { attemptNo: maxAttempts, reason: 'Synthetic execution failure' };
      const other = await post(workerB, path, body);
      expect(other.statusCode).toBe(409);
      expect(other.json().code).toBe('queue.lease_lost');
      const beat = await post(workerA, `/requests/${request.id}/heartbeat`, { attemptNo: maxAttempts });
      expect(beat.statusCode).toBe(409);
      expect(beat.json().code).toBe('queue.lease_lost');
      const response = await post(workerA, path, body);
      expect(response.statusCode, response.body).toBe(200);
      const state = action === 'result' ? 'succeeded' : 'failed';
      expect(response.json()).toMatchObject({ state, attemptNo: maxAttempts });
      expect(await requestRow(request.id)).toMatchObject({ state, attempt_count: maxAttempts });
      expect(await attempts(request.id)).toHaveLength(maxAttempts);
      expect((await attempts(request.id))[maxAttempts - 1]).toMatchObject({ outcome: state });
      const event = action === 'result' ? 'lifecycle.request.result_submitted' : 'lifecycle.request.failed';
      expect((await audit(request.id)).find((entry) => entry.event_type === event)?.detail).toMatchObject({ late: true });
      expect((await post(workerA, path, body)).json()).toEqual(response.json());
    });

    it('a result after expiry is kept when no one else claimed; the request ends succeeded', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      await expireLease(request.id);
      // The next claim call requeues it; outside the window nothing is handed out, so nobody takes it.
      clock = TUESDAY_NOON;
      expect((await claim(workerB)).statusCode).toBe(204);
      expect((await requestRow(request.id)).state).toBe('queued');
      const res = await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule('R1', 'PASS')]));
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ state: 'succeeded', verdict: 'pass', attemptNo: 1 });
      expect(await requestRow(request.id)).toMatchObject({ state: 'succeeded' });
      expect((await attempts(request.id))[0]).toMatchObject({ outcome: 'succeeded', verdict: 'pass' });
      expect((await audit(request.id)).find((e) => e.event_type === 'lifecycle.request.result_submitted')?.detail).toMatchObject({ late: true });
    });

    /** Claim by A, lease ends, a claim call by B outside the window requeues it and hands nothing out. */
    async function requeuedUnclaimed() {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      await expireLease(request.id);
      clock = TUESDAY_NOON;
      expect((await claim(workerB)).statusCode).toBe(204);
      expect(await requestRow(request.id)).toMatchObject({ state: 'queued', attempt_count: 1 });
      return { request, claimed };
    }

    it('a heartbeat on a requeued, unclaimed attempt gives the lease back to that attempt, which then ends with a result', async () => {
      const { request, claimed } = await requeuedUnclaimed();
      const before = Number((await requestRow(request.id)).row_version);
      const beat = await post(workerA, `/requests/${request.id}/heartbeat`, { attemptNo: 1 });
      expect(beat.statusCode, beat.body).toBe(200);
      expect(new Date(beat.json().leaseExpiresAt).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
      expect(await requestRow(request.id)).toMatchObject({ state: 'claimed', attempt_count: 1, claimed_by_actor_id: systemA, row_version: before + 1 });
      expect((await attempts(request.id)).map((a) => [a.attempt_no, a.outcome, a.ended_at])).toEqual([[1, 'running', null]]);
      const res = await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule('R1', 'PASS')]));
      expect(res.statusCode, res.body).toBe(200);
      expect(await requestRow(request.id)).toMatchObject({ state: 'succeeded' });
    });

    it('a heartbeat after another worker claimed the request is lease_lost and changes nothing', async () => {
      const { request } = await requeuedUnclaimed();
      clock = SATURDAY_NOON;
      const second = await claim(workerB);
      expect(second.statusCode).toBe(200);
      expect(second.json().request).toMatchObject({ id: request.id, attemptNo: 2 });
      const beat = await post(workerA, `/requests/${request.id}/heartbeat`, { attemptNo: 1 });
      expect(beat.statusCode).toBe(409);
      expect(beat.json().code).toBe('queue.lease_lost');
      expect((await attempts(request.id)).map((a) => [a.attempt_no, a.outcome])).toEqual([[1, 'lease_expired'], [2, 'running']]);
      expect(await requestRow(request.id)).toMatchObject({ state: 'claimed', claimed_by_actor_id: systemB });
    });

    it('the reference worker keeps going when its heartbeat arrives after the requeue', async () => {
      const { request, claimed } = await requeuedUnclaimed();
      const send = async (method: 'POST', path: string, body: unknown) => {
        if (path.endsWith('/claim')) return { status: 200, body: claimed }; // the claim it made before the lease ran out
        const res = await app.inject({ method, url: path, headers: bearer(workerA), payload: body as object });
        return { status: res.statusCode, body: res.statusCode === 204 ? null : res.json() };
      };
      const out = await runMockWorker({ send, heartbeats: 2 });
      expect(out.heartbeat).toBeUndefined();
      expect(out.result?.status, JSON.stringify(out.result)).toBe(200);
      expect(await requestRow(request.id)).toMatchObject({ state: 'succeeded' });
    });
  });

  describe('worker summary projection', () => {
    it('projects only allowed fields for a platform:view viewer and preserves the stored summary and audit', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const allowed = { fixture: 'synthetic', mode: 'fail', durationMs: 42, producer: 'synthetic.worker', producerVersion: '1.0+test' };
      const summary = { ...allowed, syntheticPrivateKey: 'synthetic private text', nested: { mode: 'pass' }, list: ['synthetic private text'] };
      const res = await post(workerA, `/requests/${request.id}/result`, { ...resultBody(claimed, [rule('R1', 'PASS')]), summary });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().verdict).toBe('pass');
      expect((await attempts(request.id))[0]?.worker_summary).toEqual(summary);
      const auditBefore = await audit(request.id);
      const detail = await read('requestDetail', { requestId: request.id }, user);
      expect(detail.outcome).toBe('ok');
      expect(detail.data.attempts).toHaveLength(1);
      expect(detail.data.attempts[0]).toMatchObject({ workerSummaryProjection: 1, workerSummaryState: 'available', workerSummary: allowed });
      expect(detail.data.attempts[0].workerSummary).toEqual(allowed);
      expect(JSON.stringify(detail)).not.toMatch(/syntheticPrivateKey|synthetic private text|nested|list|worker_summary/);
      expect(await audit(request.id)).toEqual(auditBefore);
      expect(JSON.stringify(auditBefore)).not.toMatch(/syntheticPrivateKey|synthetic private text|synthetic.worker/);
    });

    it.each(['null', 'failed'] as const)('projects the %s stored summary state without returning a body', async (kind) => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const res = kind === 'failed'
        ? await post(workerA, `/requests/${request.id}/fail`, { attemptNo: 1, reason: 'synthetic failure' })
        : await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule('R1', 'PASS')]));
      expect(res.statusCode, res.body).toBe(200);
      expect((await attempts(request.id))[0]?.worker_summary).toEqual(kind === 'failed' ? { reason: 'synthetic failure' } : null);
      const detail = await read('requestDetail', { requestId: request.id }, user);
      expect(detail.outcome).toBe('ok');
      expect(detail.data.attempts[0]).toMatchObject({ workerSummaryProjection: 1, workerSummaryState: kind === 'failed' ? 'no_allowed_fields' : 'not_submitted', workerSummary: null });
      expect(JSON.stringify(detail)).not.toContain('synthetic failure');
    });

    it('keeps the worker write cap at 4,096 UTF-8 bytes even for dropped keys', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      // JSON overhead is 12 bytes; each synthetic character is two UTF-8 bytes.
      const summary = { extra: 'é'.repeat(2042) };
      expect(Buffer.byteLength(JSON.stringify(summary), 'utf8')).toBe(4096);
      const body = resultBody(claimed, [rule('R1', 'PASS')]);
      const oversized = await post(workerA, `/requests/${request.id}/result`, { ...body, summary: { extra: `${summary.extra}x` } });
      expect(oversized.statusCode, oversized.body).toBe(422);
      expect(oversized.json().detail.fields).toContainEqual({ path: ['summary'], code: 'too_long' });
      expect((await attempts(request.id))[0]?.worker_summary).toBeNull();
      expect((await requestRow(request.id)).state).toBe('claimed');
      const accepted = await post(workerA, `/requests/${request.id}/result`, { ...body, summary });
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect((await attempts(request.id))[0]?.worker_summary).toEqual(summary);
      expect((await read('requestDetail', { requestId: request.id }, user)).data.attempts[0]).toMatchObject({ workerSummaryProjection: 1, workerSummaryState: 'no_allowed_fields', workerSummary: null });
    });
  });

  describe('result: idempotency, conflict, verdicts, input checks', () => {
    it('SER-28: stores an empty execution result as incomplete and replays it', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const body = resultBody(claimed, []);
      const response = await post(workerA, `/requests/${request.id}/result`, body);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ state: 'succeeded', verdict: 'incomplete', ruleCount: 0 });
      expect((await attempts(request.id))[0]).toMatchObject({ outcome: 'succeeded', verdict: 'incomplete', result_digest: response.json().resultDigest });
      const detail = await read('roundDetail', { roundId: round.roundId }, admin);
      expect(detail.outcome).toBe('ok');
      expect(detail.data.gateAvailability.decisions.approved).toMatchObject({ allowed: false, reasons: expect.arrayContaining(['verdict_not_pass']) });
      expect((await post(workerA, `/requests/${request.id}/result`, body)).json()).toEqual(response.json());
    });

    it('the same body again answers the same 200 and writes no new row; a different body for the attempt is conflict.stale_write', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const body = resultBody(claimed, [rule('R1', 'PASS'), rule('R2', 'WARN', false, { observed: 'close to the limit' })]);
      const first = await post(workerA, `/requests/${request.id}/result`, body);
      expect(first.statusCode, first.body).toBe(200);
      const again = await post(workerA, `/requests/${request.id}/result`, body);
      expect(again.statusCode).toBe(200);
      expect(again.json()).toEqual(first.json());
      expect((await sql('select count(*)::int as n from log_lifecycle.rule_result where attempt_id = $1', [claimed.attempt.id])).rows[0].n).toBe(2);
      const changed = await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule('R1', 'FAIL')]));
      expect(changed.statusCode).toBe(409);
      expect(changed.json().code).toBe('conflict.stale_write');
      expect((await sql('select count(*)::int as n from log_lifecycle.rule_result where attempt_id = $1', [claimed.attempt.id])).rows[0].n).toBe(2);
      expect((await post(workerA, `/requests/${request.id}/heartbeat`, { attemptNo: 1 })).json().code).toBe('queue.lease_lost');
      expect((await audit(request.id)).filter((e) => e.event_type === 'lifecycle.request.result_submitted')).toHaveLength(1);
    });

    it.each([
      ['pass: every required rule passed', [rule('R1', 'PASS'), rule('R2', 'PASS')], null, 'pass'],
      ['pass: an optional ERROR / SKIPPED / NOT_CHECKED does not block', [rule('R1', 'PASS'), rule('R2', 'ERROR', false), rule('R3', 'SKIPPED', false), rule('R4', 'NOT_CHECKED', false)], null, 'pass'],
      ['fail: one FAIL', [rule('R1', 'PASS'), rule('R2', 'FAIL', false)], null, 'fail'],
      ['incomplete: a required NOT_CHECKED', [rule('R1', 'PASS'), rule('R2', 'NOT_CHECKED')], null, 'incomplete'],
      ['incomplete: a required ERROR', [rule('R1', 'ERROR')], null, 'incomplete'],
      ['incomplete: a required SKIPPED', [rule('R1', 'SKIPPED')], null, 'incomplete'],
      ['incomplete: the worker used another manifest', [rule('R1', 'PASS')], H('f'), 'incomplete'],
      ['fail beats a manifest mismatch', [rule('R1', 'FAIL')], H('f'), 'fail'],
    ])('verdict is computed by the server — %s', async (_label, rules, manifest, expected) => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const body = { ...resultBody(claimed, rules), ...(manifest ? { inputManifestDigest: manifest } : {}), summary: { verdict: 'pass', note: 'worker says pass' } };
      const res = await post(workerA, `/requests/${request.id}/result`, body);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().verdict).toBe(expected);
      const [attempt] = await attempts(request.id);
      expect(attempt).toMatchObject({ verdict: expected, input_manifest_digest: manifest ?? round.digest, result_digest: res.json().resultDigest });
      // The worker's own summary is stored for reference and never read by the verdict.
      expect((attempt?.worker_summary as Row).verdict).toBe('pass');
      expect((await read('requestDetail', { requestId: request.id })).data.attempts[0]).toMatchObject({ verdict: expected, manifestMatches: manifest === null });
      expect((await read('requests', { roundId: round.roundId })).data.rows[0].latestVerdict).toBe(expected);
    });

    it('refuses bad input with 422, writes nothing and leaves the lease', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const ev = (extra: Row) => ({ fileRef: FILES()[0]?.fileRef, line: 3, fileSha256: H('b'), ...extra });
      const cases: [string, Row, string][] = [
        ['evidence outside the sample set', { ...resultBody(claimed, [rule('R1', 'FAIL', true, { evidence: [ev({ fileRef: 's3://elsewhere/x.log' })] })]) }, 'results.0.evidence.0.fileRef:not_in_sample'],
        ['a platform token in an excerpt', resultBody(claimed, [rule('R1', 'FAIL', true, { evidence: [ev({ excerpt: 'Authorization ap_0123abcd_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789-_' })] })]), 'results.0.evidence.0.excerpt:secret_detected'],
        ['an excerpt over 2,000 characters', resultBody(claimed, [rule('R1', 'FAIL', true, { evidence: [ev({ excerpt: 'x'.repeat(2001) })] })]), 'results.0.evidence.0.excerpt:too_long'],
        ['observed over 500 characters', resultBody(claimed, [rule('R1', 'FAIL', true, { observed: 'x'.repeat(501) })]), 'results.0.observed:too_long'],
        ['21 evidence entries', resultBody(claimed, [rule('R1', 'FAIL', true, { evidence: Array.from({ length: 21 }, () => ev({})) })]), 'results.0.evidence:too_many'],
        ['a verdict sent by the worker', { ...resultBody(claimed, [rule('R1', 'PASS')]), verdict: 'pass' }, 'verdict:malformed'],
        ['an AI opinion field', { ...resultBody(claimed, [rule('R1', 'PASS')]), aiOpinion: 'looks fine' }, 'aiOpinion:malformed'],
        ['a duplicate rule id', resultBody(claimed, [rule('R1', 'PASS'), rule('R1', 'FAIL')]), 'results.1.ruleId:duplicate'],
      ];
      for (const [label, body, expected] of cases) {
        const res = await post(workerA, `/requests/${request.id}/result`, body);
        expect(res.statusCode, label).toBe(422);
        expect(res.json().detail.fields.map((f: { path: (string | number)[]; code: string }) => `${f.path.join('.')}:${f.code}`), label).toContain(expected);
      }
      expect((await sql('select count(*)::int as n from log_lifecycle.rule_result where workspace_id = $1 and attempt_id = $2', [WORKSPACE_ID, claimed.attempt.id])).rows[0].n).toBe(0);
      expect(await requestRow(request.id)).toMatchObject({ state: 'claimed' });
      expect((await post(workerA, `/requests/${request.id}/heartbeat`, { attemptNo: 1 })).statusCode).toBe(200);
    });

    it('refuses a fail reason whose secret only matches before control characters are dropped, and stores nothing', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      await claim();
      const before = await requestRow(request.id);
      const res = await post(workerA, `/requests/${request.id}/fail`, { attemptNo: 1, reason: 'Bearer\rabcdefghijklmnopqrstuvwxyz123456' });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().detail.fields.map((f: { path: (string | number)[]; code: string }) => `${f.path.join('.')}:${f.code}`)).toContain('reason:secret_detected');
      expect(res.body).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
      expect((await attempts(request.id))[0]).toMatchObject({ outcome: 'running', worker_summary: null });
      expect(await requestRow(request.id)).toMatchObject({ state: 'claimed', row_version: before.row_version });
    });

    it('refuses a token-looking rule id: 422, no rows, lease untouched, the token string nowhere', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const TOKEN = 'ap_0123abcd_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789-_';
      const before = await requestRow(request.id);
      const res = await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule(TOKEN, 'PASS')]));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().code).toBe('validation.failed');
      expect(res.json().detail.fields.map((f: { path: (string | number)[]; code: string }) => `${f.path.join('.')}:${f.code}`)).toContain('results.0.ruleId:secret_detected');
      expect(res.body).not.toContain(TOKEN);
      expect((await sql('select count(*)::int as n from log_lifecycle.rule_result where workspace_id = $1 and rule_id like $2', [WORKSPACE_ID, '%0123abcd%'])).rows[0].n).toBe(0);
      expect((await attempts(request.id))[0]).toMatchObject({ outcome: 'running', verdict: null, result_digest: null });
      expect(await requestRow(request.id)).toMatchObject({ state: 'claimed', lease_expires_at: before.lease_expires_at, row_version: before.row_version });
      expect(JSON.stringify(await read('ruleResults', { attemptId: claimed.attempt.id }))).not.toContain(TOKEN);
      expect(JSON.stringify(await read('requestDetail', { requestId: request.id }))).not.toContain(TOKEN);
      expect((await sql('select 1 from core.audit_log where workspace_id = $1 and (detail::text like $2 or summary like $2)', [WORKSPACE_ID, '%0123abcd_ABCDEF%'])).rows).toEqual([]);
    });

    it('refuses a token nested in the summary: 422, no rows, lease untouched, the token string nowhere', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const TOKEN = 'ap_0123abcd_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789-_';
      const before = await requestRow(request.id);
      const res = await post(workerA, `/requests/${request.id}/result`, { ...resultBody(claimed, [rule('R1', 'PASS')]), summary: { a: { b: `note ${TOKEN}` } } });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().code).toBe('validation.failed');
      expect(res.json().detail.fields.map((f: { path: (string | number)[]; code: string }) => `${f.path.join('.')}:${f.code}`)).toContain('summary:secret_detected');
      expect(res.body).not.toContain(TOKEN);
      expect((await sql('select count(*)::int as n from log_lifecycle.rule_result where workspace_id = $1 and attempt_id = $2', [WORKSPACE_ID, claimed.attempt.id])).rows[0].n).toBe(0);
      expect((await attempts(request.id))[0]).toMatchObject({ outcome: 'running', verdict: null, result_digest: null, worker_summary: null });
      expect(await requestRow(request.id)).toMatchObject({ state: 'claimed', lease_expires_at: before.lease_expires_at, row_version: before.row_version });
      expect(JSON.stringify(await read('ruleResults', { attemptId: claimed.attempt.id }))).not.toContain(TOKEN);
      expect(JSON.stringify(await read('requestDetail', { requestId: request.id }))).not.toContain(TOKEN);
      expect((await sql('select 1 from core.audit_log where workspace_id = $1 and (detail::text like $2 or summary like $2)', [WORKSPACE_ID, '%0123abcd_ABCDEF%'])).rows).toEqual([]);
    });

    it('a worker fail ends the attempt and the request; the same fail again is the same answer; a result afterwards conflicts', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const failed = await post(workerA, `/requests/${request.id}/fail`, { attemptNo: 1, reason: 'validator crashed' });
      expect(failed.statusCode, failed.body).toBe(200);
      expect(failed.json()).toMatchObject({ state: 'failed', attemptNo: 1 });
      expect((await post(workerA, `/requests/${request.id}/fail`, { attemptNo: 1 })).statusCode).toBe(200);
      expect(await requestRow(request.id)).toMatchObject({ state: 'failed' });
      expect((await attempts(request.id))[0]).toMatchObject({ outcome: 'failed', verdict: null, worker_summary: { reason: 'validator crashed' } });
      const late = await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule('R1', 'PASS')]));
      expect(late.statusCode).toBe(409);
      expect(late.json().code).toBe('conflict.stale_write');
      expect((await post(workerA, `/requests/${request.id}/fail`, { attemptNo: 1, reason: 'password = hunter2hunter2' })).statusCode).toBe(422);
      expect((await audit(request.id)).map((e) => e.event_type)).toContain('lifecycle.request.failed');
    });

    it('the 합성 fixture reference worker drives claim -> heartbeat -> result end to end', async () => {
      const round = await makeRound(SAMPLE(3));
      const request = await makeRequest(round.roundId);
      const send = async (method: 'POST', path: string, body: unknown) => {
        const res = await app.inject({ method, url: path, headers: bearer(workerA), payload: body as object });
        return { status: res.statusCode, body: res.statusCode === 204 ? null : res.json() };
      };
      const out = await runMockWorker({ send, mode: 'fail', heartbeats: 2 });
      expect(out.claimed).toBe(true);
      expect(out.request.id).toBe(request.id);
      expect(out.result?.status).toBe(200);
      expect(out.result?.body).toMatchObject({ state: 'succeeded', verdict: 'fail', ruleCount: 3 });
      expect((await runMockWorker({ send })).claimed).toBe(false);
    });
  });

  describe('excerpts: stored apart, hidden by default, read by right, audited without text', () => {
    const EXCERPT = `unique-excerpt-text-${randomUUID()}`;

    async function failedRequestWithExcerpt() {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const body = resultBody(claimed, [
        rule('R1', 'FAIL', true, { observed: 'bad value', evidence: [{ fileRef: FILES()[0]?.fileRef, line: 12, fileSha256: H('b'), excerpt: EXCERPT }, { fileRef: FILES()[1]?.fileRef, line: 2, fileSha256: H('c') }] }),
        rule('R2', 'PASS'),
      ]);
      expect((await post(workerA, `/requests/${request.id}/result`, body)).statusCode).toBe(200);
      const attemptId = claimed.attempt.id as string;
      const ruleId = (await sql("select id from log_lifecycle.rule_result where attempt_id = $1 and rule_id = 'R1'", [attemptId])).rows[0].id as string;
      return { request, attemptId, ruleId, round };
    }

    it('stores the text in rule_result_excerpt only; lists carry hasExcerpt and no text anywhere', async () => {
      const { request, attemptId } = await failedRequestWithExcerpt();
      const stored = (await sql('select evidence_index, excerpt from log_lifecycle.rule_result_excerpt where workspace_id = $1 and excerpt = $2', [WORKSPACE_ID, EXCERPT])).rows;
      expect(stored).toEqual([{ evidence_index: 0, excerpt: EXCERPT }]);
      const list = await read('ruleResults', { attemptId });
      expect(list.data.total).toBe(2);
      const r1 = list.data.rows.find((r: Row) => r.ruleId === 'R1');
      expect(r1).toMatchObject({ result: 'FAIL', required: true, hasExcerpt: true, observed: 'bad value' });
      expect(r1.evidence).toEqual([
        { fileRef: FILES()[0]?.fileRef, line: 12, fileSha256: H('b'), hasExcerpt: true },
        { fileRef: FILES()[1]?.fileRef, line: 2, fileSha256: H('c'), hasExcerpt: false },
      ]);
      expect(list.data.rows.find((r: Row) => r.ruleId === 'R2').hasExcerpt).toBe(false);
      expect(JSON.stringify(list)).not.toContain(EXCERPT);
      expect(JSON.stringify(await read('requestDetail', { requestId: request.id }))).not.toContain(EXCERPT);
      expect(JSON.stringify(await read('ruleResults', { attemptId, results: ['PASS'] }))).not.toContain('R1');
      // No audit row anywhere carries the text.
      const rows = await sql("select detail::text as d, summary from core.audit_log where workspace_id = $1 and (detail::text like $2 or summary like $2)", [WORKSPACE_ID, `%${EXCERPT}%`]);
      expect(rows.rows).toEqual([]);
    });

    it('reads the body only with the source-owner right, audits each read without the text, and refuses from the same call once the right is withdrawn', async () => {
      const { request, ruleId } = await failedRequestWithExcerpt();
      for (const who of [user, admin, manager]) {
        const denied = await read('excerpt', { ruleResultId: ruleId, evidenceIndex: 0 }, who);
        expect(denied.outcome, 'no right').toBe('forbidden');
      }
      const ok = await read('excerpt', { ruleResultId: ruleId, evidenceIndex: 0 }, reader);
      expect(ok.outcome).toBe('ok');
      expect(ok.data).toEqual({ ruleResultId: ruleId, evidenceIndex: 0, deleted: false, excerpt: EXCERPT });
      expect((await read('excerpt', { ruleResultId: ruleId, evidenceIndex: 1 }, reader)).data).toBeNull(); // evidence 1 has no excerpt
      expect((await read('excerpt', { ruleResultId: randomUUID(), evidenceIndex: 0 }, reader)).data).toBeNull();
      const reads = (await audit(request.id)).filter((e) => e.event_type === 'lifecycle.excerpt.read');
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatchObject({ actor_id: reader.id, detail: { ruleResultId: ruleId, evidenceIndex: 0 } });
      expect(JSON.stringify(reads)).not.toContain(EXCERPT);
      // Withdraw the right: the very next call is refused. A right for another source owner does not help.
      const withdrawn = await act('excerptAccessSet', { sourceOwner: SOURCE, actorId: reader.id, allowed: false });
      expect(withdrawn.outcome).toBe('ok');
      expect(withdrawn.data).toEqual({ allowed: false });
      expect(withdrawn.version).toBeNull();
      expect((await read('excerpt', { ruleResultId: ruleId, evidenceIndex: 0 }, reader)).outcome).toBe('forbidden');
      expect((await act('excerptAccessSet', { sourceOwner: `${SOURCE}-other`, actorId: reader.id, allowed: true })).outcome).toBe('ok');
      expect((await read('excerpt', { ruleResultId: ruleId, evidenceIndex: 0 }, reader)).outcome).toBe('forbidden');
      const granted = await act('excerptAccessSet', { sourceOwner: SOURCE, actorId: reader.id, allowed: true });
      expect(granted.outcome).toBe('ok');
      expect(granted.data).toEqual({ allowed: true });
      expect(granted.version).toBeNull();
      const accessEvents = (await audit(reader.id)).filter(e => e.event_type === 'lifecycle.excerpt_access.set');
      expect(accessEvents.slice(-3).map(e => e.detail)).toEqual([
        { actorId: reader.id, allowed: false },
        { actorId: reader.id, allowed: true },
        { actorId: reader.id, allowed: true },
      ]);
      expect((await read('excerpt', { ruleResultId: ruleId, evidenceIndex: 0 }, reader)).outcome).toBe('ok');
    });

    it('conceals an excerpt on a hidden Round even with the Source-owner right', async () => {
      const { request, ruleId, round } = await failedRequestWithExcerpt();
      const params = { ruleResultId: ruleId, evidenceIndex: 0 };
      expect(await read('excerpt', params, reader)).toMatchObject({ outcome: 'ok', data: { excerpt: EXCERPT } });
      const readAudits = async () => (await audit(request.id)).filter((event) => event.event_type === 'lifecycle.excerpt.read');
      const before = await readAudits();
      expect(before).toHaveLength(1);

      await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [round.modelId]);
      expect(await read('excerpt', params, reader)).toMatchObject({ outcome: 'ok', data: null });
      expect(await readAudits()).toEqual(before);
    });

    it('a token never reads an excerpt, and only an admin grants the right', async () => {
      const { ruleId } = await failedRequestWithExcerpt();
      expect((await read('excerpt', { ruleResultId: ruleId, evidenceIndex: 0 }, reader, noScopeToken)).outcome).toBe('forbidden');
      expect((await act('excerptAccessSet', { sourceOwner: SOURCE, actorId: user.id, allowed: true }, { who: manager })).outcome).toBe('forbidden');
      expect(fe(await act('excerptAccessSet', { sourceOwner: SOURCE, actorId: randomUUID(), allowed: true }))).toEqual(['actorId:not_found']);
    });

    const stored = async (ruleId: string) =>
      (await sql('select excerpt, deleted_at, deleted_reason from log_lifecycle.rule_result_excerpt where rule_result_id = $1 order by evidence_index', [ruleId])).rows as Row[];
    const noTextInAudit = async (...needles: string[]) => {
      for (const needle of needles) {
        const rows = await sql('select 1 from core.audit_log where workspace_id = $1 and (detail::text like $2 or summary like $2)', [WORKSPACE_ID, `%${needle}%`]);
        expect(rows.rows, needle).toEqual([]);
      }
    };
    const DAY = 86_400_000;

    describe('retention purge (ADR-0117 decision 7)', () => {
      it('erases the body only after the Round was closed for the retention days; rule results and evidence stay; the read says deleted', async () => {
        const { request, ruleId, round, attemptId } = await failedRequestWithExcerpt();
        // Open Round: never purged, however late the clock.
        expect((await purgeExpiredExcerpts({ db: dbHandle.db, now: () => new Date(Date.now() + 400 * DAY) })).erased).toBe(0);
        expect((await stored(ruleId))[0]).toMatchObject({ excerpt: EXCERPT, deleted_at: null });
        expect((await act('roundClose', { id: round.roundId }, { expectedVersion: '1' })).outcome).toBe('ok');
        // Before the boundary (default 90 days): nothing.
        expect((await purgeExpiredExcerpts({ db: dbHandle.db, now: () => new Date(Date.now() + 89 * DAY) })).erased).toBe(0);
        expect((await stored(ruleId))[0]).toMatchObject({ excerpt: EXCERPT, deleted_at: null });
        // After it: erased once, summary audit row without text, second run is a no-op.
        const run = await purgeExpiredExcerpts({ db: dbHandle.db, now: () => new Date(Date.now() + 91 * DAY) });
        expect(run.erased).toBeGreaterThanOrEqual(1);
        const row = (await stored(ruleId))[0];
        expect(row).toMatchObject({ excerpt: '', deleted_reason: 'retention' });
        expect(row?.deleted_at).not.toBeNull();
        expect((await purgeExpiredExcerpts({ db: dbHandle.db, now: () => new Date(Date.now() + 91 * DAY) })).erased).toBe(0);
        const summary = await sql("select detail, subject_type from core.audit_log where workspace_id = $1 and event_type = 'lifecycle.excerpt.purged' order by created_at desc limit 1", [WORKSPACE_ID]);
        expect(summary.rows[0]).toMatchObject({ subject_type: 'queue_settings', detail: { retentionDays: 90 } });
        await noTextInAudit(EXCERPT);
        // Evidence stays; the read says deleted, never text.
        const list = await read('ruleResults', { attemptId });
        expect(list.data.rows.find((r: Row) => r.ruleId === 'R1')).toMatchObject({ result: 'FAIL', observed: 'bad value' });
        const res = await read('excerpt', { ruleResultId: ruleId, evidenceIndex: 0 }, reader);
        expect(res.data).toEqual({ ruleResultId: ruleId, evidenceIndex: 0, deleted: true, excerpt: null });
        expect(JSON.stringify(res)).not.toContain(EXCERPT);
        expect((await audit(request.id)).filter((e) => e.event_type === 'lifecycle.excerpt.read')).toHaveLength(1);
      });

      it('uses the workspace retention setting', async () => {
        const { ruleId, round } = await failedRequestWithExcerpt();
        expect((await act('queueSettingsUpdate', { excerptRetentionDays: 10 })).outcome).toBe('ok');
        expect((await act('roundClose', { id: round.roundId }, { expectedVersion: '1' })).outcome).toBe('ok');
        expect((await purgeExpiredExcerpts({ db: dbHandle.db, now: () => new Date(Date.now() + 9 * DAY) })).erased).toBe(0);
        expect((await purgeExpiredExcerpts({ db: dbHandle.db, now: () => new Date(Date.now() + 11 * DAY) })).erased).toBeGreaterThanOrEqual(1);
        expect((await stored(ruleId))[0]).toMatchObject({ excerpt: '' });
      });

      it('works in batches of the given size', async () => {
        const { ruleId, round } = await failedRequestWithExcerpt();
        expect((await act('roundClose', { id: round.roundId }, { expectedVersion: '1' })).outcome).toBe('ok');
        const run = await purgeExpiredExcerpts({ db: dbHandle.db, now: () => new Date(Date.now() + 91 * DAY), batchSize: 1 });
        expect(run.erased).toBeGreaterThanOrEqual(1);
        expect((await stored(ruleId))[0]).toMatchObject({ excerpt: '' });
      });
    });

    describe('administrator deletion (excerptDelete)', () => {
      it('deletes at attempt scope with a reason; audited without text; the read says deleted', async () => {
        const { request, ruleId, attemptId } = await failedRequestWithExcerpt();
        const done = await act('excerptDelete', { scope: 'attempt', id: attemptId, reason: 'ticket-1234 customer request' });
        expect(done.outcome, JSON.stringify(done)).toBe('ok');
        expect(done.data.count).toBe(1);
        expect(done.data).toEqual({ count: 1 });
        expect(done.version).toBeNull();
        expect((await stored(ruleId))[0]).toMatchObject({ excerpt: '', deleted_reason: 'ticket-1234 customer request' });
        const ev = (await audit(request.id)).find((e) => e.event_type === 'lifecycle.excerpt.deleted');
        expect(ev?.detail).toEqual({ scope: 'attempt', count: 1, attemptId });
        await noTextInAudit(EXCERPT, 'ticket-1234');
        expect((await read('excerpt', { ruleResultId: ruleId, evidenceIndex: 0 }, reader)).data).toMatchObject({ deleted: true, excerpt: null });
        const alreadyRemoved = await act('excerptDelete', { scope: 'attempt', id: attemptId, reason: 'again' });
        expect(alreadyRemoved.data.count).toBe(0); // idempotent
        expect(alreadyRemoved).toMatchObject({ outcome: 'ok', version: null, replayed: false });
        expect(alreadyRemoved.data).toEqual({ count: 0 });
      });

      it('deletes at Round scope, also on an open Round', async () => {
        const { ruleId, round } = await failedRequestWithExcerpt();
        const done = await act('excerptDelete', { scope: 'round', id: round.roundId, reason: 'privacy' });
        expect(done.outcome, JSON.stringify(done)).toBe('ok');
        expect(done.data.count).toBe(1);
        expect(done.data).toEqual({ count: 1 });
        expect(done.version).toBeNull();
        expect((await stored(ruleId))[0]).toMatchObject({ excerpt: '' });
        const ev = await sql("select detail, subject_type, subject_id from core.audit_log where event_type = 'lifecycle.excerpt.deleted' and subject_id = $1", [round.roundId]);
        expect(ev.rows[0]).toMatchObject({ subject_type: 'validation_round', detail: { scope: 'round', count: 1 } });
      });

      it('needs a reason, an admin session, and an existing Round / attempt of this workspace', async () => {
        const { ruleId, round, attemptId } = await failedRequestWithExcerpt();
        expect(fe(await act('excerptDelete', { scope: 'round', id: round.roundId }))).toEqual(['reason:required']);
        expect(fe(await act('excerptDelete', { scope: 'round', id: round.roundId, reason: '   ' }))).toEqual(['reason:required']);
        expect(fe(await act('excerptDelete', { scope: 'attempt', id: randomUUID(), reason: 'x' }))).toEqual(['id:not_found']);
        expect(fe(await act('excerptDelete', { scope: 'round', id: attemptId, reason: 'x' }))).toEqual(['id:not_found']); // an attempt id is no Round
        expect((await act('excerptDelete', { scope: 'round', id: round.roundId, reason: 'x' }, { who: manager })).outcome).toBe('forbidden');
        expect((await act('excerptDelete', { scope: 'round', id: round.roundId, reason: 'x' }, { who: reader })).outcome).toBe('forbidden');
        // A token never deletes an excerpt (ADR-0117 decision 9): `console:access` is `workspace.admin`, a session-only
        // capability, so the check refuses it before any DML. A judged refusal on the menu port is HTTP 200 + `forbidden`.
        for (const [scope, id] of [['round', round.roundId], ['attempt', attemptId]] as const) {
          const asToken = await act('excerptDelete', { scope, id, reason: 'x' }, { token: noScopeToken });
          expect(asToken.outcome, scope).toBe('forbidden');
          expect((await stored(ruleId))[0], scope).toMatchObject({ excerpt: EXCERPT, deleted_at: null, deleted_reason: null });
        }
      });

      it('an admin right withdrawn while a Round-scope deletion waits for the Round owner is forbidden and erases nothing (#3431)', async () => {
        const { ruleId, round } = await failedRequestWithExcerpt();
        const who = await person('admin');
        try {
          const res = await afterLockWait(
            migrate.pool,
            ['select 1 from knowledge.equipment_model where id = $1 for update', [round.modelId]],
            () => act('excerptDelete', { scope: 'round', id: round.roundId, reason: 'privacy' }, { who }),
            () => sql("insert into permission.permission_denies (workspace_id, actor_id, capability, reason, created_by_actor_id) values ($1, $2, 'workspace.admin', 'synthetic', $3)", [WORKSPACE_ID, who.id, admin.id]),
          );
          expect(res.outcome, JSON.stringify(res)).toBe('forbidden');
        } finally {
          await sql('delete from permission.permission_denies where actor_id = $1', [who.id]);
        }
        expect((await stored(ruleId))[0]).toMatchObject({ excerpt: EXCERPT, deleted_at: null, deleted_reason: null });
        expect((await sql("select 1 from core.audit_log where event_type = 'lifecycle.excerpt.deleted' and subject_id = $1", [round.roundId])).rows).toEqual([]);
      });
    });

    it('the runtime role cannot UPDATE or DELETE the excerpt table directly; even the owner may only erase a live row once', async () => {
      const { ruleId } = await failedRequestWithExcerpt();
      const app_ = (text: string, params: unknown[] = []) => dbHandle.pool.query(text, params);
      await expect(app_("update log_lifecycle.rule_result_excerpt set excerpt = '' where rule_result_id = $1", [ruleId])).rejects.toThrow(/permission denied/);
      await expect(app_("update log_lifecycle.rule_result_excerpt set deleted_at = now() where rule_result_id = $1", [ruleId])).rejects.toThrow(/permission denied/);
      await expect(app_('delete from log_lifecycle.rule_result_excerpt where rule_result_id = $1', [ruleId])).rejects.toThrow(/permission denied/);
      // The guard trigger refuses every UPDATE except body -> empty with deleted_at + reason set.
      await expect(sql("update log_lifecycle.rule_result_excerpt set excerpt = 'edited' where rule_result_id = $1", [ruleId])).rejects.toThrow(/can only be erased once/);
      await expect(sql("update log_lifecycle.rule_result_excerpt set deleted_at = now() where rule_result_id = $1", [ruleId])).rejects.toThrow(/length_check|can only be erased once/);
      await expect(sql("update log_lifecycle.rule_result_excerpt set excerpt = '', deleted_at = now() where rule_result_id = $1", [ruleId])).rejects.toThrow(/can only be erased once/); // no reason
      await expect(sql("update log_lifecycle.rule_result_excerpt set evidence_index = 5, excerpt = '', deleted_at = now(), deleted_reason = 'x' where rule_result_id = $1", [ruleId])).rejects.toThrow(/can only be erased once/);
      // Not even the owner removes a row: the tombstone stays.
      await expect(sql('delete from log_lifecycle.rule_result_excerpt where rule_result_id = $1', [ruleId])).rejects.toThrow(/cannot be deleted/);
      expect((await stored(ruleId))[0]).toMatchObject({ excerpt: EXCERPT, deleted_at: null });
      // The one door the runtime role has: the definer function, which needs exactly one scope and another workspace sees nothing.
      await expect(app_("select log_lifecycle.erase_excerpts($1, null, null, null, 'x', 10)", [WORKSPACE_ID])).rejects.toThrow(/exactly one scope/);
      expect((await app_("select log_lifecycle.erase_excerpts($1, $2, null, null, 'x', 10) as n", [randomUUID(), randomUUID()])).rows[0].n).toBe(0);
      await sql("update log_lifecycle.rule_result_excerpt set excerpt = '', deleted_at = now(), deleted_reason = 'x' where rule_result_id = $1", [ruleId]);
      await expect(sql("update log_lifecycle.rule_result_excerpt set deleted_reason = 'y' where rule_result_id = $1", [ruleId])).rejects.toThrow(/can only be erased once/);
      await expect(sql('delete from log_lifecycle.rule_result_excerpt where rule_result_id = $1', [ruleId])).rejects.toThrow(/cannot be deleted/); // the erased tombstone too
      expect((await stored(ruleId))).toHaveLength(1);
    });
    describe('evidenceStates (#1815 A2)', () => {
      it('returns live and unsubmitted states, same-file hash mismatches and no body or audit text', async () => {
        const { ruleId, request } = await failedRequestWithExcerpt();
        const got = await read('evidenceStates', { ruleResultId: ruleId }, reader);
        expect(got.outcome).toBe('ok');
        expect(got.data.rows).toEqual([
          { ruleResultId: ruleId, evidenceIndex: 0, evidenceRef: { fileRef: FILES()[0]?.fileRef, line: 12, fileSha256: H('b') }, excerptState: 'not_loaded', sourceState: 'hash_mismatch' },
          { ruleResultId: ruleId, evidenceIndex: 1, evidenceRef: { fileRef: FILES()[1]?.fileRef, line: 2, fileSha256: H('c') }, excerptState: 'not_submitted', sourceState: 'hash_mismatch' },
        ]);
        expect(Object.keys(got.data)).toEqual(['rows']);
        expect(JSON.stringify(got)).not.toContain(EXCERPT);
        expect(JSON.stringify(await audit(request.id))).not.toContain(EXCERPT);
      });

      it('checks source rights each call, preserves public not_submitted, and refuses tokens', async () => {
        const { ruleId } = await failedRequestWithExcerpt();
        const denied = await read('evidenceStates', { ruleResultId: ruleId }, user);
        expect(denied.outcome).toBe('ok');
        expect(denied.data.rows.map((r: Row) => [r.excerptState, r.sourceState])).toEqual([['no_permission', 'no_permission'], ['not_submitted', 'no_permission']]);
        expect((await read('evidenceStates', { ruleResultId: ruleId }, reader)).data.rows[0].excerptState).toBe('not_loaded');
        expect((await act('excerptAccessSet', { sourceOwner: SOURCE, actorId: reader.id, allowed: false })).outcome).toBe('ok');
        expect((await read('evidenceStates', { ruleResultId: ruleId }, reader)).data.rows[0].excerptState).toBe('no_permission');
        expect((await act('excerptAccessSet', { sourceOwner: SOURCE, actorId: reader.id, allowed: true })).outcome).toBe('ok');
        expect((await read('evidenceStates', { ruleResultId: ruleId }, reader, noScopeToken)).outcome).toBe('forbidden');
      });

      it('refuses a token that passes the platform read permission before looking up source state', async () => {
        const { ruleId } = await failedRequestWithExcerpt();
        const token = await issueServiceToken(systemA, ['workspace.read']);
        expect(await read('evidenceStates', { ruleResultId: ruleId }, reader, token)).toMatchObject({ outcome: 'forbidden', data: null, message: 'evidence state reads need a login session' });
      });

      it('treats hidden and unknown results as missing and rejects index probes or unknown keys', async () => {
        const { ruleId, round } = await failedRequestWithExcerpt();
        await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [round.modelId]);
        for (const who of [reader, user]) expect(await read('evidenceStates', { ruleResultId: ruleId }, who)).toMatchObject({ outcome: 'ok', data: null });
        expect(await read('evidenceStates', { ruleResultId: randomUUID() }, user)).toMatchObject({ outcome: 'ok', data: null });
        for (const params of [{ ruleResultId: ruleId, evidenceIndex: 19 }, { ruleResultId: ruleId, extra: true }, { ruleResultId: 'bad' }]) {
          expect((await read('evidenceStates', params)).outcome).toBe('error');
        }
      });

      it.each(['retention', 'synthetic-admin-reason', 'legacy-unknown'])('never guesses erasure provenance from free text (%s)', async (reason) => {
        const { ruleId, attemptId } = await failedRequestWithExcerpt();
        expect((await act('excerptDelete', { scope: 'attempt', id: attemptId, reason })).outcome).toBe('ok');
        const got = await read('evidenceStates', { ruleResultId: ruleId }, reader);
        expect(got.data.rows[0].excerptState).toBe('unknown');
        expect(JSON.stringify(got)).not.toContain(reason);
      });

      it('keeps purge erasure unknown because the same retention marker is also accepted from admins', async () => {
        const { ruleId, round } = await failedRequestWithExcerpt();
        expect((await act('roundClose', { id: round.roundId }, { expectedVersion: '1' })).outcome).toBe('ok');
        await purgeExpiredExcerpts({ db: dbHandle.db, now: () => new Date(Date.now() + 100 * DAY) });
        expect((await stored(ruleId))[0]).toMatchObject({ deleted_reason: 'retention' });
        expect((await read('evidenceStates', { ruleResultId: ruleId }, reader)).data.rows[0].excerptState).toBe('unknown');
      });

      it('preserves duplicate indices and leaves a matching Source unchecked', async () => {
        const round = await makeRound();
        const request = await makeRequest(round.roundId);
        const claimed = (await claim()).json();
        const loc = { fileRef: FILES()[0]?.fileRef, line: 7, fileSha256: H('a') };
        expect((await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule('SYN-1', 'FAIL', true, { evidence: [{ ...loc, excerpt: EXCERPT }, loc] })]))).statusCode).toBe(200);
        const ruleId = (await sql('select id from log_lifecycle.rule_result where attempt_id = $1', [claimed.attempt.id])).rows[0].id;
        const got = await read('evidenceStates', { ruleResultId: ruleId }, reader);
        expect(got.data.rows.map((r: Row) => [r.evidenceIndex, r.excerptState, r.sourceState])).toEqual([[0, 'not_loaded', 'not_checked'], [1, 'not_submitted', 'not_checked']]);
        expect(got.data.rows[0].evidenceRef).toEqual(got.data.rows[1].evidenceRef);
      });
    });

  });

  describe('reads', () => {
    it('filters the list by state, priority and immediate, and reports the immediate share of the filtered set', async () => {
      const round = await makeRound();
      await makeRequest(round.roundId, { priority: 0 });
      const imm = await makeRequest(round.roundId, { priority: 2, immediate: true });
      const claimedBody = (await claim()).json();
      expect(claimedBody.request.id).toBe(imm.id);
      const all = await read('requests', { roundId: round.roundId });
      expect(all.data).toMatchObject({ total: 2, immediateTotal: 1 });
      expect((await read('requests', { roundId: round.roundId, states: ['claimed'] })).data.rows.map((r: Row) => r.id)).toEqual([imm.id]);
      expect((await read('requests', { roundId: round.roundId, immediate: false })).data.total).toBe(1);
      expect((await read('requests', { roundId: round.roundId, priority: 2 })).data.total).toBe(1);
      const bad = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers: { 'content-type': 'application/json', ...cookieHeader(admin.cookie) }, payload: JSON.stringify({ endpoint: 'logLifecycle.requests', context: {}, params: { states: ['nope'] } }) });
      expect(bad.json().outcome).toBe('error');
      const unknown = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers: { 'content-type': 'application/json', ...cookieHeader(admin.cookie) }, payload: JSON.stringify({ endpoint: 'logLifecycle.requests', context: {}, params: { workspaceId: 'x' } }) });
      expect(unknown.json().outcome).toBe('error');
    });

    it('an unknown request or attempt answers ok with null / an empty page', async () => {
      expect((await read('requestDetail', { requestId: randomUUID() })).data).toBeNull();
      expect((await read('ruleResults', { attemptId: randomUUID() })).data).toEqual({ total: 0, rows: [] });
    });

    it('returns attempts only while the request is visible', async () => {
      const { modelId, roundId } = await makeRound();
      const { id: requestId } = await makeRequest(roundId);
      const claimed = await claim();
      expect(claimed.statusCode).toBe(200);
      const { attempt } = claimed.json<{ attempt: { id: string } }>();
      const params = { requestId };
      expect(await read('requestDetail', params, user)).toMatchObject({
        outcome: 'ok', data: { id: requestId, attempts: [{ id: attempt.id, attemptNo: 1 }] },
      });

      await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
      expect(await read('requestDetail', params, user)).toMatchObject({ outcome: 'ok', data: null });
    });
  });

  describe('evidence side table and logExplorer.evidenceLinks (#1470 X-d)', () => {
    const queryLinks = (params: Record<string, unknown>, who: Person = user, token?: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/menu-query',
        headers: { 'content-type': 'application/json', ...(token ? bearer(token) : cookieHeader(who.cookie)) },
        payload: JSON.stringify({ endpoint: 'logExplorer.evidenceLinks', context: {}, params }),
      });
    const readLinks = async (params: Record<string, unknown>, who: Person = user, token?: string): Promise<Answer> => {
      const res = await queryLinks(params, who, token);
      expect(res.statusCode, res.body).toBe(200);
      return res.json<Answer>();
    };
    /** A token row inserted directly (a personal token or a scope set the issue route does not offer). */
    const rawToken = async (actorId: string, kind: 'personal' | 'service', scopes: string[]) => {
      const prefix = randomUUID().replace(/-/g, '').slice(0, 8);
      const value = `ap_${prefix}_${Buffer.from(randomUUID() + randomUUID()).toString('base64url').slice(0, 43)}`;
      await sql(
        `insert into core.api_tokens (workspace_id, actor_id, kind, name, prefix, secret_hash, scopes, created_by) values ($1,$2,$3,'raw',$4,$5,$6,$7)`,
        [WORKSPACE_ID, actorId, kind, prefix, hashToken(value), scopes, kind === 'personal' ? actorId : admin.id],
      );
      return value;
    };
    /** A sample set of the default two files plus `extra` file references. */
    const sampleWith = (...extra: string[]) => ({
      files: [...FILES(), ...extra.map((fileRef, i) => ({ fileRef, order: 3 + i, sha256: H('a') }))],
      sourceOwner: SOURCE,
    });
    /** The same chain (project → round → request → attempt → rule result → side row) in a second workspace, by SQL. */
    async function seedForeignChain(location: { fileRef: string; line: number; fileSha256: string }) {
      if (!foreignWorkspaceId) {
        foreignWorkspaceId = randomUUID();
        await sql("insert into core.workspaces (id, name) values ($1, $2)", [foreignWorkspaceId, `${TAG}-foreign`]);
      }
      const ids = { project: randomUUID(), round: randomUUID(), request: randomUUID(), attempt: randomUUID(), result: randomUUID() };
      const sample = JSON.stringify({ files: [{ fileRef: location.fileRef, order: 1, sha256: H('a') }], sourceOwner: SOURCE });
      await sql(
        `insert into log_lifecycle.development_project (id, workspace_id, model_id, kind, owner_actor_id, created_by, updated_by) values ($1,$2,$3,'new',$4,$4,$4)`,
        [ids.project, foreignWorkspaceId, randomUUID(), admin.id],
      );
      await sql(
        `insert into log_lifecycle.validation_round (id, workspace_id, project_id, seq, stage, sample_set, sample_manifest_digest, created_by, updated_by) values ($1,$2,$3,1,'registered',$4::jsonb,$5,$6,$6)`,
        [ids.round, foreignWorkspaceId, ids.project, sample, H('c'), admin.id],
      );
      await sql(
        `insert into log_lifecycle.execution_request (id, workspace_id, round_id, priority, request_digest, requested_by_actor_id, idempotency_key) values ($1,$2,$3,1,$4,$5,$6)`,
        [ids.request, foreignWorkspaceId, ids.round, H('d'), admin.id, `${TAG}-foreign-${ids.request}`],
      );
      await sql(
        `insert into log_lifecycle.execution_attempt (id, workspace_id, request_id, attempt_no, worker_actor_id, input_manifest_digest, outcome, verdict, result_digest, ended_at) values ($1,$2,$3,1,$4,$5,'succeeded','fail',$6,now())`,
        [ids.attempt, foreignWorkspaceId, ids.request, systemA, H('c'), H('e')],
      );
      await sql(`insert into log_lifecycle.rule_result (id, workspace_id, attempt_id, rule_id, result, required, evidence) values ($1,$2,$3,'FOREIGN','FAIL',true,$4::jsonb)`, [
        ids.result,
        foreignWorkspaceId,
        ids.attempt,
        JSON.stringify([{ ...location, hasExcerpt: false }]),
      ]);
      await sql(`insert into log_lifecycle.rule_result_evidence (rule_result_id, workspace_id, file_ref, line, file_sha256) values ($1,$2,$3,$4,$5)`, [
        ids.result,
        foreignWorkspaceId,
        location.fileRef,
        location.line,
        location.fileSha256,
      ]);
      return ids;
    }
    // `line` is a bigint column (the pg driver returns text): read it back as a number.
    const sideRows = async (ruleResultId: string) =>
      (await sql('select file_ref, line, file_sha256 from log_lifecycle.rule_result_evidence where rule_result_id = $1 order by file_ref, line', [ruleResultId])).rows.map(
        (r) => ({ ...r, line: Number(r.line) }),
      ) as Row[];
    /** A round with one claimed request answered with `rules`; returns the ids. */
    async function answered(rules: Row[], sample = SAMPLE()) {
      const round = await makeRound(sample);
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      const res = await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, rules));
      return { round, request, claimed, res, attemptId: claimed.attempt.id as string };
    }
    const ruleIdOf = async (attemptId: string, key: string) =>
      (await sql('select id from log_lifecycle.rule_result where attempt_id = $1 and rule_id = $2', [attemptId, key])).rows[0]?.id as string | undefined;
    const F1 = FILES()[0]?.fileRef ?? '';
    const F2 = FILES()[1]?.fileRef ?? '';

    it('writes one side row per distinct location with the result, no text, and the runtime role cannot edit or delete them', async () => {
      const dup = { fileRef: F1, line: 7, fileSha256: H('d') };
      const a = await answered([rule('R1', 'FAIL', true, { evidence: [dup, { ...dup, excerpt: 'same place, with text' }, { fileRef: F2, line: 3, fileSha256: H('e') }] })]);
      expect(a.res.statusCode).toBe(200);
      const id = (await ruleIdOf(a.attemptId, 'R1')) ?? '';
      expect(await sideRows(id)).toEqual([
        { file_ref: F1, line: 7, file_sha256: H('d') },
        { file_ref: F2, line: 3, file_sha256: H('e') },
      ]);
      const cols = (await sql("select column_name from information_schema.columns where table_schema = 'log_lifecycle' and table_name = 'rule_result_evidence'")).rows.map((r) => r.column_name);
      expect(cols.sort()).toEqual(['file_ref', 'file_sha256', 'line', 'rule_result_id', 'workspace_id']);
      const app_ = (text: string) => dbHandle.pool.query(text, [id]);
      await expect(app_("update log_lifecycle.rule_result_evidence set line = 9 where rule_result_id = $1")).rejects.toThrow(/permission denied/);
      await expect(app_('delete from log_lifecycle.rule_result_evidence where rule_result_id = $1')).rejects.toThrow(/permission denied/);
      await expect(sql('update log_lifecycle.rule_result_evidence set line = 9 where rule_result_id = $1', [id])).rejects.toThrow(/append-only/);
      await expect(sql('delete from log_lifecycle.rule_result_evidence where rule_result_id = $1', [id])).rejects.toThrow(/append-only/);
      // Same-workspace composite FK: a row naming another workspace for this result is refused.
      const other = (await sql('select id from core.workspaces where id <> $1 limit 1', [WORKSPACE_ID])).rows[0]?.id as string | undefined;
      if (other) {
        await expect(sql('insert into log_lifecycle.rule_result_evidence (rule_result_id, workspace_id, file_ref, line, file_sha256) values ($1,$2,$3,1,$4)', [id, other, F1, H('d')])).rejects.toThrow(/foreign key/);
      }
    });

    it('a failed side insert rolls the result back: no rule result, the attempt still running', async () => {
      await sql(`create or replace function log_lifecycle.test_evidence_fail() returns trigger language plpgsql as $f$ begin if new.file_ref like '%ROLLBACK-MARK%' then raise exception 'side insert refused'; end if; return new; end $f$`);
      await sql('create trigger test_evidence_fail before insert on log_lifecycle.rule_result_evidence for each row execute function log_lifecycle.test_evidence_fail()');
      try {
        const marked = `${F1}-ROLLBACK-MARK`;
        const a = await answered([rule('R1', 'PASS'), rule('R2', 'FAIL', true, { evidence: [{ fileRef: marked, line: 1, fileSha256: H('f') }] })], sampleWith(marked));
        // The marker file is in the Round sample, so the payload passes validation and the failure comes from the side insert itself.
        expect(a.res.statusCode).toBeGreaterThanOrEqual(500);
        expect(a.res.body).not.toContain('not_in_sample');
        expect((await sql('select count(*)::int as n from log_lifecycle.rule_result where attempt_id = $1', [a.attemptId])).rows[0]?.n).toBe(0);
        expect((await attempts(a.request.id))[0]).toMatchObject({ outcome: 'running' });
      } finally {
        await sql('drop trigger test_evidence_fail on log_lifecycle.rule_result_evidence');
        await sql('drop function log_lifecycle.test_evidence_fail()');
      }
    });

    it('backfills side rows from the jsonb evidence of existing results, idempotently', async () => {
      const BIG = 2_147_483_648;
      const a = await answered([rule('R1', 'FAIL', true, { evidence: [{ fileRef: F1, line: 21, fileSha256: H('a') }, { fileRef: F2, line: 22, fileSha256: H('b') }, { fileRef: F2, line: BIG, fileSha256: H('b') }] })]);
      const id = (await ruleIdOf(a.attemptId, 'R1')) ?? '';
      const c = await migrate.pool.connect();
      try {
        await c.query('alter table log_lifecycle.rule_result_evidence disable trigger rule_result_evidence_append_only');
        await c.query('delete from log_lifecycle.rule_result_evidence where rule_result_id = $1', [id]);
        await c.query('alter table log_lifecycle.rule_result_evidence enable trigger rule_result_evidence_append_only');
      } finally {
        c.release();
      }
      expect(await sideRows(id)).toEqual([]);
      const migrations = new URL('../../../../migrations/', import.meta.url);
      const name = readdirSync(migrations).find((f) => f.endsWith('_rule_result_evidence.sql'));
      const file = readFileSync(new URL(name ?? 'missing', migrations), 'utf8');
      const backfill = file.slice(file.indexOf('INSERT INTO log_lifecycle.rule_result_evidence'));
      await sql(backfill);
      await sql(backfill);
      expect(await sideRows(id)).toEqual([
        { file_ref: F1, line: 21, file_sha256: H('a') },
        { file_ref: F2, line: 22, file_sha256: H('b') },
        { file_ref: F2, line: BIG, file_sha256: H('b') },
      ]);
    });

    it('stores and finds a line above the 32-bit range (2147483648)', async () => {
      const LOC = { fileRef: F1, line: 2_147_483_648, fileSha256: H('7') };
      const a = await answered([rule('RBIG', 'FAIL', true, { evidence: [LOC] })]);
      expect(a.res.statusCode, a.res.body).toBe(200);
      expect(await sideRows((await ruleIdOf(a.attemptId, 'RBIG')) ?? '')).toEqual([{ file_ref: F1, line: 2_147_483_648, file_sha256: H('7') }]);
      const got = await readLinks(LOC);
      expect(got.outcome).toBe('ok');
      expect(got.data.results.total).toBe(1);
      expect(got.data.results.rows[0]).toMatchObject({ ruleKey: 'RBIG', roundId: a.round.roundId });
    });

    it('finds the rule results and Rounds that cite a location, newest first, deduped, paged; a body never appears', async () => {
      const LOC = { fileRef: `s3://${TAG}/lookup.log`, line: 40, fileSha256: H('9') };
      const first = await answered([rule('RA', 'FAIL', true, { evidence: [{ ...LOC, excerpt: `secret-body-${TAG}` }, { ...LOC }] }), rule('RB', 'WARN', false, { evidence: [LOC] })], sampleWith(LOC.fileRef));
      const second = await answered([rule('RC', 'PASS', true, { evidence: [LOC, { fileRef: F1, line: 1, fileSha256: H('1') }] })], sampleWith(LOC.fileRef));
      expect(first.res.statusCode).toBe(200);
      expect(second.res.statusCode).toBe(200);
      const got = await readLinks(LOC);
      expect(got.outcome).toBe('ok');
      expect(got.data.results.total).toBe(3);
      expect(got.data.results.rows.map((r: Row) => r.ruleKey)[0]).toBe('RC'); // the newest attempt first
      expect(new Set(got.data.results.rows.map((r: Row) => r.ruleKey))).toEqual(new Set(['RA', 'RB', 'RC']));
      expect(got.data.results.rows.find((r: Row) => r.ruleKey === 'RA')).toMatchObject({ result: 'FAIL', required: true, roundId: first.round.roundId, requestId: first.request.id, attemptId: first.attemptId });
      expect(got.data.rounds.total).toBe(2);
      expect(got.data.rounds.rows.map((r: Row) => r.roundId)).toEqual([second.round.roundId, first.round.roundId]);
      expect(got.data.rounds.rows[1]).toMatchObject({ citingResults: 2, status: 'open' });
      expect(JSON.stringify(got)).not.toContain('secret-body');
      // Paging: one per page, no overlap, same total.
      const p0 = await readLinks({ ...LOC, pageSize: 1, page: 0 });
      const p1 = await readLinks({ ...LOC, pageSize: 1, page: 1 });
      expect(p0.data.results.rows).toHaveLength(1);
      expect(p1.data.results.rows).toHaveLength(1);
      expect(p0.data.results.rows[0].ruleResultId).not.toBe(p1.data.results.rows[0].ruleResultId);
      expect(p1.data.results.total).toBe(3);
      // Unknown location, other line or other hash: the same empty answer.
      for (const miss of [{ ...LOC, line: 41 }, { ...LOC, fileSha256: H('8') }, { ...LOC, fileRef: 'nope' }]) {
        expect((await readLinks(miss)).data).toEqual({ results: { total: 0, rows: [] }, rounds: { total: 0, rows: [] } });
      }
    });

    it('answers one evidenceLinks read with one statement that carries the visibility predicate once (#1850)', async () => {
      // The visibility predicate is ~13 nested `exists`; Postgres plans every copy on every read (≈5–10 ms CPU warm, ≈0.3 ms
      // execution). The time of a read grew with the number of copies it planned (four, in three statements), and under a
      // contended CPU it went from ≈30 ms to 0.6–1.3 s while the other statements of the request stayed fast (#1850).
      // The read must plan the predicate ONCE: one statement, one copy.
      const LOC = { fileRef: `s3://${TAG}/structure.log`, line: 40, fileSha256: H('9') };
      const seeded = await answered([rule('RS', 'FAIL', true, { evidence: [LOC] })], sampleWith(LOC.fileRef));
      expect(seeded.res.statusCode).toBe(200);
      const statements: string[] = [];
      const clientQuery = pg.Client.prototype.query;
      // One-off capture wrapper: same signature as the original method (the compiler cannot infer the overloads).
      const captured = function capturedQuery(this: pg.Client, ...args: Parameters<typeof clientQuery>) {
        const first = args[0] as unknown as { text?: string } | string;
        statements.push(typeof first === 'string' ? first : (first?.text ?? ''));
        return clientQuery.apply(this, args);
      } as typeof clientQuery;
      pg.Client.prototype.query = captured;
      try {
        const got = await readLinks(LOC);
        expect(got.outcome).toBe('ok');
        expect(got.data.results.total).toBe(1);
        expect(got.data.rounds.total).toBe(1);
      } finally {
        pg.Client.prototype.query = clientQuery;
      }
      const evidence = statements.filter((s) => s.includes('rule_result_evidence') && s.includes('exists'));
      expect(evidence).toHaveLength(1); // both pages and both totals ride in one statement
      // One copy of the predicate: its attempt level (`execution_attempt acl_a`) appears once in the whole read.
      expect(evidence.join('\n').split('log_lifecycle.execution_attempt acl_a').length - 1).toBe(1);
    });

    it('evidenceStates hides a result from another workspace', async () => {
      const foreign = await seedForeignChain({ fileRef: `s3://${TAG}/state-foreign.log`, line: 1, fileSha256: H('a') });
      expect(await read('evidenceStates', { ruleResultId: foreign.result }, reader)).toMatchObject({ outcome: 'ok', data: null });
    });

    it('another workspace\'s citation answers like an unknown location and never changes a total or a page', async () => {
      const LOC = { fileRef: `s3://${TAG}/iso.log`, line: 5, fileSha256: H('6') };
      const FOREIGN_ONLY = { fileRef: `s3://${TAG}/iso-foreign.log`, line: 6, fileSha256: H('5') };
      const mine = await answered([rule('RISO', 'FAIL', true, { evidence: [LOC] })], sampleWith(LOC.fileRef));
      expect(mine.res.statusCode, mine.res.body).toBe(200);
      const unknown = (await readLinks({ ...FOREIGN_ONLY, fileRef: `s3://${TAG}/never.log` })).data;
      const before = (await readLinks({ ...LOC, pageSize: 1 })).data;
      const beforeForeignOnly = (await readLinks(FOREIGN_ONLY)).data;
      expect(beforeForeignOnly).toEqual(unknown);
      // The same location cited in a real chain of another workspace, and a location only that workspace cites.
      const sameLocation = await seedForeignChain(LOC);
      await seedForeignChain(FOREIGN_ONLY);
      const foreignRow = (await sql('select count(*)::int as n from log_lifecycle.rule_result_evidence where workspace_id = $1 and rule_result_id = $2', [foreignWorkspaceId, sameLocation.result])).rows[0];
      expect(foreignRow?.n).toBe(1);
      const after = (await readLinks({ ...LOC, pageSize: 1 })).data;
      expect(after).toEqual(before);
      expect(after.results.total).toBe(1);
      expect(after.rounds.total).toBe(1);
      expect(JSON.stringify(after)).not.toContain(sameLocation.round);
      expect(JSON.stringify(after)).not.toContain(sameLocation.result);
      expect((await readLinks({ ...LOC, pageSize: 1, page: 1 })).data).toEqual({ results: { total: 1, rows: [] }, rounds: { total: 1, rows: [] } });
      expect((await readLinks(FOREIGN_ONLY)).data).toEqual(unknown);
      expect(unknown).toEqual({ results: { total: 0, rows: [] }, rounds: { total: 0, rows: [] } });
    });

    it('a token needs workspace.read: a personal and a service token without it are refused, with it they read', async () => {
      const LOC = { fileRef: `s3://${TAG}/tok.log`, line: 8, fileSha256: H('4') };
      const a = await answered([rule('RTOK', 'FAIL', true, { evidence: [LOC] })], sampleWith(LOC.fileRef));
      expect(a.res.statusCode, a.res.body).toBe(200);
      // The Actor can read (role user holds workspace.read); only the token scopes differ.
      const personalWithout = await rawToken(user.id, 'personal', ['lifecycle.round.manage']);
      const serviceWithout = await rawToken(systemA, 'service', ['validation.worker']);
      const personalWith = await rawToken(user.id, 'personal', ['workspace.read']);
      const serviceWith = await rawToken(systemA, 'service', ['workspace.read']);
      expect((await readLinks(LOC, user)).outcome).toBe('ok'); // the session control: same Actor, same location
      for (const token of [personalWithout, serviceWithout]) {
        const res = await queryLinks(LOC, user, token);
        const refused = res.statusCode >= 400 || res.json<Answer>().outcome !== 'ok';
        expect(refused, res.body).toBe(true);
        expect(res.body).not.toContain('RTOK');
        expect(res.body).not.toContain(a.round.roundId);
      }
      for (const token of [personalWith, serviceWith]) {
        const got = await readLinks(LOC, user, token);
        expect(got.outcome).toBe('ok');
        expect(got.data.results.total).toBe(1);
        expect(got.data.results.rows[0]).toMatchObject({ ruleKey: 'RTOK', roundId: a.round.roundId });
      }
    });

    it('refuses bad or unknown params; the audit log gets no new row', async () => {
      const before = (await sql('select count(*)::int as n from core.audit_log where workspace_id = $1', [WORKSPACE_ID])).rows[0]?.n as number;
      for (const bad of [{}, { fileRef: 'x', line: 0, fileSha256: H('a') }, { fileRef: 'x', line: 1, fileSha256: 'abc' }, { fileRef: '', line: 1, fileSha256: H('a') }, { fileRef: 'x', line: 1, fileSha256: H('a'), workspaceId: 'x' }, { fileRef: 'x', line: 1, fileSha256: H('a'), pageSize: 1000 }]) {
        expect((await readLinks(bad)).outcome).toBe('error');
      }
      expect((await sql('select count(*)::int as n from core.audit_log where workspace_id = $1', [WORKSPACE_ID])).rows[0]?.n).toBe(before);
    });
  });

  describe('DB walls', () => {
    it('rejects an execution request with an unknown initial state', async () => {
      const { roundId } = await makeRound();
      await expect(dbHandle.db.insert(executionRequests).values({
        workspaceId: WORKSPACE_ID,
        roundId,
        priority: 0,
        state: sqlExpr`${'unknown'}`,
        requestDigest: H('a'),
        requestedByActorId: admin.id,
        idempotencyKey: randomUUID(),
      })).rejects.toMatchObject({ cause: { code: '23514', constraint: 'execution_request_state_check' } });
    });

    const updateRequestAsApp = (id: string, assignments: string) => dbHandle.pool.query(
      `update log_lifecycle.execution_request set ${assignments}, row_version = row_version + 1 where id = $1`, [id],
    );

    it.each([null, 'claimed'] as const)('rejects a direct restore with %s cancellation provenance', async (cancelledFrom) => {
      const { roundId } = await makeRound();
      const { id } = await makeRequest(roundId);
      if (cancelledFrom === 'claimed') {
        expect((await claim()).json()).toMatchObject({ request: { id } });
        expect((await act('requestCancel', { id, reason: 'stop' }, { expectedVersion: '2' })).outcome).toBe('ok');
      } else {
        await updateRequestAsApp(id, "state = 'cancelled'");
      }
      expect(await requestRow(id)).toMatchObject({ cancelled_from: cancelledFrom });
      await expect(updateRequestAsApp(id, "state = 'queued', cancelled_from = null")).rejects.toThrow(/cannot move from cancelled to queued/);
    });

    it.each([
      ["state = 'cancelled', cancelled_from = 'claimed'", /cancelled_from must match the previous state/],
      ["cancelled_from = 'queued'", /execution_request_cancelled_from_check/],
    ] as const)('rejects %s on a queued request', async (assignments, error) => {
      const { roundId } = await makeRound();
      const { id } = await makeRequest(roundId);
      await expect(updateRequestAsApp(id, assignments)).rejects.toThrow(error);
    });

    it.each([
      ["cancelled_from = 'claimed'", /cancelled_from cannot change while cancelled/],
      ["state = 'queued', cancelled_from = null, attempt_count = attempt_count + 1", /cannot move from cancelled to queued/],
      ["state = 'queued'", /cannot move from cancelled to queued/],
    ] as const)('rejects %s on a queued-cancelled request', async (assignments, error) => {
      const { roundId } = await makeRound();
      const { id, version } = await makeRequest(roundId);
      expect((await act('requestCancel', { id }, { expectedVersion: version })).outcome).toBe('ok');
      await expect(updateRequestAsApp(id, assignments)).rejects.toThrow(error);
    });

    it('the runtime role cannot edit a rule result, delete a request, or move a terminal request', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const claimed = (await claim()).json();
      await post(workerA, `/requests/${request.id}/result`, resultBody(claimed, [rule('R1', 'PASS')]));
      const app_ = (text: string, params: unknown[] = []) => dbHandle.pool.query(text, params);
      await expect(app_("update log_lifecycle.rule_result set result = 'FAIL' where attempt_id = $1", [claimed.attempt.id])).rejects.toThrow(/permission denied/);
      await expect(app_('delete from log_lifecycle.execution_request where id = $1', [request.id])).rejects.toThrow(/permission denied/);
      await expect(app_('delete from log_lifecycle.rule_result where attempt_id = $1', [claimed.attempt.id])).rejects.toThrow(/permission denied/);
      await expect(app_("update log_lifecycle.execution_request set state = 'queued', row_version = row_version + 1 where id = $1", [request.id])).rejects.toThrow(/cannot move from succeeded to queued/);
      await expect(app_("update log_lifecycle.execution_request set priority = 0, row_version = row_version + 1 where id = $1", [request.id])).rejects.toThrow(/permission denied/);
      await expect(sql("update log_lifecycle.execution_request set priority = 0, row_version = row_version + 1 where id = $1", [request.id])).rejects.toThrow(/identity columns cannot change/);
      await expect(sql("update log_lifecycle.execution_request set cancel_reason = 'x' where id = $1", [request.id])).rejects.toThrow(/row_version/);
      await expect(sql("update log_lifecycle.execution_attempt set verdict = 'fail' where request_id = $1", [request.id])).rejects.toThrow(/final/);
    });

    it('a round keeps its samples once a request exists (round_guard) and the request digest ties to them', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      await expect(sql("update log_lifecycle.validation_round set sample_set = '{\"files\":[],\"sourceOwner\":\"x\"}'::jsonb, row_version = row_version + 1 where id = $1", [round.roundId])).rejects.toThrow(/input columns cannot change/);
      expect((await requestRow(request.id)).request_digest).toMatch(/^[0-9a-f]{64}$/);
    });

    it('a claimed row must carry its lease and no other state may', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      await expect(sql("update log_lifecycle.execution_request set state = 'claimed', attempt_count = 1, row_version = row_version + 1 where id = $1", [request.id])).rejects.toThrow(/lease_check/);
    });
  });

  // #3431: every write re-judges its token or grant after the last lock it waited on, and a refusal writes nothing.
  describe('re-check after the lock wait (#3431)', () => {
    type ClaimJson = Parameters<typeof resultBody>[0];
    const rowLock = (table: string, column: string, id: string) => [`select 1 from ${table} where ${column} = $1 for update`, [id]] as const;
    const revokeToken = (token: string) => sql('update core.api_tokens set revoked_at = now(), revoked_by = $2 where secret_hash = $1', [hashToken(token), admin.id]);
    const revokeGrant = (who: Person) => sql("update permission.permission_grants set revoked_at = now(), revoked_by_actor_id = $2 where actor_id = $1 and capability = 'lifecycle.round.manage'", [who.id, admin.id]);
    const denyAdmin = (who: Person) =>
      sql("insert into permission.permission_denies (workspace_id, actor_id, capability, reason, created_by_actor_id) values ($1, $2, 'workspace.admin', 'synthetic', $3)", [WORKSPACE_ID, who.id, admin.id]);
    /** Everything a worker call may write for one request. */
    const written = async (requestId: string) => ({
      request: await requestRow(requestId),
      attempts: await attempts(requestId),
      ruleResults: (await sql('select r.id from log_lifecycle.rule_result r join log_lifecycle.execution_attempt a on a.id = r.attempt_id where a.request_id = $1', [requestId])).rows,
      audit: await audit(requestId),
    });
    /** A request of a fresh Round claimed with its own worker token (revoking it leaves the shared tokens alone). */
    async function claimedWithOwnToken() {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const token = await issueServiceToken(systemA, ['validation.worker']);
      const claimed = await claim(token);
      expect(claimed.statusCode, claimed.body).toBe(200);
      return { round, request, token, claimed: claimed.json<ClaimJson>(), before: await written(request.id) };
    }
    async function roundManager() {
      const who = await person('developer');
      await sql(
        `insert into permission.permission_grants (workspace_id, actor_id, capability, managed_system_id, granted_by_actor_id) values ($1, $2, 'lifecycle.round.manage', null, $3)`,
        [WORKSPACE_ID, who.id, admin.id],
      );
      return who;
    }
    const requestsOf = async (roundId: string) => (await sql('select id from log_lifecycle.execution_request where round_id = $1', [roundId])).rows;
    const workerCalls = {
      heartbeat: (token: string, id: string) => post(token, `/requests/${id}/heartbeat`, { attemptNo: 1 }),
      result: (token: string, id: string, claimed: ClaimJson) => post(token, `/requests/${id}/result`, resultBody(claimed, [rule('R1', 'PASS')])),
      fail: (token: string, id: string) => post(token, `/requests/${id}/fail`, { attemptNo: 1 }),
    };
    const routes = Object.keys(workerCalls) as (keyof typeof workerCalls)[];

    it.each(routes)('%s: a token revoked while the call waits for the attempt row is 401 and writes nothing', async (route) => {
      const { request, token, claimed, before } = await claimedWithOwnToken();
      const res = await afterLockWait(migrate.pool, rowLock('log_lifecycle.execution_attempt', 'request_id', request.id), () => workerCalls[route](token, request.id, claimed), () => revokeToken(token));
      expect(res.statusCode, res.body).toBe(401);
      expect(res.json().code).toBe('auth.token_invalid');
      expect(await written(request.id)).toEqual(before);
    });

    // Characterization (passes without #3431): `lockRequest` re-judges the owner after the request-row wait and holds it shared.
    it.each(routes)('%s: a Round hidden while the call waits for the request row is 404 and writes nothing', async (route) => {
      const { round, request, token, claimed, before } = await claimedWithOwnToken();
      const hide = () => sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [round.modelId]);
      const res = await afterLockWait(migrate.pool, rowLock('log_lifecycle.execution_request', 'id', request.id), () => workerCalls[route](token, request.id, claimed), hide);
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json().code).toBe('not_found.record');
      expect(await written(request.id)).toEqual(before);
    });

    it('claim: a token revoked while the claim waits for the Round owner is 401 and hands out nothing', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const token = await issueServiceToken(systemA, ['validation.worker']);
      const before = await written(request.id);
      const res = await afterLockWait(migrate.pool, rowLock('knowledge.equipment_model', 'id', round.modelId), () => claim(token), () => revokeToken(token));
      expect(res.statusCode, res.body).toBe(401);
      expect(res.json().code).toBe('auth.token_invalid');
      expect(await written(request.id)).toEqual(before);
    });

    it('requestCreate: a grant revoked while the registration waits for the Round owner is forbidden and registers nothing', async () => {
      const round = await makeRound();
      const who = await roundManager();
      const res = await afterLockWait(migrate.pool, rowLock('knowledge.equipment_model', 'id', round.modelId), () => act('requestCreate', { roundId: round.roundId, priority: 1 }, { who }), () => revokeGrant(who));
      expect(res.outcome, JSON.stringify(res)).toBe('forbidden');
      expect(await requestsOf(round.roundId)).toEqual([]);
    });

    it('requestCreate: a grant revoked while an immediate registration waits for the quota lock is forbidden and registers nothing', async () => {
      const round = await makeRound();
      const who = await roundManager();
      const quota = ['select pg_advisory_xact_lock(hashtextextended($1, 0))', [`immediate:${WORKSPACE_ID}:${who.id}`]] as const;
      const res = await afterLockWait(migrate.pool, quota, () => act('requestCreate', { roundId: round.roundId, priority: 1, immediate: true }, { who }), () => revokeGrant(who));
      expect(res.outcome, JSON.stringify(res)).toBe('forbidden');
      expect(await requestsOf(round.roundId)).toEqual([]);
    });

    it('queueSettingsUpdate: an admin right withdrawn while the update waits for the settings lock is forbidden and changes nothing', async () => {
      const who = await person('admin');
      const settingsLock = ['select pg_advisory_xact_lock(hashtextextended($1, 0))', [`queue_settings:${WORKSPACE_ID}`]] as const;
      try {
        const res = await afterLockWait(migrate.pool, settingsLock, () => act('queueSettingsUpdate', { immediateLimit: 2 }, { who }), () => denyAdmin(who));
        expect(res.outcome, JSON.stringify(res)).toBe('forbidden');
      } finally {
        await sql('delete from permission.permission_denies where actor_id = $1', [who.id]);
      }
      expect((await sql('select 1 from log_lifecycle.queue_settings where workspace_id = $1', [WORKSPACE_ID])).rows).toEqual([]);
      expect((await sql("select 1 from core.audit_log where event_type = 'lifecycle.queue_settings.updated' and actor_id = $1", [who.id])).rows).toEqual([]);
    });

    // Review round 1: the judgment is the LAST statement of the transaction, so waits that come after the first lock count too.
    /** A system actor of its own with its own worker token: holding or revoking them touches no other test. */
    async function ownWorker() {
      const actorId = (
        await sql(`insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type) values ($1,$2,$3,$2,'user','system') returning id`, [WORKSPACE_ID, `${TAG}-sys-${n}`, `${TAG}-sys-${n++}@local`])
      ).rows[0].id as string;
      actorIds.push(actorId);
      return { actorId, token: await issueServiceToken(actorId, ['validation.worker']) };
    }
    const idempotencyRows = async (actorId: string) => (await sql('select 1 from core.idempotency_keys where actor_id = $1', [actorId])).rows;

    it('F1: a late heartbeat whose lease reclaim waits on the worker actor row is 401 when the token is revoked meanwhile', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const own = await ownWorker();
      expect((await claim(own.token)).statusCode).toBe(200);
      await expireLease(request.id);
      clock = TUESDAY_NOON; // outside the run window: the next claim only puts the request back in the queue
      expect((await claim(workerB)).statusCode).toBe(204);
      clock = SATURDAY_NOON;
      expect((await requestRow(request.id)).state).toBe('queued');
      const before = await written(request.id);
      const res = await afterLockWait(migrate.pool, rowLock('core.actors', 'id', own.actorId), () => workerCalls.heartbeat(own.token, request.id), () => revokeToken(own.token));
      expect(res.statusCode, res.body).toBe(401);
      expect(res.json().code).toBe('auth.token_invalid');
      expect(await written(request.id)).toEqual(before);
    });

    it.each(['result', 'fail'] as const)('F1: %s waiting on the worker actor row (audit insert) is 401 when the token is revoked meanwhile', async (route) => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const own = await ownWorker();
      const claimed = await claim(own.token);
      expect(claimed.statusCode, claimed.body).toBe(200);
      const before = await written(request.id);
      const res = await afterLockWait(migrate.pool, rowLock('core.actors', 'id', own.actorId), () => workerCalls[route](own.token, request.id, claimed.json<ClaimJson>()), () => revokeToken(own.token));
      expect(res.statusCode, res.body).toBe(401);
      expect(res.json().code).toBe('auth.token_invalid');
      expect(await written(request.id)).toEqual(before);
    });

    it('F1: requestCreate waiting on the acting user\'s actor row (request and audit FK) is forbidden; no request, no idempotency record', async () => {
      const round = await makeRound();
      const who = await roundManager();
      const res = await afterLockWait(migrate.pool, rowLock('core.actors', 'id', who.id), () => act('requestCreate', { roundId: round.roundId, priority: 1 }, { who }), () => revokeGrant(who));
      expect(res.outcome, JSON.stringify(res)).toBe('forbidden');
      expect(await requestsOf(round.roundId)).toEqual([]);
      expect(await idempotencyRows(who.id)).toEqual([]);
    });

    it('F3: requestCreate waiting on the Round row (request FK) is forbidden when the grant is revoked meanwhile', async () => {
      const round = await makeRound();
      const who = await roundManager();
      const res = await afterLockWait(migrate.pool, rowLock('log_lifecycle.validation_round', 'id', round.roundId), () => act('requestCreate', { roundId: round.roundId, priority: 1 }, { who }), () => revokeGrant(who));
      expect(res.outcome, JSON.stringify(res)).toBe('forbidden');
      expect(await requestsOf(round.roundId)).toEqual([]);
      expect(await idempotencyRows(who.id)).toEqual([]);
    });

    it.each([true, false])('F4: excerptAccessSet (allowed=%s) waiting on the same ACL row is forbidden when the admin right goes meanwhile', async (allowed) => {
      const who = await person('admin');
      const target = await person('developer');
      const sourceOwner = `${TAG}-acl-${n++}`;
      // The ACL row must exist for both branches to wait on it: granted, and withdrawn again when the call under test re-grants.
      await act('excerptAccessSet', { sourceOwner, actorId: target.id, allowed: true });
      if (allowed) await act('excerptAccessSet', { sourceOwner, actorId: target.id, allowed: false });
      const acl = async () => (await sql('select revoked_at, granted_by from log_lifecycle.excerpt_reader where source_owner = $1 and actor_id = $2', [sourceOwner, target.id])).rows;
      const before = await acl();
      const aclRow = ['select 1 from log_lifecycle.excerpt_reader where source_owner = $1 and actor_id = $2 for update', [sourceOwner, target.id]] as const;
      try {
        const res = await afterLockWait(migrate.pool, aclRow, () => act('excerptAccessSet', { sourceOwner, actorId: target.id, allowed }, { who }), () => denyAdmin(who));
        expect(res.outcome, JSON.stringify(res)).toBe('forbidden');
      } finally {
        await sql('delete from permission.permission_denies where actor_id = $1', [who.id]);
      }
      expect(await acl()).toEqual(before);
      expect((await sql("select 1 from core.audit_log where event_type = 'lifecycle.excerpt_access.set' and actor_id = $1", [who.id])).rows).toEqual([]);
    });

    it('F6: an admin demoted by role only (no grant or deny change) while the settings update waits is forbidden', async () => {
      const who = await person('admin');
      const settingsLock = ['select pg_advisory_xact_lock(hashtextextended($1, 0))', [`queue_settings:${WORKSPACE_ID}`]] as const;
      const demote = () => sql("update core.actors set role_level = 'developer' where id = $1", [who.id]);
      const res = await afterLockWait(migrate.pool, settingsLock, () => act('queueSettingsUpdate', { immediateLimit: 2 }, { who }), demote);
      expect(res.outcome, JSON.stringify(res)).toBe('forbidden');
      expect((await sql('select 1 from log_lifecycle.queue_settings where workspace_id = $1', [WORKSPACE_ID])).rows).toEqual([]);
      expect(await idempotencyRows(who.id)).toEqual([]);
    });

    it('F9: a claim that expired a lease and claimed again rolls both back when the token is revoked during the owner wait', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId);
      const own = await ownWorker();
      expect((await claim(own.token)).statusCode).toBe(200);
      await expireLease(request.id);
      const before = await written(request.id);
      expect(before.request.state).toBe('claimed');
      expect(before.attempts.map((a) => [a.attempt_no, a.outcome])).toEqual([[1, 'running']]);
      const res = await afterLockWait(migrate.pool, rowLock('knowledge.equipment_model', 'id', round.modelId), () => claim(own.token), () => revokeToken(own.token));
      expect(res.statusCode, res.body).toBe(401);
      expect(res.json().code).toBe('auth.token_invalid');
      // The old lease and version, the old running attempt, no new attempt, no expiry or claim audit.
      expect(await written(request.id)).toEqual(before);
    });

    it('F10: an empty claim poll (nothing expired, nothing claimable) makes no token lookup', async () => {
      const tokenIsActive = vi.fn(async () => true);
      const queue = createQueueService({ db: dbHandle.db, tokenIsActive, now: () => SATURDAY_NOON });
      const own = await ownWorker();
      const tokenId = (await sql('select id from core.api_tokens where secret_hash = $1', [hashToken(own.token)])).rows[0].id as string;
      expect(await queue.claim({ workspaceId: WORKSPACE_ID, actorId: own.actorId, tokenId })).toBeNull();
      expect(tokenIsActive).not.toHaveBeenCalled();
      // A poll that does claim still judges the token.
      const round = await makeRound();
      await makeRequest(round.roundId);
      expect(await queue.claim({ workspaceId: WORKSPACE_ID, actorId: own.actorId, tokenId })).not.toBeNull();
      expect(tokenIsActive).toHaveBeenCalledTimes(1);
    });

    it('F10 boundary: a poll that only expired a lease (last attempt, nothing left to claim) is still judged', async () => {
      const round = await makeRound();
      const request = await makeRequest(round.roundId, { maxAttempts: 1 });
      const own = await ownWorker();
      expect((await claim(own.token)).statusCode).toBe(200);
      await expireLease(request.id);
      const before = await written(request.id);
      const tokenIsActive = vi.fn(async () => false);
      const queue = createQueueService({ db: dbHandle.db, tokenIsActive, now: () => SATURDAY_NOON });
      const tokenId = (await sql('select id from core.api_tokens where secret_hash = $1', [hashToken(own.token)])).rows[0].id as string;
      await expect(queue.claim({ workspaceId: WORKSPACE_ID, actorId: own.actorId, tokenId })).rejects.toMatchObject({ code: 'auth.token_invalid' });
      expect(tokenIsActive).toHaveBeenCalledTimes(1);
      // The expiry that would have failed the request is rolled back with the poll.
      expect(await written(request.id)).toEqual(before);
    });

    it('a menu action called with a token revoked during its wait is 401 auth.token_invalid and writes nothing', async () => {
      const round = await makeRound();
      const token = await issueServiceToken(systemA, ['lifecycle.round.manage']);
      const res = await afterLockWait(
        migrate.pool,
        rowLock('knowledge.equipment_model', 'id', round.modelId),
        () =>
          app.inject({
            method: 'POST',
            url: '/api/v1/menu-action',
            headers: { 'content-type': 'application/json', ...bearer(token) },
            payload: JSON.stringify({ action: 'logLifecycle.requestCreate', context: {}, input: { roundId: round.roundId, priority: 1 }, idempotencyKey: randomUUID() }),
          }),
        () => revokeToken(token),
      );
      expect(res.statusCode, res.body).toBe(401);
      expect(res.json().code).toBe('auth.token_invalid');
      expect(await requestsOf(round.roundId)).toEqual([]);
    });
  });
});
