import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { claimMockVfFollowup } from '../../../../../../tooling/scripts/validation-worker-mock.mjs';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { developmentProjects, executionAttempts, executionRequests, validationRounds } from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import { vfDecisionSetDigest } from '../domain/vf-followup.js';
import type { VfDecisionReceipt } from '../domain/vf-item-decision.js';
import { insertVfFollowup } from '../repositories/vf-followups.js';
import { insertVfDecision } from '../repositories/vf-item-decisions.js';
import { insertVfReviewSnapshot } from '../repositories/vf-review-snapshots.js';

import { expectVfResponseBeforeLock, whileVfLockHeld } from './vf-test-locks.js';

const workspaceId = process.env.WORKSPACE_ID ?? '';
const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const prefix = '/api/v1/validation-queue';
const tag = `vf3424b-${randomUUID()}`;
const digest = 'a'.repeat(64);
const baseRevision = 'rev-1';
const artifactRef = { artifactId: 'report', sha256: digest, mediaType: 'application/json', locator: 'artifact:report', contentClass: 'synthetic' } as const;
const itemDigests = { claimDigest: digest, membershipDigest: digest, evidenceDigest: digest, ruleDigest: digest };
const binding = { verdictRevision: baseRevision, snapshotDigest: digest, ...itemDigests };
const item = {
  itemId: 'item-1', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable',
  checkIds: ['R1'], memberCount: 1, contentRef: artifactRef, membersRef: artifactRef, evidenceRefs: [artifactRef], ...itemDigests,
} as const;
const unchanged = (verdictRevision = baseRevision) => ({ attemptNo: 1, outcome: 'unchanged', verdictRevision });
const remergeSnapshot = (followupId: string, baseVerdictRevision = baseRevision) => ({
  schemaVersion: 1, verdictRevision: 'rev-2', snapshotDigest: digest, items: [item],
  remerge: { followupId, attemptNo: 1, baseVerdictRevision },
});
const failed = (attemptNo: number) => ({ attemptNo, outcome: 'failed', failureCode: 'vf_error' });
const resultPath = (id: string) => `/vf-followups/${id}/result`;
const heartbeatPath = (id: string) => `/vf-followups/${id}/heartbeat`;
const snapshotPath = (requestId: string) => `/requests/${requestId}/attempts/1/vf-review-snapshots`;
const followupLock = (id: string) => ['select id from log_lifecycle.vf_followup_request where id = $1 for update', [id]] as const;
const roundLock = (id: string) => ['select id from log_lifecycle.validation_round where id = $1 for update', [id]] as const;
const attemptLock = (id: string) => ['select id from log_lifecycle.execution_attempt where id = $1 for update', [id]] as const;
const requestLock = (id: string) => ['select id from log_lifecycle.execution_request where id = $1 for update', [id]] as const;

type HumanActionReceipts = {
  itemDecide: VfDecisionReceipt;
  vfFollowupCreate: { followupId: string };
  vfFollowupCancel: { followupId: string };
};

