import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { developmentProjects, executionAttempts, executionRequests, ruleResults, validationRounds, vfReviewItems, vfReviewSnapshots } from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import { currentVfReviewSnapshot, vfReviewItemsById } from '../repositories/vf-review-snapshots.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const workspaceId = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && workspaceId);
const digest = 'a'.repeat(64);
const TEST_LEASE_MS = 300_000;
const ATTEMPT_LOCK_WAIT_MS = 3_000;
const tag = `vf3422-${randomUUID()}`;
const sampleSet = { files: [{ fileRef: 'synthetic-sample.log', order: 1, sha256: digest }], sourceOwner: tag };
const ref = { artifactId: 'artifact-1', sha256: digest, mediaType: 'application/json', locator: 'artifact:artifact-1', contentClass: 'synthetic' };
const item = {
  itemId: 'item-1', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable',
  checkIds: ['R1'], memberCount: 1, claimDigest: digest, membershipDigest: digest,
  evidenceDigest: digest, ruleDigest: digest, contentRef: ref, membersRef: ref, evidenceRefs: [ref],
};
const body = { schemaVersion: 1, verdictRevision: 'rev-1', snapshotDigest: digest, items: [item] };
const path = (id: string, attempt: number | string = 1) => `/api/v1/validation-queue/requests/${id}/attempts/${attempt}/vf-review-snapshots`;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe.skipIf(!runIntegration)('VF first snapshot worker REST (#3422)', { timeout: 30_000 }, () => {
  let app: FastifyInstance;
  let migrate: DbHandle;
  let runtime: DbHandle;
  let adminId: string;
  let workerId: string;
  let cookie: string;
  let worker: string;
  let otherWorker: string;
  let scopeLess: string;
  let vendorId: string;
  const requestIds: string[] = [];
  const modelIds: string[] = [];
  const projectIds: string[] = [];
  const roundIds: string[] = [];
  const workerIds: string[] = [];
  const issuedTokenIds: string[] = [];

  const sql = (query: string, values: unknown[] = []) => migrate.pool.query(query, values);
  const post = (id: string, payload: object | string = body, token = worker, attempt: number | string = 1) =>
    app.inject({ method: 'POST', url: path(id, attempt), headers: { ...bearer(token), 'content-type': 'application/json' }, payload });
  const auditRows = (id: string) => sql("select actor_id, subject_type, detail from core.audit_log where subject_id = $1 and event_type = 'lifecycle.vf_snapshot.recorded'", [id]);

  async function publicationCounts(requestId: string) {
    const { rows } = await sql(`select
      (select count(*)::int from log_lifecycle.vf_review_snapshot where request_id = $1) as snapshots,
      (select count(*)::int from log_lifecycle.vf_review_item where request_id = $1) as items`, [requestId]);
    return { ...defined(rows[0]), audits: (await auditRows(requestId)).rows.length };
  }

  async function postWhileAttemptLocked(requestId: string, submit: () => ReturnType<typeof post>, whileBlocked: () => Promise<void>) {
    const lock = await migrate.pool.connect();
    let pending: ReturnType<typeof post> | undefined;
    try {
      await lock.query('begin');
      const held = await lock.query('select id, pg_backend_pid() as pid from log_lifecycle.execution_attempt where request_id = $1 and attempt_no = 1 for update', [requestId]);
      const holderPid = defined(held.rows[0]).pid;
      pending = submit();
      await vi.waitFor(async () => {
        const blocked = await sql('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [holderPid]);
        expect(blocked.rowCount).toBe(1);
      }, { timeout: ATTEMPT_LOCK_WAIT_MS, interval: 20 });
      await whileBlocked();
    } finally {
      await lock.query('rollback');
      lock.release();
      await pending;
    }
    return defined(pending);
  }

  async function issue(actorId: string, name: string, scopes: string[]) {
    const res = await app.inject({ method: 'POST', url: '/api-tokens/service', headers: { cookie }, payload: { name: `${tag}-${name}`, scopes, actorId } });
    expect(res.statusCode, res.body).toBe(201);
    const result = res.json<{ item: { id: string }; token: string }>();
    issuedTokenIds.push(result.item.id);
    return result.token;
  }

  async function fixture({ outcome = 'succeeded', suite = false }: { outcome?: 'succeeded' | 'running'; suite?: boolean } = {}) {
    const db = migrate.db;
    let modelId: string | undefined;
    let roundId: string | undefined;
    if (!suite) {
      const code = `vf-${randomUUID()}`;
      const { rows: [model] } = await sql('insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id', [workspaceId, vendorId, code, toCodeKey(code), adminId]);
      modelId = model.id as string;
      modelIds.push(modelId);
      const [project] = await db.insert(developmentProjects).values({ workspaceId, modelId, kind: 'new', ownerActorId: adminId, createdBy: adminId, updatedBy: adminId }).returning();
      const projectId = defined(project).id;
      projectIds.push(projectId);
      const [round] = await db.insert(validationRounds).values({ workspaceId, projectId, ownerModelId: modelId, seq: 1, stage: 'registered', sampleSet, sampleManifestDigest: digest, createdBy: adminId, updatedBy: adminId }).returning();
      roundId = defined(round).id;
      roundIds.push(roundId);
    }
    const subject = roundId ? { roundId } : { suiteRunItemId: randomUUID(), suiteRunId: randomUUID(), subjectSampleSet: sampleSet, subjectSampleManifestDigest: digest };
    const finishedAt = new Date();
    const requestState: Pick<typeof executionRequests.$inferInsert, 'state' | 'endedAt' | 'claimedByActorId' | 'leaseExpiresAt'> = outcome === 'succeeded'
      ? { state: 'succeeded', endedAt: finishedAt }
      : { state: 'claimed', claimedByActorId: workerId, leaseExpiresAt: new Date(finishedAt.getTime() + TEST_LEASE_MS) };
    const [request] = await db.insert(executionRequests).values({
      ...subject, ...requestState, workspaceId, priority: 1, requestDigest: digest,
      requestedByActorId: adminId, idempotencyKey: randomUUID(), attemptCount: 1,
    }).returning();
    const requestId = defined(request).id;
    requestIds.push(requestId);
    const finished: Pick<typeof executionAttempts.$inferInsert, 'resultDigest' | 'verdict' | 'endedAt'> =
      outcome === 'succeeded' ? { resultDigest: digest, verdict: 'pass', endedAt: finishedAt } : {};
    const [attempt] = await db.insert(executionAttempts).values({ ...finished, outcome, workspaceId, requestId, attemptNo: 1, workerActorId: workerId, inputManifestDigest: digest }).returning();
    const [ruleResult] = await db.insert(ruleResults).values({ workspaceId, attemptId: defined(attempt).id, ruleId: 'R1', result: 'PASS', required: true }).returning();
    return { requestId, modelId, roundId, ruleResultId: defined(ruleResult).id };
  }

  beforeAll(async () => {
    runtime = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    adminId = (await sql("select id from core.actors where workspace_id = $1 and external_id = 'mock-admin-1'", [workspaceId])).rows[0].id as string;
    cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, 'mock-admin-1')}`;
    for (const suffix of ['worker', 'other']) {
      const created = await insertActorRow(runtime, { workspaceId, externalId: `${tag}-${suffix}`, roleLevel: 'user', actorType: 'system' });
      workerIds.push(created.id);
    }
    workerId = defined(workerIds[0]);
    worker = await issue(workerId, 'service', ['validation.worker']);
    otherWorker = await issue(defined(workerIds[1]), 'other-service', ['validation.worker']);
    scopeLess = await issue(workerId, 'no-worker-scope', ['workspace.read']);
    vendorId = (await sql('insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id', [workspaceId, tag, toCodeKey(tag), adminId])).rows[0].id as string;
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        for (const table of ['vf_review_item', 'vf_review_snapshot']) {
          const existing = await client.query('select to_regclass($1) as table', [`log_lifecycle.${table}`]);
          if (!existing.rows[0].table) continue;
          await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where request_id = any($1)`, [requestIds]);
          await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      await sql('delete from log_lifecycle.rule_result where attempt_id in (select id from log_lifecycle.execution_attempt where request_id = any($1))', [requestIds]);
      await sql('delete from log_lifecycle.execution_attempt where request_id = any($1)', [requestIds]);
      await sql('delete from log_lifecycle.execution_request where id = any($1)', [requestIds]);
      await sql('delete from log_lifecycle.validation_round where id = any($1)', [roundIds]);
      await sql('delete from log_lifecycle.development_project where id = any($1)', [projectIds]);
      await sql('delete from knowledge.equipment_model where id = any($1)', [modelIds]);
      if (vendorId) await sql('delete from knowledge.vendor where id = $1', [vendorId]);
      await sql('delete from core.api_tokens where actor_id = any($1)', [workerIds]);
      await sql('delete from core.audit_log where actor_id = any($1) or subject_id = any($2)', [workerIds, issuedTokenIds]);
      await sql('delete from core.actors where id = any($1)', [workerIds]);
    } finally {
      await app?.close();
      await runtime?.close();
      await migrate.close();
    }
  });

  it('records and replays after Round close, binds explicit rule links and audits once', async () => {
    const { requestId, roundId, ruleResultId } = await fixture();
    await sql("update log_lifecycle.validation_round set status = 'closed', closed_at = now(), closed_by = $1, row_version = row_version + 1 where id = $2", [adminId, roundId]);
    const title = '검수 항목  Cafe\u0301 😀';
    const payload = { ...body, items: [{ ...item, title, ruleResultIds: [ruleResultId] }] };
    const first = await post(requestId, payload);
    expect(first.statusCode, first.body).toBe(200);
    const receipt = first.json();
    expect(receipt).toEqual({ requestId, attemptNo: 1, verdictRevision: 'rev-1', payloadDigest: expect.stringMatching(/^[0-9a-f]{64}$/), itemCount: 1, followupId: null });
    const replay = await post(requestId.toUpperCase(), { items: payload.items, snapshotDigest: digest, verdictRevision: 'rev-1', schemaVersion: 1 }, otherWorker);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(receipt);
    expect((await auditRows(requestId)).rows).toEqual([{ actor_id: workerId, subject_type: 'execution_request', detail: { attemptNo: 1, verdictRevision: 'rev-1', itemCount: 1, followupId: null, api_token_id: issuedTokenIds[0] } }]);
    expect((await sql('select rule_result_ids, title from log_lifecycle.vf_review_item where request_id = $1', [requestId])).rows).toEqual([{ rule_result_ids: [ruleResultId], title }]);
    const renamed = await post(requestId, { ...payload, items: [{ ...payload.items[0], title: 'Changed title' }] });
    expect(renamed.statusCode, renamed.body).toBe(409);
  });

  it('rejects altered replay, remerge on a first submission and an unaccompanied second revision', async () => {
    const { requestId } = await fixture();
    const remerge = await post(requestId, { ...body, remerge: { followupId: randomUUID(), attemptNo: 1, baseVerdictRevision: 'rev-0' } });
    expect(remerge.statusCode, remerge.body).toBe(409);
    expect(remerge.json().code).toBe('conflict.stale_write');
    expect((await post(requestId)).statusCode).toBe(200);
    expect((await sql('select title from log_lifecycle.vf_review_item where request_id = $1', [requestId])).rows).toEqual([{ title: null }]);
    for (const payload of [{ ...body, items: [] }, { ...body, verdictRevision: 'rev-2' }]) {
      const refused = await post(requestId, payload);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().code).toBe('conflict.stale_write');
    }
    expect((await auditRows(requestId)).rows).toHaveLength(1);
  });

  it('requires a valid service credential and validation.worker scope', async () => {
    const { requestId } = await fixture();
    for (const [headers, status, code] of [
      [bearer('invalid-local-token'), 401, 'auth.token_invalid'],
      [{ cookie }, 403, 'permission.denied'],
      [bearer(scopeLess), 403, 'permission.denied'],
    ] as const) {
      const res = await app.inject({ method: 'POST', url: path(requestId), headers, payload: body });
      expect(res.statusCode, res.body).toBe(status);
      expect(res.json().code).toBe(code);
    }
  });

  it('hides missing targets, missing attempts and receipts after Round access is revoked', async () => {
    const { requestId, modelId } = await fixture();
    expect((await post(requestId)).statusCode).toBe(200);
    const viewer = { workspaceId, actorId: workerId };
    const target = { requestId, verdictRevision: body.verdictRevision, itemIds: [item.itemId, 'missing'] };
    expect(await currentVfReviewSnapshot(runtime.db, viewer, requestId)).toMatchObject({ verdictRevision: body.verdictRevision });
    expect(await vfReviewItemsById(runtime.db, viewer, target)).toMatchObject([{ itemId: item.itemId }]);
    expect(await currentVfReviewSnapshot(runtime.db, { ...viewer, workspaceId: randomUUID() }, requestId)).toBeNull();
    await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
    expect(await currentVfReviewSnapshot(runtime.db, viewer, requestId)).toBeNull();
    expect(await vfReviewItemsById(runtime.db, viewer, target)).toEqual([]);
    const open = await fixture();
    for (const res of [await post(requestId), await post(randomUUID()), await post(open.requestId, body, worker, 2)]) {
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json().code).toBe('not_found.record');
    }
  });

  it('requires a Round and a succeeded attempt', async () => {
    const suite = await fixture({ suite: true });
    const refused = await post(suite.requestId);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json()).toMatchObject({ code: 'validation.failed', detail: { fields: [{ path: ['requestId'], code: 'round_required' }] } });
    const running = await fixture({ outcome: 'running' });
    const unfinished = await post(running.requestId);
    expect(unfinished.statusCode, unfinished.body).toBe(409);
    expect(unfinished.json().code).toBe('conflict.attempt_not_succeeded');
  });

  it('rejects a rule result from another attempt without publishing', async () => {
    const { requestId } = await fixture();
    const foreign = await fixture();
    const res = await post(requestId, { ...body, items: [{ ...item, ruleResultIds: [foreign.ruleResultId] }] });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'validation.failed', detail: { fields: [{ path: ['items', 0, 'ruleResultIds', 0], code: 'not_in_attempt' }] } });
    expect((await auditRows(requestId)).rows).toEqual([]);
    expect((await post(requestId)).statusCode).toBe(200);
  });

  it('rejects a repeated stable key before publishing any rows', async () => {
    const { requestId } = await fixture();
    const stableKey = { checkId: 'R1', target: 'Alarm/01' };
    const response = await post(requestId, { ...body, items: [
      { ...item, stableKey }, { ...item, itemId: 'item-2', stableKey },
    ] });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({
      code: 'validation.failed', detail: { fields: [{ path: ['items', 1, 'stableKey'], code: 'duplicate' }] },
    });
    expect(await publicationCounts(requestId)).toEqual({ snapshots: 0, items: 0, audits: 0 });
  });

  it('stores optional review metadata and reads legacy items alongside it', async () => {
    const { requestId } = await fixture();
    const stableKey = { checkId: 'R1', target: ' Alarm/01 ' };
    const recommendation = { recommendedClass: 'practice', rationale: 'Expected at lot change' };
    const logRefs = [{ fileRef: sampleSet.files[0]?.fileRef, lineRange: { start: 1, end: 1 }, role: 'related' }];
    const response = await post(requestId, { ...body, items: [
      item, { ...item, itemId: 'item-2', stableKey, recommendation, logRefs },
    ] });
    expect(response.statusCode, response.body).toBe(200);
    const viewer = { workspaceId, actorId: workerId };
    const target = { requestId, verdictRevision: body.verdictRevision, itemIds: ['item-1', 'item-2'] };
    expect(await vfReviewItemsById(runtime.db, viewer, target)).toMatchObject([
      { itemId: 'item-1', reviewKind: 'defect_candidate', stableKey: null, recommendation: null, logRefs: null },
      {
        itemId: 'item-2', reviewKind: 'review_candidate', stableKey: 'R1| Alarm/01 ',
        recommendation, logRefs, evidenceDigest: digest,
      },
    ]);
  });

  it('refuses log references outside the original Round sample', async () => {
    const { requestId } = await fixture();
    const response = await post(requestId, { ...body, items: [{ ...item,
      logRefs: [{ fileRef: 'another.log', lineRange: { start: 1, end: 1 }, role: 'defect' }],
    }] });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({
      code: 'validation.failed',
      detail: { fields: [{ path: ['items', 0, 'logRefs', 0, 'fileRef'], code: 'not_in_sample' }] },
    });
    expect(await publicationCounts(requestId)).toEqual({ snapshots: 0, items: 0, audits: 0 });
  });

  it('keeps a stable key unique per workspace, request and revision in the database (LLC-20)', async () => {
    async function publishedSnapshot() {
      const { requestId } = await fixture();
      const attemptId = defined((await sql('select id from log_lifecycle.execution_attempt where request_id = $1', [requestId])).rows[0]).id as string;
      await migrate.db.insert(vfReviewSnapshots).values({
        workspaceId, requestId, attemptId, verdictRevision: 'rev-1', snapshotDigest: digest, payloadDigest: digest, itemCount: 2,
      });
      return requestId;
    }
    const typedRef = { ...ref, contentClass: 'synthetic' as const };
    const insert = (requestId: string, keys: (string | null)[]) => migrate.db.insert(vfReviewItems).values(keys.map((stableKey, ordinal) => ({
      workspaceId, requestId, verdictRevision: 'rev-1', itemId: `item-${ordinal}`, ordinal, stableKey,
      itemKind: 'single' as const, reviewKind: 'defect_candidate' as const, reviewState: 'decidable' as const, memberCount: 1,
      checkIds: ['R1'], claimDigest: digest, membershipDigest: digest, evidenceDigest: digest, ruleDigest: digest,
      contentRef: typedRef, membersRef: typedRef, evidenceRefs: [typedRef],
    })));
    const first = await publishedSnapshot();
    await expect(insert(first, ['R1|same', 'R1|same'])).rejects.toMatchObject({ cause: { code: '23505', constraint: 'vf_review_item_stable_key_uq' } });
    await insert(first, [null, null]);
    const second = await publishedSnapshot();
    await insert(second, ['R1|same', 'R1|other']);
    expect((await sql('select count(*)::int as n from log_lifecycle.vf_review_item where request_id = any($1)', [[first, second]])).rows[0]).toEqual({ n: 4 });
  });

  it('distinguishes transport overflow from malformed input', async () => {
    const { requestId } = await fixture();
    const padded = (bytes: number) => JSON.stringify(body).padEnd(bytes, ' ');
    const transportLimit = 64 * 1024 * 1024;
    expect((await post(requestId, padded(transportLimit))).statusCode).toBe(200);
    expect((await post(requestId, padded(transportLimit + 1))).statusCode).toBe(413);
    const invalidPath = await post(requestId, body, worker, '9007199254740992');
    expect(invalidPath.statusCode, invalidPath.body).toBe(422);
    const invalidBody = await post(requestId, { ...body, items: [{ ...item, sourcePath: 'synthetic.log' }] });
    expect(invalidBody.statusCode, invalidBody.body).toBe(422);
    expect(invalidBody.json()).toMatchObject({ code: 'validation.failed', detail: { fields: [{ path: ['items', 0, 'sourcePath'], code: 'unexpected_field' }] } });
  });

  it('serializes concurrent first publications for different revisions', async () => {
    const { requestId } = await fixture();
    const replies = await Promise.all([post(requestId), post(requestId, { ...body, verdictRevision: 'rev-2' }, otherWorker)]);
    expect(replies.map((reply) => reply.statusCode).sort()).toEqual([200, 409]);
    expect((await auditRows(requestId)).rows).toHaveLength(1);
  });

  it('rechecks a worker token after it waits for the original request lock', async () => {
    const { requestId } = await fixture();
    expect((await post(requestId)).statusCode).toBe(200);
    const dedicatedToken = await issue(workerId, 'revocable', ['validation.worker']);
    const tokenId = issuedTokenIds.at(-1);
    const lock = await migrate.pool.connect();
    let pending: ReturnType<typeof post> | undefined;
    try {
      await lock.query('begin');
      await lock.query('select id from log_lifecycle.execution_request where id = $1 for update', [requestId]);
      const holder = await lock.query('select pg_backend_pid() as pid');
      pending = post(requestId, body, dedicatedToken);
      await vi.waitFor(async () => {
        const blocked = await sql(
          'select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
          [holder.rows[0].pid],
        );
        expect(blocked.rowCount).toBe(1);
      }, { timeout: 1500, interval: 20 });
      await sql('update core.api_tokens set revoked_at = now(), revoked_by = $2 where id = $1', [tokenId, adminId]);
    } finally {
      await lock.query('rollback');
      lock.release();
      await pending;
    }
    const silentReplay = await defined(pending);
    expect(silentReplay.statusCode, silentReplay.body).toBe(401);
    expect(silentReplay.json().code).toBe('auth.token_invalid');
    expect((await auditRows(requestId)).rows).toHaveLength(1);
  });

  it('rejects a worker token revoked during the attempt lock wait without publishing', async () => {
    const { requestId } = await fixture();
    const dedicatedToken = await issue(workerId, 'revoked-at-attempt-lock', ['validation.worker']);
    const tokenId = defined(issuedTokenIds.at(-1));
    const res = await postWhileAttemptLocked(requestId, () => post(requestId, body, dedicatedToken), async () => {
      await sql('update core.api_tokens set revoked_at = now(), revoked_by = $2 where id = $1', [tokenId, adminId]);
    });
    expect(res.statusCode, res.body).toBe(401);
    expect(res.json().code).toBe('auth.token_invalid');
    expect(await publicationCounts(requestId)).toEqual({ snapshots: 0, items: 0, audits: 0 });
  });

  it.each(['rev-1', 'rev-2'])('hides a published request when a time-limited Round allow expires before admission of %s', async (verdictRevision) => {
    const { requestId, modelId } = await fixture();
    expect((await post(requestId)).statusCode).toBe(200);
    await sql("update knowledge.equipment_model set access_mode = 'restricted' where id = $1", [modelId]);
    const { rows } = await sql(`insert into knowledge.object_access_rule
      (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, valid_until, created_by)
      values ($1, 'model', $2, 'actor', $3, 'allow', statement_timestamp() + interval '1 hour', $4)
      returning rule_id`, [workspaceId, modelId, workerId, adminId]);
    const ruleId = defined(rows[0]).rule_id;
    try {
      const res = await postWhileAttemptLocked(requestId, () => post(requestId, { ...body, verdictRevision }), async () => {
        // Advance this allow's deadline while the POST waits, keeping the ACL evaluation in PostgreSQL.
        await sql('update knowledge.object_access_rule set valid_until = statement_timestamp() where rule_id = $1', [ruleId]);
      });
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json().code).toBe('not_found.record');
      expect(await publicationCounts(requestId)).toEqual({ snapshots: 1, items: 1, audits: 1 });
    } finally {
      await sql('delete from knowledge.object_access_rule where rule_id = $1', [ruleId]);
    }
  });

  it('rolls back the snapshot and items when its success audit fails and accepts the same submission as first', async () => {
    const { requestId } = await fixture();
    await sql(`create function core.test_vf_snapshot_audit_fail() returns trigger language plpgsql as $f$
      begin raise exception 'VF success audit insert refused'; end $f$`);
    try {
      await sql(`create trigger test_vf_snapshot_audit_fail before insert on core.audit_log for each row
        when (new.event_type = 'lifecycle.vf_snapshot.recorded' and new.subject_id = '${requestId}'::uuid)
        execute function core.test_vf_snapshot_audit_fail()`);
      const refused = await post(requestId);
      expect(refused.statusCode, refused.body).toBe(500);
      expect(await publicationCounts(requestId)).toEqual({ snapshots: 0, items: 0, audits: 0 });
    } finally {
      await sql('drop trigger if exists test_vf_snapshot_audit_fail on core.audit_log; drop function core.test_vf_snapshot_audit_fail()');
    }
    const first = await post(requestId);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ requestId, verdictRevision: 'rev-1', itemCount: 1 });
    expect(await publicationCounts(requestId)).toEqual({ snapshots: 1, items: 1, audits: 1 });
  });

  it.each(['vf_review_snapshot', 'vf_review_item'])('enforces insert-only storage on %s', async (table) => {
    const { requestId } = await fixture();
    expect((await post(requestId)).statusCode).toBe(200);
    for (const statement of [`update log_lifecycle.${table} set verdict_revision = verdict_revision`, `delete from log_lifecycle.${table}`]) {
      const query = `${statement} where request_id = $1`;
      await expect(runtime.pool.query(query, [requestId])).rejects.toMatchObject({ code: '42501' });
      await expect(sql(query, [requestId])).rejects.toMatchObject({ code: '23514' });
    }
  });

  it('serves publication, replay and conflict over a real TCP listener', async () => {
    const { requestId } = await fixture();
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const exchanges = [];
    for (const [scenario, payload] of [['publication', body], ['replay', body], ['different payload', { ...body, items: [] }]] as const) {
      const res = await fetch(`${address}${path(requestId)}`, { method: 'POST', headers: { ...bearer(worker), 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      exchanges.push({ scenario, requestBody: payload, status: res.status, responseBody: await res.json() });
    }
    expect(exchanges.map((res) => res.status)).toEqual([200, 200, 409]);
    expect(exchanges[1]?.responseBody).toEqual(exchanges[0]?.responseBody);
    expect(exchanges[2]?.responseBody).toMatchObject({ code: 'conflict.stale_write' });
    if (process.env.VF_SNAPSHOT_CAPTURE === '1') {
      process.stdout.write(`VF_SNAPSHOT_CAPTURE ${JSON.stringify({ method: 'POST', address, path: path(requestId), authorization: 'Bearer [redacted]', exchanges })}\n`);
    }
  });
});
