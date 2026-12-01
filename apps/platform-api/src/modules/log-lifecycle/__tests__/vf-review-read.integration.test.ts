import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import {
  developmentProjects, executionAttempts, executionRequests, ruleResults, validationRounds,
  vfFollowupRequests, vfReviewItems, vfReviewSnapshots,
} from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import type { QueryAnswer } from '../../menu-dispatch/query.js';
import { vfDecisionSetDigest } from '../domain/vf-followup.js';
import { insertVfDecision } from '../repositories/vf-item-decisions.js';

const workspaceId = process.env.WORKSPACE_ID ?? '';
const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const tag = `vf3425a-${randomUUID()}`;
const hash = 'a'.repeat(64);
const changed = 'b'.repeat(64);
const binding = { snapshotDigest: hash, claimDigest: hash, membershipDigest: hash, evidenceDigest: hash, ruleDigest: hash };
const artifact = { artifactId: 'demo-ref', sha256: hash, mediaType: 'application/json', locator: 'artifact:demo-ref', contentClass: 'synthetic' } as const;
const item = {
  itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', memberCount: 1,
  checkIds: ['demo-rule'], candidateReasonCode: 'synthetic-candidate',
  contentRef: artifact, membersRef: artifact, evidenceRefs: [artifact], ...binding,
} as const;
const reason = 'synthetic decision';
const emptyCounts = { all: 0, pending: 0, stale: 0, hold: 0, missing: 0 };
const LOCK_OBSERVATION_MS = 3_000;
const openRev = 'rev-1';
const nextRev = 'rev-2';
type Target = { roundId: string; requestId: string; attemptId: string };
type Row = { itemId: string };
type Page = { rows: Row[]; nextCursor: string | null; decisionSetDigest: string };
type Person = { id: string; headers: { cookie: string; 'x-csrf-token': string } };

