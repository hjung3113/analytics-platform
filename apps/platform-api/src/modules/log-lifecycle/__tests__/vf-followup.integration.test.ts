import { createHash, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { developmentProjects, executionAttempts, executionRequests, validationRounds, vfFollowupRequests } from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import type { ActionAnswer } from '../../menu-dispatch/types.js';
import { LEGAL_REQUEST_PAIRS, REQUEST_STATES, type RequestState } from '../domain/request-states.js';
import { VF_FOLLOWUP_TRANSITIONS, type VfFollowupState } from '../domain/vf-followup.js';
import { readVfFollowups } from '../repositories/vf-followups.js';
import { insertVfReviewSnapshot } from '../repositories/vf-review-snapshots.js';

import { expectInstalledGuardPairs, installedGuardSource } from './state-guard-pairs.js';
import { expectVfResponseBeforeLock } from './vf-test-locks.js';

const workspaceId = process.env.WORKSPACE_ID ?? '';
const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const runIntegration = Boolean(workspaceId && appUrl && migrateUrl);
const tag = `vf3424a-${randomUUID()}`;
const url = '/api/v1/menu-action';
const capability = 'lifecycle.followup.request';
const LOCK_OBSERVATION_MS = 3_000;
const digest = 'a'.repeat(64);
const binding = { verdictRevision: randomUUID(), snapshotDigest: digest, claimDigest: digest, membershipDigest: digest, evidenceDigest: digest, ruleDigest: digest };
const ref = { artifactId: 'a', sha256: digest, mediaType: 'application/json', locator: 'artifact:a', contentClass: 'synthetic' } as const;
const item = { itemId: 'item-1', itemKind: 'single', reviewKind: 'defect_candidate', checkIds: ['R1'], memberCount: 1, contentRef: ref, membersRef: ref, evidenceRefs: [ref], ...binding } as const;
const decisionInput = (requestId: string) => ({ ...binding, requestId, itemId: item.itemId, expectedVersion: 0, choice: 'confirm', reason: '검토 완료' });
const postBody = (action: string, input: Record<string, unknown>, idempotencyKey = randomUUID()) => ({ action, context: {}, input, idempotencyKey });
const create = (requestId: string, overrides = {}, key = randomUUID()) =>
  postBody('logLifecycle.vfFollowupCreate', { requestId, kind: 'remerge', verdictRevision: binding.verdictRevision, ...overrides }, key);
const cancel = (followupId: string) => postBody('logLifecycle.vfFollowupCancel', { followupId, reason: '  cancelled  ' });
const emptySet = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
type Person = { id: string; headers: { cookie: string; 'x-csrf-token': string } };

describe.skipIf(!runIntegration)('VF follow-up through menuAction (#3424a)', { timeout: 30_000 }, () => {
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

  async function fixture(reviewState: 'decidable' | 'unpublished' = 'decidable') {
    const code = `vf3424a-${randomUUID()}`;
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
        items: [{ ...item, checkIds: [...item.checkIds], evidenceRefs: [...item.evidenceRefs], reviewState }],
      }, digest));
    }
    return { requestId, roundId, modelId };
  }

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
    for (const who of [reviewer, second]) {
      await grant(who);
    }
    await grant(system);
    await sql("insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1,$2,'lifecycle.item.decide',$3)", [workspaceId, reviewer.id, admin.id]);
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
        for (const table of ['vf_followup_request', 'vf_item_decision_current', 'vf_item_decision', 'vf_review_item', 'vf_review_snapshot']) {
          const exists = await client.query('select to_regclass($1) as name', [`log_lifecycle.${table}`]);
          if (!exists.rows[0]?.name) continue;
          if (table === 'vf_item_decision' || table === 'vf_review_item' || table === 'vf_review_snapshot') await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where request_id = any($1)`, [requests]);
          if (table === 'vf_item_decision' || table === 'vf_review_item' || table === 'vf_review_snapshot') await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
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

  const post = (payload: ReturnType<typeof postBody>, headers: Record<string, string> = reviewer.headers) =>
    app.inject({ method: 'POST', url, payload, headers });

  async function answer(payload: ReturnType<typeof postBody>, headers?: Record<string, string>) {
    const response = await post(payload, headers);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<ActionAnswer>();
  }

  async function invalid(payload: ReturnType<typeof postBody>, field: string, code: string, headers?: Record<string, string>) {
    expect(await answer(payload, headers)).toMatchObject({
      outcome: 'invalid', fieldErrors: [{ path: [field], code }], version: null, data: null, replayed: false,
    });
  }

  const audit = (id: string) => sql(`select actor_id, event_type, subject_type, detail from core.audit_log
    where subject_id = $1 and event_type like 'lifecycle.vf_followup.%' order by created_at, event_type`, [id]);

  async function queued(payload: ReturnType<typeof create>) {
    const result = await answer(payload);
    expect(result).toMatchObject({ outcome: 'ok', version: null, replayed: false, data: { state: 'queued' } });
    return result.data as { followupId: string };
  }

  it('checks a closed Round before an unpublished or stale revision', async () => {
    const { requestId, roundId } = await fixture('unpublished');
    await close(roundId);
    await invalid(create(requestId, { verdictRevision: 'stale' }), 'requestId', 'round_closed');
  });

  it('requires a published proposal', async () => {
    const { requestId } = await fixture('unpublished');
    await invalid(create(requestId), 'verdictRevision', 'proposal_pending');
  });

  it('checks the revision before the decision set or open row', async () => {
    const { requestId } = await fixture();
    await queued(create(requestId));
    await invalid(create(requestId, { kind: 'apply', verdictRevision: 'stale', decisionSetDigest: digest }), 'verdictRevision', 'projection_changed');
  });

  it('checks decision digest, then empty set, then the open row', async () => {
    const { requestId } = await fixture();
    await queued(create(requestId));
    await invalid(create(requestId, { kind: 'apply', decisionSetDigest: digest }), 'decisionSetDigest', 'projection_changed');
    await invalid(create(requestId, { kind: 'apply', decisionSetDigest: emptySet }), 'decisionSetDigest', 'no_applicable_decisions');
    await invalid(create(requestId), 'kind', 'followup_already_open');
    expect((await audit(requestId)).rowCount).toBe(1);
  });

  it('freezes an apply, replays the same response, cancels, then creates a remerge', async () => {
    const { requestId } = await fixture();
    const decision = await answer(postBody('logLifecycle.itemDecide', decisionInput(requestId)));
    expect(decision.outcome).toBe('ok');
    const { decisionId, decisionDigest, decisionVersion } = decision.data as { decisionId: string; decisionDigest: string; decisionVersion: number };
    const sortedWire = [{ decision_digest: decisionDigest, decision_id: decisionId, item_id: item.itemId }];
    const pinned = createHash('sha256').update(JSON.stringify(sortedWire)).digest('hex');
    const payload = create(requestId, { kind: 'apply', decisionSetDigest: pinned });
    const first = await answer(payload);
    expect(first).toMatchObject({ outcome: 'ok', replayed: false, data: { requestId, kind: 'apply', state: 'queued', verdictRevision: binding.verdictRevision, decisionSetDigest: pinned } });
    const replay = await answer(payload);
    expect(replay).toMatchObject({ outcome: 'ok', replayed: true, data: first.data });
    const { followupId } = first.data as { followupId: string };
    expect(first.version).toBeNull();
    expect(first.data).toStrictEqual({
      followupId, requestId, kind: 'apply', state: 'queued', verdictRevision: binding.verdictRevision, decisionSetDigest: pinned,
    });
    expect(replay.version).toBeNull();
    expect(replay.data).toStrictEqual(first.data);
    expect((await sql('select frozen_decisions from log_lifecycle.vf_followup_request where id = $1', [followupId])).rows)
      .toEqual([{ frozen_decisions: [{ itemId: item.itemId, decisionId, decisionVersion, decisionDigest }] }]);
    expect(await readVfFollowups(runtime.db, { workspaceId, actorId: reviewer.id }, requestId)).toMatchObject({
      open: { followupId, decisionSetDigest: pinned }, lastSuccessfulApply: null, history: [{ followupId }], hasMoreHistory: false,
    });
    await invalid(create(requestId), 'kind', 'followup_already_open');
    expect(await answer(cancel(followupId))).toMatchObject({ outcome: 'ok', data: { followupId, state: 'cancelled' } });
    const remerge = await queued(create(requestId));
    expect(await readVfFollowups(runtime.db, { workspaceId, actorId: reviewer.id }, requestId)).toMatchObject({
      open: { followupId: remerge.followupId, state: 'queued' },
      history: [{ followupId: remerge.followupId }, { followupId, state: 'cancelled' }], hasMoreHistory: false,
    });
    expect((await audit(requestId)).rows).toEqual([
      { actor_id: reviewer.id, event_type: 'lifecycle.vf_followup.requested', subject_type: 'execution_request', detail: { followupId, kind: 'apply', verdictRevision: binding.verdictRevision, decisionSetDigest: pinned } },
      { actor_id: reviewer.id, event_type: 'lifecycle.vf_followup.cancelled', subject_type: 'execution_request', detail: { followupId, kind: 'apply', verdictRevision: binding.verdictRevision, decisionSetDigest: pinned } },
      { actor_id: reviewer.id, event_type: 'lifecycle.vf_followup.requested', subject_type: 'execution_request', detail: { followupId: remerge.followupId, kind: 'remerge', verdictRevision: binding.verdictRevision } },
    ]);
  });

  it('compares raw port input but restores the original creation data on a canonical saved-command match', async () => {
    const { requestId, roundId } = await fixture();
    const payload = create(requestId);
    const first = await answer(payload);
    expect(first).toMatchObject({ outcome: 'ok', version: null, replayed: false, data: { state: 'queued' } });
    const { rows } = await runtime.pool.query<{ id: string }>(`select id from log_lifecycle.vf_followup_request
      where workspace_id = $1 and request_id = $2 and creation_command_id = $3`, [workspaceId, requestId, payload.idempotencyKey]);
    const followupId = defined(rows[0]).id;
    const original = { followupId, requestId, kind: 'remerge', state: 'queued', verdictRevision: binding.verdictRevision, decisionSetDigest: null };
    expect(first.data).toStrictEqual(original);
    const normalized = create(requestId.toUpperCase(), {}, payload.idempotencyKey);
    expect(await answer(normalized)).toMatchObject({ outcome: 'error', message: 'idempotency_key_reuse' });
    await invalid(payload, 'idempotencyKey', 'idempotency_key_reuse', second.headers);
    await close(roundId);
    expect((await answer(cancel(followupId))).outcome).toBe('ok');
    const replay = await answer(payload);
    expect(replay).toMatchObject({ outcome: 'ok', replayed: true, data: original });
    expect(replay.version).toBeNull();
    expect(replay.data).toStrictEqual(original);
    await sql(`insert into core.idempotency_keys (actor_id, key, request_hash, response_status, response_body, created_at)
      select $1, key, request_hash, response_status, response_body, now() - interval '25 hours'
      from core.idempotency_keys where actor_id = $2 and key = $3`, [second.id, reviewer.id, payload.idempotencyKey]);
    await sql("update core.idempotency_keys set created_at = now() - interval '25 hours' where actor_id = $1 and key = $2", [reviewer.id, payload.idempotencyKey]);
    await sql("delete from core.idempotency_keys where actor_id = $1 and key = $2 and created_at < now() - interval '24 hours'", [reviewer.id, payload.idempotencyKey]);
    expect((await sql('select actor_id from core.idempotency_keys where key = $1 and actor_id = any($2)',
      [payload.idempotencyKey, [reviewer.id, second.id]])).rows)
      .toEqual([{ actor_id: second.id }]);
    await invalid(create(requestId, { verdictRevision: 'different' }, payload.idempotencyKey), 'idempotencyKey', 'idempotency_key_reuse');
    const restored = await answer(normalized);
    expect(restored).toMatchObject({ outcome: 'ok', replayed: false, data: original });
    expect(restored.version).toBeNull();
    expect(restored.data).toStrictEqual(original);
    expect((await audit(requestId)).rowCount).toBe(2);
  });

  it.each(['queued', 'claimed'])('cancels %s after Round closure and accepts only a same-key replay', async (state) => {
    const { requestId, roundId } = await fixture();
    const { followupId } = await queued(create(requestId));
    if (state === 'claimed') {
      await sql("update log_lifecycle.vf_followup_request set state = 'claimed', attempt_no = 1, worker_actor_id = $2, lease_expires_at = now() + interval '1 minute' where id = $1", [followupId, system.id]);
    }
    await close(roundId);
    const payload = cancel(followupId);
    const data = { followupId, state: 'cancelled' };
    const first = await answer(payload);
    expect(first).toMatchObject({ outcome: 'ok', replayed: false, data });
    expect(first.version).toBeNull();
    expect(first.data).toStrictEqual(data);
    const replay = await answer(payload);
    expect(replay).toMatchObject({ outcome: 'ok', replayed: true, data });
    expect(replay.version).toBeNull();
    expect(replay.data).toStrictEqual(data);
    await invalid(cancel(followupId), 'followupId', 'illegal_transition');
    expect((await sql('select state, lease_expires_at, cancel_reason from log_lifecycle.vf_followup_request where id = $1', [followupId])).rows)
      .toEqual([{ state: 'cancelled', lease_expires_at: null, cancel_reason: 'cancelled' }]);
    expect((await audit(requestId)).rowCount).toBe(2);
  });

  async function whileRequestLocked<T>(requestId: string, waiters: number, send: () => Promise<T>, whileWaiting?: () => Promise<unknown>): Promise<T> {
    const lock = await migrate.pool.connect();
    let responses: Promise<T> | undefined;
    try {
      await lock.query('begin');
      const holder = await lock.query('select pg_backend_pid() as pid');
      await lock.query('select id from log_lifecycle.execution_request where id = $1 for update', [requestId]);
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
    } finally {
      try {
        await lock.query('rollback');
      } finally {
        lock.release();
        await responses;
      }
    }
    return defined(responses);
  }

  it('lets exactly one concurrent creation claim the open slot', async () => {
    const { requestId } = await fixture();
    const results = await whileRequestLocked(requestId, 2, () => Promise.all([
      answer(create(requestId)), answer(create(requestId), second.headers),
    ]));
    expect(results.map((result) => result.outcome).sort()).toEqual(['invalid', 'ok']);
    expect(results.find((result) => result.outcome === 'invalid')?.fieldErrors)
      .toEqual([{ path: ['kind'], code: 'followup_already_open' }]);
    expect((await audit(requestId)).rowCount).toBe(1);
  });

  it('rechecks a grant revoked during the request lock wait', async () => {
    const { requestId, roundId } = await fixture();
    try {
      const result = await expectVfResponseBeforeLock(migrate.pool,
        ['select id from log_lifecycle.validation_round where id = $1 for update', [roundId]],
        () => whileRequestLocked(requestId, 1, () => answer(create(requestId), second.headers), async () => {
          const removed = await sql('delete from permission.permission_grants where workspace_id = $1 and actor_id = $2 and capability = $3',
            [workspaceId, second.id, capability]);
          expect(removed.rowCount).toBe(1);
        }));
      expect(result.outcome).toBe('forbidden');
      expect((await audit(requestId)).rowCount).toBe(0);
    } finally {
      await grant(second);
    }
  });

  it('rejects a non-human Actor even while the action still has a valid session context', async () => {
    const { requestId, roundId } = await fixture();
    try {
      // An already-system Actor cannot load a session. Change its type after the request has passed that boundary.
      const result = await expectVfResponseBeforeLock(migrate.pool,
        ['select id from log_lifecycle.validation_round where id = $1 for update', [roundId]],
        () => whileRequestLocked(requestId, 1, () => answer(create(requestId), system.headers),
          () => sql("update core.actors set actor_type = 'system' where id = $1", [system.id])));
      expect(result.outcome).toBe('forbidden');
      expect((await audit(requestId)).rowCount).toBe(0);
    } finally {
      await sql("update core.actors set actor_type = 'internal_member' where id = $1", [system.id]);
    }
  });

  it('rejects a bearer token and records the session-only denial', async () => {
    const { requestId } = await fixture();
    const issued = await app.inject({ method: 'POST', url: '/api-tokens', headers: reviewer.headers,
      payload: { name: `${tag}-personal`, scopes: ['workspace.read'] } });
    expect(issued.statusCode, issued.body).toBe(201);
    const { token, item: issuedToken } = issued.json<{ token: string; item: { id: string } }>();
    tokens.push(issuedToken.id);
    expect((await answer(create(requestId), { authorization: `Bearer ${token}` })).outcome).toBe('forbidden');
    expect((await sql("select detail from core.audit_log where event_type = 'api_token.session_required_denied' and detail->>'api_token_id' = $1", [issuedToken.id])).rows)
      .toEqual([{ detail: expect.objectContaining({ capability }) }]);
    expect((await audit(requestId)).rowCount).toBe(0);
  });

  it('treats hidden targets as missing before disclosing saved responses', async () => {
    const { requestId, modelId } = await fixture();
    const payload = create(requestId);
    const { followupId } = await queued(payload);
    await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
    for (const call of [payload, create(requestId), cancel(followupId)]) {
      const response = await post(call);
      expect(response.statusCode, response.body).toBe(404);
      expect(response.json().code).toBe('not_found.record');
    }
    expect(await readVfFollowups(runtime.db, { workspaceId, actorId: reviewer.id }, requestId))
      .toEqual({ open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false });
  });

  it('returns the latest 50 requests, including a more flag and an older last successful apply', async () => {
    const { requestId } = await fixture();
    const decision = await answer(postBody('logLifecycle.itemDecide', decisionInput(requestId)));
    expect(decision.outcome).toBe('ok');
    const { decisionId, decisionDigest } = decision.data as { decisionId: string; decisionDigest: string };
    const pinned = createHash('sha256').update(JSON.stringify([
      { decision_digest: decisionDigest, decision_id: decisionId, item_id: item.itemId },
    ])).digest('hex');
    const { followupId } = await queued(create(requestId, { kind: 'apply', decisionSetDigest: pinned }));
    // Node B will submit this shape through the worker route. Seed it here through legal DB transitions.
    const receipt = { followupId, attemptNo: 1, state: 'succeeded', resultDigest: digest };
    await sql(`update log_lifecycle.vf_followup_request set state = 'claimed', attempt_no = 1,
      worker_actor_id = $2, lease_expires_at = now() + interval '1 minute' where id = $1`, [followupId, system.id]);
    await sql(`update log_lifecycle.vf_followup_request set state = 'succeeded', lease_expires_at = null,
      result_digest = $2, result_response = $3, result_outcome = 'succeeded', export_digest = $2, report_ref = $4 where id = $1`,
    [followupId, digest, receipt, ref]);
    // Use the real guard and open-slot index for each historical request, with deterministic chronology.
    for (let seq = 1; seq <= 51; seq += 1) {
      const next = defined((await sql(`insert into log_lifecycle.vf_followup_request
        (workspace_id, request_id, creation_command_id, requested_by_actor_id, created_at, creation_input, kind, verdict_revision)
        values ($1, $2, gen_random_uuid(), $3, clock_timestamp() + $4 * interval '1 second', $5, 'remerge', $6) returning id`,
      [workspaceId, requestId, reviewer.id, seq, create(requestId).input, binding.verdictRevision])).rows[0]).id as string;
      if (seq <= 50) {
        await sql(`update log_lifecycle.vf_followup_request set state = 'cancelled',
          cancelled_at = now(), cancelled_by_actor_id = $2, cancel_reason = 'synthetic test' where id = $1`, [next, reviewer.id]);
      }
    }
    const result = await readVfFollowups(runtime.db, { workspaceId, actorId: reviewer.id }, requestId);
    expect(result.history).toHaveLength(50);
    expect(result.history[0]?.followupId).toBe(result.open?.followupId);
    expect(result.history.at(-1)?.followupId).not.toBe(followupId);
    expect(result.hasMoreHistory).toBe(true);
    expect(result.lastSuccessfulApply).toMatchObject({ followupId, decisionSetDigest: pinned, exportDigest: digest, reportRef: ref });
  });

  it.each(['requested', 'cancelled'])('rolls the row and port receipt back when the %s audit insert fails', async (event) => {
    const { requestId } = await fixture();
    const payload = event === 'requested' ? create(requestId) : cancel((await queued(create(requestId))).followupId);
    await sql(`create function core.test_vf3424a_audit_fail() returns trigger language plpgsql as $f$
      begin raise exception 'VF follow-up audit refused'; end $f$`);
    try {
      await sql(`create trigger test_vf3424a_audit_fail before insert on core.audit_log for each row
        when (new.event_type = 'lifecycle.vf_followup.${event}' and new.subject_id = '${requestId}'::uuid)
        execute function core.test_vf3424a_audit_fail()`);
      expect((await post(payload)).statusCode).toBe(500);
      expect((await sql('select state from log_lifecycle.vf_followup_request where request_id = $1', [requestId])).rows)
        .toEqual(event === 'requested' ? [] : [{ state: 'queued' }]);
      expect((await sql('select key from core.idempotency_keys where actor_id = $1 and key = $2', [reviewer.id, payload.idempotencyKey])).rowCount).toBe(0);
    } finally {
      await sql('drop trigger if exists test_vf3424a_audit_fail on core.audit_log; drop function core.test_vf3424a_audit_fail()');
    }
    expect((await answer(payload)).outcome).toBe('ok');
  });

  describe('VF follow-up PostgreSQL state guard', () => {
    async function move(id: string, state: VfFollowupState, attemptNo: number, options: { late?: true; actorId?: string } = {}) {
      const hasResult = state === 'succeeded' || state === 'failed';
      return runtime.pool.query(`update log_lifecycle.vf_followup_request set
        state = $2, attempt_no = $3, worker_actor_id = $4,
        lease_expires_at = case when $2 = 'claimed' then now() + interval '2 minutes' end,
        cancelled_at = case when $2 = 'cancelled' then now() end,
        cancelled_by_actor_id = case when $2 = 'cancelled' then $5::uuid end,
        cancel_reason = case when $2 = 'cancelled' then 'fixture' end,
        result_digest = $6, result_response = $7, result_outcome = case when $6::text is not null then $2 end,
        failure_code = case when $2 = 'failed' then 'fixture' end, late = $8 where id = $1 returning state, attempt_no, late`,
      [id, state, attemptNo, attemptNo > 0 ? options.actorId ?? system.id : null, reviewer.id,
        hasResult ? digest : null, hasResult ? { followupId: id, attemptNo, state, resultDigest: digest } : null,
        options.late ?? false]);
    }

    async function fromState(state: VfFollowupState) {
      const { requestId } = await fixture('unpublished');
      const result = await runtime.pool.query<{ id: string }>(`insert into log_lifecycle.vf_followup_request
        (workspace_id, request_id, creation_command_id, requested_by_actor_id, creation_input, kind, verdict_revision)
        values ($1, $2, gen_random_uuid(), $3, $4, 'remerge', $5) returning id`,
      [workspaceId, requestId, reviewer.id, create(requestId).input, binding.verdictRevision]);
      const { id } = defined(result.rows[0]);
      const attemptNo = state === 'expired' ? 3 : 1;
      await move(id, 'claimed', attemptNo);
      if (state !== 'claimed') await move(id, state, attemptNo);
      return { id, attemptNo };
    }

    const illegal = (from: VfFollowupState, to: VfFollowupState) => ({
      code: '23514', message: `VF follow-up state transition from ${from} to ${to} is illegal`,
    });

    it('matches the installed trigger pair list to the domain table', async () => {
      const body = await installedGuardSource(migrate.pool, 'log_lifecycle.vf_followup_request_guard()');
      const list = /\(OLD\.state, NEW\.state\) NOT IN \(([\s\S]*?)\) THEN/.exec(body)?.[1] ?? '';
      const pairs = [...list.matchAll(/\('([a-z]+)', '([a-z]+)'\)/g)].map(([, from, to]) => `${from}/${to}`);
      expect(pairs.sort()).toEqual(VF_FOLLOWUP_TRANSITIONS.map(([from, to]) => `${from}/${to}`).sort());
    });

    it('matches storage metadata to the installed start state and transition endpoints', async () => {
      const body = await installedGuardSource(migrate.pool, 'log_lifecycle.vf_followup_request_guard()');
      const start = /IF NEW\.state <> '([a-z]+)' OR NEW\.attempt_no <> 0 THEN/.exec(body)?.[1];
      expect(start).toBe(vfFollowupRequests.state.default);
      const list = /\(OLD\.state, NEW\.state\) NOT IN \(([\s\S]*?)\) THEN/.exec(body)?.[1] ?? '';
      const endpoints = [...list.matchAll(/\('([a-z]+)', '([a-z]+)'\)/g)].flatMap(([, from, to]) => [from, to]);
      expect(vfFollowupRequests.state.enumValues, 'installed transition endpoints').toBeDefined();
      expect(new Set(vfFollowupRequests.state.enumValues)).toEqual(new Set(endpoints));
    });

    it('accepts every legal pair, including requeued heartbeat recovery and late results', async () => {
      for (const [from, to] of VF_FOLLOWUP_TRANSITIONS) {
        const { id, attemptNo } = await fromState(from);
        const late = (from === 'queued' || from === 'expired') && (to === 'succeeded' || to === 'failed');
        const result = await move(id, to, attemptNo, late ? { late: true } : {});
        expect(result.rows, `${from} → ${to}`).toEqual([{ state: to, attempt_no: attemptNo, late }]);
      }
    });

    it('rejects otherwise well-formed illegal pairs, including exhausted recovery and late results after cancellation', async () => {
      const pairs = [
        ['cancelled', 'queued'], ['expired', 'claimed'], ['expired', 'queued'], ['queued', 'expired'],
        ['cancelled', 'succeeded'], ['cancelled', 'failed'], ['succeeded', 'failed'], ['failed', 'succeeded'],
      ] as const;
      for (const [from, to] of pairs) {
        const { id, attemptNo } = await fromState(from);
        const options = to === 'succeeded' || to === 'failed' ? { late: true } as const : {};
        await expect(move(id, to, attemptNo, options)).rejects.toMatchObject(illegal(from, to));
      }
    });

    it('allows a claimed heartbeat only for the same delivery and worker Actor', async () => {
      const { id, attemptNo } = await fromState('claimed');
      const lease = await runtime.pool.query<{ lease_expires_at: Date }>('select lease_expires_at from log_lifecycle.vf_followup_request where id = $1', [id]);
      const extended = new Date(defined(lease.rows[0]).lease_expires_at.getTime() + 60_000);
      await expect(runtime.pool.query(`update log_lifecycle.vf_followup_request set lease_expires_at = $2
        where id = $1 returning lease_expires_at, attempt_no, worker_actor_id`, [id, extended]))
        .resolves.toMatchObject({ rows: [{ lease_expires_at: extended, attempt_no: attemptNo, worker_actor_id: system.id }] });
      await expect(move(id, 'claimed', attemptNo + 1)).rejects.toMatchObject(illegal('claimed', 'claimed'));
      await expect(move(id, 'claimed', attemptNo, { actorId: second.id })).rejects.toMatchObject(illegal('claimed', 'claimed'));
    });
  });

  describe('original validation request PostgreSQL state guard', () => {
    it('matches the installed request guard pair list to the domain table', async () => {
      await expectInstalledGuardPairs(migrate.pool, 'log_lifecycle.request_guard()', 'LEGAL_REQUEST_PAIRS', LEGAL_REQUEST_PAIRS);
    });

    it('enforces each cross-state pair on an otherwise valid original request', async () => {
      const { roundId } = await fixture('unpublished');
      for (const from of REQUEST_STATES) {
        for (const to of REQUEST_STATES.filter((state) => state !== from)) {
          const claimedBy = (state: RequestState) => state === 'claimed' ? system.id : null;
          const [row] = await migrate.db.insert(executionRequests).values({
            workspaceId, roundId, state: from, priority: 1, requestDigest: digest, requestedByActorId: reviewer.id,
            idempotencyKey: randomUUID(), attemptCount: 3, claimedByActorId: claimedBy(from),
            leaseExpiresAt: from === 'claimed' ? new Date(Date.now() + 60_000) : null,
          }).returning({ id: executionRequests.id });
          const { id } = defined(row);
          requests.push(id);
          const update = runtime.pool.query(`update log_lifecycle.execution_request set state = $2,
            claimed_by_actor_id = $3, lease_expires_at = case when $2 = 'claimed' then now() + interval '1 minute' end,
            row_version = row_version + 1 where id = $1 returning state`, [id, to, claimedBy(to)]);
          if (LEGAL_REQUEST_PAIRS[from].includes(to)) {
            await expect(update, `${from} → ${to}`).resolves.toMatchObject({ rows: [{ state: to }] });
          } else {
            await expect(update, `${from} → ${to}`).rejects.toMatchObject({
              code: '23514', message: expect.stringContaining(`cannot move from ${from} to ${to}`),
            });
          }
        }
      }
    });
  });
});
