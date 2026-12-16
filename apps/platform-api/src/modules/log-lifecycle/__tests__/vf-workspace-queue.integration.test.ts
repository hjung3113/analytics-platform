import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import {
  developmentProjects, executionAttempts, executionRequests, validationRounds,
  vfFollowupRequests, vfReviewItems, vfReviewSnapshots,
} from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import type { QueryAnswer } from '../../menu-dispatch/query.js';
import { createCheckService } from '../../permissions/check-service.js';
import { vfDecisionSetDigest } from '../domain/vf-followup.js';
import { insertVfDecision } from '../repositories/vf-item-decisions.js';
import { vfWorkspaceQueueEndpoints } from '../vf-workspace-queue-endpoints.js';

const workspaceId = process.env.WORKSPACE_ID ?? '';
const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const tag = `vf3425b-${randomUUID()}`;
const hash = 'a'.repeat(64);
const changed = 'b'.repeat(64);
const binding = { snapshotDigest: hash, claimDigest: hash, membershipDigest: hash, evidenceDigest: hash, ruleDigest: hash };
const artifact = { artifactId: 'demo-ref', sha256: hash, mediaType: 'application/json', locator: 'artifact:demo-ref', contentClass: 'synthetic' } as const;
const reason = 'synthetic decision';
const initial = 'initial';
const day = 24 * 60 * 60 * 1_000;
const lifetime = 30 * 60 * 1_000;
const invalidCursor = { outcome: 'error', data: null, message: 'cursor_invalid' };
const forbidden = { outcome: 'forbidden', data: null };
const timestamp = (date: number) => new Date(Date.UTC(2026, 10, date));
type Headers = Record<string, string>;
type Queue = 'vfDefects' | 'vfMyQueue';
type Catalog = { workspaceId: string; actorId: string; vendorId: string };
type Target = { workspaceId: string; actorId: string; roundId: string; requestId: string; attemptId: string };
type Item = Pick<typeof vfReviewItems.$inferInsert, 'itemId'> & Partial<typeof vfReviewItems.$inferInsert>;
type Row = { itemId: string; requestId: string };
type Page = { rows: Row[]; total: number; nextCursor: string | null };
type Defects = Page & { modelCounts: { modelId: string; modelCode: string; count: number }[];
  reconfirm: Page & { closedTotal: number } };

function statementText(query: unknown) {
  if (typeof query === 'string') return query;
  return (query as { text?: string }).text ?? '';
}

function page(answer: QueryAnswer) {
  expect(answer.outcome, JSON.stringify(answer)).toBe('ok');
  return defined(answer.data) as Defects;
}

function capture(name: string, endpoint: Queue, params: Record<string, unknown>, response: QueryAnswer, auth = 'session') {
  const directory = process.env.VF_QUEUE_CAPTURE_DIR;
  if (directory) writeFileSync(join(directory, `${name}.json`),
    `${JSON.stringify({ auth, httpStatus: 200, request: { endpoint: `logLifecycle.${endpoint}`, context: {}, params }, response }, null, 2)}\n`);
}

