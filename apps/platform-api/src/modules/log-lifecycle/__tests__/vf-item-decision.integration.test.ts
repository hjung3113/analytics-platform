import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { developmentProjects, executionAttempts, executionRequests, validationRounds } from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import type { ActionAnswer } from '../../menu-dispatch/types.js';
import { currentVfItemDecisions } from '../repositories/vf-item-decisions.js';
import { insertVfReviewSnapshot } from '../repositories/vf-review-snapshots.js';

import { expectVfResponseBeforeLock } from './vf-test-locks.js';

const workspaceId = process.env.WORKSPACE_ID ?? '';
const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const runIntegration = Boolean(workspaceId && appUrl && migrateUrl);
const tag = `vf3423-${randomUUID()}`;
const action = 'logLifecycle.itemDecide';
const url = '/api/v1/menu-action';
const capability = 'lifecycle.item.decide';
const LOCK_OBSERVATION_MS = 3_000;
const digest = 'a'.repeat(64);
const stale = 'b'.repeat(64);
const binding = { verdictRevision: randomUUID(), snapshotDigest: digest, claimDigest: digest, membershipDigest: digest, evidenceDigest: digest, ruleDigest: digest };
const ref = { artifactId: 'a', sha256: digest, mediaType: 'application/json', locator: 'artifact:a', contentClass: 'synthetic' } as const;
const item = { itemId: randomUUID(), itemKind: 'single', reviewKind: 'defect_candidate', checkIds: ['R1'], memberCount: 1, contentRef: ref, membersRef: ref, evidenceRefs: [ref], ...binding } as const;
const input = (requestId: string) => ({ ...binding, requestId, itemId: item.itemId, expectedVersion: 0, choice: 'confirm', reason: '검토 완료' });
const body = (value: Record<string, unknown>, idempotencyKey = randomUUID()) => ({ action, context: {}, input: value, idempotencyKey });
type Person = { id: string; headers: { cookie: string; 'x-csrf-token': string } };