describe.skipIf(!appUrl || !migrateUrl || !workspaceId)('vfReviewItems via menu-query (#3425a)', { timeout: 30_000 }, () => {
  let runtime: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let reviewer: Person;
  let vendor: string;
  const models: string[] = [];
  const projects: string[] = [];
  const rounds: string[] = [];
  const requests: string[] = [];
  const attempts: string[] = [];
  const tokens: string[] = [];
  const rules: string[] = [];
  const sql = (query: string, args: unknown[] = []) => migrate.pool.query(query, args);

  beforeAll(async () => {
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    const { id } = await insertActorRow(runtime, { workspaceId, externalId: tag, roleLevel: 'user' });
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, tag)}`;
    const bootstrap = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(bootstrap.statusCode, bootstrap.body).toBe(200);
    reviewer = { id, headers: { cookie, 'x-csrf-token': bootstrap.json<{ csrfToken: string }>().csrfToken } };
    await sql("insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1,$2,'lifecycle.item.decide',$2),($1,$2,'lifecycle.followup.request',$2)", [workspaceId, id]);
    vendor = defined((await sql('insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id', [workspaceId, tag, toCodeKey(tag), id])).rows[0]).id as string;
  }, 60_000);

  async function target() {
    const id = reviewer.id;
    const code = `${tag}-${models.length}`;
    const { rows: modelRows } = await sql('insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id', [workspaceId, vendor, code, toCodeKey(code), id]);
    const modelId = defined(modelRows[0]).id as string;
    models.push(modelId);
    const db = migrate.db;
    const [project] = await db.insert(developmentProjects).values({ workspaceId, modelId, kind: 'new', ownerActorId: id, createdBy: id, updatedBy: id }).returning();
    const projectId = defined(project).id;
    projects.push(projectId);
    const [round] = await db.insert(validationRounds).values({
      workspaceId, projectId, ownerModelId: modelId, seq: 1, stage: 'registered',
      sampleSet: { files: [{ fileRef: 'synthetic.log', order: 1, sha256: hash }], sourceOwner: tag },
      sampleManifestDigest: hash, createdBy: id, updatedBy: id,
    }).returning();
    const roundId = defined(round).id;
    rounds.push(roundId);
    const endedAt = new Date();
    const [request] = await db.insert(executionRequests).values({
      roundId, workspaceId, state: 'succeeded', endedAt, priority: 1, requestDigest: hash, requestedByActorId: id,
      idempotencyKey: randomUUID(), attemptCount: 1,
    }).returning();
    const requestId = defined(request).id;
    requests.push(requestId);
    const [attempt] = await db.insert(executionAttempts).values({
      requestId, workspaceId, attemptNo: 1, workerActorId: id, inputManifestDigest: hash,
      outcome: 'succeeded', resultDigest: hash, verdict: 'pass', endedAt,
    }).returning();
    const attemptId = defined(attempt).id;
    attempts.push(attemptId);
    return { roundId, requestId, attemptId, modelId, projectId, code };
  }

  async function publish(
    t: Target, verdictRevision: string,
    items: (Partial<typeof vfReviewItems.$inferInsert> & { itemId: string })[],
    predecessor?: { followupId: string; verdictRevision: string },
  ) {
    await migrate.db.transaction(async (tx) => {
      await tx.insert(vfReviewSnapshots).values({
        workspaceId, requestId: t.requestId, attemptId: t.attemptId, verdictRevision, snapshotDigest: hash,
        payloadDigest: hash, itemCount: items.length, ...(predecessor ? { followupId: predecessor.followupId, predecessorVerdictRevision: predecessor.verdictRevision } : {}),
      });
      if (items.length) await tx.insert(vfReviewItems).values(items.map((fields, ordinal) => ({
        ...item, evidenceRefs: [artifact], checkIds: ['demo-rule'], ...fields,
        workspaceId, requestId: t.requestId, verdictRevision, ordinal,
      })));
    });
  }

  async function decide(t: Target, itemId: string, verdictRevision: string, prior?: { decisionId: string; decisionVersion: number }) {
    const decisionId = randomUUID();
    const decisionVersion = (prior?.decisionVersion ?? 0) + 1;
    const recordedAt = new Date();
    const receipt = { decisionId, requestId: t.requestId, itemId, verdictRevision, decisionDigest: hash, decisionVersion, recordedAt: recordedAt.toISOString() };
    await migrate.db.transaction(tx => insertVfDecision(tx, {
      ...binding, ...receipt, workspaceId, actorId: reviewer.id, choice: 'confirm', reason, recordedAt,
      previousDecisionId: prior?.decisionId ?? null, receipt,
    }));
    return { itemId, decisionId, decisionVersion, decisionDigest: hash };
  }

  async function followup(
    t: Target, kind: 'apply' | 'remerge', frozen: Awaited<ReturnType<typeof decide>>[] = [], verdictRevision = openRev,
  ) {
    const id = randomUUID();
    const decisionSetDigest = vfDecisionSetDigest(frozen);
    await migrate.db.transaction(async tx => {
      await tx.insert(vfFollowupRequests).values({
        id, kind, workspaceId, requestId: t.requestId, creationCommandId: randomUUID(), requestedByActorId: reviewer.id,
        verdictRevision, creationInput: kind === 'apply'
          ? { requestId: t.requestId, kind, verdictRevision, decisionSetDigest }
          : { requestId: t.requestId, kind, verdictRevision },
        ...(kind === 'apply' ? { decisionSetDigest, frozenDecisions: frozen } : {}),
      });
      await tx.update(vfFollowupRequests).set({
        state: 'succeeded', attemptNo: 1, workerActorId: reviewer.id, resultDigest: hash, resultOutcome: 'succeeded',
        resultResponse: { followupId: id, attemptNo: 1, state: 'succeeded', resultDigest: hash },
        ...(kind === 'apply' ? { exportDigest: hash, reportRef: artifact } : {}),
      }).where(eq(vfFollowupRequests.id, id));
    });
    return id;
  }

  async function query(t: Target, options: Record<string, unknown> = {}, headers: Record<string, string> = reviewer.headers) {
    const { roundId, requestId, attemptId } = t;
    const payload = { endpoint: 'logLifecycle.vfReviewItems', context: {}, params: { roundId, requestId, attemptId, ...options } };
    const response = await app.inject({ method: 'POST', url: '/api/v1/menu-query', headers, payload });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<QueryAnswer>();
  }

  function page(answer: QueryAnswer) {
    expect(answer.outcome, answer.message).toBe('ok');
    return defined(answer.data) as Page;
  }

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        for (const table of ['vf_item_decision_current', 'vf_item_decision', 'vf_review_item', 'vf_review_snapshot', 'vf_followup_request']) {
          const immutable = ['vf_item_decision', 'vf_review_item', 'vf_review_snapshot'].includes(table);
          if (immutable) await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where request_id = any($1)`, [requests]);
          if (immutable) await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      await sql('delete from log_lifecycle.rule_result where attempt_id = any($1)', [attempts]);
      await sql('delete from log_lifecycle.execution_attempt where id = any($1)', [attempts]);
      await sql('delete from log_lifecycle.execution_request where id = any($1)', [requests]);
      await sql('delete from log_lifecycle.validation_round where id = any($1)', [rounds]);
      await sql('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await sql('delete from knowledge.object_access_rule where rule_id = any($1)', [rules]);
      await sql('delete from knowledge.equipment_model where id = any($1)', [models]);
      if (vendor) await sql('delete from knowledge.vendor where id = $1', [vendor]);
      if (reviewer) {
        await sql('delete from core.sessions where actor_id = $1', [reviewer.id]);
        await sql('delete from permission.permission_grants where actor_id = $1', [reviewer.id]);
        await sql('delete from core.api_tokens where id = any($1)', [tokens]);
        await sql('delete from core.audit_log where actor_id = $1 or subject_id = any($2)', [reviewer.id, tokens]);
        await sql('delete from core.actors where id = $1', [reviewer.id]);
      }
    } finally {
      await app?.close();
      await runtime?.close();
      await migrate.close();
    }
  });

  it('pages by ASCII item ID, returns selected detail outside the filters, and checks the cursor binding', async () => {
    const t = await target();
    const [rule] = await migrate.db.insert(ruleResults).values({
      workspaceId, attemptId: t.attemptId, ruleId: 'demo-rule', result: 'PASS', required: true, evidence: [],
    }).returning({ id: ruleResults.id });
    const ruleId = defined(rule).id;
    await publish(t, openRev, [{ itemId: 'a-last' }, { itemId: 'A-first' }, { itemId: 'z-held', reviewState: 'hold', holdReasonCode: 'no_samples', ruleResultIds: [ruleId] }]);
    const decision = await decide(t, 'A-first', openRev);
    const first = await query(t, { limit: 1, itemId: 'z-held' });
    const data = page(first);
    expect(first.data).toMatchObject({
      verdictRevision: openRev, decisionSetDigest: vfDecisionSetDigest([decision]),
      counts: { all: 3, pending: 1, stale: 0, hold: 1, missing: 0 },
      rows: [{
        requestId: t.requestId, projectId: t.projectId, roundId: t.roundId, attemptId: t.attemptId, itemId: 'A-first',
        itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', modelId: t.modelId,
        modelCode: t.code, softwareLabel: null, roundSeq: 1, decisionVersion: 1, previousDecision: null,
        currentDecision: { decisionId: decision.decisionId, choice: 'confirm', actor: { id: reviewer.id, displayName: expect.any(String) }, version: 1, recordedAt: expect.any(String) },
      }],
      selected: {
        itemId: 'z-held', reason: null, binding: { verdictRevision: openRev, ...binding }, holdReasonCode: 'no_samples',
        candidateReasonCode: 'synthetic-candidate', contentRef: artifact, membersRef: artifact, evidenceRefs: [artifact],
        ruleResultIds: [ruleId], decisions: [], hasMoreDecisions: false, validationIssueId: null,
      },
      canDecide: true, canRequestFollowup: true,
    });
    const cursor = defined(data.nextCursor);
    const second = await query(t, { limit: 1, cursor, itemId: 'z-held' });
    expect(page(second).rows.map(row => row.itemId)).toEqual(['a-last']);
    expect(page(await query(t, { limit: 1, cursor: defined(page(second).nextCursor) })).rows.map(row => row.itemId)).toEqual(['z-held']);
    expect((await query(t, { filter: 'pending', itemId: 'z-held' })).data).toMatchObject({
      rows: [{ itemId: 'a-last' }], selected: { itemId: 'z-held' },
    });
    expect(await query(t, { limit: 1, cursor, filter: 'pending' })).toMatchObject({ outcome: 'error', data: null });
    expect(await query(t, { limit: 1, cursor: `${cursor}x` })).toMatchObject({ outcome: 'error', data: null });
    expect(await query(t, { filter: 'unsupported' })).toMatchObject({ outcome: 'error', data: null });
    expect(await query(t, { roundId: randomUUID() })).toMatchObject({ outcome: 'ok', data: null });
  });

  it('preserves valid decisions across revisions and separates binding changes, holds, missing and apply', async () => {
    const t = await target();
    await publish(t, openRev, [{ itemId: 'same' }, { itemId: 'changed' }, { itemId: 'gone', reviewKind: 'review_candidate' }]);
    const same = await decide(t, 'same', openRev);
    const previous = await decide(t, 'changed', openRev);
    const gone = await decide(t, 'gone', openRev);
    const applyId = await followup(t, 'apply', [same, previous, gone]);
    const before = await query(t, { limit: 1 });
    expect(before.data).toMatchObject({ rows: [{ applyState: 'applied' }], followups: { updateNeeded: false, lastSuccessfulApply: { followupId: applyId } } });
    const remergeId = await followup(t, 'remerge');
    await publish(t, nextRev, [{ itemId: 'hold', reviewState: 'hold', holdReasonCode: 'no_samples' }, { itemId: 'same' }, { itemId: 'changed', ruleDigest: changed }], { followupId: remergeId, verdictRevision: openRev });

    expect(await query(t, { limit: 1, cursor: defined(page(before).nextCursor) })).toMatchObject({ outcome: 'error', data: null });
    const after = await query(t, { itemId: 'gone' });
    expect(after.data).toMatchObject({
      verdictRevision: nextRev, counts: { all: 4, pending: 1, stale: 1, hold: 1, missing: 1 },
      rows: [
        { itemId: 'changed', stale: true, waitingReason: 'binding_changed', currentDecision: null, previousDecision: { decisionId: previous.decisionId }, applyState: 'changed' },
        { itemId: 'gone', reviewState: 'missing', reviewKind: 'review_candidate', decisionVersion: 1, previousDecision: { decisionId: gone.decisionId } },
        { itemId: 'hold', reviewState: 'hold', decisionVersion: 0, waitingReason: null, applyState: 'unapplied' },
        { itemId: 'same', stale: false, currentDecision: { decisionId: same.decisionId }, confirmedDefect: true, applyState: 'changed' },
      ],
      selected: { itemId: 'gone', binding: { verdictRevision: openRev }, reason, decisions: [{ decisionId: gone.decisionId, reason }] },
      apply: { included: [], excluded: [{ itemId: 'changed', reason: 'stale' }, { itemId: 'hold', reason: 'hold' }, { itemId: 'same', reason: 'stale' }], missingCount: 1 },
      followups: { open: null, updateNeeded: true, history: [{ followupId: remergeId }, { followupId: applyId }], hasMoreHistory: false },
    });
  });

  it('uses the last classification and bounds decision and follow-up histories independently', async () => {
    const t = await target();
    await publish(t, openRev, [{ itemId: 'history' }]);
    let current = await decide(t, 'history', openRev);
    for (let i = 0; i < 50; i++) current = await decide(t, 'history', openRev, current);
    const applyId = await followup(t, 'apply', [current]);
    const prior = current;
    current = await decide(t, 'history', openRev, prior);
    expect((await query(t, { itemId: 'history' })).data).toMatchObject({
      rows: [{ decisionVersion: 52, applyState: 'changed' }],
      apply: { included: [{ itemId: 'history', decision: { decisionId: current.decisionId, version: 52 } }] },
      selected: { decisions: expect.arrayContaining([{ decisionId: current.decisionId, version: 52, choice: 'confirm',
        actor: { id: reviewer.id, displayName: expect.any(String) }, recordedAt: expect.any(String), reason }]), hasMoreDecisions: true },
      followups: { lastSuccessfulApply: { followupId: applyId, reportRef: artifact }, updateNeeded: true },
    });

    const next = await followup(t, 'remerge');
    await publish(t, nextRev, [{ itemId: 'history', itemKind: 'group', memberCount: 2, reviewKind: 'review_candidate' }],
      { followupId: next, verdictRevision: openRev });
    const tip = await followup(t, 'remerge', [], nextRev);
    await publish(t, 'rev-3', [{ itemId: 'undecided' }], { followupId: tip, verdictRevision: nextRev });
    for (let i = 0; i < 48; i++) await followup(t, 'remerge');
    await migrate.db.insert(vfFollowupRequests).values({
      kind: 'remerge', workspaceId, requestId: t.requestId, creationCommandId: randomUUID(), requestedByActorId: reviewer.id,
      verdictRevision: 'rev-3', creationInput: { requestId: t.requestId, kind: 'remerge', verdictRevision: 'rev-3' },
    }).returning();
    const data = page(await query(t, { exceptions: ['missing'], itemId: 'history' })) as Page & {
      selected: { decisions: { version: number }[] };
      followups: { history: { followupId: string }[] };
    };
    expect(data).toMatchObject({
      rows: [{ itemId: 'history', itemKind: 'group', reviewKind: 'review_candidate', reviewState: 'missing',
        previousDecision: { decisionId: current.decisionId } }],
      selected: { binding: { verdictRevision: nextRev }, hasMoreDecisions: true },
      followups: { open: { kind: 'remerge', state: 'queued' }, lastSuccessfulApply: { followupId: applyId }, hasMoreHistory: true },
    });
    expect(data.selected.decisions.map(decision => decision.version)).toEqual(Array.from({ length: 50 }, (_, index) => 52 - index));
    expect(data.followups.history).toHaveLength(50);
    expect(data.followups.history.map(entry => entry.followupId)).not.toContain(applyId);
  });

  it('returns empty projections with no snapshot and exposes cancellation capability on closed Rounds', async () => {
    const t = await target();
    expect((await query(t, { itemId: 'absent' })).data).toMatchObject({
      verdictRevision: null, decisionSetDigest: null, rows: [], counts: emptyCounts, selected: null, nextCursor: null,
      apply: { included: [], excluded: [], missingCount: 0 },
      followups: { open: null, lastSuccessfulApply: null, updateNeeded: false, history: [], hasMoreHistory: false },
    });
    await publish(t, openRev, [{ itemId: 'a' }]);
    await sql("update log_lifecycle.validation_round set status = 'closed', closed_at = now(), closed_by = $2, updated_by = $2, updated_at = now(), row_version = row_version + 1 where id = $1", [t.roundId, reviewer.id]);
    expect((await query(t)).data).toMatchObject({ canDecide: false, canRequestFollowup: true, rows: [{ itemId: 'a' }] });
  });

  it('keeps follow-ups at the same MVCC read point as the item rows', async () => {
    const t = await target();
    await publish(t, openRev, [{ itemId: 'a' }]);
    const holder = await migrate.pool.connect();
    let read: ReturnType<typeof query> | undefined;
    let id: string;
    try {
      await holder.query('begin');
      const self = await holder.query<{ pid: number }>('select pg_backend_pid() as pid');
      await holder.query('lock table log_lifecycle.vf_item_decision_current in access exclusive mode');
      read = query(t);
      await vi.waitFor(async () => {
        const blocked = await migrate.pool.query('select pid from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))',
          [defined(self.rows[0]).pid]);
        expect(blocked.rowCount).toBe(1);
      }, { timeout: LOCK_OBSERVATION_MS, interval: 20 });
      id = await followup(t, 'remerge');
    } finally {
      try {
        await holder.query('rollback');
      } finally {
        holder.release();
        await read;
      }
    }
    expect((await defined(read)).data).toMatchObject({ rows: [{ itemId: 'a' }], followups: { history: [] } });
    expect((await query(t)).data).toMatchObject({ followups: { history: [{ followupId: id }] } });
  });

  it('allows a workspace.read token to see rows without write flags, then hides the entire denied target on the next page', async () => {
    const t = await target();
    const hidden = await target();
    const [foreignRule] = await migrate.db.insert(ruleResults).values({
      workspaceId, attemptId: hidden.attemptId, ruleId: 'hidden-rule', result: 'PASS', required: true, evidence: [],
    }).returning({ id: ruleResults.id });
    await publish(t, openRev, [{ itemId: 'a' }, { itemId: 'b', ruleResultIds: [defined(foreignRule).id] }]);
    await publish(hidden, openRev, [{ itemId: 'secret' }]);
    const deny = async (modelId: string) => {
      const { rows } = await sql(`insert into knowledge.object_access_rule
        (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by)
        values ($1,'model',$2,'actor',$3,'deny',$3) returning rule_id`, [workspaceId, modelId, reviewer.id]);
      rules.push(defined(rows[0]).rule_id as string);
    };
    await deny(hidden.modelId);
    const issueToken = async (scope: string) => {
      const issued = await app.inject({ method: 'POST', url: '/api-tokens', headers: reviewer.headers,
        payload: { name: `${tag}-${scope}`, scopes: [scope] } });
      expect(issued.statusCode, issued.body).toBe(201);
      const { token, item: tokenInfo } = issued.json<{ token: string; item: { id: string } }>();
      tokens.push(tokenInfo.id);
      return { authorization: `Bearer ${token}` };
    };
    expect(await query(t, {}, await issueToken('scope.read'))).toMatchObject({ outcome: 'forbidden', data: null });
    const headers = await issueToken('workspace.read');
    const first = await query(t, { limit: 1, itemId: 'b' }, headers);
    const cursor = defined(page(first).nextCursor);
    expect(first.data).toMatchObject({
      rows: [{ itemId: 'a' }], selected: { itemId: 'b', ruleResultIds: [] },
      counts: { all: 2, pending: 2 }, canDecide: false, canRequestFollowup: false,
    });
    expect((await query(t, { itemId: 'secret' })).data).toMatchObject({ selected: null, counts: { all: 2 } });
    expect(await query(t, { attemptId: hidden.attemptId, itemId: 'secret' })).toMatchObject({ outcome: 'ok', data: null });
    await deny(t.modelId);
    expect(await query(t, { limit: 1, cursor, itemId: 'b' }, headers)).toMatchObject({ outcome: 'ok', data: null });
    expect(await query(t, { itemId: 'a' })).toMatchObject({ outcome: 'ok', data: null });
    expect((await sql(`select event_type from core.audit_log where actor_id = $1 and
      (event_type like 'lifecycle.%' or event_type = 'api_token.session_required_denied')`, [reviewer.id])).rows).toEqual([]);
  });
});
