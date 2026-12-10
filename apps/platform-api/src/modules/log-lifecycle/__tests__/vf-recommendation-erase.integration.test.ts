// #3933 (ADR-0185 decision 11): the free text of a VF recommendation (rationale, checks[].expected/observed) is excerpt
// class. The same erasure that empties log excerpts — the retention job and the administrator's `excerptDelete` —
// removes that text from `vf_review_item.recommendation` and leaves the class, similar cases, check IDs, key and refs (LLC-27).
import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import {
  developmentProjects, executionAttempts, executionRequests, validationRounds, vfReviewItems, vfReviewSnapshots,
} from '../../../db/schema/log-lifecycle.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { toCodeKey } from '../../log-knowledge/index.js';
import type { QueryAnswer } from '../../menu-dispatch/query.js';
import type { VfReviewItem, VfStoredRecommendation } from '../domain/vf-review-snapshot.js';
import { purgeExpiredExcerpts } from '../excerpt-purge-job.js';

const workspaceId = process.env.WORKSPACE_ID ?? '';
const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const tag = `vf3933e-${randomUUID()}`;
const hash = 'a'.repeat(64);
const DAY_MS = 86_400_000;
const RETENTION_PASSED_MS = 91 * DAY_MS;
const BEFORE_RETENTION_MS = 89 * DAY_MS;
const revision = 'rev-1';
const artifact = { artifactId: 'demo-ref', sha256: hash, mediaType: 'application/json', locator: 'artifact:demo-ref', contentClass: 'synthetic' } as const;
const logRefs: NonNullable<VfReviewItem['logRefs']> = [{ fileRef: 'synthetic.log', lineRange: { start: 3, end: 5 }, role: 'defect' }];
const similarCase = { kind: 'vf_item' as const, requestId: randomUUID(), itemId: 'other-item' };
const WITH_TEXT: VfStoredRecommendation = {
  recommendedClass: 'practice', rationale: 'SYNTHETIC-RATIONALE', similarCases: [similarCase],
  checks: [{ checkId: 'C1', expected: 'SYNTHETIC-EXPECTED', observed: 'SYNTHETIC-OBSERVED' }, { checkId: 'C2' }],
};
const ERASED = { recommendedClass: 'practice', similarCases: [similarCase], checks: [{ checkId: 'C1' }, { checkId: 'C2' }], textErased: true };
const CLASS_ONLY: VfStoredRecommendation = { recommendedClass: 'defect' };
const ITEM = {
  itemKind: 'single' as const, reviewKind: 'review_candidate' as const, reviewState: 'decidable' as const, memberCount: 1, checkIds: ['C1'],
  claimDigest: hash, membershipDigest: hash, evidenceDigest: hash, ruleDigest: hash,
  contentRef: artifact, membersRef: artifact, evidenceRefs: [artifact], logRefs,
};
type Target = { roundId: string; requestId: string; attemptId: string };
type Answer = { outcome: string; data: { count: number } };