describe.skipIf(!runIntegration)('VF item decision through menuAction (#3423)', { timeout: 30_000 }, () => {
  let app: FastifyInstance;
  let runtime: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let reviewer: Person;
  let second: Person;
  let system: Person;
  let vendor: string;
  const models: string[] = [];
  const projects: string[] = [];
  const rounds: string[] = [];
  const requests: string[] = [];
  const actors: string[] = [];
  const tokens: string[] = [];

  const sql = (query: string, args: unknown[] = []) => migrate.pool.query(query, args);
  async function person(roleLevel: 'admin' | 'user') {
    const externalId = `${tag}-${randomUUID()}`;
    const { id } = await insertActorRow(runtime, { workspaceId, externalId, roleLevel });
    actors.push(id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const res = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return { id, headers: { cookie, 'x-csrf-token': res.json<{ csrfToken: string }>().csrfToken } };
  }

  const grant = (who: Person) =>
    sql('insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1,$2,$3,$4)', [workspaceId, who.id, capability, admin.id]);

  async function fixture(reviewState: 'decidable' | 'hold' | 'unpublished' = 'decidable') {
    const code = `vf3423-${randomUUID()}`;
    const modelId = defined((await sql('insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id', [workspaceId, vendor, code, toCodeKey(code), admin.id])).rows[0]).id as string;
    models.push(modelId);
    const db = migrate.db;
    const [project] = await db.insert(developmentProjects).values({ workspaceId, modelId, kind: 'new', ownerActorId: admin.id, createdBy: admin.id, updatedBy: admin.id }).returning();
    const projectId = defined(project).id;
    projects.push(projectId);
    const [round] = await db.insert(validationRounds).values({
      workspaceId, projectId, ownerModelId: modelId, seq: 1, stage: 'registered',
      sampleSet: { files: [{ fileRef: 'synthetic.log', order: 1, sha256: digest }], sourceOwner: tag },
      sampleManifestDigest: digest, createdBy: admin.id, updatedBy: admin.id,
    }).returning();
    const roundId = defined(round).id;
    rounds.push(roundId);
    const endedAt = new Date();
    const [request] = await db.insert(executionRequests).values({
      roundId, state: 'succeeded', endedAt, workspaceId, priority: 1, requestDigest: digest,
      requestedByActorId: admin.id, idempotencyKey: randomUUID(), attemptCount: 1,
    }).returning();
    const requestId = defined(request).id;
    requests.push(requestId);
    if (reviewState !== 'unpublished') {
      const [attempt] = await db.insert(executionAttempts).values({
        requestId, workspaceId, attemptNo: 1, workerActorId: system.id, inputManifestDigest: digest,
        outcome: 'succeeded', resultDigest: digest, verdict: 'pass', endedAt,
      }).returning();
      await db.transaction((tx) => insertVfReviewSnapshot(tx, { requestId, workspaceId, attemptId: defined(attempt).id }, {
        schemaVersion: 1, verdictRevision: binding.verdictRevision, snapshotDigest: digest,
        items: [{ ...item, checkIds: [...item.checkIds], evidenceRefs: [...item.evidenceRefs], reviewState, ...(reviewState === 'hold' ? { holdReasonCode: 'needs-evidence' } : {}) }],
      }, digest));
    }
    return { requestId, roundId, modelId };
  }

  const post = (payload: ReturnType<typeof body>, headers: Record<string, string> = reviewer.headers) =>
    app.inject({ method: 'POST', url, payload, headers });
  async function answer(payload: ReturnType<typeof body>, headers?: Record<string, string>) {
    const response = await post(payload, headers);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<ActionAnswer>();
  }
  async function invalid(payload: ReturnType<typeof body>, field: string, code: string, headers?: Record<string, string>) {
    expect(await answer(payload, headers)).toMatchObject({
      outcome: 'invalid', fieldErrors: [{ path: [field], code }], version: null, data: null, replayed: false,
    });
  }
  const audit = (id: string) => sql("select actor_id, subject_type, detail from core.audit_log where subject_id = $1 and event_type = 'lifecycle.item.decided'", [id]);
  async function counts(id: string, key: string) {
    const { rows } = await sql(`select
      (select count(*)::int from log_lifecycle.vf_item_decision where request_id = $1) as decisions,
      (select count(*)::int from log_lifecycle.vf_item_decision_current where request_id = $1) as pointers,
      (select count(*)::int from core.idempotency_keys where key = $2 and actor_id = any($3)) as receipts`, [id, key, actors]);
    return { ...defined(rows[0]), audit: (await audit(id)).rowCount };
  }
  const noWrite = { decisions: 0, pointers: 0, receipts: 0, audit: 0 };
  const closeRoundSql = "update log_lifecycle.validation_round set status = 'closed', closed_at = now(), closed_by = $2, updated_by = $2, updated_at = now(), row_version = row_version + 1 where id = $1";
  const close = (id: string) => sql(closeRoundSql, [id, admin.id]);

  beforeAll(async () => {
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    admin = await person('admin');
    reviewer = await person('user');
    second = await person('user');
    system = await person('user');
    for (const who of [reviewer, second, system]) {
      await grant(who);
    }
    await sql("update core.actors set actor_type = 'system' where id = $1", [system.id]);
    vendor = defined((await sql('insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id', [workspaceId, tag, toCodeKey(tag), admin.id])).rows[0]).id as string;
  }, 60_000);

  beforeEach(async () => {
    await sql('delete from core.rate_limits where key = any($1)', [actors.map((id) => `${workspaceId}:${id}`)]);
  });

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        // Test fixtures are the only rows deleted. Temporarily disable append-only triggers in the same transaction.
        await client.query('begin');
        for (const table of ['vf_item_decision_current', 'vf_item_decision', 'vf_review_item', 'vf_review_snapshot']) {
          const exists = await client.query('select to_regclass($1) as name', [`log_lifecycle.${table}`]);
          if (!exists.rows[0]?.name) continue;
          if (table !== 'vf_item_decision_current') await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where request_id = any($1)`, [requests]);
          if (table !== 'vf_item_decision_current') await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      await sql('delete from log_lifecycle.execution_attempt where request_id = any($1)', [requests]);
      await sql('delete from log_lifecycle.execution_request where id = any($1)', [requests]);
      await sql('delete from log_lifecycle.validation_round where id = any($1)', [rounds]);
      await sql('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await sql('delete from knowledge.equipment_model where id = any($1)', [models]);
      if (vendor) await sql('delete from knowledge.vendor where id = $1', [vendor]);
      await sql('delete from core.idempotency_keys where actor_id = any($1)', [actors]);
      await sql('delete from core.sessions where actor_id = any($1)', [actors]);
      await sql('delete from permission.permission_grants where actor_id = any($1)', [actors]);
      await sql('delete from core.api_tokens where id = any($1)', [tokens]);
      await sql('delete from core.audit_log where actor_id = any($1) or subject_id = any($2)', [actors, tokens]);
      await sql('delete from core.actors where id = any($1)', [actors]);
    } finally {
      await app?.close();
      await runtime?.close();
      await migrate.close();
    }
  }, 30_000);

  it('records once, distinguishes raw port replay from normalized durable replay, and audits no reason', async () => {
    const { requestId, roundId } = await fixture();
    const payload = body(input(requestId));
    const first = await answer(payload);
    expect(first).toMatchObject({ outcome: 'ok', replayed: false, version: null, data: {
      requestId, decisionId: payload.idempotencyKey, itemId: item.itemId, verdictRevision: binding.verdictRevision,
      decisionVersion: 1, decisionDigest: expect.stringMatching(/^[0-9a-f]{64}$/), recordedAt: expect.any(String),
    } });
    expect((await audit(requestId)).rows).toEqual([{ subject_type: 'execution_request', actor_id: reviewer.id,
      detail: { decisionId: payload.idempotencyKey, itemId: item.itemId, choice: 'confirm', verdictRevision: binding.verdictRevision, decisionVersion: 1 } }]);
    expect(await answer(payload)).toMatchObject({ outcome: 'ok', replayed: true, data: first.data });
    const uppercaseId = { ...payload, input: { ...payload.input, requestId: requestId.toUpperCase() } };
    expect(await answer(uppercaseId)).toMatchObject({ outcome: 'error', message: 'idempotency_key_reuse', data: null, version: null, replayed: false });
    await close(roundId);
    const otherKey = randomUUID();
    await sql(`insert into core.idempotency_keys (actor_id, key, request_hash, response_status, response_body, created_at)
      select actor_id, $1, request_hash, response_status, response_body, now() - interval '25 hours'
      from core.idempotency_keys where actor_id = $2 and key = $3`, [otherKey, reviewer.id, payload.idempotencyKey]);
    const expire = async () => {
      await sql("update core.idempotency_keys set created_at = now() - interval '25 hours' where actor_id = $1 and key = $2", [reviewer.id, payload.idempotencyKey]);
      await sql("delete from core.idempotency_keys where actor_id = $1 and key = $2 and created_at < now() - interval '24 hours'", [reviewer.id, payload.idempotencyKey]);
      expect((await sql('select key from core.idempotency_keys where actor_id = $1 and key = $2', [reviewer.id, otherKey])).rows)
        .toEqual([{ key: otherKey }]);
    };
    await expire();
    expect(await answer(uppercaseId)).toMatchObject({ outcome: 'ok', replayed: false, data: first.data });
    expect(await answer(uppercaseId)).toMatchObject({ outcome: 'ok', replayed: true, data: first.data });
    await expire();
    await invalid({ ...uppercaseId, input: { ...uppercaseId.input, expectedVersion: 1 } }, 'idempotencyKey', 'decision_id_reused');
    await invalid(uppercaseId, 'idempotencyKey', 'decision_id_reused', second.headers);
    expect(await counts(requestId, payload.idempotencyKey)).toEqual({ decisions: 1, pointers: 1, receipts: 0, audit: 1 });
  });

  it.each(['hold', 'unpublished', 'absent'] as const)('judges %s before stale binding or CAS and leaves the key free', async (state) => {
    const { requestId } = await fixture(state === 'absent' ? 'decidable' : state);
    const payload = body({ ...input(requestId), ...(state === 'absent' ? { itemId: 'absent' } : {}), ruleDigest: stale, expectedVersion: 1 });
    await invalid(payload, 'itemId', 'item_not_decidable');
    expect(await counts(requestId, payload.idempotencyKey)).toEqual(noWrite);
  });

  it.each(Object.keys(binding) as (keyof typeof binding)[])('judges stale %s before CAS', async (field) => {
    const { requestId } = await fixture();
    const payload = body({ ...input(requestId), [field]: field === 'verdictRevision' ? 'rev-2' : stale, expectedVersion: 1 });
    await invalid(payload, 'verdictRevision', 'binding_stale');
    expect(await counts(requestId, payload.idempotencyKey)).toEqual(noWrite);
  });

  it('judges a closed Round before current item state', async () => {
    const { requestId, roundId } = await fixture('hold');
    await close(roundId);
    const payload = body(input(requestId));
    await invalid(payload, 'requestId', 'round_closed');
    expect(await counts(requestId, payload.idempotencyKey)).toEqual(noWrite);
  });

  it('refuses unknown fields and non-v4 decision IDs', async () => {
    const { requestId } = await fixture();
    await invalid(body({ ...input(requestId), recordedAt: 'forged' }), 'recordedAt', 'unexpected_field');
    await invalid(body(input(requestId), '150876a3-aba2-1b2e-991b-3f7d155901df'), 'idempotencyKey', 'malformed');
  });

  it('refuses ungranted Admin, system session, and personal and service tokens', async () => {
    const { requestId } = await fixture();
    const payload = body(input(requestId));
    expect((await answer(payload, admin.headers)).outcome).toBe('forbidden');
    const systemResult = await post(payload, system.headers);
    expect(systemResult.statusCode === 401 || systemResult.json().outcome === 'forbidden', systemResult.body).toBe(true);
    for (const kind of ['personal', 'service']) {
      const service = kind === 'service';
      const tokenData = { ...(service ? { actorId: system.id } : {}), name: `${tag}-${kind}` };
      const issue = (scopes: string[]) => app.inject({ method: 'POST', url: service ? '/api-tokens/service' : '/api-tokens',
        headers: service ? admin.headers : reviewer.headers, payload: { ...tokenData, scopes } });
      const disallowed = await issue([capability]);
      expect(disallowed.statusCode, disallowed.body).toBe(422);
      expect(disallowed.json().detail.fields).toEqual([{ path: ['scopes', 0], code: 'session_only' }]);
      const issued = await issue(['workspace.read']);
      expect(issued.statusCode, issued.body).toBe(201);
      const { token, item: issuedToken } = issued.json<{ token: string; item: { id: string } }>();
      tokens.push(issuedToken.id);
      expect((await answer(payload, { authorization: `Bearer ${token}` })).outcome).toBe('forbidden');
      expect((await sql("select detail from core.audit_log where event_type = 'api_token.session_required_denied' and detail->>'api_token_id' = $1", [issuedToken.id])).rows)
        .toEqual([{ detail: expect.objectContaining({ capability }) }]);
    }
    expect(await counts(requestId, payload.idempotencyKey)).toEqual(noWrite);
  });

  it('hides both a fresh submission and a saved port answer after the Round owner is restricted', async () => {
    const { requestId, modelId } = await fixture();
    const payload = body(input(requestId));
    expect((await answer(payload)).outcome).toBe('ok');
    await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
    for (const call of [payload, body(input(requestId))]) {
      const hidden = await post(call);
      expect(hidden.statusCode, hidden.body).toBe(404);
      expect(hidden.json().code).toBe('not_found.record');
    }
  });

  it('rolls back the decision, pointer and receipt if the success audit insert fails', async () => {
    const { requestId } = await fixture();
    const payload = body(input(requestId));
    await sql(`create function core.test_vf_decision_audit_fail() returns trigger language plpgsql as $f$
      begin raise exception 'VF decision audit refused'; end $f$`);
    try {
      await sql(`create trigger test_vf_decision_audit_fail before insert on core.audit_log for each row
        when (new.event_type = 'lifecycle.item.decided' and new.subject_id = '${requestId}'::uuid)
        execute function core.test_vf_decision_audit_fail()`);
      expect((await post(payload)).statusCode).toBe(500);
      expect(await counts(requestId, payload.idempotencyKey)).toEqual(noWrite);
    } finally {
      await sql('drop trigger if exists test_vf_decision_audit_fail on core.audit_log; drop function core.test_vf_decision_audit_fail()');
    }
    expect((await answer(payload)).outcome).toBe('ok');
  });

  async function whileLocked<T>(
    lockSql: string, args: unknown[], waiters: number, send: () => Promise<T>, whileWaiting?: () => Promise<unknown>,
    settlement: 'commit' | 'rollback' = 'rollback',
  ): Promise<T> {
    const lock = await migrate.pool.connect();
    let responses: Promise<T> | undefined;
    let finish: 'commit' | 'rollback' = 'rollback';
    try {
      await lock.query('begin');
      const holder = await lock.query('select pg_backend_pid() as pid');
      await lock.query(lockSql, args);
      responses = send();
      await vi.waitFor(async () => {
        const waiting = await sql(`with recursive waiting(pid) as (
          select $1::int
          union
          select activity.pid from pg_stat_activity activity join waiting on waiting.pid = any(pg_blocking_pids(activity.pid))
        ) select pid from waiting where pid <> $1`, [defined(holder.rows[0]).pid]);
        expect(waiting.rowCount).toBe(waiters);
      }, { timeout: LOCK_OBSERVATION_MS, interval: 20 });
      await whileWaiting?.();
      finish = settlement;
    } finally {
      try {
        await lock.query(finish);
      } finally {
        lock.release();
        await responses;
      }
    }
    return defined(responses);
  }

  it('serializes two actors and advances the pointer only for the winning CAS', async () => {
    const { requestId } = await fixture();
    const calls = [body(input(requestId)), body(input(requestId))] as const;
    const results = await whileLocked('select id from log_lifecycle.execution_request where id = $1 for update', [requestId], 2,
      () => Promise.all([answer(calls[0]), answer(calls[1], second.headers)]));
    expect(results.map(({ outcome }) => outcome).sort()).toEqual(['invalid', 'ok']);
    expect(results.find(({ outcome }) => outcome === 'invalid')).toMatchObject({ fieldErrors: [{ path: ['expectedVersion'], code: 'supersedes_mismatch' }] });
    const first = defined(results.find(({ outcome }) => outcome === 'ok')).data as { decisionId: string };
    const next = await answer(body({ ...input(requestId), expectedVersion: 1, choice: 'reject' }));
    expect(next).toMatchObject({ outcome: 'ok', data: { decisionVersion: 2 } });
    expect((await sql('select previous_decision_id from log_lifecycle.vf_item_decision where request_id = $1 order by decision_version', [requestId])).rows)
      .toEqual([{ previous_decision_id: null }, { previous_decision_id: first.decisionId }]);
    expect((await audit(requestId)).rowCount).toBe(2);
  });

  it('serializes a shared decision ID across actors and different requests', async () => {
    const first = await fixture();
    const secondRequest = await fixture();
    const call = body(input(first.requestId));
    const duplicate = body(input(secondRequest.requestId), call.idempotencyKey);
    const results = await whileLocked('select pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`vf-decision:${workspaceId}:${call.idempotencyKey}`], 2,
      () => Promise.all([answer(call), answer(duplicate, second.headers)]));
    expect(results.map(({ outcome }) => outcome).sort()).toEqual(['invalid', 'ok']);
    expect(results.find(({ outcome }) => outcome === 'invalid')).toMatchObject({
      fieldErrors: [{ path: ['idempotencyKey'], code: 'decision_id_reused' }], data: null, replayed: false,
    });
  });

  it.each(['port key', 'Workspace decision ID', 'request', 'item pointer'] as const)(
    'rechecks the capability after waiting on the %s lock',
    async (wait) => {
      const { requestId, roundId } = await fixture();
      const version = wait === 'item pointer' ? 1 : 0;
      if (version === 1) expect((await answer(body(input(requestId)))).outcome).toBe('ok');
      const payload = body({ ...input(requestId), expectedVersion: version });
      const locks = {
        'port key': ['select pg_advisory_xact_lock(hashtext($1), hashtext($2))', [second.id, payload.idempotencyKey]],
        'Workspace decision ID': ['select pg_advisory_xact_lock(hashtextextended($1, 0))', [`vf-decision:${workspaceId}:${payload.idempotencyKey}`]],
        request: ['select id from log_lifecycle.execution_request where id = $1 for update', [requestId]],
        'item pointer': ['select decision_id from log_lifecycle.vf_item_decision_current where request_id = $1 for update', [requestId]],
      } as const;
      const nextLocks = {
        'port key': locks['Workspace decision ID'],
        'Workspace decision ID': locks.request,
        request: ['select id from log_lifecycle.validation_round where id = $1 for update', [roundId]],
        'item pointer': ['lock table log_lifecycle.vf_review_snapshot in access exclusive mode', []],
      } as const;
      const [lockSql, args] = locks[wait];
      let grantRemoved = false;
      try {
        const result = await expectVfResponseBeforeLock(migrate.pool, nextLocks[wait],
          () => whileLocked(lockSql, [...args], 1, () => answer(payload, second.headers), async () => {
            const removed = await sql('delete from permission.permission_grants where workspace_id = $1 and actor_id = $2 and capability = $3',
              [workspaceId, second.id, capability]);
            grantRemoved = removed.rowCount === 1;
            expect(grantRemoved).toBe(true);
          }));
        expect(result).toMatchObject({ outcome: 'forbidden', data: null, version: null, replayed: false });
        expect(await counts(requestId, payload.idempotencyKey)).toEqual({ decisions: version, pointers: version, receipts: 0, audit: version });
      } finally {
        if (grantRemoved) await grant(second);
      }
    },
  );

  it.each([
    {
      name: 'returns round_closed after waiting for a Round close to commit',
      revoke: false,
      expected: { outcome: 'invalid', fieldErrors: [{ path: ['requestId'], code: 'round_closed' }] },
    },
    {
      name: 'returns forbidden when the decision grant is revoked during the Round lock wait',
      revoke: true,
      expected: { outcome: 'forbidden' },
    },
  ])('$name', async ({ revoke, expected }) => {
    const { roundId, requestId } = await fixture();
    const decider = await person('user');
    await grant(decider);
    const payload = body(input(requestId));
    const revokeGrant = async () => {
      const removed = await sql('delete from permission.permission_grants where workspace_id = $1 and actor_id = $2 and capability = $3',
        [workspaceId, decider.id, capability]);
      expect(removed.rowCount).toBe(1);
    };
    // The uncommitted close holds the Round lock. Revocation must win over reporting the closed Round.
    const result = await whileLocked(closeRoundSql, [roundId, admin.id], 1,
      () => answer(payload, decider.headers), revoke ? revokeGrant : undefined, 'commit');
    expect(result).toMatchObject({ ...expected, data: null, version: null, replayed: false });
    expect(await counts(requestId, payload.idempotencyKey)).toEqual(noWrite);
  });

  it('reads only the current pointer under Round ACL and keeps the decision history immutable', async () => {
    const { requestId, modelId } = await fixture();
    const first = body(input(requestId));
    expect((await answer(first)).outcome).toBe('ok');
    const next = body({ ...input(requestId), expectedVersion: 1, choice: 'reject' });
    const result = await answer(next);
    expect(result.outcome).toBe('ok');
    const data = result.data as { decisionDigest: string; recordedAt: string };
    const read = () => currentVfItemDecisions(runtime.db, { workspaceId, actorId: reviewer.id }, requestId);
    expect(await read()).toEqual([{
      itemId: item.itemId, decisionId: next.idempotencyKey, decisionVersion: 2, verdictRevision: binding.verdictRevision,
      actorId: reviewer.id, choice: 'reject', decisionDigest: data.decisionDigest, recordedAt: new Date(data.recordedAt),
    }]);
    await expect(runtime.pool.query('update log_lifecycle.vf_item_decision set choice = $2 where decision_id = $1', [first.idempotencyKey, 'reject']))
      .rejects.toMatchObject({ code: '42501' });
    await expect(sql('update log_lifecycle.vf_item_decision set choice = $2 where decision_id = $1', [first.idempotencyKey, 'reject']))
      .rejects.toMatchObject({ code: '23514' });
    await expect(runtime.pool.query('update log_lifecycle.vf_item_decision_current set decision_id = $2, decision_version = 1 where request_id = $1', [requestId, first.idempotencyKey]))
      .rejects.toMatchObject({ code: '23514' });
    await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
    expect(await read()).toEqual([]);
  });

  it('serves first decision, replay and both conflicts over a real TCP listener', async () => {
    const { requestId } = await fixture();
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const first = body(input(requestId));
    const send = async (scenario: string, payload: ReturnType<typeof body>, headers = reviewer.headers) => {
      const response = await fetch(`${address}${url}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      return { scenario, requestBody: payload, status: response.status, responseBody: await response.json() as ActionAnswer };
    };
    const exchanges = [await send('first decision', first), await send('same-key replay', first), await send('stale binding', body({ ...input(requestId), ruleDigest: stale }))];
    exchanges.push(...await Promise.all([
      send('concurrent A', body({ ...input(requestId), expectedVersion: 1, choice: 'reject' })),
      send('concurrent B', body({ ...input(requestId), expectedVersion: 1, choice: 'close_unverified' }), second.headers),
    ]));
    expect(exchanges.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    expect(exchanges[0]?.responseBody).toMatchObject({ outcome: 'ok', replayed: false });
    const { rows } = await runtime.pool.query<{ receipt: unknown }>(
      'select receipt from log_lifecycle.vf_item_decision where workspace_id = $1 and decision_id = $2',
      [workspaceId, first.idempotencyKey],
    );
    expect(exchanges[0]?.responseBody.data).toEqual(defined(rows[0]).receipt);
    expect(exchanges[1]?.responseBody).toMatchObject({ outcome: 'ok', replayed: true, data: exchanges[0]?.responseBody.data });
    expect(exchanges[2]?.responseBody).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['verdictRevision'], code: 'binding_stale' }] });
    expect(exchanges.slice(3).map(({ responseBody }) => responseBody.outcome).sort()).toEqual(['invalid', 'ok']);
    expect(exchanges.slice(3).find(({ responseBody }) => responseBody.outcome === 'invalid')?.responseBody)
      .toMatchObject({ fieldErrors: [{ path: ['expectedVersion'], code: 'supersedes_mismatch' }] });
    if (process.env.VF_DECISION_CAPTURE === '1') {
      process.stdout.write(`VF_DECISION_CAPTURE ${JSON.stringify({ method: 'POST', url, auth: 'session + CSRF [redacted]', exchanges })}\n`);
    }
  });
});