describe.skipIf(!(workspaceId && appUrl && migrateUrl))('VF follow-up worker REST (#3424b)', { timeout: 30_000 }, () => {
  let app: FastifyInstance;
  let runtime: DbHandle;
  let migrate: DbHandle;
  let adminId: string;
  let adminHeaders: Record<string, string>;
  let worker: Awaited<ReturnType<typeof issue>>;
  let other: typeof worker;
  let workerId: string;
  let otherId: string;
  let vendorId: string;
  const actors: string[] = [];
  const requests: string[] = [];
  const models: string[] = [];
  const rounds: string[] = [];
  const projects: string[] = [];
  const followups: string[] = [];

  const sql = (query: string, args: unknown[] = []) => migrate.pool.query(query, args);
  const audit = (id: string) => sql(`select event_type, actor_id, detail from core.audit_log
    where subject_id = $1 and event_type like 'lifecycle.vf_%' order by created_at`, [id]).then(({ rows }) => rows);
  const state = (id: string) => sql(`select state, attempt_no, worker_actor_id, lease_expires_at, result_response, result_outcome, late, unchanged
    from log_lifecycle.vf_followup_request where id = $1`, [id]).then(({ rows }) => defined(rows[0]));
  const closeRound = (id: string) => sql(`update log_lifecycle.validation_round
    set status = 'closed', closed_at = now(), closed_by = $2, updated_at = now(), updated_by = $2, row_version = row_version + 1 where id = $1`, [id, adminId]);
  const expireLease = (id: string) => sql("update log_lifecycle.vf_followup_request set lease_expires_at = now() - interval '1 second' where id = $1", [id]);

  async function issue(actorId: string) {
    const response = await app.inject({
      method: 'POST', url: '/api-tokens/service', headers: adminHeaders,
      payload: { name: `${tag}-${randomUUID()}`, scopes: ['validation.worker'], actorId },
    });
    expect(response.statusCode, response.body).toBe(201);
    const { item: token, token: raw } = response.json<{ item: { id: string }; token: string }>();
    return { actorId, tokenId: token.id, token: raw };
  }

  const post = (path: string, payload: object, credential = worker) => app.inject({
    method: 'POST', url: prefix + path, headers: { authorization: `Bearer ${credential.token}` }, payload,
  });

  function humanBody(action: string, input: object) {
    return { action: `logLifecycle.${action}`, context: {}, input, idempotencyKey: randomUUID() };
  }

  async function human<Action extends keyof HumanActionReceipts>(action: Action, input: object) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/menu-action', headers: adminHeaders, payload: humanBody(action, input) });
    expect(response.statusCode, response.body).toBe(200);
    const answer = response.json<{ outcome: string; data: HumanActionReceipts[Action] }>();
    expect(answer.outcome, response.body).toBe('ok');
    return answer.data;
  }

  async function fixture(engineProfileRef: string | null = null) {
    const code = `vf-${randomUUID()}`;
    const modelId = defined((await sql(`insert into knowledge.equipment_model
      (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id`,
    [workspaceId, vendorId, code, toCodeKey(code), adminId])).rows[0]).id as string;
    models.push(modelId);
    const db = migrate.db;
    const [project] = await db.insert(developmentProjects).values({ workspaceId, modelId, kind: 'new', ownerActorId: adminId, createdBy: adminId, updatedBy: adminId }).returning();
    const projectId = defined(project).id;
    projects.push(projectId);
    const [round] = await db.insert(validationRounds).values({
      workspaceId, projectId, ownerModelId: modelId, seq: 1, stage: 'registered',
      sampleSet: { files: [{ fileRef: 'synthetic.log', order: 1, sha256: digest }], sourceOwner: tag },
      sampleManifestDigest: digest, createdBy: adminId, updatedBy: adminId,
    }).returning();
    const roundId = defined(round).id;
    rounds.push(roundId);
    const endedAt = new Date();
    const [request] = await db.insert(executionRequests).values({
      roundId, state: 'succeeded', endedAt, workspaceId, priority: 1, requestDigest: digest,
      requestedByActorId: adminId, idempotencyKey: randomUUID(), attemptCount: 1, engineProfileRef,
    }).returning();
    const requestId = defined(request).id;
    requests.push(requestId);
    const [attempt] = await db.insert(executionAttempts).values({
      workspaceId, requestId, attemptNo: 1, workerActorId: worker.actorId, inputManifestDigest: digest,
      outcome: 'succeeded', resultDigest: digest, verdict: 'pass', endedAt,
    }).returning();
    const attemptId = defined(attempt).id;
    await db.transaction((tx) => insertVfReviewSnapshot(tx, { requestId, workspaceId, attemptId }, {
      schemaVersion: 1, verdictRevision: baseRevision, snapshotDigest: digest,
      items: [{ ...item, checkIds: [...item.checkIds], evidenceRefs: [...item.evidenceRefs] }],
    }, digest));
    return { requestId, roundId, modelId, attemptId };
  }

  async function remerge(requestId: string) {
    const { followupId } = await human('vfFollowupCreate', { requestId, kind: 'remerge', verdictRevision: baseRevision });
    followups.push(followupId);
    return followupId;
  }

  async function prepareApply(requestId: string) {
    const decision = await human('itemDecide', {
      ...binding, requestId, itemId: item.itemId, expectedVersion: 0, choice: 'confirm', reason: 'Synthetic verification',
    });
    const decisions = [{ itemId: item.itemId, decisionId: decision.decisionId, decisionVersion: decision.decisionVersion, decisionDigest: decision.decisionDigest }];
    const decisionSetDigest = vfDecisionSetDigest(decisions);
    return { input: { requestId, kind: 'apply', verdictRevision: baseRevision, decisionSetDigest }, decisions, decisionSetDigest };
  }

  async function claim(id: string, attemptNo = 1, capabilities: object = {}) {
    const response = await post('/vf-followups/claim', capabilities);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ request: { id }, attemptNo });
    return response.json<{ request: Record<string, unknown>; attemptNo: number; leaseExpiresAt: string }>();
  }

  const legacyReason = ' Leading space';
  async function legacyApply() {
    const target = await fixture();
    const { requestId } = target;
    const decision = { itemId: item.itemId, decisionId: randomUUID(), decisionVersion: 1, decisionDigest: digest };
    const recordedAt = new Date();
    const decisionSetDigest = vfDecisionSetDigest([decision]);
    const creationInput = { requestId, kind: 'apply', verdictRevision: baseRevision, decisionSetDigest } as const;
    const row = await migrate.db.transaction(async tx => {
      await insertVfDecision(tx, {
        ...binding, ...decision, workspaceId, requestId, choice: 'confirm', reason: legacyReason, actorId: adminId,
        previousDecisionId: null, recordedAt, receipt: { ...decision, requestId, verdictRevision: baseRevision, recordedAt: recordedAt.toISOString() },
      });
      return insertVfFollowup(tx, {
        ...creationInput, workspaceId, creationCommandId: randomUUID(), creationInput,
        requestedByActorId: adminId, frozenDecisions: [decision],
      });
    });
    const followupId = defined(row).id;
    followups.push(followupId);
    return { ...target, followupId };
  }

  async function review({ requestId, roundId, attemptId }: Awaited<ReturnType<typeof fixture>>) {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/menu-query', headers: adminHeaders,
      payload: {
        endpoint: 'logLifecycle.vfReviewItems', context: {}, params: { roundId, requestId, attemptId, itemId: item.itemId },
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<{ outcome: string; data: { decisionSetDigest: string } }>().data;
  }

  async function testActor(suffix: string, actorType: 'internal_member' | 'system') {
    const externalId = `${tag}-${suffix}`;
    const { id } = await insertActorRow(runtime, { workspaceId, externalId, roleLevel: actorType === 'system' ? 'user' : 'admin', actorType });
    actors.push(id);
    return { id, externalId };
  }

  beforeAll(async () => {
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    workerId = (await testActor('worker', 'system')).id;
    otherId = (await testActor('other', 'system')).id;
    const seededAdmin = defined((await sql("select id from core.actors where workspace_id = $1 and external_id = 'mock-admin-1'", [workspaceId])).rows[0]).id as string;
    vendorId = defined((await sql(`insert into knowledge.vendor
      (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id`,
    [workspaceId, tag, toCodeKey(tag), seededAdmin])).rows[0]).id as string;
  }, 60_000);

  beforeEach(async () => {
    // Use fresh credentials for each scenario so the real, token-keyed rate limiter stays enabled.
    const admin = await testActor(`human-${randomUUID()}`, 'internal_member');
    adminId = admin.id;
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, admin.externalId)}`;
    const response = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(response.statusCode, response.body).toBe(200);
    adminHeaders = { cookie, 'x-csrf-token': response.json<{ csrfToken: string }>().csrfToken };
    for (const capability of ['lifecycle.item.decide', 'lifecycle.followup.request']) {
      await sql('insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1,$2,$3,$2)', [workspaceId, adminId, capability]);
    }
    worker = await issue(workerId);
    other = await issue(otherId);
  });

  afterEach(async () => {
    await sql(`update log_lifecycle.vf_followup_request set state = 'cancelled', cancelled_at = now(),
      cancelled_by_actor_id = $1, cancel_reason = 'Test cleanup', lease_expires_at = null
      where id = any($2) and state in ('queued', 'claimed')`, [adminId, followups]);
  });

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        // Delete synthetic dependants first, and restore the append-only triggers within the same transaction.
        await client.query('begin');
        for (const table of ['vf_item_decision_current', 'vf_item_decision', 'vf_review_item', 'vf_review_snapshot', 'vf_followup_request']) {
          const appendOnly = ['vf_item_decision', 'vf_review_item', 'vf_review_snapshot'].includes(table);
          if (appendOnly) await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where request_id = any($1)`, [requests]);
          if (appendOnly) await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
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
      if (vendorId) await sql('delete from knowledge.vendor where id = $1', [vendorId]);
      await sql('delete from core.idempotency_keys where actor_id = any($1)', [actors]);
      await sql('delete from core.sessions where actor_id = any($1)', [actors]);
      await sql('delete from permission.permission_grants where actor_id = any($1)', [actors]);
      await sql(`delete from core.audit_log where actor_id = any($1) or subject_id in
        (select id from core.api_tokens where actor_id = any($1))`, [actors]);
      await sql('delete from core.api_tokens where actor_id = any($1)', [actors]);
      await sql('delete from core.actors where id = any($1)', [actors]);
    } finally {
      await app?.close();
      await runtime?.close();
      await migrate.close();
    }
  });

  it('engine profile claim delivers a profiled follow-up only to a worker declaring it', async () => {
    const id = await remerge((await fixture('vf-engine')).requestId);
    expect((await post('/vf-followups/claim', {}, other)).statusCode).toBe(204);
    expect((await post('/vf-followups/claim', { engineProfiles: ['other-engine'] }, other)).statusCode).toBe(204);
    const delivery = await post('/vf-followups/claim', { engineProfiles: ['other-engine', 'vf-engine'] });
    expect(delivery.statusCode, delivery.body).toBe(200);
    expect(delivery.json()).toMatchObject({ request: { id }, attemptNo: 1 });
  });

  it('engine profile claim delivers an unprofiled follow-up only without a declaration', async () => {
    const id = await remerge((await fixture()).requestId);
    expect((await post('/vf-followups/claim', { engineProfiles: ['vf-engine'] }, other)).statusCode).toBe(204);
    await claim(id);
  });

  it('engine profile claim accepts 20 distinct ASCII names of 200 characters each', async () => {
    const engineProfiles = Array.from({ length: 20 }, (_, i) => `vf-engine-${i}`.padEnd(200, 'a'));
    const id = await remerge((await fixture(defined(engineProfiles[19]))).requestId);
    const response = await post('/vf-followups/claim', { engineProfiles });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ request: { id }, attemptNo: 1 });
  });

  it('engine profile claim refuses a JSON body one byte over the shared 16 KiB limit', async () => {
    const id = await remerge((await fixture('vf-engine')).requestId);
    const payload = JSON.stringify({ engineProfiles: ['vf-engine'] }).padEnd(16 * 1024 + 1);
    const response = await app.inject({
      method: 'POST', url: prefix + '/vf-followups/claim',
      headers: { authorization: `Bearer ${worker.token}`, 'content-type': 'application/json' }, payload,
    });
    expect(response.statusCode, response.body).toBe(413);
    expect(response.json()).toEqual({ code: 'validation.failed', message: 'VF follow-up body exceeds its transport limit' });
    expect(await state(id)).toMatchObject({ state: 'queued', attempt_no: 0, worker_actor_id: null });
    expect(await audit(id)).toEqual([]);
  });

  it('engine profile claim refuses malformed declarations with the /claim field errors', async () => {
    const inputs = [
      { engineProfiles: [] },
      { engineProfiles: ['vf-engine', 'vf-engine'] },
      { engineProfiles: Array.from({ length: 21 }, (_, i) => `engine-${i}`) },
      { engineProfiles: ['😀'.repeat(201)] },
      { engineProfiles: ['vf\u0000engine'] },
      { engineProfiles: ['\uD800'] },
    ];
    for (const input of inputs) {
      const original = await post('/claim', input);
      expect(original.statusCode, original.body).toBe(422);
      const followup = await post('/vf-followups/claim', input);
      expect(followup.statusCode, followup.body).toBe(422);
      const { code, detail } = original.json<{ code: string; detail: unknown }>();
      expect(code).toBe('validation.failed');
      expect(followup.json()).toMatchObject({ code, detail });
    }
  });

  it('engine profile claim leaves a nonmatching follow-up queued with no attempt owner or audit', async () => {
    const id = await remerge((await fixture(' vf-engine ')).requestId);
    const response = await post('/vf-followups/claim', { engineProfiles: ['vf-engine'] }, other);
    expect(await state(id)).toMatchObject({
      state: 'queued', attempt_no: 0, worker_actor_id: null, lease_expires_at: null,
    });
    expect(await audit(id)).toEqual([]);
    expect(response.statusCode, response.body).toBe(204);
  });

  it('engine profile claim skips the oldest nonmatching follow-up and delivers the next matching one', async () => {
    const oldest = await remerge((await fixture('other-engine')).requestId);
    const next = await remerge((await fixture('vf-engine')).requestId);

    const response = await post('/vf-followups/claim', { engineProfiles: ['vf-engine'] });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ request: { id: next }, attemptNo: 1 });
    expect(await state(oldest)).toMatchObject({
      state: 'queued', attempt_no: 0, worker_actor_id: null, lease_expires_at: null,
    });
    expect(await audit(oldest)).toEqual([]);
  });

  it('engine profile claim redelivers an expired lease only to a matching worker', async () => {
    const id = await remerge((await fixture('vf-engine')).requestId);
    const declaration = { engineProfiles: ['vf-engine'] };
    const first = await post('/vf-followups/claim', declaration);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ request: { id }, attemptNo: 1 });
    await expireLease(id);

    expect((await post('/vf-followups/claim', { engineProfiles: ['other-engine'] }, other)).statusCode).toBe(204);
    expect(await state(id)).toMatchObject({ state: 'queued', attempt_no: 1, worker_actor_id: worker.actorId });
    for (const response of [
      await post(heartbeatPath(id), { attemptNo: 1 }, other),
      await post(resultPath(id), failed(1), other),
    ]) {
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json()).toMatchObject({ code: 'queue.lease_lost' });
    }
    const next = await post('/vf-followups/claim', declaration, other);
    expect(next.statusCode, next.body).toBe(200);
    expect(next.json()).toMatchObject({ request: { id }, attemptNo: 2 });
    expect(await state(id)).toMatchObject({ state: 'claimed', attempt_no: 2, worker_actor_id: other.actorId });
  });

  it('claims by creation time and then id with the remerge wire shape', async () => {
    const first = await fixture();
    const second = await fixture();
    const newest = await fixture();
    const a = await remerge(first.requestId);
    const b = await remerge(second.requestId);
    const c = await remerge(newest.requestId);
    await sql('alter table log_lifecycle.vf_followup_request disable trigger vf_followup_request_guard');
    try {
      await sql("update log_lifecycle.vf_followup_request set created_at = '2000-01-01' where id = any($1)", [[a, b]]);
    } finally {
      await sql('alter table log_lifecycle.vf_followup_request enable trigger vf_followup_request_guard');
    }
    const [earlier, later] = [a, b].sort();
    const target = earlier === a ? first : second;
    const payload = await claim(defined(earlier));
    expect(payload.request).toEqual({
      id: earlier, kind: 'remerge', requestId: target.requestId, roundId: target.roundId,
      runId: target.requestId, verdictRevision: baseRevision,
    });
    expect(await audit(defined(earlier))).toEqual([{
      event_type: 'lifecycle.vf_followup.claimed', actor_id: worker.actorId,
      detail: { kind: 'remerge', attemptNo: 1, api_token_id: worker.tokenId },
    }]);
    expect((await state(defined(earlier))).lease_expires_at.toISOString()).toBe(payload.leaseExpiresAt);
    await claim(defined(later));
    await claim(c);
  });

  it('skips a locked follow-up and still claims the next queued row', async () => {
    const locked = await remerge((await fixture()).requestId);
    const next = await remerge((await fixture()).requestId);
    const response = await expectVfResponseBeforeLock(migrate.pool, followupLock(locked), () => post('/vf-followups/claim', {}));
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ request: { id: next } });
    expect(await state(locked)).toMatchObject({ state: 'queued', attempt_no: 0 });
  });

  it('retires the legacy apply at the head and hands out the next apply', async () => {
    const legacy = await legacyApply();
    const normal = await prepareApply((await fixture()).requestId);
    const { followupId } = await human('vfFollowupCreate', normal.input);
    followups.push(followupId);

    await claim(followupId);
    expect(await state(legacy.followupId)).toMatchObject({
      state: 'cancelled', attempt_no: 0, lease_expires_at: null, result_response: null,
    });
    expect(await review(legacy)).toMatchObject({
      selected: { reason: legacyReason, reasonReentryRequired: true, decisionVersion: 1 },
      apply: { included: [], excluded: [{ itemId: item.itemId, reason: 'reason_reentry_required' }] },
      followups: { open: null, history: [{ followupId: legacy.followupId, state: 'reason_reentry_required' }] },
    });
  });

  it('records the legacy transition only once across repeated empty polls', async () => {
    const { followupId } = await legacyApply();
    for (const credential of [worker, other, worker]) {
      const response = await post('/vf-followups/claim', {}, credential);
      expect(response.statusCode, response.body).toBe(204);
    }
    expect(await audit(followupId)).toMatchObject([{
      actor_id: worker.actorId, event_type: 'lifecycle.vf_followup.reason_reentry_required',
      detail: { attemptNo: 0 },
    }]);
  });

  it('delivers a newly requested apply after re-deciding with a valid reason', async () => {
    const legacy = await legacyApply();
    expect((await post('/vf-followups/claim', {})).statusCode).toBe(204);
    const blocked = await app.inject({
      method: 'POST', url: '/api/v1/menu-action', headers: adminHeaders,
      payload: humanBody('vfFollowupCreate', {
        requestId: legacy.requestId, kind: 'apply', verdictRevision: baseRevision, decisionSetDigest: vfDecisionSetDigest([]),
      }),
    });
    expect(blocked.statusCode, blocked.body).toBe(200);
    expect(blocked.json()).toMatchObject({
      outcome: 'invalid', fieldErrors: [{ path: ['decisionSetDigest'], code: 'no_applicable_decisions' }],
    });
    const reason = 'Corrected reason';
    const decision = await human('itemDecide', {
      ...binding, requestId: legacy.requestId, itemId: item.itemId, expectedVersion: 1, choice: 'confirm', reason,
    });
    expect(decision.decisionVersion).toBe(2);
    const current = await review(legacy);
    expect(current).toMatchObject({
      selected: { reasonReentryRequired: false, decisions: [{ reason }, { reason: legacyReason }] },
      apply: { included: [{ itemId: item.itemId, decision: { version: 2 } }], excluded: [] },
    });
    const { followupId } = await human('vfFollowupCreate', {
      requestId: legacy.requestId, kind: 'apply', verdictRevision: baseRevision, decisionSetDigest: current.decisionSetDigest,
    });
    followups.push(followupId);
    const delivery = await claim(followupId);
    expect(delivery.request).toMatchObject({ decisions: [{ reason, decisionVersion: 2 }] });
  });

  it('skips a closed Round and returns 204 when there are no open deliveries', async () => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    await closeRound(target.roundId);
    const response = await expectVfResponseBeforeLock(migrate.pool, roundLock(target.roundId), () => post('/vf-followups/claim', {}));
    expect(response.statusCode).toBe(204);
    expect(await state(id)).toMatchObject({ state: 'queued', attempt_no: 0 });
  });

  it('requeues an expired lease and recovers the same attempt without a recovery audit', async () => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    await claim(id);
    await closeRound(target.roundId);
    await expireLease(id);
    expect((await post('/vf-followups/claim', {}, other)).statusCode).toBe(204);
    expect(await state(id)).toMatchObject({ state: 'queued', attempt_no: 1, lease_expires_at: null });
    const audits = await audit(id);
    expect(audits).toContainEqual({
      actor_id: other.actorId, event_type: 'lifecycle.vf_followup.lease_expired',
      detail: { kind: 'remerge', attemptNo: 1, state: 'queued', api_token_id: other.tokenId },
    });
    const recovered = await post(heartbeatPath(id), { attemptNo: 1 });
    expect(recovered.statusCode, recovered.body).toBe(200);
    const row = await state(id);
    expect(row).toMatchObject({ state: 'claimed', attempt_no: 1 });
    expect(recovered.json()).toEqual({ leaseExpiresAt: row.lease_expires_at.toISOString() });
    expect(await audit(id)).toEqual(audits);
  });

  it('expires at the delivery cap and accepts a late result but refuses heartbeat', async () => {
    const id = await remerge((await fixture()).requestId);
    for (const attemptNo of [1, 2, 3]) {
      await claim(id, attemptNo);
      await expireLease(id);
    }
    expect((await post('/vf-followups/claim', {})).statusCode).toBe(204);
    expect(await state(id)).toMatchObject({ state: 'expired', attempt_no: 3 });
    const heartbeat = await post(heartbeatPath(id), { attemptNo: 3 });
    expect(heartbeat.json()).toMatchObject({ code: 'queue.lease_lost' });
    expect(heartbeat.statusCode).toBe(409);
    const result = await post(resultPath(id), failed(3));
    expect(result.statusCode, result.body).toBe(200);
    expect(await state(id)).toMatchObject({ state: 'failed', late: true, result_response: result.json() });
    expect(await audit(id)).toEqual(expect.arrayContaining([
      { event_type: 'lifecycle.vf_followup.lease_expired', actor_id: worker.actorId,
        detail: { kind: 'remerge', state: 'expired', attemptNo: 3, api_token_id: worker.tokenId } },
      { event_type: 'lifecycle.vf_followup.completed', actor_id: worker.actorId,
        detail: { kind: 'remerge', state: 'failed', attemptNo: 3, late: true, api_token_id: worker.tokenId } },
    ]));
  });

  it('extends a delivered lease after its Round closes', async () => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    await claim(id);
    await closeRound(target.roundId);
    await expireLease(id);
    const oldExpiry = (await state(id)).lease_expires_at as Date;
    const response = await post(heartbeatPath(id), { attemptNo: 1 });
    expect(response.statusCode, response.body).toBe(200);
    expect(new Date(response.json<{ leaseExpiresAt: string }>().leaseExpiresAt).getTime()).toBeGreaterThan(oldExpiry.getTime());
    expect(await state(id)).toMatchObject({ state: 'claimed', attempt_no: 1 });
  });

  it('checks the pinned apply digest and completes with the frozen decision set', async () => {
    const target = await fixture();
    const { input, decisions, decisionSetDigest } = await prepareApply(target.requestId);
    const { followupId } = await human('vfFollowupCreate', input);
    followups.push(followupId);
    const claimed = await claim(followupId);
    const decision = defined(decisions[0]);
    expect(claimed.request).toMatchObject({ kind: 'apply', decisionSetDigest, decisions: [{
      decision_id: decision.decisionId, decisionVersion: 1, decisionDigest: decision.decisionDigest,
    }] });
    const body = { attemptNo: 1, outcome: 'succeeded', decisionSetDigest, exportDigest: digest, reportRef: artifactRef };
    const wrong = await post(resultPath(followupId), { ...body, decisionSetDigest: 'b'.repeat(64) });
    expect(wrong.statusCode, wrong.body).toBe(409);
    expect(wrong.json()).toMatchObject({ code: 'conflict.stale_write' });
    expect(await state(followupId)).toMatchObject({ state: 'claimed', result_response: null });
    const success = await post(resultPath(followupId), body);
    expect(success.statusCode, success.body).toBe(200);
    expect(success.json()).toEqual({ followupId, attemptNo: 1, state: 'succeeded', resultDigest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await state(followupId)).toMatchObject({ state: 'succeeded', result_response: success.json() });
    const stored = await sql('select export_digest, report_ref from log_lifecycle.vf_followup_request where id = $1', [followupId]);
    expect(stored.rows).toEqual([{ export_digest: digest, report_ref: artifactRef }]);
  });

  it('round-trips optional metadata and carries the original apply decision through a changed remerge', async () => {
    const target = await fixture();
    const { input, decisions, decisionSetDigest } = await prepareApply(target.requestId);
    const original = await human('vfFollowupCreate', input);
    followups.push(original.followupId);
    const first = await claim(original.followupId);
    const completed = await post(resultPath(original.followupId), {
      attemptNo: 1, outcome: 'succeeded', decisionSetDigest, exportDigest: digest, reportRef: artifactRef,
    });
    expect(completed.statusCode, completed.body).toBe(200);

    const stored = () => sql(`select row_to_json(d)::text as decision, f.frozen_decisions::text as frozen
      from log_lifecycle.vf_item_decision d cross join log_lifecycle.vf_followup_request f
      where d.decision_id = $1 and f.id = $2`, [defined(decisions[0]).decisionId, original.followupId]).then(({ rows }) => defined(rows[0]));
    const before = await stored();
    const remergeId = await remerge(target.requestId);
    await claim(remergeId);
    const body = remergeSnapshot(remergeId);
    const recommendation = { recommendedClass: 'practice', rationale: 'Normal operation',
      checks: [{ checkId: 'R1', expected: 'Normal', observed: 'Normal' }] };
    const stableKey = { checkId: 'R1', target: 'Synthetic module' };
    const logRefs = [{ fileRef: 'synthetic.log', lineRange: { start: 1, end: 1 }, role: 'related' }];
    const similar = { kind: 'vf_item', requestId: target.requestId, itemId: item.itemId };
    const changed = { ...item, itemId: 'item-2', stableKey, logRefs, recommendation: {
      ...recommendation, similarCases: [similar, { kind: 'knowledge_item', itemId: randomUUID() }],
    } };
    const path = snapshotPath(target.requestId);
    const outOfSample = await post(path, { ...body, items: [item, {
      ...changed, logRefs: [{ ...defined(logRefs[0]), fileRef: 'other.log' }],
    }] });
    expect(outOfSample.statusCode, outOfSample.body).toBe(422);
    expect(outOfSample.json()).toMatchObject({ detail: { fields: [{ path: ['items', 1, 'logRefs', 0, 'fileRef'], code: 'not_in_sample' }] } });
    const newDigest = 'b'.repeat(64);
    const published = await post(path, { ...body, snapshotDigest: newDigest, items: [item, changed] });
    expect(published.statusCode, published.body).toBe(200);

    const queryReview = async (itemId: string) => {
      const response = await app.inject({
        method: 'POST', url: '/api/v1/menu-query', headers: adminHeaders,
        payload: { endpoint: 'logLifecycle.vfReviewItems', context: {}, params: {
          roundId: target.roundId, requestId: target.requestId, attemptId: target.attemptId, itemId,
        } },
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().data;
    };
    expect(await queryReview(item.itemId)).toMatchObject({
      selected: { stableKey: null, recommendation: null, logRefs: [], applyState: 'applied' },
      decisionSetDigest,
      apply: { included: [{ itemId: item.itemId, decision: { decisionId: defined(decisions[0]).decisionId } }] },
      followups: { updateNeeded: false },
    });
    expect(await queryReview(changed.itemId)).toMatchObject({
      selected: { stableKey: 'R1|Synthetic module', recommendation: { ...recommendation, similarCases: [similar] },
        logRefs, reviewKind: 'review_candidate' },
    });

    const carried = await human('vfFollowupCreate', { ...input, verdictRevision: body.verdictRevision });
    followups.push(carried.followupId);
    expect((await post('/vf-followups/claim', { carriedDecisions: 'true' })).statusCode).toBe(204);
    expect(await state(carried.followupId)).toMatchObject({ state: 'queued', attempt_no: 0 });
    expect(await queryReview(item.itemId)).toMatchObject({
      followups: { open: { followupId: carried.followupId, waitingReason: 'worker_capability' } },
    });
    const next = await fixture();
    const eligible = await prepareApply(next.requestId);
    const eligibleApply = await human('vfFollowupCreate', eligible.input);
    followups.push(eligibleApply.followupId);
    expect((await claim(eligibleApply.followupId)).request.decisions).toMatchObject([{
      decision_id: defined(eligible.decisions[0]).decisionId, verdict_revision: baseRevision,
    }]);
    expect(await state(carried.followupId)).toMatchObject({ state: 'queued', attempt_no: 0 });
    const optedIn = await claimMockVfFollowup({ carriedDecisions: true, send: async (method, url, payload) => {
      const response = await app.inject({ method, url, payload: JSON.stringify(payload), headers: {
        authorization: `Bearer ${worker.token}`, 'content-type': 'application/json',
      } });
      return { status: response.statusCode, body: response.body ? response.json() : null };
    } });
    expect(optedIn).toMatchObject({ status: 200, body: { request: { id: carried.followupId }, attemptNo: 1 } });
    expect(JSON.stringify(optedIn.body.request.decisions)).toBe(JSON.stringify(first.request.decisions));
    expect(await stored()).toEqual(before);

    const practice = await human('itemDecide', {
      ...binding, verdictRevision: body.verdictRevision, snapshotDigest: newDigest, requestId: target.requestId,
      itemId: changed.itemId, expectedVersion: 0, classification: 'practice',
    });
    expect(await queryReview(changed.itemId)).toMatchObject({ selected: {
      confirmedDefect: false, currentDecision: { decisionId: practice.decisionId, classification: 'practice', choice: 'reject' }, reason: '추천과 같음',
    } });

    const applied = await post(resultPath(carried.followupId), {
      attemptNo: 1, outcome: 'succeeded', decisionSetDigest, exportDigest: digest, reportRef: artifactRef,
    });
    expect(applied.statusCode, applied.body).toBe(200);
    const nextRemerge = await human('vfFollowupCreate', { requestId: target.requestId, kind: 'remerge', verdictRevision: body.verdictRevision });
    followups.push(nextRemerge.followupId);
    await claim(nextRemerge.followupId);
    const evidenceOnly = await post(path, {
      ...remergeSnapshot(nextRemerge.followupId, body.verdictRevision), verdictRevision: 'rev-3', snapshotDigest: newDigest,
      items: [item, { ...changed, evidenceDigest: newDigest, logRefs: [{ ...defined(logRefs[0]), lineRange: { start: 2, end: 2 } }] }],
    });
    expect(evidenceOnly.statusCode, evidenceOnly.body).toBe(200);
    expect(await queryReview(changed.itemId)).toMatchObject({ selected: {
      stale: true, currentDecision: null, previousDecision: { decisionId: practice.decisionId },
    }, apply: { excluded: [{ itemId: changed.itemId, reason: 'stale' }] } });
  });

  it('delivers the full pinned ReviewDecision after a newer decision supersedes it', async () => {
    const { requestId } = await fixture();
    const { decisions: [first] } = await prepareApply(requestId);
    const base = { ...binding, requestId, itemId: item.itemId };
    const frozen = await human('itemDecide', {
      ...base, expectedVersion: 1, choice: 'reject', reason: 'Frozen review reason',
    });
    const decisionSetDigest = vfDecisionSetDigest([{
      itemId: item.itemId, decisionId: frozen.decisionId, decisionVersion: frozen.decisionVersion, decisionDigest: frozen.decisionDigest,
    }]);
    const { followupId } = await human('vfFollowupCreate', { requestId, kind: 'apply', verdictRevision: baseRevision, decisionSetDigest });
    followups.push(followupId);
    const newer = await human('itemDecide', { ...base, expectedVersion: 2, choice: 'confirm', reason: 'New review reason' });
    expect(newer.decisionVersion).toBe(3);

    const reply = await claim(followupId);
    expect(reply.request.decisions).toEqual([{
      contract_version: '0.1.0', run_id: requestId, item_id: item.itemId, verdict_revision: baseRevision,
      snapshot_digest: binding.snapshotDigest, claim_digest: binding.claimDigest, membership_digest: binding.membershipDigest,
      evidence_digest: binding.evidenceDigest, rule_digest: binding.ruleDigest,
      decision_id: frozen.decisionId, actor_id: adminId, choice: 'reject', reason: 'Frozen review reason',
      supersedes_decision_id: defined(first).decisionId, submitted_at: frozen.recordedAt,
      decisionVersion: frozen.decisionVersion, decisionDigest: frozen.decisionDigest,
    }]);
  });

  it('replays a result and rejects an altered outcome before applying kind-specific rules', async () => {
    const id = await remerge((await fixture()).requestId);
    await claim(id);
    const first = await post(resultPath(id), failed(1));
    expect(first.statusCode, first.body).toBe(200);
    const replay = await post(resultPath(id), { failureCode: 'vf_error', outcome: 'failed', attemptNo: 1 });
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(first.json());
    const conflict = await post(resultPath(id), { attemptNo: 1, outcome: 'succeeded', decisionSetDigest: digest, exportDigest: digest, reportRef: artifactRef });
    expect(conflict.statusCode, conflict.body).toBe(409);
    expect(conflict.json()).toMatchObject({ code: 'conflict.stale_write' });
    expect((await audit(id)).filter(({ event_type }) => event_type === 'lifecycle.vf_followup.completed')).toHaveLength(1);
  });

  it('rejects another worker’s attempt credentials before replay', async () => {
    const id = await remerge((await fixture()).requestId);
    await claim(id);
    for (const [path, payload] of [[heartbeatPath(id), { attemptNo: 1 }], [resultPath(id), failed(1)]] as const) {
      const response = await post(path, payload, other);
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json()).toMatchObject({ code: 'queue.lease_lost' });
    }
    expect((await post(resultPath(id), failed(1))).statusCode).toBe(200);
    const replay = await post(resultPath(id), failed(1), other);
    expect(replay.statusCode, replay.body).toBe(409);
    expect(replay.json()).toMatchObject({ code: 'queue.lease_lost' });
  });

  it('records an unchanged remerge and replays it without advancing the snapshot', async () => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    await claim(id);
    const response = await post(resultPath(id), unchanged());
    expect(response.statusCode, response.body).toBe(200);
    expect(await state(id)).toMatchObject({
      state: 'succeeded', result_outcome: 'unchanged', unchanged: true, late: false, result_response: response.json(),
    });
    const replay = await post(resultPath(id), unchanged());
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(response.json());
    const snapshots = await sql('select verdict_revision from log_lifecycle.vf_review_snapshot where request_id = $1', [target.requestId]);
    expect(snapshots.rows).toEqual([{ verdict_revision: baseRevision }]);
    expect((await audit(id)).filter(({ event_type }) => event_type === 'lifecycle.vf_followup.completed')).toEqual([{
      event_type: 'lifecycle.vf_followup.completed', actor_id: worker.actorId,
      detail: { kind: 'remerge', state: 'succeeded', attemptNo: 1, late: false, unchanged: true, api_token_id: worker.tokenId },
    }]);
  });

  it('refuses an unchanged revision different from the pinned base', async () => {
    const { target, next: id, body } = await lateAndNext();
    expect((await post(snapshotPath(target.requestId), body)).statusCode).toBe(200);
    const response = await post(resultPath(id), unchanged('rev-2'));
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ code: 'conflict.stale_write' });
    expect(await state(id)).toMatchObject({ state: 'claimed', result_response: null });
  });

  it('refuses an unseen unchanged result for apply', async () => {
    const { input } = await prepareApply((await fixture()).requestId);
    const { followupId } = await human('vfFollowupCreate', input);
    followups.push(followupId);
    await claim(followupId);
    const response = await post(resultPath(followupId), unchanged());
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({ code: 'validation.failed', detail: { fields: [{ path: ['outcome'], code: 'unsupported_for_kind' }] } });
  });

  it('requires a snapshot for an unseen succeeded result for remerge', async () => {
    const id = await remerge((await fixture()).requestId);
    await claim(id);
    const response = await post(resultPath(id), { attemptNo: 1, outcome: 'succeeded', decisionSetDigest: digest, exportDigest: digest, reportRef: artifactRef });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({ code: 'validation.failed', detail: { fields: [{ path: ['outcome'], code: 'snapshot_required' }] } });
  });

  it('appends a remerge, stores its receipt once, and rejects changing the submission route', async () => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    await claim(id);
    const path = snapshotPath(target.requestId);
    const body = remergeSnapshot(id);
    const response = await post(path, body);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      requestId: target.requestId, followupId: id, attemptNo: 1, verdictRevision: 'rev-2', itemCount: 1,
      payloadDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(await state(id)).toMatchObject({ state: 'succeeded', late: false, result_response: response.json() });
    const replay = await post(path, { ...body, remerge: { ...body.remerge, followupId: id.toUpperCase() } });
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(response.json());
    const unauthorized = await post(path, body, other);
    expect(unauthorized.statusCode, unauthorized.body).toBe(409);
    expect(unauthorized.json()).toMatchObject({ code: 'queue.lease_lost' });
    const conflict = await post(resultPath(id), unchanged());
    expect(conflict.statusCode, conflict.body).toBe(409);
    expect(conflict.json()).toMatchObject({ code: 'conflict.stale_write' });
    const chain = await sql(`select verdict_revision, predecessor_verdict_revision, followup_id
      from log_lifecycle.vf_review_snapshot where request_id = $1 order by verdict_revision`, [target.requestId]);
    expect(chain.rows).toEqual([
      { verdict_revision: baseRevision, predecessor_verdict_revision: null, followup_id: null },
      { verdict_revision: 'rev-2', predecessor_verdict_revision: baseRevision, followup_id: id },
    ]);
    expect((await audit(target.requestId)).filter(({ event_type }) => event_type === 'lifecycle.vf_snapshot.recorded')).toEqual([{
      event_type: 'lifecycle.vf_snapshot.recorded', actor_id: worker.actorId,
      detail: { attemptNo: 1, verdictRevision: 'rev-2', itemCount: 1, followupId: id, api_token_id: worker.tokenId },
    }]);
    expect((await audit(id)).filter(({ event_type }) => event_type === 'lifecycle.vf_followup.completed')).toHaveLength(1);
  });

  it('refuses a remerge snapshot with a different pinned base', async () => {
    const { target, next: id, body } = await lateAndNext();
    expect((await post(snapshotPath(target.requestId), body)).statusCode).toBe(200);
    const response = await post(snapshotPath(target.requestId), { ...remergeSnapshot(id, 'rev-2'), verdictRevision: 'rev-3' });
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ code: 'conflict.stale_write' });
    expect(await state(id)).toMatchObject({ state: 'claimed', result_response: null });
  });

  async function lateAndNext() {
    const target = await fixture();
    const late = await remerge(target.requestId);
    for (const attemptNo of [1, 2, 3]) {
      await claim(late, attemptNo);
      await expireLease(late);
    }
    expect((await post('/vf-followups/claim', {})).statusCode).toBe(204);
    const next = await remerge(target.requestId);
    await claim(next);
    return { target, late, next, body: { ...remergeSnapshot(late), remerge: { followupId: late, baseVerdictRevision: baseRevision, attemptNo: 3 } } };
  }

  it('accepts a late snapshot after close and audits the completion as late', async () => {
    const { target, late, body } = await lateAndNext();
    await closeRound(target.roundId);
    const response = await post(snapshotPath(target.requestId), body);
    expect(response.statusCode, response.body).toBe(200);
    expect(await state(late)).toMatchObject({ state: 'succeeded', late: true, result_response: response.json() });
    expect(await audit(late)).toContainEqual({
      event_type: 'lifecycle.vf_followup.completed', actor_id: worker.actorId,
      detail: { kind: 'remerge', state: 'succeeded', attemptNo: 3, late: true, api_token_id: worker.tokenId },
    });
  });

  it('lets the newer remerge report failed after a late predecessor advances the revision', async () => {
    const { target, next, body } = await lateAndNext();
    expect((await post(snapshotPath(target.requestId), body)).statusCode).toBe(200);
    const stale = await post(snapshotPath(target.requestId), { ...remergeSnapshot(next), verdictRevision: 'rev-3' });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'conflict.stale_write' });
    const failure = await post(resultPath(next), failed(1));
    expect(failure.statusCode, failure.body).toBe(200);
    expect(await state(next)).toMatchObject({ state: 'failed', late: false });
  });

  it('serializes unchanged behind a late snapshot on the original request row', async () => {
    const { target, next, body } = await lateAndNext();
    await whileVfLockHeld(migrate.pool, requestLock(target.requestId), async ({ waitForBlocked, release }) => {
      const snapshot = post(snapshotPath(target.requestId), body);
      let result: ReturnType<typeof post> | undefined;
      try {
        await waitForBlocked(1);
        result = post(resultPath(next), unchanged());
        await waitForBlocked(2);
      } finally {
        await release();
        await Promise.all([snapshot, result]);
      }
      expect((await snapshot).statusCode).toBe(200);
      const stale = await defined(result);
      expect(stale.statusCode, stale.body).toBe(409);
      expect(stale.json()).toMatchObject({ code: 'conflict.stale_write' });
    });
    expect(await state(next)).toMatchObject({ state: 'claimed', result_response: null });
  });

  it('loses the lease when a cancellation that raced with claim completes', async () => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    await whileVfLockHeld(migrate.pool, roundLock(target.roundId), async ({ waitForBlocked, release }) => {
      const delivery = claim(id);
      let cancel: ReturnType<typeof human> | undefined;
      try {
        await waitForBlocked(1);
        cancel = human('vfFollowupCancel', { followupId: id, reason: 'Synthetic cancellation' });
        await waitForBlocked(2);
      } finally {
        await release();
        await Promise.allSettled([delivery, cancel]);
      }
      await delivery;
      await defined(cancel);
    });
    const response = await post(heartbeatPath(id), { attemptNo: 1 });
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ code: 'queue.lease_lost' });
    expect(await state(id)).toMatchObject({ state: 'cancelled', attempt_no: 1, lease_expires_at: null });
  });

  const lockCases = [
    { route: 'claim', lock: 'round' },
    { route: 'claim', lock: 'expiry' },
    { route: 'heartbeat', lock: 'follow-up' },
    { route: 'failed', lock: 'follow-up' },
    { route: 'unchanged', lock: 'original' },
    { route: 'unchanged', lock: 'follow-up' },
    { route: 'snapshot', lock: 'original' },
    { route: 'snapshot', lock: 'attempt' },
    { route: 'snapshot', lock: 'follow-up' },
  ] as const;
  it.each(lockCases)('refuses a token revoked during the $route $lock lock wait', async ({ route, lock }) => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    if (lock !== 'round') await claim(id);
    if (lock === 'expiry') await expireLease(id);
    const credential = await issue(worker.actorId);
    const lockTarget = {
      round: roundLock(target.roundId), expiry: followupLock(id), 'follow-up': followupLock(id),
      original: requestLock(target.requestId), attempt: attemptLock(target.attemptId),
    };
    const requests = {
      claim: () => post('/vf-followups/claim', {}, credential),
      heartbeat: () => post(heartbeatPath(id), { attemptNo: 1 }, credential),
      failed: () => post(resultPath(id), failed(1), credential),
      unchanged: () => post(resultPath(id), unchanged(), credential),
      snapshot: () => post(snapshotPath(target.requestId), remergeSnapshot(id), credential),
    };
    const before = await state(id);
    const beforeAudit = await audit(id);
    const nextLocks: Record<string, Parameters<typeof expectVfResponseBeforeLock>[1]> = {
      'claim-expiry': ['lock table core.audit_log in share mode', []],
      'snapshot-original': attemptLock(target.attemptId),
      'snapshot-attempt': followupLock(id),
      'unchanged-original': followupLock(id),
    };
    const nextLock = nextLocks[`${route}-${lock}`];
    const revokeAfterWait = () => whileVfLockHeld(migrate.pool, lockTarget[lock], async ({ waitForBlocked, release }) => {
      const pending = requests[route]();
      try {
        await waitForBlocked(1);
        await sql('update core.api_tokens set revoked_at = now() where id = $1', [credential.tokenId]);
      } finally {
        await release();
        await pending;
      }
      return pending;
    });
    const response = nextLock ? await expectVfResponseBeforeLock(migrate.pool, nextLock, revokeAfterWait) : await revokeAfterWait();
    expect(response.statusCode, response.body).toBe(401);
    expect(response.json()).toMatchObject({ code: 'auth.token_invalid' });
    expect(await state(id)).toEqual(before);
    expect(await audit(id)).toEqual(beforeAudit);
  });

  it('returns the missing-target response for a hidden follow-up, with no lease or receipt lookup', async () => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    await claim(id);
    await expireLease(id);
    await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [target.modelId]);
    const missing = await post(resultPath(randomUUID()), failed(1));
    const hidden = await expectVfResponseBeforeLock(migrate.pool, followupLock(id), () => post(resultPath(id), failed(1)));
    expect(hidden.statusCode, hidden.body).toBe(404);
    expect(hidden.json()).toEqual(missing.json());
    expect((await post(heartbeatPath(id), { attemptNo: 1 })).statusCode).toBe(404);
    expect((await post(snapshotPath(target.requestId), remergeSnapshot(id))).statusCode).toBe(404);
    expect((await post('/vf-followups/claim', {})).statusCode).toBe(204);
    expect(await state(id)).toMatchObject({ state: 'claimed', result_response: null });
    expect((await audit(id)).map(({ event_type }) => event_type)).toEqual(['lifecycle.vf_followup.claimed']);
  });

  it('rechecks target access after waiting on the follow-up row', async () => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    await claim(id);
    await whileVfLockHeld(migrate.pool, followupLock(id), async ({ waitForBlocked, release }) => {
      const pending = post(resultPath(id), failed(1));
      try {
        await waitForBlocked(1);
        await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [target.modelId]);
      } finally {
        await release();
      }
      const response = await pending;
      expect(response.statusCode, response.body).toBe(404);
      expect(response.json()).toMatchObject({ code: 'not_found.record' });
    });
    expect(await state(id)).toMatchObject({ state: 'claimed', result_response: null });
  });

  it('returns 404 for a follow-up from another original request', async () => {
    const target = await fixture();
    const id = await remerge((await fixture()).requestId);
    await claim(id);
    const response = await expectVfResponseBeforeLock(migrate.pool, followupLock(id), () => post(snapshotPath(target.requestId), remergeSnapshot(id)));
    expect(response.statusCode, response.body).toBe(404);
    expect(response.json()).toMatchObject({ code: 'not_found.record' });
  });

  async function refuseAudit(id: string, event: 'claimed' | 'completed', run: () => Promise<void>) {
    await sql(`create function core.test_vf3424b_audit_fail() returns trigger language plpgsql as $fn$
      begin raise exception 'Synthetic VF audit refusal'; end $fn$`);
    try {
      await sql(`create trigger test_vf3424b_audit_fail before insert on core.audit_log for each row
        when (new.event_type = 'lifecycle.vf_followup.${event}' and new.subject_id = '${id}'::uuid)
        execute function core.test_vf3424b_audit_fail()`);
      await run();
    } finally {
      await sql('drop trigger if exists test_vf3424b_audit_fail on core.audit_log; drop function core.test_vf3424b_audit_fail()');
    }
  }

  it('rolls back claim and expiry together when the claim audit insert fails', async () => {
    const id = await remerge((await fixture()).requestId);
    await claim(id);
    await expireLease(id);
    const before = await state(id);
    const beforeAudit = await audit(id);
    await refuseAudit(id, 'claimed', async () => {
      const response = await post('/vf-followups/claim', {});
      expect(await state(id)).toEqual(before);
      expect(await audit(id)).toEqual(beforeAudit);
      expect(response.statusCode).toBe(500);
    });
    await claim(id, 2);
  });

  it('rolls back remerge publication and receipt when the completion audit insert fails', async () => {
    const target = await fixture();
    const id = await remerge(target.requestId);
    await claim(id);
    const before = await state(id);
    const beforeAudit = await audit(target.requestId);
    const request = () => post(snapshotPath(target.requestId), remergeSnapshot(id));
    await refuseAudit(id, 'completed', async () => {
      const response = await request();
      expect(await state(id)).toEqual(before);
      expect(await audit(target.requestId)).toEqual(beforeAudit);
      const revisions = await sql('select verdict_revision from log_lifecycle.vf_review_snapshot where request_id = $1', [target.requestId]);
      expect(revisions.rows).toEqual([{ verdict_revision: baseRevision }]);
      expect(response.statusCode).toBe(500);
    });
    expect((await request()).statusCode).toBe(200);
  });

  it('serves human requests, worker deliveries and a replay over TCP', async () => {
    const target = await fixture();
    const { input, decisionSetDigest } = await prepareApply(target.requestId);
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const exchanges: object[] = [];
    const workerHeaders = { authorization: `Bearer ${worker.token}` };
    async function exchange<T>(scenario: string, path: string, payload: object, { session = false } = {}) {
      const response = await fetch(address + path, {
        method: 'POST', headers: { 'content-type': 'application/json', ...(session ? adminHeaders : workerHeaders) },
        body: JSON.stringify(payload),
      });
      const body = await response.json() as T;
      exchanges.push({ scenario, method: 'POST', path, auth: session ? 'session and CSRF' : 'worker bearer', request: payload, status: response.status, response: body });
      expect(response.status, JSON.stringify(body)).toBe(200);
      return body;
    }
    async function createOverTcp(scenario: string, body: object) {
      const answer = await exchange<{ outcome: string; data: { followupId: string } | null }>(
        scenario, '/api/v1/menu-action', humanBody('vfFollowupCreate', body), { session: true },
      );
      expect(answer.outcome, JSON.stringify(answer)).toBe('ok');
      const { followupId } = defined(answer.data ?? undefined);
      followups.push(followupId);
      const claimed = await exchange<{ request: { id: string }; attemptNo: number }>(`claim ${scenario}`, prefix + '/vf-followups/claim', {});
      expect(claimed).toMatchObject({ request: { id: followupId }, attemptNo: 1 });
      return followupId;
    }
    const applyId = await createOverTcp('apply', input);
    await exchange('heartbeat apply', prefix + heartbeatPath(applyId), { attemptNo: 1 });
    const applyResult = { attemptNo: 1, outcome: 'succeeded', decisionSetDigest, exportDigest: digest, reportRef: artifactRef };
    const receipt = await exchange('complete apply', prefix + resultPath(applyId), applyResult);
    const remergeInput = { kind: 'remerge', requestId: target.requestId, verdictRevision: baseRevision };
    const unchangedId = await createOverTcp('unchanged remerge', remergeInput);
    const unchangedReceipt = await exchange('complete unchanged remerge', prefix + resultPath(unchangedId), unchanged());
    expect(unchangedReceipt).toMatchObject({ followupId: unchangedId, state: 'succeeded' });
    expect(await state(unchangedId)).toMatchObject({ state: 'succeeded', unchanged: true });
    const changedId = await createOverTcp('changed remerge', remergeInput);
    const snapshotReceipt = await exchange('publish remerge snapshot', prefix + snapshotPath(target.requestId), remergeSnapshot(changedId));
    expect(snapshotReceipt).toMatchObject({ followupId: changedId, verdictRevision: 'rev-2' });
    const replay = await exchange('replay apply after revision advancement', prefix + resultPath(applyId), applyResult);
    expect(replay).toEqual(receipt);
    if (process.env.VF_FOLLOWUP_CAPTURE === '1') process.stdout.write(`VF_FOLLOWUP_CAPTURE ${JSON.stringify({ address, exchanges })}\n`);
  });

  describe('write-time authorization', () => {
    const actorLock = () => ['select id from core.actors where id = $1 for update', [worker.actorId]] as const;
    const revoke = () => sql('update core.api_tokens set revoked_at = now() where id = $1', [worker.tokenId]);
    const hideModel = (id: string) => sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [id]);

    async function duringWriteWait<T>(
      lock: Parameters<typeof whileVfLockHeld>[1], send: () => Promise<T>, change: () => Promise<unknown>,
    ) {
      return whileVfLockHeld(migrate.pool, lock, async ({ waitForBlocked, release }) => {
        const pending = send();
        try {
          await waitForBlocked(1);
          await change();
        } finally {
          await release();
          await pending;
        }
        return pending;
      });
    }

    async function persisted(id: string, requestId: string) {
      const followup = await sql('select * from log_lifecycle.vf_followup_request where id = $1', [id]);
      const snapshots = await sql('select * from log_lifecycle.vf_review_snapshot where request_id = $1 order by verdict_revision', [requestId]);
      return { followup: followup.rows, snapshots: snapshots.rows, followupAudit: await audit(id), snapshotAudit: await audit(requestId) };
    }

    async function withHeartbeatWriteLock<T>(id: string, run: (lock: Parameters<typeof whileVfLockHeld>[1]) => Promise<T>) {
      // The follow-up row is already locked before UPDATE, and its unchanged Actor FK takes no new lock.
      // Put a PostgreSQL wait inside the actual UPDATE so it occurs after the admission checks.
      await sql(`create function log_lifecycle.test_vf3424b_heartbeat_wait() returns trigger language plpgsql as $fn$
        begin perform pg_advisory_xact_lock(hashtextextended(new.id::text, 0)); return new; end $fn$`);
      try {
        await sql(`create trigger test_vf3424b_heartbeat_wait after update of lease_expires_at
          on log_lifecycle.vf_followup_request for each row when (new.id = '${id}'::uuid)
          execute function log_lifecycle.test_vf3424b_heartbeat_wait()`);
        return await run(['select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [id]]);
      } finally {
        await sql('drop trigger if exists test_vf3424b_heartbeat_wait on log_lifecycle.vf_followup_request; drop function log_lifecycle.test_vf3424b_heartbeat_wait()');
      }
    }

    it.each(['claim', 'heartbeat', 'result', 'remerge'] as const)('rolls back %s on token revocation during a write', async (route) => {
      const target = await fixture();
      const id = await remerge(target.requestId);
      if (route !== 'claim') await claim(id);
      const before = await persisted(id, target.requestId);
      const send = {
        claim: () => post('/vf-followups/claim', {}),
        heartbeat: () => post(heartbeatPath(id), { attemptNo: 1 }),
        result: () => post(resultPath(id), failed(1)),
        remerge: () => post(snapshotPath(target.requestId), remergeSnapshot(id)),
      }[route];

      const response = route === 'heartbeat'
        ? await withHeartbeatWriteLock(id, (lock) => duringWriteWait(lock, send, revoke))
        : await duringWriteWait(actorLock(), send, revoke);
      expect(response.statusCode, response.body).toBe(401);
      expect(response.json()).toMatchObject({ code: 'auth.token_invalid' });
      expect(await persisted(id, target.requestId)).toEqual(before);
    });

    it('rolls back claim expiry on token revocation before reading queue settings', async () => {
      const target = await fixture();
      const id = await remerge(target.requestId);
      await claim(id);
      await expireLease(id);
      const before = await persisted(id, target.requestId);

      // A later token check after the settings read would also roll back, but must never reach that wait.
      const response = await expectVfResponseBeforeLock(migrate.pool, ['lock table log_lifecycle.queue_settings in access exclusive mode', []],
        () => duringWriteWait(actorLock(), () => post('/vf-followups/claim', {}), revoke));
      expect(response.statusCode, response.body).toBe(401);
      expect(response.json()).toMatchObject({ code: 'auth.token_invalid' });
      expect(await persisted(id, target.requestId)).toEqual(before);
    });

    it('skips an apply claim when original Round access is withdrawn during its lease write', async () => {
      const target = await fixture();
      const { input } = await prepareApply(target.requestId);
      const { followupId: id } = await human('vfFollowupCreate', input);
      followups.push(id);
      const before = await persisted(id, target.requestId);

      const response = await duringWriteWait(actorLock(), () => post('/vf-followups/claim', {}), () => hideModel(target.modelId));
      expect(response.statusCode, response.body).toBe(204);
      expect(response.body).toBe('');
      expect(await persisted(id, target.requestId)).toEqual(before);
    });

    it('rolls back a now-hidden expiry with 204, and the next poll delivers the visible claim', async () => {
      const expired = await fixture();
      const expiredId = await remerge(expired.requestId);
      await claim(expiredId);
      await expireLease(expiredId);
      await closeRound(expired.roundId);
      const before = await persisted(expiredId, expired.requestId);
      const target = await fixture();
      const id = await remerge(target.requestId);

      const targetBefore = await persisted(id, target.requestId);
      const response = await duringWriteWait(roundLock(target.roundId), () => post('/vf-followups/claim', {}), () => hideModel(expired.modelId));
      expect(response.statusCode, response.body).toBe(204);
      expect(await persisted(expiredId, expired.requestId)).toEqual(before);
      expect(await persisted(id, target.requestId)).toEqual(targetBefore);
      const next = await post('/vf-followups/claim', {});
      expect(next.statusCode, next.body).toBe(200);
      expect(next.json()).toMatchObject({ request: { id }, attemptNo: 1 });
      expect(await persisted(expiredId, expired.requestId)).toEqual(before);
      expect((await audit(id)).map(({ event_type }) => event_type)).toEqual(['lifecycle.vf_followup.claimed']);
    });

    it('rolls back a now-hidden expiry when there is no visible claim', async () => {
      const target = await fixture();
      const id = await remerge(target.requestId);
      await claim(id);
      await expireLease(id);
      await closeRound(target.roundId);
      const before = await persisted(id, target.requestId);

      const response = await duringWriteWait(
        ['lock table log_lifecycle.queue_settings in access exclusive mode', []],
        () => post('/vf-followups/claim', {}),
        () => hideModel(target.modelId),
      );
      expect(response.statusCode, response.body).toBe(204);
      expect(await persisted(id, target.requestId)).toEqual(before);
    });

    it.each(['heartbeat', 'result', 'remerge'] as const)('rejects the same Actor’s stale attempt on %s', async (route) => {
      const target = await fixture();
      const id = await remerge(target.requestId);
      await claim(id);
      await expireLease(id);
      await claim(id, 2);
      const before = await persisted(id, target.requestId);
      expect(before.followup[0]).toMatchObject({ worker_actor_id: worker.actorId, attempt_no: 2, state: 'claimed' });

      const response = await {
        heartbeat: () => post(heartbeatPath(id), { attemptNo: 1 }),
        result: () => post(resultPath(id), failed(1)),
        remerge: () => post(snapshotPath(target.requestId), remergeSnapshot(id)),
      }[route]();
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json()).toMatchObject({ code: 'queue.lease_lost' });
      expect(await persisted(id, target.requestId)).toEqual(before);
    });
  });
  it('judges a stale binding before asking a classification submission for its reason (LLC-21)', async () => {
    const { requestId } = await fixture();
    const submit = async (fields: object) => {
      const response = await app.inject({
        method: 'POST', url: '/api/v1/menu-action', headers: adminHeaders,
        payload: humanBody('itemDecide', { ...binding, requestId, itemId: item.itemId, expectedVersion: 0, classification: 'defect', ...fields }),
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ outcome: string; fieldErrors: { path: string[]; code: string }[] }>();
    };
    expect((await submit({ evidenceDigest: 'b'.repeat(64) })).fieldErrors).toEqual([{ path: ['verdictRevision'], code: 'binding_stale' }]);
    expect((await submit({ itemId: 'no-such-item' })).fieldErrors).toEqual([{ path: ['itemId'], code: 'item_not_decidable' }]);
    expect((await submit({ expectedVersion: 7 })).fieldErrors).toEqual([{ path: ['expectedVersion'], code: 'supersedes_mismatch' }]);
    expect((await submit({})).fieldErrors).toEqual([{ path: ['reason'], code: 'required' }]);
  });
  it('anchors a legacy confirm to the item kind of the revision it was made against, not the current kind (LLC-23)', async () => {
    const target = await fixture();
    const requestId = target.requestId;
    const { decisions: [decision] } = await prepareApply(requestId);
    const review = (id: string) => ({ ...item, itemId: id, reviewKind: 'review_candidate' as const });
    const publishRemerge = async (baseRevision: string, verdictRevision: string, items: object[]) => {
      const { followupId } = await human('vfFollowupCreate', { requestId, kind: 'remerge', verdictRevision: baseRevision });
      followups.push(followupId);
      await claim(followupId);
      const published = await post(snapshotPath(requestId), { ...remergeSnapshot(followupId, baseRevision), verdictRevision, items });
      expect(published.statusCode, published.body).toBe(200);
    };
    const read = async (endpoint: string, params: object) => {
      const response = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers: adminHeaders, payload: { endpoint: `logLifecycle.${endpoint}`, context: {}, params } });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().data;
    };
    const selected = async (itemId: string) =>
      (await read('vfReviewItems', { roundId: target.roundId, requestId, attemptId: target.attemptId, itemId })).selected;
    const inDefects = async (itemId: string) =>
      (await read('vfDefects', { limit: 100 })).rows.some((row: { requestId: string; itemId: string }) => row.requestId === requestId && row.itemId === itemId);

    // rev-2: item-1 gains a recommendation (it now derives review_candidate); item-2 is a review_candidate that gets a legacy confirm.
    await publishRemerge(baseRevision, 'rev-2', [{ ...item, recommendation: { recommendedClass: 'practice' } }, review('item-2')]);
    await human('itemDecide', { ...binding, verdictRevision: 'rev-2', requestId, itemId: 'item-2', expectedVersion: 0, choice: 'confirm', reason: 'Synthetic verification' });
    // rev-3: item-2 becomes a defect_candidate with unchanged digests; the earlier decisions stay valid.
    await publishRemerge('rev-2', 'rev-3', [{ ...item, recommendation: { recommendedClass: 'practice' } }, { ...review('item-2'), reviewKind: 'defect_candidate' }]);

    expect(await selected(item.itemId)).toMatchObject({
      reviewKind: 'review_candidate', confirmedDefect: true, stale: false,
      currentDecision: { decisionId: defined(decision).decisionId, choice: 'confirm', classification: 'defect' },
    });
    expect(await inDefects(item.itemId)).toBe(true);
    expect(await selected('item-2')).toMatchObject({ reviewKind: 'defect_candidate', confirmedDefect: false, stale: false });
    expect(await inDefects('item-2')).toBe(false);
  });

  it('judges a stale binding before asking a classification submission for its reason (LLC-21)', async () => {
    const { requestId } = await fixture();
    const submit = async (fields: object) => {
      const response = await app.inject({
        method: 'POST', url: '/api/v1/menu-action', headers: adminHeaders,
        payload: humanBody('itemDecide', { ...binding, requestId, itemId: item.itemId, expectedVersion: 0, classification: 'defect', ...fields }),
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ outcome: string; fieldErrors: { path: string[]; code: string }[] }>();
    };
    expect((await submit({ evidenceDigest: 'b'.repeat(64) })).fieldErrors).toEqual([{ path: ['verdictRevision'], code: 'binding_stale' }]);
    expect((await submit({ itemId: 'no-such-item' })).fieldErrors).toEqual([{ path: ['itemId'], code: 'item_not_decidable' }]);
    expect((await submit({ expectedVersion: 7 })).fieldErrors).toEqual([{ path: ['expectedVersion'], code: 'supersedes_mismatch' }]);
    expect((await submit({})).fieldErrors).toEqual([{ path: ['reason'], code: 'required' }]);
  });
  it('keeps a legacy confirm a defect in the queue, the defect set and the history after a remerge derives another review kind (LLC-23)', async () => {
    const target = await fixture();
    const { decisions: [decision] } = await prepareApply(target.requestId);
    const followupId = await remerge(target.requestId);
    await claim(followupId);
    const published = await post(snapshotPath(target.requestId), {
      ...remergeSnapshot(followupId), items: [{ ...item, recommendation: { recommendedClass: 'practice' } }],
    });
    expect(published.statusCode, published.body).toBe(200);
    const read = async (endpoint: string, params: object) => {
      const response = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers: adminHeaders, payload: { endpoint: `logLifecycle.${endpoint}`, context: {}, params } });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().data;
    };
    const review = await read('vfReviewItems', { roundId: target.roundId, requestId: target.requestId, attemptId: target.attemptId, itemId: item.itemId });
    expect(review.selected).toMatchObject({
      reviewKind: 'review_candidate', confirmedDefect: true, stale: false,
      currentDecision: { decisionId: defined(decision).decisionId, choice: 'confirm', classification: 'defect' },
    });
    const defects = await read('vfDefects', { limit: 100 });
    expect(defects.rows).toEqual(expect.arrayContaining([expect.objectContaining({ requestId: target.requestId, itemId: item.itemId, reviewKind: 'review_candidate' })]));
  });
});