describe.skipIf(!appUrl || !migrateUrl || !workspaceId)('VF recommendation text erasure (#3933)', { timeout: 30_000 }, () => {
  let runtime: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let adminId: string;
  let adminHeaders: { cookie: string; 'x-csrf-token': string };
  let vendorId: string;
  const models: string[] = [];
  const projects: string[] = [];
  const rounds: string[] = [];
  const requests: string[] = [];
  const attempts: string[] = [];
  const sql = (query: string, args: unknown[] = []) => migrate.pool.query(query, args);

  beforeAll(async () => {
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    adminId = defined((await sql("select id from core.actors where workspace_id = $1 and external_id = 'mock-admin-1'", [workspaceId])).rows[0]).id as string;
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, 'mock-admin-1')}`;
    const bootstrap = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    adminHeaders = { cookie, 'x-csrf-token': bootstrap.json<{ csrfToken: string }>().csrfToken };
    const { rows } = await sql('insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id', [workspaceId, tag, toCodeKey(tag), adminId]);
    vendorId = defined(rows[0]).id as string;
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    try {
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        for (const table of ['vf_review_item', 'vf_review_snapshot']) {
          await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
          await client.query(`delete from log_lifecycle.${table} where request_id = any($1)`, [requests]);
          await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
        }
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      await sql('delete from log_lifecycle.execution_attempt where id = any($1)', [attempts]);
      await sql('delete from log_lifecycle.execution_request where id = any($1)', [requests]);
      await sql('delete from log_lifecycle.validation_round where id = any($1)', [rounds]);
      await sql('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await sql('delete from knowledge.equipment_model where id = any($1)', [models]);
      await sql('delete from knowledge.vendor where id = $1', [vendorId]);
      await sql('delete from core.sessions where actor_id = $1', [adminId]);
      await sql("delete from core.audit_log where subject_id = any($1) and event_type = 'lifecycle.excerpt.deleted'", [rounds]);
    } finally {
      await app?.close();
      await runtime?.close();
      await migrate.close();
    }
  });

  /** A closed-or-open Round with one succeeded request and attempt, and a published snapshot of three items. */
  async function target({ closed = false } = {}): Promise<Target & { itemIds: Record<'text' | 'classOnly' | 'none', string> }> {
    const code = `${tag}-${models.length}`;
    const { rows } = await sql('insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id', [workspaceId, vendorId, code, toCodeKey(code), adminId]);
    const modelId = defined(rows[0]).id as string;
    models.push(modelId);
    const db = migrate.db;
    const [project] = await db.insert(developmentProjects).values({ workspaceId, modelId, kind: 'new', ownerActorId: adminId, createdBy: adminId, updatedBy: adminId }).returning();
    projects.push(defined(project).id);
    const [round] = await db.insert(validationRounds).values({
      workspaceId, projectId: defined(project).id, ownerModelId: modelId, seq: 1, stage: 'registered',
      sampleSet: { files: [{ fileRef: 'synthetic.log', order: 1, sha256: hash }], sourceOwner: tag }, sampleManifestDigest: hash,
      createdBy: adminId, updatedBy: adminId,
    }).returning();
    const roundId = defined(round).id;
    rounds.push(roundId);
    const endedAt = new Date();
    const [request] = await db.insert(executionRequests).values({
      roundId, workspaceId, state: 'succeeded', endedAt, priority: 1, requestDigest: hash, requestedByActorId: adminId, idempotencyKey: randomUUID(), attemptCount: 1,
    }).returning();
    const requestId = defined(request).id;
    requests.push(requestId);
    const [attempt] = await db.insert(executionAttempts).values({
      requestId, workspaceId, attemptNo: 1, workerActorId: adminId, inputManifestDigest: hash, outcome: 'succeeded', resultDigest: hash, verdict: 'pass', endedAt,
    }).returning();
    const attemptId = defined(attempt).id;
    attempts.push(attemptId);
    await db.insert(vfReviewSnapshots).values({ workspaceId, requestId, attemptId, verdictRevision: revision, snapshotDigest: hash, payloadDigest: hash, itemCount: 3 });
    const itemIds = { text: 'item-text', classOnly: 'item-class-only', none: 'item-none' };
    await db.insert(vfReviewItems).values([
      { ...ITEM, workspaceId, requestId, verdictRevision: revision, itemId: itemIds.text, ordinal: 0, stableKey: 'C1|target-a', recommendation: WITH_TEXT },
      { ...ITEM, workspaceId, requestId, verdictRevision: revision, itemId: itemIds.classOnly, ordinal: 1, stableKey: 'C1|target-b', recommendation: CLASS_ONLY },
      { ...ITEM, workspaceId, requestId, verdictRevision: revision, itemId: itemIds.none, ordinal: 2 },
    ]);
    if (closed) await closeRound(roundId);
    return { roundId, requestId, attemptId, itemIds };
  }

  const closeRound = (roundId: string) => sql("update log_lifecycle.validation_round set status = 'closed', closed_at = now(), closed_by = $2, updated_by = $2, updated_at = now(), row_version = row_version + 1 where id = $1", [roundId, adminId]);
  const stored = async (requestId: string) =>
    (await sql('select item_id, recommendation, stable_key, log_refs, claim_digest, evidence_digest from log_lifecycle.vf_review_item where request_id = $1 order by ordinal', [requestId])).rows as
      { item_id: string; recommendation: unknown; stable_key: string | null; log_refs: unknown; claim_digest: string; evidence_digest: string }[];

  async function erase(scope: 'round' | 'attempt', id: string) {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/menu-action', headers: { 'content-type': 'application/json', ...adminHeaders },
      payload: JSON.stringify({ action: 'logLifecycle.excerptDelete', context: {}, input: { scope, id, reason: 'ticket-3933 test' }, idempotencyKey: randomUUID() }),
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<Answer>();
  }

  function expectOnlyTextErased(rows: Awaited<ReturnType<typeof stored>>, itemIds: { text: string; classOnly: string; none: string }) {
    const byId = Object.fromEntries(rows.map(row => [row.item_id, row]));
    expect(byId[itemIds.text]).toMatchObject({ recommendation: ERASED, stable_key: 'C1|target-a', log_refs: logRefs, claim_digest: hash, evidence_digest: hash });
    expect(byId[itemIds.classOnly]).toMatchObject({ recommendation: CLASS_ONLY, stable_key: 'C1|target-b' });
    expect(byId[itemIds.none]).toMatchObject({ recommendation: null, stable_key: null });
    expect(JSON.stringify(rows)).not.toMatch(/SYNTHETIC-(RATIONALE|EXPECTED|OBSERVED)/u);
  }

  it.each(['round', 'attempt'] as const)('the administrator\'s %s deletion erases the recommendation text once and keeps class, key and refs', async (scope) => {
    const t = await target();
    expect((await stored(t.requestId)).find(row => row.item_id === t.itemIds.text)?.recommendation).toEqual(WITH_TEXT);
    const first = await erase(scope, scope === 'round' ? t.roundId : t.attemptId);
    expect(first).toMatchObject({ outcome: 'ok', data: { count: 1 } });
    expectOnlyTextErased(await stored(t.requestId), t.itemIds);
    expect((await erase(scope, scope === 'round' ? t.roundId : t.attemptId)).data.count).toBe(0);
    const audit = await sql("select detail from core.audit_log where subject_id = $1 and event_type = 'lifecycle.excerpt.deleted'", [t.roundId]);
    expect(JSON.stringify(audit.rows)).not.toContain('SYNTHETIC');
  });

  it('the retention job erases the text of a Round closed longer than the retention period, and only then', async () => {
    const open = await target();
    const closed = await target({ closed: true });
    await purgeExpiredExcerpts({ db: runtime.db, now: () => new Date(Date.now() + RETENTION_PASSED_MS) });
    expect((await stored(open.requestId)).find(row => row.item_id === open.itemIds.text)?.recommendation, 'an open Round keeps its text').toEqual(WITH_TEXT);
    expectOnlyTextErased(await stored(closed.requestId), closed.itemIds);

    const early = await target({ closed: true });
    await purgeExpiredExcerpts({ db: runtime.db, now: () => new Date(Date.now() + BEFORE_RETENTION_MS) });
    expect((await stored(early.requestId)).find(row => row.item_id === early.itemIds.text)?.recommendation, 'inside the retention period').toEqual(WITH_TEXT);
    const later = await purgeExpiredExcerpts({ db: runtime.db, now: () => new Date(Date.now() + RETENTION_PASSED_MS) });
    expect(later.erased).toBeGreaterThanOrEqual(1);
    expectOnlyTextErased(await stored(early.requestId), early.itemIds);
  });

  it('the item table stays append-only: no other update, no delete, no forged erasure, no runtime-role write', async () => {
    const t = await target();
    const text = t.itemIds.text;
    const attempt = (statement: string) => sql(statement, [t.requestId, text]);
    await expect(attempt("update log_lifecycle.vf_review_item set review_state = 'hold', hold_reason_code = 'x' where request_id = $1 and item_id = $2")).rejects.toMatchObject({ code: '23514' });
    await expect(attempt("update log_lifecycle.vf_review_item set recommendation = '{\"recommendedClass\":\"practice\",\"rationale\":\"edited\"}' where request_id = $1 and item_id = $2")).rejects.toMatchObject({ code: '23514' });
    await expect(attempt("update log_lifecycle.vf_review_item set recommendation = '{\"recommendedClass\":\"defect\",\"textErased\":true}' where request_id = $1 and item_id = $2")).rejects.toMatchObject({ code: '23514' });
    await expect(attempt('delete from log_lifecycle.vf_review_item where request_id = $1 and item_id = $2')).rejects.toMatchObject({ code: '23514' });
    await expect(runtime.pool.query('update log_lifecycle.vf_review_item set recommendation = null where request_id = $1', [t.requestId])).rejects.toMatchObject({ code: '42501' });
    expect((await stored(t.requestId)).find(row => row.item_id === text)?.recommendation).toEqual(WITH_TEXT);
  });

  it('reads show an erased recommendation as erased text with its class and references intact', async () => {
    const t = await target();
    await erase('round', t.roundId);
    const response = await app.inject({
      method: 'POST', url: '/api/v1/menu-query', headers: adminHeaders,
      payload: { endpoint: 'logLifecycle.vfReviewItems', context: {}, params: { roundId: t.roundId, requestId: t.requestId, attemptId: t.attemptId, itemId: t.itemIds.text } },
    });
    expect(response.statusCode, response.body).toBe(200);
    const answer = response.json<QueryAnswer>();
    expect(answer.outcome, answer.message).toBe('ok');
    expect(answer.data).toMatchObject({ selected: { itemId: t.itemIds.text, stableKey: 'C1|target-a', logRefs, recommendation: { recommendedClass: 'practice', textErased: true, checks: [{ checkId: 'C1' }, { checkId: 'C2' }] } } });
    expect(response.body).not.toContain('SYNTHETIC');
  });
});