describe.skipIf(!appUrl || !migrateUrl || !workspaceId)('VF Workspace queues via menu-query (#3425b)', { timeout: 30_000 }, () => {
  let runtime: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let reviewer: { id: string; headers: Headers };
  let catalog: Catalog;
  const workspaceIds: string[] = [];
  const vendorIds: string[] = [];
  const actorIds: string[] = [];
  const modelIds: string[] = [];
  const softwareIds: string[] = [];
  const projectIds: string[] = [];
  const roundIds: string[] = [];
  const requestIds: string[] = [];
  const tokenIds: string[] = [];
  let modelNo = 0;
  const sql = (query: string, params: unknown[] = []) => migrate.pool.query(query, params);

  beforeAll(async () => {
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    reviewer = await person('reviewer');
    await grantDecide(reviewer.id);
    catalog = await createCatalog(workspaceId, reviewer.id);
  }, 60_000);

  async function person(suffix: string) {
    const externalId = `${tag}-${suffix}`;
    const { id } = await insertActorRow(runtime, { workspaceId, externalId, roleLevel: 'user' });
    actorIds.push(id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const bootstrap = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(bootstrap.statusCode, bootstrap.body).toBe(200);
    return { id, headers: { cookie, 'x-csrf-token': bootstrap.json<{ csrfToken: string }>().csrfToken } };
  }

  async function grantDecide(id: string) {
    await sql("insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1,$2,'lifecycle.item.decide',$2)", [workspaceId, id]);
  }

  async function issueToken(scope: string) {
    const response = await app.inject({ method: 'POST', url: '/api-tokens', headers: reviewer.headers,
      payload: { name: `${tag}-${scope}`, scopes: [scope] } });
    expect(response.statusCode, response.body).toBe(201);
    const { token, item } = response.json<{ token: string; item: { id: string } }>();
    tokenIds.push(item.id);
    return { authorization: `Bearer ${token}` };
  }

  async function createCatalog(workspaceId: string, actorId: string): Promise<Catalog> {
    const { rows } = await sql('insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id', [workspaceId, tag, toCodeKey(tag), actorId]);
    const vendorId = defined(rows[0]).id as string;
    vendorIds.push(vendorId);
    return { workspaceId, actorId, vendorId };
  }

  async function owner(softwareLabel?: string, { workspaceId, actorId: id, vendorId } = catalog) {
    const modelCode = `${tag}-${++modelNo}`;
    const { rows } = await sql('insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id', [workspaceId, vendorId, modelCode, toCodeKey(modelCode), id]);
    const modelId = defined(rows[0]).id as string;
    modelIds.push(modelId);
    let softwareId: string | null = null;
    if (softwareLabel) {
      const result = await sql(`insert into knowledge.software_version
        (workspace_id, model_id, version_label, version_key, name, created_by, updated_by)
        values ($1,$2,$3,$4,$3,$5,$5) returning id`, [workspaceId, modelId, softwareLabel, toCodeKey(softwareLabel), id]);
      softwareId = defined(result.rows[0]).id as string;
      softwareIds.push(softwareId);
    }
    const [project] = await migrate.db.insert(developmentProjects).values({
      workspaceId, modelId, softwareId, kind: 'new', ownerActorId: id, createdBy: id, updatedBy: id,
    }).returning();
    const projectId = defined(project).id;
    projectIds.push(projectId);
    const [round] = await migrate.db.insert(validationRounds).values({
      workspaceId, projectId, seq: 1, stage: 'registered',
      sampleSet: { files: [{ fileRef: 'synthetic.log', order: 1, sha256: hash }], sourceOwner: tag },
      sampleManifestDigest: hash, createdBy: id, updatedBy: id,
    }).returning();
    const roundId = defined(round).id;
    roundIds.push(roundId);
    return { ...await request(roundId, { workspaceId, actorId: id }), projectId, modelId, modelCode, softwareId };
  }

  async function request(roundId: string, { workspaceId, actorId }: Pick<Catalog, 'workspaceId' | 'actorId'> = catalog): Promise<Target> {
    const endedAt = new Date();
    const [row] = await migrate.db.insert(executionRequests).values({
      roundId, workspaceId, state: 'succeeded', endedAt, priority: 1, requestDigest: hash,
      requestedByActorId: actorId, idempotencyKey: randomUUID(), attemptCount: 1,
    }).returning();
    const requestId = defined(row).id;
    requestIds.push(requestId);
    const [attempt] = await migrate.db.insert(executionAttempts).values({
      requestId, workspaceId, attemptNo: 1, workerActorId: actorId, inputManifestDigest: hash,
      outcome: 'succeeded', resultDigest: hash, verdict: 'pass', endedAt,
    }).returning();
    return { workspaceId, actorId, roundId, requestId, attemptId: defined(attempt).id };
  }

  async function publish(t: Target, items: Item[], options: {
    revision?: string; predecessor?: string; recordedAt?: Date; snapshotDigest?: string;
  } = {}) {
    const { workspaceId } = t;
    const { revision = initial, predecessor, recordedAt = timestamp(1), snapshotDigest = hash } = options;
    const followupId = predecessor ? await followup(t, predecessor, 'remerge') : undefined;
    await migrate.db.transaction(async tx => {
      await tx.insert(vfReviewSnapshots).values({
        workspaceId, requestId: t.requestId, attemptId: t.attemptId, verdictRevision: revision,
        snapshotDigest, payloadDigest: hash, itemCount: items.length, predecessorVerdictRevision: predecessor, followupId, recordedAt,
      });
      if (items.length) await tx.insert(vfReviewItems).values(items.map((fields, ordinal): typeof vfReviewItems.$inferInsert => ({
        itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', memberCount: 1,
        checkIds: ['demo-rule'], candidateReasonCode: 'synthetic-candidate',
        contentRef: artifact, membersRef: artifact, evidenceRefs: [artifact], ...binding, ...fields,
        workspaceId, requestId: t.requestId, verdictRevision: revision, ordinal,
      })));
    });
  }

  async function decide(t: Target, itemId: string, recordedAt = timestamp(3)) {
    const decisionId = randomUUID();
    const decisionVersion = 1;
    const receipt = { decisionId, requestId: t.requestId, itemId, verdictRevision: initial,
      decisionDigest: hash, decisionVersion, recordedAt: recordedAt.toISOString() };
    await migrate.db.transaction(tx => insertVfDecision(tx, {
      ...binding, ...receipt, workspaceId: t.workspaceId, actorId: t.actorId, choice: 'confirm', reason, recordedAt,
      previousDecisionId: null, receipt,
    }));
    return { itemId, decisionId, decisionVersion, decisionDigest: hash };
  }

  async function followup(t: Target, verdictRevision: string, kind: 'remerge' | 'apply', frozenDecisions: Awaited<ReturnType<typeof decide>>[] = []) {
    const { workspaceId, actorId } = t;
    const id = randomUUID();
    const decisionSetDigest = vfDecisionSetDigest(frozenDecisions);
    const creationInput = { requestId: t.requestId, verdictRevision };
    await migrate.db.transaction(async tx => {
      await tx.insert(vfFollowupRequests).values({
        id, kind, workspaceId, requestId: t.requestId, creationCommandId: randomUUID(), requestedByActorId: actorId,
        verdictRevision, creationInput: kind === 'apply' ? { ...creationInput, kind, decisionSetDigest } : { ...creationInput, kind },
        ...(kind === 'apply' ? { decisionSetDigest, frozenDecisions } : {}),
      });
      await tx.update(vfFollowupRequests).set({
        state: 'succeeded', attemptNo: 1, workerActorId: actorId, resultDigest: hash, resultOutcome: 'succeeded',
        resultResponse: { followupId: id, attemptNo: 1, state: 'succeeded', resultDigest: hash },
        ...(kind === 'apply' ? { exportDigest: hash, reportRef: artifact } : {}),
      }).where(eq(vfFollowupRequests.id, id));
    });
    return id;
  }

  async function close(t: Target) {
    await sql("update log_lifecycle.validation_round set status = 'closed', closed_at = now(), closed_by = $2, updated_by = $2, updated_at = now(), row_version = row_version + 1 where id = $1", [t.roundId, reviewer.id]);
  }

  async function deny(targetKind: 'model' | 'software', targetId: string) {
    await sql(`insert into knowledge.object_access_rule
      (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by)
      values ($1,$2,$3,'actor',$4,'deny',$4)`, [workspaceId, targetKind, targetId, reviewer.id]);
  }

  async function query(endpoint: Queue, params: Record<string, unknown> = {}, headers = reviewer.headers) {
    const payload = { endpoint: `logLifecycle.${endpoint}`, context: {}, params };
    const response = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers, payload });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<QueryAnswer>();
  }

  afterEach(async () => {
    if (!requestIds.length) return;
    const client = await migrate.pool.connect();
    try {
      await client.query('begin');
      const immutable = ['vf_item_decision', 'vf_review_item', 'vf_review_snapshot'];
      for (const table of ['vf_item_decision_current', ...immutable, 'vf_followup_request', 'execution_attempt']) {
        if (immutable.includes(table)) await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
        await client.query(`delete from log_lifecycle.${table} where request_id = any($1::uuid[])`, [requestIds]);
        if (immutable.includes(table)) await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
      }
      await client.query('delete from knowledge.object_access_rule where grantee_id = $1 and target_id = any($2::uuid[])',
        [reviewer.id, [...softwareIds, ...modelIds]]);
      const targets = [['log_lifecycle.execution_request', requestIds], ['log_lifecycle.validation_round', roundIds],
        ['log_lifecycle.development_project', projectIds], ['knowledge.software_version', softwareIds], ['knowledge.equipment_model', modelIds]] as const;
      for (const [table, ids] of targets) {
        await client.query(`delete from ${table} where id = any($1::uuid[])`, [ids]);
      }
      await client.query('commit');
      for (const [, ids] of targets) ids.length = 0;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    if (!migrate) return;
    try {
      await sql('delete from knowledge.vendor where id = any($1)', [vendorIds]);
      await sql('delete from core.sessions where actor_id = any($1)', [actorIds]);
      await sql('delete from permission.permission_grants where actor_id = any($1)', [actorIds]);
      await sql('delete from core.api_tokens where id = any($1)', [tokenIds]);
      await sql('delete from core.audit_log where actor_id = any($1) or subject_id = any($2)', [actorIds, tokenIds]);
      await sql('delete from core.actors where id = any($1)', [actorIds]);
      await sql('delete from core.workspaces where id = any($1)', [workspaceIds]);
    } finally {
      await app?.close();
      await runtime?.close();
      await migrate.close();
    }
  });

  it('shows human confirmations and moves stale defects to reconfirm for both Round states', async () => {
    const open = await owner('synthetic SW');
    const closed = await owner();
    await publish(open, [{ itemId: 'open-defect' }, { itemId: 'review', reviewKind: 'review_candidate' }]);
    await publish(closed, [{ itemId: 'closed-defect' }, { itemId: 'closed-stable' }]);
    const confirmed = await decide(open, 'open-defect');
    await decide(open, 'review');
    const prior = await decide(closed, 'closed-defect');
    await decide(closed, 'closed-stable');
    await followup(open, initial, 'apply', [confirmed]);
    await close(closed);

    const before = page(await query('vfDefects'));
    expect(before.rows.map(row => row.itemId).sort()).toEqual(['closed-defect', 'closed-stable', 'open-defect']);
    expect(before.rows.find(row => row.itemId === 'open-defect')).toMatchObject({
      projectId: open.projectId, requestId: open.requestId, roundId: open.roundId, attemptId: open.attemptId,
      modelId: open.modelId, modelCode: open.modelCode, softwareId: open.softwareId, softwareLabel: 'synthetic SW', roundSeq: 1,
      itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', reason, applyState: 'applied', validationIssueId: null,
      confirmation: { decisionId: confirmed.decisionId, choice: 'confirm', actor: { id: reviewer.id, displayName: `${tag}-reviewer` },
        recordedAt: timestamp(3).toISOString(), version: 1 },
    });

    await publish(open, [{ itemId: 'open-defect', ruleDigest: changed }, { itemId: 'review', ruleDigest: changed, reviewKind: 'review_candidate' }],
      { revision: 'second', predecessor: initial });
    await publish(closed, [{ itemId: 'closed-defect', ruleDigest: changed }, { itemId: 'closed-stable' }],
      { revision: 'second', predecessor: initial });
    const after = page(await query('vfDefects'));
    expect(after.rows.map(row => row.itemId)).toEqual(['closed-stable']);
    expect(after.reconfirm.rows.map(row => row.itemId).sort()).toEqual(['closed-defect', 'open-defect']);
    expect(after.reconfirm.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId: 'closed-defect', roundClosed: true, previousDecision: expect.objectContaining({ decisionId: prior.decisionId }) }),
      expect.objectContaining({ itemId: 'open-defect', roundClosed: false, applyState: 'changed' }),
    ]));
    expect(after).toMatchObject({ total: 1, modelCounts: [{ modelId: closed.modelId, count: 1 }], reconfirm: { total: 2, closedTotal: 1 } });
  });

  it('follows the waiting binding run and sums every visible request of an open Round', async () => {
    const t = await owner();
    const closed = await owner();
    const sibling = await request(t.roundId);
    await request(t.roundId); // No snapshot.
    await publish(closed, [{ itemId: 'closed' }]);
    await close(closed);
    await publish(sibling, [{ itemId: 'sibling' }], { recordedAt: timestamp(3) });
    await publish(t, [{ itemId: 'returns' }, { itemId: 'stable' }, { itemId: 'stale' }], { recordedAt: timestamp(4) });
    await decide(t, 'stale');
    await publish(t, [{ itemId: 'returns' }, { itemId: 'stable' }, { itemId: 'stale' }],
      { revision: 'B', predecessor: initial, snapshotDigest: changed, recordedAt: timestamp(6) });
    await publish(t, [{ itemId: 'returns' }, { itemId: 'stable' }],
      { revision: 'A', predecessor: 'B', recordedAt: timestamp(5) });
    await publish(t, [{ itemId: 'returns' }, { itemId: 'stable' }, { itemId: 'stale', ruleDigest: changed }],
      { revision: 'same-A', predecessor: 'A', recordedAt: timestamp(2) });
    const rows = [
      { itemId: 'stale', waitingSince: timestamp(2).toISOString(), waitingReason: 'binding_changed', roundPendingCount: 4 },
      { itemId: 'sibling', waitingSince: timestamp(3).toISOString(), waitingReason: 'undecided', roundPendingCount: 4 },
      // ADR-0185 decision 14: revision B changes only `snapshotDigest`, which no longer breaks the waiting run, so it starts at the first snapshot.
      { itemId: 'returns', waitingSince: timestamp(4).toISOString(), waitingReason: 'undecided', roundPendingCount: 4 },
      { itemId: 'stable', waitingSince: timestamp(4).toISOString(), waitingReason: 'undecided', roundPendingCount: 4 },
    ];
    const full = page(await query('vfMyQueue'));
    expect(full.rows.map(row => row.itemId)).toEqual(rows.map(row => row.itemId));
    expect(full).toMatchObject({ rows, total: 4, nextCursor: null });
    expect(page(await query('vfMyQueue', { order: 'newest' })).rows.map(row => row.itemId))
      .toEqual(['returns', 'stable', 'sibling', 'stale']);

    const first = await query('vfMyQueue', { limit: 2 });
    const params = { limit: 2, cursor: defined(page(first).nextCursor) };
    const second = await query('vfMyQueue', params);
    expect(page(second)).toMatchObject({ rows: rows.slice(2), total: 4, nextCursor: null });
    expect(await query('vfMyQueue', { ...params, order: 'newest' })).toMatchObject(invalidCursor);
    capture('my-queue-session-page-1', 'vfMyQueue', { limit: 2 }, first);
    capture('my-queue-session-page-2', 'vfMyQueue', params, second);
  });

  it('anchors both defect periods, counts before model filtering and pages equal timestamps stably', async () => {
    const firstModel = await owner();
    const secondModel = await owner();
    const names = ['a', 'b', 'c', 'old', 'stale-a', 'stale-b', 'stale-c', 'stale-old'];
    const anchor = Date.now();
    const boundary = new Date(anchor - 7 * day);
    const expired = new Date(boundary.getTime() - 1);
    await publish(firstModel, names.map(itemId => ({ itemId })));
    await publish(secondModel, [{ itemId: 'a' }]);
    for (const name of names) await decide(firstModel, name, name.endsWith('old') ? expired : boundary);
    await decide(secondModel, 'a', boundary);
    await publish(firstModel, names.map(itemId => ({ itemId, ruleDigest: itemId.startsWith('stale-') ? changed : hash })),
      { revision: 'stale', predecessor: initial, recordedAt: new Date(anchor) });

    const raw = { period: '7d', limit: 1 };
    const another = await person('other');
    const now = vi.spyOn(Date, 'now').mockReturnValue(anchor);
    try {
      const all = page(await query('vfDefects', { ...raw, limit: 100 }));
      const expected = [
        ...['a', 'b', 'c'].map(itemId => ({ requestId: firstModel.requestId, itemId })),
        { requestId: secondModel.requestId, itemId: 'a' },
      ].sort((a, b) => a.requestId.localeCompare(b.requestId) || a.itemId.localeCompare(b.itemId));
      expect(all.rows.map(({ requestId, itemId }) => ({ requestId, itemId }))).toEqual(expected);
      const unfilteredFirst = page(await query('vfDefects', raw));
      const unfilteredSecond = page(await query('vfDefects', { ...raw, cursor: defined(unfilteredFirst.nextCursor) }));
      expect(unfilteredSecond.rows).toMatchObject([expected[1]]);
      const params = { ...raw, modelId: firstModel.modelId };
      const first = await query('vfDefects', params);
      const data = page(first);
      expect(data).toMatchObject({ rows: [{ itemId: 'a' }], total: 3, reconfirm: { rows: [{ itemId: 'stale-a' }], total: 3, closedTotal: 0 } });
      expect(data.modelCounts).toEqual(expect.arrayContaining([
        { modelId: firstModel.modelId, modelCode: firstModel.modelCode, count: 3 },
        { modelId: secondModel.modelId, modelCode: secondModel.modelCode, count: 1 },
      ]));
      expect(data.modelCounts).toHaveLength(2);
      const cursor = defined(data.nextCursor);
      const reconfirmCursor = defined(data.reconfirm.nextCursor);
      for (const changedParams of [{ order: 'oldest' }, { period: '30d' }, { limit: 2 }, { modelId: secondModel.modelId }]) {
        expect(await query('vfDefects', { ...params, ...changedParams, cursor })).toMatchObject(invalidCursor);
        expect(await query('vfDefects', { ...params, ...changedParams, reconfirmCursor })).toMatchObject(invalidCursor);
      }
      expect(await query('vfDefects', { ...params, cursor }, another.headers)).toMatchObject(invalidCursor);
      expect(await query('vfDefects', { ...params, reconfirmCursor }, another.headers)).toMatchObject(invalidCursor);
      expect(await query('vfDefects', { ...params, cursor: reconfirmCursor })).toMatchObject(invalidCursor);
      expect(await query('vfDefects', { ...params, reconfirmCursor: cursor })).toMatchObject(invalidCursor);
      expect(await query('vfDefects', { ...params, cursor: `${cursor}x` })).toMatchObject(invalidCursor);

      now.mockReturnValue(anchor - 1);
      const otherAnchor = defined(page(await query('vfDefects', params)).reconfirm.nextCursor);
      now.mockReturnValue(anchor);
      expect(await query('vfDefects', { ...params, cursor, reconfirmCursor: otherAnchor })).toMatchObject(invalidCursor);
      now.mockReturnValue(anchor + lifetime - 1);
      await publish(firstModel, names.map(itemId => ({ itemId, ruleDigest: itemId.startsWith('stale-') ? changed : hash })),
        { revision: 'revision-only', predecessor: 'stale' });
      const fromRows = page(await query('vfDefects', { ...params, cursor }));
      expect(fromRows).toMatchObject({ rows: [{ itemId: 'b' }], reconfirm: { rows: [{ itemId: 'stale-a' }], total: 3 } });
      const fromReconfirm = page(await query('vfDefects', { ...params, reconfirmCursor }));
      expect(fromReconfirm).toMatchObject({ rows: [{ itemId: 'a' }], total: 3, reconfirm: { rows: [{ itemId: 'stale-b' }] } });
      const secondParams = { ...params, cursor, reconfirmCursor };
      const second = await query('vfDefects', secondParams);
      const continuations = { cursor: defined(page(second).nextCursor), reconfirmCursor: defined(page(second).reconfirm.nextCursor) };
      expect(page(await query('vfDefects', { ...params, ...continuations }))).toMatchObject({
        rows: [{ itemId: 'c' }], nextCursor: null, reconfirm: { rows: [{ itemId: 'stale-c' }], nextCursor: null },
      });
      capture('defects-session-page-1', 'vfDefects', params, first);
      capture('defects-session-page-2', 'vfDefects', secondParams, second);
      now.mockReturnValue(anchor + lifetime);
      for (const cursors of [{ cursor }, { reconfirmCursor }, { cursor: continuations.cursor }, { reconfirmCursor: continuations.reconfirmCursor }]) {
        expect(await query('vfDefects', { ...params, ...cursors })).toMatchObject(invalidCursor);
      }
    } finally {
      now.mockRestore();
    }
  });

  it.each(['model', 'software'] as const)('rechecks %s ACL before rows, counts and links on every page', async kind => {
    const visible = await owner();
    const revoked = await owner('ACL SW');
    const revokedClosed = await owner('Closed ACL SW');
    for (const [target, prefix] of [[visible, 'visible'], [revoked, 'revoked']] as const) {
      await publish(target, ['defect', 'stale', 'waiting'].map(state => ({ itemId: `${prefix}-${state}` })),
        { recordedAt: timestamp(prefix === 'visible' ? 1 : 3) });
      await decide(target, `${prefix}-defect`, timestamp(prefix === 'visible' ? 4 : 3));
      await decide(target, `${prefix}-stale`, timestamp(prefix === 'visible' ? 4 : 3));
      await publish(target, ['defect', 'stale', 'waiting'].map(state => ({
        itemId: `${prefix}-${state}`, ruleDigest: state === 'stale' ? changed : hash,
      })), { revision: 'second', predecessor: initial, recordedAt: timestamp(prefix === 'visible' ? 2 : 3) });
    }
    const closedItemId = 'revoked-closed-stale';
    await publish(revokedClosed, [{ itemId: closedItemId }]);
    await decide(revokedClosed, closedItemId);
    await close(revokedClosed);
    await publish(revokedClosed, [{ itemId: closedItemId, ruleDigest: changed }], { revision: 'second', predecessor: initial });

    expect(page(await query('vfDefects')).reconfirm.rows).toContainEqual(
      expect.objectContaining({ itemId: closedItemId, roundId: revokedClosed.roundId, roundClosed: true }),
    );
    const defectPage1 = page(await query('vfDefects', { limit: 1 }));
    expect(defectPage1).toMatchObject({
      rows: [{ itemId: 'visible-defect' }], total: 2, reconfirm: { rows: [{ itemId: 'visible-stale' }], total: 3, closedTotal: 1 },
    });
    const queuePage1 = page(await query('vfMyQueue', { limit: 2 }));
    expect(queuePage1.rows.every(row => row.requestId === visible.requestId)).toBe(true);
    expect(queuePage1.total).toBe(4);
    for (const target of [revoked, revokedClosed]) {
      await deny(kind, kind === 'model' ? target.modelId : defined(target.softwareId));
    }

    const defectParams = { limit: 1, cursor: defined(defectPage1.nextCursor), reconfirmCursor: defined(defectPage1.reconfirm.nextCursor) };
    const hidden = await query('vfDefects', defectParams);
    const hiddenPage = page(hidden);
    expect({ ...hiddenPage.reconfirm, rows: hiddenPage.reconfirm.rows.map(row => row.itemId) })
      .toEqual({ rows: [], total: 1, closedTotal: 0, nextCursor: null });
    expect(hiddenPage).toMatchObject({ rows: [], total: 1, nextCursor: null,
      modelCounts: [{ modelId: visible.modelId, count: 1 }] });
    expect(page(await query('vfDefects', { modelId: revoked.modelId }))).toMatchObject({
      rows: [], total: 0, nextCursor: null, reconfirm: { rows: [], total: 0, closedTotal: 0 },
    });
    const queueParams = { limit: 2, cursor: defined(queuePage1.nextCursor) };
    const hiddenQueue = await query('vfMyQueue', queueParams);
    expect(page(hiddenQueue)).toMatchObject({ rows: [], total: 2 });
    const defects = page(await query('vfDefects'));
    expect(defects.reconfirm).toMatchObject({ rows: [{ itemId: 'visible-stale', roundClosed: false }], total: 1, closedTotal: 0 });
    const queue = page(await query('vfMyQueue'));
    expect(queue).toMatchObject({ rows: [
      { itemId: 'visible-waiting', roundId: visible.roundId, roundPendingCount: 2 },
      { itemId: 'visible-stale', roundId: visible.roundId, roundPendingCount: 2 },
    ], total: 2 });
    for (const response of [defects, queue]) {
      for (const id of [revoked.modelId, revoked.roundId, revoked.requestId, revoked.attemptId, defined(revoked.softwareId), 'revoked-']) {
        expect(JSON.stringify(response)).not.toContain(id);
      }
    }
    capture(`defects-after-${kind}-acl-revocation`, 'vfDefects', defectParams, hidden);
    capture(`my-queue-after-${kind}-acl-revocation`, 'vfMyQueue', queueParams, hiddenQueue);
  });

  it.each(['model', 'software'] as const)('returns stored check IDs and titles only for rows visible through %s ACL and decide permission', async kind => {
    const visible = await owner();
    const hidden = await owner('Private SW');
    const noDecide = await person(`check-ids-without-grant-${kind}`);
    await publish(visible, [{ itemId: 'same-item', title: 'Visible item title', checkIds: ['visible-first', 'visible-second'] }]);
    await publish(hidden, [{ itemId: 'same-item', title: 'Private item title', checkIds: ['private-rule'] }]);

    expect(page(await query('vfMyQueue')).total).toBe(2);
    await deny(kind, kind === 'model' ? hidden.modelId : defined(hidden.softwareId));
    const answer = await query('vfMyQueue');
    expect(page(answer)).toMatchObject({
      total: 1, rows: [{ requestId: visible.requestId, itemId: 'same-item', title: 'Visible item title', checkIds: ['visible-first', 'visible-second'] }],
    });
    expect(JSON.stringify(answer)).not.toContain('private-rule');
    expect(JSON.stringify(answer)).not.toContain('Private item title');
    expect(await query('vfMyQueue', {}, noDecide.headers)).toMatchObject(forbidden);
  });

  it('returns the visible request in all three lists when the hidden request has matching counts', async () => {
    const visible = await owner();
    const hidden = await owner();
    for (const target of [visible, hidden]) {
      await publish(target, [{ itemId: 'confirmed' }, { itemId: 'stale' }, { itemId: 'pending' }]);
      await decide(target, 'confirmed');
      await decide(target, 'stale');
      await publish(target, [
        { itemId: 'confirmed' }, { itemId: 'stale', ruleDigest: changed }, { itemId: 'pending' },
      ], { revision: 'second', predecessor: initial });
    }
    await deny('model', hidden.modelId);

    const defects = page(await query('vfDefects'));
    const pending = page(await query('vfMyQueue'));
    const requestIds = (rows: Row[]) => rows.map(row => row.requestId);
    expect({
      confirmed: requestIds(defects.rows),
      reconfirm: requestIds(defects.reconfirm.rows),
      pending: requestIds(pending.rows),
    }).toEqual({
      confirmed: [visible.requestId],
      reconfirm: [visible.requestId],
      pending: [visible.requestId, visible.requestId],
    });
    expect(defects).toMatchObject({
      rows: [{ confirmation: { classification: 'defect' }, issueLink: 'none', validationIssueId: null }],
      nextCursor: null,
      total: 1,
      modelCounts: [{ modelId: visible.modelId, modelCode: visible.modelCode, count: 1 }],
      reconfirm: {
        rows: [{ previousDecision: { classification: 'defect' }, roundClosed: false }],
        nextCursor: null, total: 1, closedTotal: 0,
      },
    });
    expect(pending).toMatchObject({ total: 2, nextCursor: null });
  });

  it('binds the personal queue cursor to its Actor, page size and first-page expiry', async () => {
    const target = await owner();
    await publish(target, ['waiting-a', 'waiting-b', 'waiting-c'].map(itemId => ({ itemId })));
    const another = await person('cursor-reviewer');
    await grantDecide(another.id);
    const params = { limit: 1 };
    expect(page(await query('vfMyQueue', params, another.headers))).toMatchObject({ rows: [{ itemId: 'waiting-a' }], total: 3 });

    const anchor = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(anchor);
    try {
      const first = page(await query('vfMyQueue', params));
      expect(first.rows).toMatchObject([{ itemId: 'waiting-a' }]);
      const cursor = defined(first.nextCursor, 'first personal queue cursor');
      expect(await query('vfMyQueue', { ...params, cursor }, another.headers)).toMatchObject(invalidCursor);
      expect(await query('vfMyQueue', { limit: 2, cursor })).toMatchObject(invalidCursor);

      now.mockReturnValue(anchor + lifetime - 1);
      const second = page(await query('vfMyQueue', { ...params, cursor }));
      expect(second.rows).toMatchObject([{ itemId: 'waiting-b' }]);
      const continuation = defined(second.nextCursor, 'second personal queue cursor');
      expect(page(await query('vfMyQueue', { ...params, cursor: continuation }))).toMatchObject({ rows: [{ itemId: 'waiting-c' }] });

      now.mockReturnValue(anchor + lifetime);
      expect(await query('vfMyQueue', { ...params, cursor })).toMatchObject(invalidCursor);
      expect(await query('vfMyQueue', { ...params, cursor: continuation })).toMatchObject(invalidCursor);
    } finally {
      now.mockRestore();
    }
  });

  it('binds each of the three queue cursors to its Workspace with the same Actor', async () => {
    const target = await owner();
    const names = ['defect-a', 'defect-b', 'stale-a', 'stale-b'];
    await publish(target, names.map(itemId => ({ itemId })));
    for (const itemId of names) await decide(target, itemId);
    await publish(target, names.map(itemId => ({ itemId, ruleDigest: itemId.startsWith('stale-') ? changed : hash })),
      { revision: 'second', predecessor: initial });

    const db = runtime.db;
    const unused = {} as never;
    const endpoints = vfWorkspaceQueueEndpoints({
      db, checkService: createCheckService({ db }), knowledgeLookup: unused, entityLinks: unused, ruleCoverage: unused,
    });
    const actor = { workspace_id: workspaceId, actor_id: reviewer.id, role_level: 'user' as const };
    // HTTP sessions resolve the Actor and Workspace together. Use the same declaration and Actor for both calls.
    const args = { actor, scopes: [], context: {}, params: { limit: 1 }, correlationId: tag, sessionVersion: async () => 'v' };
    const confirmed = defined(endpoints.find(({ spec }) => spec.id === 'logLifecycle.vfDefects'), 'vfDefects declaration');
    const personal = defined(endpoints.find(({ spec }) => spec.id === 'logLifecycle.vfMyQueue'), 'vfMyQueue declaration');
    const defectsFirst = await confirmed.handle(args);
    const personalFirst = await personal.handle(args);
    expect(defectsFirst).toMatchObject({ outcome: 'ok', data: { rows: [{ itemId: 'defect-a' }], reconfirm: { rows: [{ itemId: 'stale-a' }] } } });
    expect(personalFirst).toMatchObject({ outcome: 'ok', data: { rows: [{ itemId: 'stale-a' }] } });
    const defectPage = defectsFirst.data as Defects;
    const personalPage = personalFirst.data as Page;
    const foreignActor = { ...actor, workspace_id: randomUUID() };
    for (const { endpoint, key, cursor, secondPage } of [
      { endpoint: confirmed, key: 'cursor', cursor: defectPage.nextCursor, secondPage: { rows: [{ itemId: 'defect-b' }] } },
      { endpoint: confirmed, key: 'reconfirmCursor', cursor: defectPage.reconfirm.nextCursor, secondPage: { reconfirm: { rows: [{ itemId: 'stale-b' }] } } },
      { endpoint: personal, key: 'cursor', cursor: personalPage.nextCursor, secondPage: { rows: [{ itemId: 'stale-b' }] } },
    ]) {
      const params = { ...args.params, [key]: defined(cursor, `${endpoint.spec.id} ${key}`) };
      expect(await endpoint.handle({ ...args, params })).toMatchObject({ outcome: 'ok', data: secondPage });
      expect(await endpoint.handle({ ...args, params, actor: foreignActor }), `${endpoint.spec.id} ${key}`).toMatchObject(invalidCursor);
    }
  });

  it('allows only human sessions with decide permission in the personal queue and reads token ACL without audit', async () => {
    const t = await owner();
    await publish(t, [{ itemId: 'confirmed' }, { itemId: 'waiting' }]);
    await decide(t, 'confirmed');
    const withoutGrant = await person('without-grant');
    const system = await person('system');
    await grantDecide(system.id);
    const token = await issueToken('workspace.read');
    const wrongScope = await issueToken('scope.read');
    expect(await query('vfMyQueue', {}, withoutGrant.headers)).toMatchObject(forbidden);
    expect(page(await query('vfMyQueue', {}, system.headers)).total).toBe(1);
    const queryOriginal = pg.Client.prototype.query;
    const changeActor = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args) {
      if (statementText(args[0]).startsWith('select "actor_type" from "core"."actors" where')) {
        // Existing system actors cannot resolve a session. Change the real DB row between session resolution and authorization.
        return sql("update core.actors set actor_type = 'system' where id = $1", [system.id])
          .then(() => Reflect.apply(queryOriginal, this, args));
      }
      return Reflect.apply(queryOriginal, this, args);
    });
    try {
      expect(await query('vfMyQueue', {}, system.headers)).toMatchObject(forbidden);
    } finally {
      changeActor.mockRestore();
    }
    expect(await query('vfDefects', {}, wrongScope)).toMatchObject(forbidden);
    const before = (await sql('select id from core.audit_log where actor_id = $1 order by id', [reviewer.id])).rows;
    const read = await query('vfDefects', {}, token);
    expect(page(read)).toMatchObject({ rows: [{ itemId: 'confirmed' }], total: 1 });
    const denied = await query('vfMyQueue', {}, token);
    expect(denied).toMatchObject(forbidden);
    expect((await sql('select id from core.audit_log where actor_id = $1 order by id', [reviewer.id])).rows).toEqual(before);
    capture('defects-workspace-read-token', 'vfDefects', {}, read, 'workspace.read token');
    capture('my-queue-workspace-read-token', 'vfMyQueue', {}, denied, 'workspace.read token');
  });

  it('reads each list in a bounded number of statements at one repeatable, read-only point', async () => {
    const t = await owner();
    const add = async (n: number) => {
      const target = await request(t.roundId);
      await publish(target, [{ itemId: `defect-${n}` }, { itemId: `pending-${n}` }]);
      await decide(target, `defect-${n}`);
    };
    async function count(endpoint: Queue, total: number) {
      const spy = vi.spyOn(pg.Client.prototype, 'query');
      try {
        expect(page(await query(endpoint)).total).toBe(total);
        const statements = spy.mock.calls.map(([input]) => statementText(input));
        const lifecycle = statements.flatMap((statement, index) => /"?log_lifecycle"?\./.test(statement) ? [index] : []);
        const begin = statements.findIndex(statement => /^begin.*repeatable read.*read only/i.test(statement));
        const commit = statements.findIndex((statement, index) => index > begin && /^commit$/i.test(statement));
        expect(begin).toBeGreaterThanOrEqual(0);
        expect(lifecycle.length).toBeGreaterThan(0);
        expect(lifecycle.every(index => index > begin && index < commit)).toBe(true);
        const aclReads = statements.slice(begin + 1, commit).filter(statement => statement.includes('knowledge.object_access_rule'));
        expect(aclReads).toHaveLength(1);
        return lifecycle.length;
      } finally {
        spy.mockRestore();
      }
    }
    await add(1);
    const defects = await count('vfDefects', 1);
    const queue = await count('vfMyQueue', 1);
    for (let n = 2; n <= 9; n++) await add(n);
    expect(await count('vfDefects', 9)).toBe(defects);
    expect(await count('vfMyQueue', 9)).toBe(queue);
    expect(defects).toBe(3);
    expect(queue).toBe(3);
  });

  it('rejects unsupported values and distinguishes a visible empty result from failure', async () => {
    for (const endpoint of ['vfDefects', 'vfMyQueue'] as const) {
      expect(page(await query(endpoint))).toMatchObject({ rows: [], total: 0, nextCursor: null });
      for (const params of [{ order: 'asc' }, { limit: 101 }, { limit: 0 }, { extra: 'field' }]) {
        expect(await query(endpoint, params)).toMatchObject({ outcome: 'error', data: null });
      }
    }
    expect(await query('vfDefects', { period: '365d' })).toMatchObject({ outcome: 'error', data: null });

    const { rows } = await sql('insert into core.workspaces (name) values ($1) returning id', [`${tag}-foreign`]);
    const foreignId = defined(rows[0]).id as string;
    workspaceIds.push(foreignId);
    const { id } = await insertActorRow(runtime, { workspaceId: foreignId, externalId: `${tag}-foreign`, roleLevel: 'user' });
    actorIds.push(id);
    const foreign = await owner('foreign software', await createCatalog(foreignId, id));
    await publish(foreign, [{ itemId: 'foreign-defect' }, { itemId: 'foreign-waiting' }, { itemId: 'foreign-stale' }]);
    await decide(foreign, 'foreign-defect');
    await decide(foreign, 'foreign-stale');
    await publish(foreign, [{ itemId: 'foreign-defect' }, { itemId: 'foreign-waiting' }, { itemId: 'foreign-stale', ruleDigest: changed }],
      { revision: 'foreign-second', predecessor: initial });
    const emptyDefects = { rows: [], total: 0, nextCursor: null, modelCounts: [],
      reconfirm: { rows: [], total: 0, closedTotal: 0, nextCursor: null } };
    expect(page(await query('vfDefects'))).toMatchObject(emptyDefects);
    expect(page(await query('vfDefects', { modelId: foreign.modelId }))).toMatchObject(emptyDefects);
    expect(page(await query('vfMyQueue'))).toMatchObject({ rows: [], total: 0, nextCursor: null });
  });
});
