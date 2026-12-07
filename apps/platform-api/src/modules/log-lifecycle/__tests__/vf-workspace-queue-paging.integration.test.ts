import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { eq, sql as drizzleSql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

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
import { grantCapability } from '../../../test-support/permissions-fixtures.js';
import { toCodeKey, viewerOf } from '../../log-knowledge/index.js';
import type { QueryAnswer } from '../../menu-dispatch/query.js';
import { sameVfReviewBinding, vfDecisionSetDigest } from '../domain/vf-followup.js';
import { compareVfItemId, deriveVfReviewItem } from '../domain/vf-review-derive.js';
import type { VfReviewItem } from '../domain/vf-review-snapshot.js';
import { vfQueueReconfirmation } from '../domain/vf-workspace-queue.js';
import { insertVfDecision } from '../repositories/vf-item-decisions.js';
import {
  vfConfirmedDefectSql, vfPendingSql, vfStaleReconfirmEligibleSql, vfStaleSql,
  type VfSqlDecisionRefs, type VfSqlItemRefs,
} from '../repositories/vf-review-predicates.js';
import { readWorkspaceVfQueue, VfQueueScopeError, type WorkspaceVfTip } from '../repositories/vf-review-read.js';
import { insertVfReviewSnapshot } from '../repositories/vf-review-snapshots.js';

const workspaceId = process.env.WORKSPACE_ID ?? '';
const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const tag = `vf3698-${randomUUID()}`;
const digestA = 'a'.repeat(64);
const digestB = 'b'.repeat(64);
const digestC = 'c'.repeat(64);
const baseDigests = {
  snapshotDigest: digestA, claimDigest: digestA, membershipDigest: digestA,
  evidenceDigest: digestA, ruleDigest: digestA,
};
const artifact = {
  artifactId: 'demo-ref', sha256: digestA, mediaType: 'application/json',
  locator: 'artifact:demo-ref', contentClass: 'synthetic',
} as const;
const reason = 'synthetic 3698 decision';
const migrationSqlPath = resolve(import.meta.dirname, '../../../../migrations/0150_vf_review_item_waiting_since.sql');

type Headers = Record<string, string>;
type Queue = 'vfDefects' | 'vfMyQueue';
type Target = {
  workspaceId: string; actorId: string; roundId: string; requestId: string;
  attemptId: string; projectId: string; modelId: string; modelCode: string;
};
type PageRow = {
  requestId: string; itemId: string; waitingSince?: string; waitingReason?: string;
  roundPendingCount?: number; roundClosed?: boolean;
  confirmation?: { recordedAt: string }; previousDecision?: { recordedAt: string };
};
type QueuePage = { rows: PageRow[]; total: number; nextCursor: string | null };
type DefectsPage = QueuePage & {
  modelCounts: { modelId: string; modelCode: string; count: number }[];
  reconfirm: QueuePage & { closedTotal: number };
};

function okPage<T>(answer: QueryAnswer): T {
  expect(answer.outcome, JSON.stringify(answer)).toBe('ok');
  return defined(answer.data) as T;
}

function makeItem(itemId: string, overrides: Partial<VfReviewItem> = {}): VfReviewItem {
  const reviewState = overrides.reviewState ?? 'decidable';
  return {
    itemId,
    itemKind: 'single',
    reviewKind: 'defect_candidate',
    reviewState,
    ...(reviewState === 'hold' ? { holdReasonCode: 'hold-test' } : {}),
    candidateReasonCode: 'synthetic-candidate',
    checkIds: ['demo-rule'],
    memberCount: 1,
    claimDigest: digestA,
    membershipDigest: digestA,
    evidenceDigest: digestA,
    ruleDigest: digestA,
    contentRef: artifact,
    membersRef: artifact,
    evidenceRefs: [artifact],
    ...overrides,
  };
}

/** Reference ancestor-walk oracle for waiting_since (independent of the SQL backfill). */
function referenceWaitingSince(
  chain: readonly {
    verdictRevision: string; snapshotDigest: string; recordedAt: Date;
    items: readonly { itemId: string; reviewState: 'decidable' | 'hold'; claimDigest: string; membershipDigest: string; evidenceDigest: string; ruleDigest: string }[];
  }[],
  targetIndex: number,
  itemId: string,
): Date {
  const currentSnap = defined(chain[targetIndex]);
  const currentItem = defined(currentSnap.items.find(i => i.itemId === itemId));
  let since = currentSnap.recordedAt;
  if (currentItem.reviewState !== 'decidable') return since;
  const currentBinding = { snapshotDigest: currentSnap.snapshotDigest, ...currentItem };
  for (let idx = targetIndex - 1; idx >= 0; idx--) {
    const ancestorSnap = defined(chain[idx]);
    const ancestorItem = ancestorSnap.items.find(i => i.itemId === itemId);
    if (!ancestorItem || ancestorItem.reviewState !== 'decidable' ||
        !sameVfReviewBinding(ancestorSnap, ancestorItem, currentBinding)) break;
    since = ancestorSnap.recordedAt;
  }
  return since;
}

describe.skipIf(!appUrl || !migrateUrl || !workspaceId)('VF workspace queue SQL paging & waiting_since (#3698)', { timeout: 30_000 }, () => {
  let runtime: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let reviewer: { id: string; headers: Headers };
  let vendorId: string;
  const actorIds: string[] = [];
  const modelIds: string[] = [];
  const projectIds: string[] = [];
  const roundIds: string[] = [];
  const requestIds: string[] = [];
  let modelNo = 0;
  const sql = (query: string, params: unknown[] = []) => migrate.pool.query(query, params);

  beforeAll(async () => {
    runtime = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: runtime });
    await app.ready();
    const externalId = `${tag}-reviewer`;
    const { id } = await insertActorRow(runtime, { workspaceId, externalId, roleLevel: 'user' });
    actorIds.push(id);
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`;
    const bootstrap = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(bootstrap.statusCode, bootstrap.body).toBe(200);
    reviewer = { id, headers: { cookie, 'x-csrf-token': bootstrap.json<{ csrfToken: string }>().csrfToken } };
    await grantCapability(migrate, workspaceId, id, 'lifecycle.item.decide', null, id);
    const { rows } = await sql('insert into knowledge.vendor (workspace_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$2,$4,$4) returning id', [workspaceId, tag, toCodeKey(tag), id]);
    vendorId = defined(rows[0]).id as string;
  }, 60_000);

  async function createTarget(): Promise<Target> {
    const modelCode = `${tag}-m${++modelNo}`;
    const { rows } = await sql('insert into knowledge.equipment_model (workspace_id, vendor_id, code, code_key, name, created_by, updated_by) values ($1,$2,$3,$4,$3,$5,$5) returning id', [workspaceId, vendorId, modelCode, toCodeKey(modelCode), reviewer.id]);
    const modelId = defined(rows[0]).id as string;
    modelIds.push(modelId);
    const [project] = await migrate.db.insert(developmentProjects).values({
      workspaceId, modelId, kind: 'new', ownerActorId: reviewer.id, createdBy: reviewer.id, updatedBy: reviewer.id,
    }).returning();
    const projectId = defined(project).id;
    projectIds.push(projectId);
    const [round] = await migrate.db.insert(validationRounds).values({
      workspaceId, projectId, ownerModelId: modelId, seq: 1, stage: 'registered',
      sampleSet: { files: [{ fileRef: 'synthetic.log', order: 1, sha256: digestA }], sourceOwner: tag },
      sampleManifestDigest: digestA, createdBy: reviewer.id, updatedBy: reviewer.id,
    }).returning();
    const roundId = defined(round).id;
    roundIds.push(roundId);
    return addRequestToRound(roundId, projectId, modelId, modelCode);
  }

  async function addRequestToRound(roundId: string, projectId: string, modelId: string, modelCode: string): Promise<Target> {
    const endedAt = new Date();
    const [req] = await migrate.db.insert(executionRequests).values({
      roundId, workspaceId, state: 'succeeded', endedAt, priority: 1, requestDigest: digestA,
      requestedByActorId: reviewer.id, idempotencyKey: randomUUID(), attemptCount: 1,
    }).returning();
    const requestId = defined(req).id;
    requestIds.push(requestId);
    const [attempt] = await migrate.db.insert(executionAttempts).values({
      requestId, workspaceId, attemptNo: 1, workerActorId: reviewer.id, inputManifestDigest: digestA,
      outcome: 'succeeded', resultDigest: digestA, verdict: 'pass', endedAt,
    }).returning();
    return { workspaceId, actorId: reviewer.id, roundId, requestId, attemptId: defined(attempt).id, projectId, modelId, modelCode };
  }

  async function createRemergeFollowup(t: Target, baseRevision: string) {
    const id = randomUUID();
    await migrate.db.transaction(async tx => {
      await tx.insert(vfFollowupRequests).values({
        id, kind: 'remerge', workspaceId, requestId: t.requestId, creationCommandId: randomUUID(),
        requestedByActorId: t.actorId, verdictRevision: baseRevision,
        creationInput: { requestId: t.requestId, verdictRevision: baseRevision, kind: 'remerge' },
      });
      await tx.update(vfFollowupRequests).set({
        state: 'succeeded', attemptNo: 1, workerActorId: t.actorId, resultDigest: digestA,
        resultOutcome: 'succeeded', resultResponse: { followupId: id, attemptNo: 1, state: 'succeeded', resultDigest: digestA },
      }).where(eq(vfFollowupRequests.id, id));
    });
    return id;
  }

  async function publishViaRepo(
    t: Target,
    items: VfReviewItem[],
    options: { revision: string; predecessor?: string; snapshotDigest?: string } = { revision: 'rev-0' },
  ) {
    const { revision, predecessor, snapshotDigest = digestA } = options;
    const followupId = predecessor ? await createRemergeFollowup(t, predecessor) : undefined;
    await runtime.db.transaction(tx => insertVfReviewSnapshot(
      tx,
      {
        workspaceId, requestId: t.requestId, attemptId: t.attemptId,
        ...(predecessor && followupId ? { predecessorVerdictRevision: predecessor, followupId } : {}),
      },
      { schemaVersion: 1, verdictRevision: revision, snapshotDigest, items },
      digestA,
    ));
    const { rows } = await sql(
      'select recorded_at from log_lifecycle.vf_review_snapshot where workspace_id = $1 and request_id = $2 and verdict_revision = $3',
      [workspaceId, t.requestId, revision],
    );
    return new Date(defined(rows[0]).recorded_at as string | Date);
  }

  async function decideItem(
    t: Target,
    itemId: string,
    options: { revision?: string; recordedAt?: Date; choice?: 'confirm' | 'reject' | 'close_unverified'; digests?: typeof baseDigests } = {},
  ) {
    const { revision = 'rev-0', recordedAt = new Date(), choice = 'confirm', digests = baseDigests } = options;
    const decisionId = randomUUID();
    const receipt = {
      decisionId, requestId: t.requestId, itemId, verdictRevision: revision,
      decisionDigest: digestA, decisionVersion: 1, recordedAt: recordedAt.toISOString(),
    };
    await migrate.db.transaction(tx => insertVfDecision(tx, {
      ...digests, ...receipt, workspaceId, actorId: t.actorId, choice, reason, recordedAt,
      previousDecisionId: null, receipt,
    }));
    return { itemId, decisionId, decisionVersion: 1, decisionDigest: digestA };
  }

  async function closeRound(roundId: string) {
    await sql(
      "update log_lifecycle.validation_round set status = 'closed', closed_at = now(), closed_by = $2, updated_by = $2, updated_at = now(), row_version = row_version + 1 where id = $1",
      [roundId, reviewer.id],
    );
  }

  async function queryQueue(endpoint: Queue, params: Record<string, unknown> = {}) {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/menu-query', headers: reviewer.headers,
      payload: { endpoint: `logLifecycle.${endpoint}`, context: {}, params },
    });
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
      await client.query('delete from knowledge.object_access_rule where grantee_id = $1 and target_id = any($2::uuid[])', [reviewer.id, modelIds]);
      for (const [table, ids] of [
        ['log_lifecycle.execution_request', requestIds],
        ['log_lifecycle.validation_round', roundIds],
        ['log_lifecycle.development_project', projectIds],
        ['knowledge.equipment_model', modelIds],
      ] as const) {
        await client.query(`delete from ${table} where id = any($1::uuid[])`, [ids]);
        ids.length = 0;
      }
      await client.query('commit');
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
      if (vendorId) await sql('delete from knowledge.vendor where id = $1', [vendorId]);
      await sql('delete from core.sessions where actor_id = any($1)', [actorIds]);
      await sql('delete from permission.permission_grants where actor_id = any($1)', [actorIds]);
      await sql('delete from core.audit_log where actor_id = any($1)', [actorIds]);
      await sql('delete from core.actors where id = any($1)', [actorIds]);
    } finally {
      await app?.close();
      await runtime?.close();
      await migrate.close();
    }
  });

  it('writes waiting_since at publish time across all inheritance and reset cases (including all 5 digests)', async () => {
    const t = await createTarget();
    const r0 = await publishViaRepo(t, [
      makeItem('continuous'),
      makeItem('claim-diff'),
      makeItem('membership-diff'),
      makeItem('evidence-diff'),
      makeItem('rule-diff'),
      makeItem('hold-break'),
      makeItem('missing-break'),
      makeItem('decided-then-changed'),
    ], { revision: 'r0', snapshotDigest: digestA });

    await decideItem(t, 'decided-then-changed', { revision: 'r0', recordedAt: r0 });

    // Sleep 5ms so Postgres now() advances distinctly between publications.
    await new Promise(resolveDelay => setTimeout(resolveDelay, 5));
    const r1 = await publishViaRepo(t, [
      makeItem('continuous'),
      makeItem('claim-diff', { claimDigest: digestB }),
      makeItem('membership-diff', { membershipDigest: digestB }),
      makeItem('evidence-diff', { evidenceDigest: digestB }),
      makeItem('rule-diff', { ruleDigest: digestB }),
      makeItem('hold-break', { reviewState: 'hold' }),
      // missing-break omitted in r1
      makeItem('decided-then-changed', { ruleDigest: digestB }),
    ], { revision: 'r1', predecessor: 'r0', snapshotDigest: digestA });

    await new Promise(resolveDelay => setTimeout(resolveDelay, 5));
    const r2 = await publishViaRepo(t, [
      makeItem('continuous'),
      makeItem('claim-diff', { claimDigest: digestA }),
      makeItem('membership-diff', { membershipDigest: digestA }),
      makeItem('evidence-diff', { evidenceDigest: digestA }),
      makeItem('rule-diff', { ruleDigest: digestA }),
      makeItem('hold-break', { reviewState: 'decidable' }),
      makeItem('missing-break'),
      makeItem('decided-then-changed', { ruleDigest: digestB }),
    ], { revision: 'r2', predecessor: 'r1', snapshotDigest: digestA });

    const { rows: r2Rows } = await sql(
      'select item_id, waiting_since from log_lifecycle.vf_review_item where workspace_id = $1 and request_id = $2 and verdict_revision = $3 order by item_id',
      [workspaceId, t.requestId, 'r2'],
    );
    const byId = new Map(r2Rows.map(row => [row.item_id as string, new Date(row.waiting_since as string | Date).toISOString()]));

    expect(byId.get('continuous')).toBe(r0.toISOString());
    expect(byId.get('claim-diff')).toBe(r2.toISOString());
    expect(byId.get('membership-diff')).toBe(r2.toISOString());
    expect(byId.get('evidence-diff')).toBe(r2.toISOString());
    expect(byId.get('rule-diff')).toBe(r2.toISOString());
    expect(byId.get('hold-break')).toBe(r2.toISOString());
    expect(byId.get('missing-break')).toBe(r2.toISOString());
    expect(byId.get('decided-then-changed')).toBe(r1.toISOString());

    // Now test snapshotDigest break (5th digest): even with unchanged item digests, changing snapshotDigest resets waiting_since.
    await new Promise(resolveDelay => setTimeout(resolveDelay, 5));
    const r3 = await publishViaRepo(t, [
      makeItem('continuous'),
      makeItem('decided-then-changed', { ruleDigest: digestB }),
    ], { revision: 'r3', predecessor: 'r2', snapshotDigest: digestB });

    const { rows: r3Rows } = await sql(
      'select item_id, waiting_since from log_lifecycle.vf_review_item where workspace_id = $1 and request_id = $2 and verdict_revision = $3',
      [workspaceId, t.requestId, 'r3'],
    );
    for (const row of r3Rows) {
      expect(new Date(row.waiting_since as string | Date).toISOString(), row.item_id as string).toBe(r3.toISOString());
    }

    // Verify decided-then-changed surfaces in vfMyQueue with waitingReason = binding_changed.
    const queue = okPage<QueuePage>(await queryQueue('vfMyQueue'));
    const staleEntry = queue.rows.find(row => row.itemId === 'decided-then-changed');
    expect(staleEntry).toMatchObject({ waitingReason: 'binding_changed', waitingSince: r3.toISOString() });
  });

  it('backfills waiting_since identically to the ancestor-walk oracle across non-monotonic timestamps, hold, gap, and digest breaks', async () => {
    const t = await createTarget();
    const chainSpec = [
      {
        verdictRevision: 'b0', snapshotDigest: digestA, recordedAt: new Date('2026-11-05T00:00:00.000Z'),
        items: [
          makeItem('steady'),
          makeItem('held'),
          makeItem('gapped'),
          makeItem('mutated'),
          makeItem('snap-reset'),
        ],
      },
      {
        verdictRevision: 'b1', snapshotDigest: digestA, recordedAt: new Date('2026-11-02T00:00:00.000Z'),
        items: [
          makeItem('steady'),
          makeItem('held', { reviewState: 'hold' }),
          // gapped missing at b1
          makeItem('mutated', { evidenceDigest: digestB }),
          makeItem('snap-reset'),
        ],
      },
      {
        verdictRevision: 'b2', snapshotDigest: digestA, recordedAt: new Date('2026-11-04T00:00:00.000Z'),
        items: [
          makeItem('steady'),
          makeItem('held', { reviewState: 'decidable' }),
          makeItem('gapped'),
          makeItem('mutated', { evidenceDigest: digestB }),
          makeItem('snap-reset'),
        ],
      },
      {
        verdictRevision: 'b3', snapshotDigest: digestC, recordedAt: new Date('2026-11-03T00:00:00.000Z'),
        items: [
          makeItem('steady'),
          makeItem('snap-reset'),
        ],
      },
    ] as const;

    let predecessor: string | undefined;
    for (const snap of chainSpec) {
      const followupId = predecessor ? await createRemergeFollowup(t, predecessor) : undefined;
      await migrate.db.transaction(async tx => {
        await tx.insert(vfReviewSnapshots).values({
          workspaceId, requestId: t.requestId, attemptId: t.attemptId,
          verdictRevision: snap.verdictRevision, snapshotDigest: snap.snapshotDigest,
          payloadDigest: digestA, itemCount: snap.items.length,
          predecessorVerdictRevision: predecessor, followupId, recordedAt: snap.recordedAt,
        });
        await tx.insert(vfReviewItems).values(snap.items.map((item, ordinal) => ({
          ...item, workspaceId, requestId: t.requestId, verdictRevision: snap.verdictRevision, ordinal,
        })));
      });
      predecessor = snap.verdictRevision;
    }

    // Extract the exact backfill UPDATE statement from migration 0150 and execute it against NULLed rows.
    const migrationSql = readFileSync(migrationSqlPath, 'utf8');
    const statements = migrationSql.split('--> statement-breakpoint').map(part => part.trim()).filter(Boolean);
    const backfillSql = defined(statements.find(stmt => stmt.startsWith('WITH RECURSIVE chain AS')), 'backfill UPDATE statement');

    const client = await migrate.pool.connect();
    try {
      await client.query('begin');
      await client.query('alter table log_lifecycle.vf_review_item disable trigger vf_review_item_append_only');
      await client.query('update log_lifecycle.vf_review_item set waiting_since = null where workspace_id = $1 and request_id = $2', [workspaceId, t.requestId]);
      await client.query(backfillSql);
      await client.query('alter table log_lifecycle.vf_review_item enable trigger vf_review_item_append_only');
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }

    const { rows } = await sql(
      'select verdict_revision, item_id, waiting_since from log_lifecycle.vf_review_item where workspace_id = $1 and request_id = $2',
      [workspaceId, t.requestId],
    );
    const actual = new Map(rows.map(row => [`${row.verdict_revision}:${row.item_id}`, new Date(row.waiting_since as string | Date).toISOString()]));

    for (const [snapIdx, snap] of chainSpec.entries()) {
      for (const item of snap.items) {
        const expected = referenceWaitingSince(chainSpec, snapIdx, item.itemId).toISOString();
        expect(actual.get(`${snap.verdictRevision}:${item.itemId}`), `${snap.verdictRevision}:${item.itemId}`).toBe(expected);
      }
    }
  });

  it('stores identical millisecond-precision waiting_since across publish, platform_app rollback trigger, and backfill', async () => {
    const fixture = [
      {
        verdictRevision: 'p0',
        snapshotDigest: digestA,
        recordedAtSql: '2026-11-05T10:00:00.123456Z',
        items: [
          makeItem('steady'),
          makeItem('claim-diff'),
          makeItem('membership-diff'),
          makeItem('evidence-diff'),
          makeItem('rule-diff'),
          makeItem('hold-break'),
          makeItem('missing-break'),
          makeItem('snap-diff'),
        ],
      },
      {
        // Equal timestamp to p0 (with microseconds), varying four item digests + hold + missing item.
        verdictRevision: 'p1',
        snapshotDigest: digestA,
        recordedAtSql: '2026-11-05T10:00:00.123456Z',
        items: [
          makeItem('steady'),
          makeItem('claim-diff', { claimDigest: digestB }),
          makeItem('membership-diff', { membershipDigest: digestB }),
          makeItem('evidence-diff', { evidenceDigest: digestB }),
          makeItem('rule-diff', { ruleDigest: digestB }),
          makeItem('hold-break', { reviewState: 'hold' }),
          // missing-break omitted at p1
          makeItem('snap-diff'),
        ],
      },
      {
        // Clock reversal (earlier than p0/p1) with .654999Z to prove truncation rather than rounding.
        verdictRevision: 'p2',
        snapshotDigest: digestA,
        recordedAtSql: '2026-11-02T08:30:00.654999Z',
        items: [
          makeItem('steady'),
          makeItem('claim-diff', { claimDigest: digestB }),
          makeItem('membership-diff', { membershipDigest: digestA }),
          makeItem('evidence-diff', { evidenceDigest: digestB }),
          makeItem('rule-diff', { ruleDigest: digestA }),
          makeItem('hold-break', { reviewState: 'decidable' }),
          makeItem('missing-break'),
          makeItem('snap-diff'),
        ],
      },
      {
        // Later timestamp with microseconds breaking claim-diff and evidence-diff at distinct time.
        verdictRevision: 'p3',
        snapshotDigest: digestA,
        recordedAtSql: '2026-11-06T09:15:00.987654Z',
        items: [
          makeItem('steady'),
          makeItem('claim-diff', { claimDigest: digestA }),
          makeItem('membership-diff', { membershipDigest: digestA }),
          makeItem('evidence-diff', { evidenceDigest: digestA }),
          makeItem('rule-diff', { ruleDigest: digestA }),
          makeItem('hold-break', { reviewState: 'decidable' }),
          makeItem('missing-break'),
          makeItem('snap-diff'),
        ],
      },
      {
        // 5th digest (snapshotDigest) change resets items whose item-level digests stayed identical.
        verdictRevision: 'p4',
        snapshotDigest: digestC,
        recordedAtSql: '2026-11-07T11:45:00.321789Z',
        items: [
          makeItem('steady'),
          makeItem('snap-diff'),
        ],
      },
    ] as const;

    const oracleChain = fixture.map(snap => ({
      verdictRevision: snap.verdictRevision,
      snapshotDigest: snap.snapshotDigest,
      recordedAt: new Date(snap.recordedAtSql),
      items: snap.items,
    }));

    const tPublish = await createTarget();
    const tTrigger = await createTarget();
    const tBackfill = await createTarget();

    const readWaitingSinceMicros = async (requestId: string) => {
      const { rows } = await sql(
        `select verdict_revision, item_id,
                to_char(waiting_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as waiting_us
           from log_lifecycle.vf_review_item
          where workspace_id = $1 and request_id = $2
          order by verdict_revision, item_id`,
        [workspaceId, requestId],
      );
      return new Map(rows.map(row => [`${row.verdict_revision}:${row.item_id}`, row.waiting_us as string]));
    };

    // Path 1: new publish via insertVfReviewSnapshot (running as platform_app).
    // Inject deterministic microsecond/reversed recorded_at values via a scoped test trigger on vf_review_snapshot.
    await sql(`
      create or replace function log_lifecycle._test_vf_snap_ts_3698() returns trigger language plpgsql as $$
      declare override_ts text;
      begin
        override_ts := nullif(current_setting('app.test_vf_snap_ts', true), '');
        if override_ts is not null then
          NEW.recorded_at := override_ts::timestamptz;
        end if;
        return NEW;
      end $$;
      drop trigger if exists _test_vf_snap_ts_3698 on log_lifecycle.vf_review_snapshot;
      create trigger _test_vf_snap_ts_3698
        before insert on log_lifecycle.vf_review_snapshot
        for each row execute function log_lifecycle._test_vf_snap_ts_3698();
    `);
    try {
      let predecessor: string | undefined;
      for (const snap of fixture) {
        const followupId = predecessor ? await createRemergeFollowup(tPublish, predecessor) : undefined;
        await runtime.db.transaction(async tx => {
          await tx.execute(drizzleSql`select set_config('app.test_vf_snap_ts', ${snap.recordedAtSql}, true)`);
          await insertVfReviewSnapshot(
            tx,
            {
              workspaceId, requestId: tPublish.requestId, attemptId: tPublish.attemptId,
              ...(predecessor && followupId ? { predecessorVerdictRevision: predecessor, followupId } : {}),
            },
            { schemaVersion: 1, verdictRevision: snap.verdictRevision, snapshotDigest: snap.snapshotDigest, items: [...snap.items] },
            digestA,
          );
        });
        predecessor = snap.verdictRevision;
      }
    } finally {
      await sql('drop trigger if exists _test_vf_snap_ts_3698 on log_lifecycle.vf_review_snapshot');
      await sql('drop function if exists log_lifecycle._test_vf_snap_ts_3698()');
    }

    // Path 2: rollback writer = column-omitting INSERT as platform_app (triggers vf_review_item_set_waiting_since).
    {
      let predecessor: string | undefined;
      for (const snap of fixture) {
        const followupId = predecessor ? await createRemergeFollowup(tTrigger, predecessor) : undefined;
        await runtime.db.transaction(async tx => {
          await tx.execute(drizzleSql`
            insert into log_lifecycle.vf_review_snapshot
              (workspace_id, request_id, attempt_id, verdict_revision, snapshot_digest, payload_digest, item_count, predecessor_verdict_revision, followup_id, recorded_at)
            values (
              ${workspaceId}::uuid, ${tTrigger.requestId}::uuid, ${tTrigger.attemptId}::uuid,
              ${snap.verdictRevision}, ${snap.snapshotDigest}, ${digestA}, ${snap.items.length},
              ${predecessor ?? null}, ${followupId ?? null}::uuid, ${snap.recordedAtSql}::timestamptz
            )
          `);
          for (const [ordinal, item] of snap.items.entries()) {
            await tx.execute(drizzleSql`
              insert into log_lifecycle.vf_review_item
                (workspace_id, request_id, verdict_revision, item_id, ordinal, item_kind, review_kind, review_state,
                 hold_reason_code, candidate_reason_code, check_ids, member_count,
                 claim_digest, membership_digest, evidence_digest, rule_digest,
                 content_ref, members_ref, evidence_refs)
              values (
                ${workspaceId}::uuid, ${tTrigger.requestId}::uuid, ${snap.verdictRevision}, ${item.itemId}, ${ordinal},
                ${item.itemKind}, ${item.reviewKind}, ${item.reviewState},
                ${item.holdReasonCode ?? null}, ${item.candidateReasonCode ?? null}, ${drizzleSql.param(item.checkIds)}::text[], ${item.memberCount},
                ${item.claimDigest}, ${item.membershipDigest}, ${item.evidenceDigest}, ${item.ruleDigest},
                ${JSON.stringify(item.contentRef)}::jsonb, ${JSON.stringify(item.membersRef)}::jsonb, ${JSON.stringify(item.evidenceRefs)}::jsonb
              )
            `);
          }
        });
        predecessor = snap.verdictRevision;
      }
    }

    // Path 3: backfill replayed from 0150_vf_review_item_waiting_since.sql on the same snapshots/items.
    {
      let predecessor: string | undefined;
      for (const snap of fixture) {
        const followupId = predecessor ? await createRemergeFollowup(tBackfill, predecessor) : undefined;
        await sql(
          `insert into log_lifecycle.vf_review_snapshot
            (workspace_id, request_id, attempt_id, verdict_revision, snapshot_digest, payload_digest, item_count, predecessor_verdict_revision, followup_id, recorded_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz)`,
          [workspaceId, tBackfill.requestId, tBackfill.attemptId, snap.verdictRevision, snap.snapshotDigest, digestA, snap.items.length, predecessor ?? null, followupId ?? null, snap.recordedAtSql],
        );
        await migrate.db.insert(vfReviewItems).values(snap.items.map((item, ordinal) => ({
          ...item, workspaceId, requestId: tBackfill.requestId, verdictRevision: snap.verdictRevision, ordinal,
        })));
        predecessor = snap.verdictRevision;
      }
      const migrationSql = readFileSync(migrationSqlPath, 'utf8');
      const statements = migrationSql.split('--> statement-breakpoint').map(part => part.trim()).filter(Boolean);
      const backfillSql = defined(statements.find(stmt => stmt.startsWith('WITH RECURSIVE chain AS')), 'backfill UPDATE statement');
      const client = await migrate.pool.connect();
      try {
        await client.query('begin');
        await client.query('alter table log_lifecycle.vf_review_item disable trigger vf_review_item_append_only');
        await client.query('update log_lifecycle.vf_review_item set waiting_since = null where workspace_id = $1 and request_id = $2', [workspaceId, tBackfill.requestId]);
        await client.query(backfillSql);
        await client.query('alter table log_lifecycle.vf_review_item enable trigger vf_review_item_append_only');
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    }

    const fromPublish = await readWaitingSinceMicros(tPublish.requestId);
    const fromTrigger = await readWaitingSinceMicros(tTrigger.requestId);
    const fromBackfill = await readWaitingSinceMicros(tBackfill.requestId);

    const expectedKeysCount = fixture.reduce((sum, snap) => sum + snap.items.length, 0);
    expect(fromPublish.size).toBe(expectedKeysCount);
    expect(fromTrigger.size).toBe(expectedKeysCount);
    expect(fromBackfill.size).toBe(expectedKeysCount);

    for (const [snapIdx, snap] of fixture.entries()) {
      for (const item of snap.items) {
        const key = `${snap.verdictRevision}:${item.itemId}`;
        // Oracle returns JS Date (ms precision); format with 000 microseconds so any leaked µs fails comparison.
        const expectedMicros = referenceWaitingSince(oracleChain, snapIdx, item.itemId).toISOString().replace('Z', '000Z');
        const publishVal = defined(fromPublish.get(key), `publish ${key}`);
        const triggerVal = defined(fromTrigger.get(key), `trigger ${key}`);
        const backfillVal = defined(fromBackfill.get(key), `backfill ${key}`);
        expect(publishVal, `publish ${key}`).toBe(expectedMicros);
        expect(triggerVal, `trigger ${key}`).toBe(publishVal);
        expect(backfillVal, `backfill ${key}`).toBe(publishVal);
      }
    }

    // Also verify trigger's pred_recorded_at fallback truncates microseconds when predecessor waiting_since is NULL.
    const tNullPred = await createTarget();
    await sql(
      `insert into log_lifecycle.vf_review_snapshot
        (workspace_id, request_id, attempt_id, verdict_revision, snapshot_digest, payload_digest, item_count, recorded_at)
       values ($1,$2,$3,'np0',$4,$4,1,'2026-11-05T10:00:00.456789Z'::timestamptz)`,
      [workspaceId, tNullPred.requestId, tNullPred.attemptId, digestA],
    );
    await migrate.db.insert(vfReviewItems).values({
      ...makeItem('null-pred'), workspaceId, requestId: tNullPred.requestId, verdictRevision: 'np0', ordinal: 0,
    });
    const nullClient = await migrate.pool.connect();
    try {
      await nullClient.query('begin');
      await nullClient.query('alter table log_lifecycle.vf_review_item disable trigger vf_review_item_append_only');
      await nullClient.query('update log_lifecycle.vf_review_item set waiting_since = null where workspace_id = $1 and request_id = $2', [workspaceId, tNullPred.requestId]);
      await nullClient.query('alter table log_lifecycle.vf_review_item enable trigger vf_review_item_append_only');
      await nullClient.query('commit');
    } catch (error) {
      await nullClient.query('rollback');
      throw error;
    } finally {
      nullClient.release();
    }
    const npFollowup = await createRemergeFollowup(tNullPred, 'np0');
    await runtime.db.transaction(async tx => {
      await tx.execute(drizzleSql`
        insert into log_lifecycle.vf_review_snapshot
          (workspace_id, request_id, attempt_id, verdict_revision, snapshot_digest, payload_digest, item_count, predecessor_verdict_revision, followup_id, recorded_at)
        values (
          ${workspaceId}::uuid, ${tNullPred.requestId}::uuid, ${tNullPred.attemptId}::uuid,
          'np1', ${digestA}, ${digestA}, 1, 'np0', ${npFollowup}::uuid, '2026-11-06T10:00:00.999999Z'::timestamptz
        )
      `);
      const npItem = makeItem('null-pred');
      await tx.execute(drizzleSql`
        insert into log_lifecycle.vf_review_item
          (workspace_id, request_id, verdict_revision, item_id, ordinal, item_kind, review_kind, review_state,
           hold_reason_code, candidate_reason_code, check_ids, member_count,
           claim_digest, membership_digest, evidence_digest, rule_digest,
           content_ref, members_ref, evidence_refs)
        values (
          ${workspaceId}::uuid, ${tNullPred.requestId}::uuid, 'np1', ${npItem.itemId}, 0,
          ${npItem.itemKind}, ${npItem.reviewKind}, ${npItem.reviewState},
          ${null}, ${npItem.candidateReasonCode ?? null}, ${drizzleSql.param(npItem.checkIds)}::text[], ${npItem.memberCount},
          ${npItem.claimDigest}, ${npItem.membershipDigest}, ${npItem.evidenceDigest}, ${npItem.ruleDigest},
          ${JSON.stringify(npItem.contentRef)}::jsonb, ${JSON.stringify(npItem.membersRef)}::jsonb, ${JSON.stringify(npItem.evidenceRefs)}::jsonb
        )
      `);
    });
    const nullPredMicros = await readWaitingSinceMicros(tNullPred.requestId);
    expect(nullPredMicros.get('np1:null-pred')).toBe('2026-11-05T10:00:00.456000Z');
  });

  it('keeps SQL predicates in exact parity with TS deriveVfReviewItem across all state/digest/choice/kind/round cases', async () => {
    const digestFields = ['snapshotDigest', 'claimDigest', 'membershipDigest', 'evidenceDigest', 'ruleDigest'] as const;
    const pointerModes = ['none', 'match', ...digestFields] as const;
    const choices = ['confirm', 'reject', 'close_unverified'] as const;
    const reviewStates = ['decidable', 'hold'] as const;
    const reviewKinds = ['defect_candidate', 'review_candidate'] as const;
    const roundStatuses = ['open', 'closed'] as const;

    const cases: {
      caseId: string;
      reviewState: 'decidable' | 'hold';
      reviewKind: 'defect_candidate' | 'review_candidate';
      roundStatus: 'open' | 'closed';
      pointerMode: (typeof pointerModes)[number];
      choice: (typeof choices)[number] | null;
    }[] = [];

    for (const reviewState of reviewStates) {
      for (const reviewKind of reviewKinds) {
        for (const roundStatus of roundStatuses) {
          for (const pointerMode of pointerModes) {
            if (pointerMode === 'none') {
              cases.push({
                caseId: `${reviewState}:${reviewKind}:${roundStatus}:none`,
                reviewState, reviewKind, roundStatus, pointerMode, choice: null,
              });
            } else {
              for (const choice of choices) {
                cases.push({
                  caseId: `${reviewState}:${reviewKind}:${roundStatus}:${pointerMode}:${choice}`,
                  reviewState, reviewKind, roundStatus, pointerMode, choice,
                });
              }
            }
          }
        }
      }
    }

    const rowsInput = cases.map(c => ({
      case_id: c.caseId,
      round_status: c.roundStatus,
      snapshot_digest: digestA,
      review_state: c.reviewState,
      review_kind: c.reviewKind,
      claim_digest: digestA,
      membership_digest: digestA,
      evidence_digest: digestA,
      rule_digest: digestA,
      decision_id: c.pointerMode === 'none' ? null : '00000000-0000-4000-8000-000000000001',
      choice: c.choice,
      dec_snapshot_digest: c.pointerMode === 'none' ? null : (c.pointerMode === 'snapshotDigest' ? digestB : digestA),
      dec_claim_digest: c.pointerMode === 'none' ? null : (c.pointerMode === 'claimDigest' ? digestB : digestA),
      dec_membership_digest: c.pointerMode === 'none' ? null : (c.pointerMode === 'membershipDigest' ? digestB : digestA),
      dec_evidence_digest: c.pointerMode === 'none' ? null : (c.pointerMode === 'evidenceDigest' ? digestB : digestA),
      dec_rule_digest: c.pointerMode === 'none' ? null : (c.pointerMode === 'ruleDigest' ? digestB : digestA),
    }));

    const itemRefs: VfSqlItemRefs = {
      reviewState: drizzleSql`c.review_state`,
      reviewKind: drizzleSql`c.review_kind`,
      claimDigest: drizzleSql`c.claim_digest`,
      membershipDigest: drizzleSql`c.membership_digest`,
      evidenceDigest: drizzleSql`c.evidence_digest`,
      ruleDigest: drizzleSql`c.rule_digest`,
    };
    const decisionRefs: VfSqlDecisionRefs = {
      decisionId: drizzleSql`c.decision_id`,
      choice: drizzleSql`c.choice`,
      snapshotDigest: drizzleSql`c.dec_snapshot_digest`,
      claimDigest: drizzleSql`c.dec_claim_digest`,
      membershipDigest: drizzleSql`c.dec_membership_digest`,
      evidenceDigest: drizzleSql`c.dec_evidence_digest`,
      ruleDigest: drizzleSql`c.dec_rule_digest`,
    };

    const sqlResult = await runtime.db.execute(drizzleSql`
      select
        c.case_id,
        ${vfPendingSql(drizzleSql`c.snapshot_digest`, itemRefs, decisionRefs)} as pending,
        ${vfStaleSql(drizzleSql`c.snapshot_digest`, itemRefs, decisionRefs)} as stale,
        ${vfConfirmedDefectSql(drizzleSql`c.snapshot_digest`, itemRefs, decisionRefs)} as confirmed_defect,
        ${vfStaleReconfirmEligibleSql(drizzleSql`c.snapshot_digest`, itemRefs, decisionRefs)} as stale_reconfirm_eligible,
        (c.round_status = 'closed') as round_closed
      from jsonb_to_recordset(${JSON.stringify(rowsInput)}::jsonb) as c(
        case_id text,
        round_status text,
        snapshot_digest text,
        review_state text,
        review_kind text,
        claim_digest text,
        membership_digest text,
        evidence_digest text,
        rule_digest text,
        decision_id uuid,
        choice text,
        dec_snapshot_digest text,
        dec_claim_digest text,
        dec_membership_digest text,
        dec_evidence_digest text,
        dec_rule_digest text
      )
    `);

    const sqlById = new Map(
      (sqlResult.rows as unknown as {
        case_id: string; pending: boolean; stale: boolean;
        confirmed_defect: boolean; stale_reconfirm_eligible: boolean; round_closed: boolean;
      }[]).map(row => [row.case_id, row]),
    );

    expect(sqlById.size).toBe(cases.length);
    for (const c of cases) {
      const pointer = c.pointerMode === 'none' ? null : {
        itemId: 'item-1',
        verdictRevision: 'rev-1',
        decisionId: '00000000-0000-4000-8000-000000000001',
        decisionVersion: 1,
        decisionDigest: digestA,
        choice: defined(c.choice),
        snapshotDigest: c.pointerMode === 'snapshotDigest' ? digestB : digestA,
        claimDigest: c.pointerMode === 'claimDigest' ? digestB : digestA,
        membershipDigest: c.pointerMode === 'membershipDigest' ? digestB : digestA,
        evidenceDigest: c.pointerMode === 'evidenceDigest' ? digestB : digestA,
        ruleDigest: c.pointerMode === 'ruleDigest' ? digestB : digestA,
      };
      const derived = deriveVfReviewItem(
        {
          itemId: 'item-1', itemKind: 'single', reviewKind: c.reviewKind, reviewState: c.reviewState,
          claimDigest: digestA, membershipDigest: digestA, evidenceDigest: digestA, ruleDigest: digestA,
        },
        { verdictRevision: 'rev-1', snapshotDigest: digestA },
        pointer,
        c.roundStatus,
      );
      const reconfirm = vfQueueReconfirmation(derived, c.roundStatus);
      const sqlRow = defined(sqlById.get(c.caseId), c.caseId);

      expect({
        pending: sqlRow.pending,
        stale: sqlRow.stale,
        confirmedDefect: sqlRow.confirmed_defect,
        staleReconfirmEligible: sqlRow.stale_reconfirm_eligible,
        reconfirmIncluded: sqlRow.stale_reconfirm_eligible,
        roundClosed: sqlRow.stale_reconfirm_eligible ? sqlRow.round_closed : null,
      }, c.caseId).toEqual({
        pending: derived.pending,
        stale: derived.stale,
        confirmedDefect: derived.confirmedDefect,
        staleReconfirmEligible: derived.staleReconfirmEligible,
        reconfirmIncluded: reconfirm !== null,
        roundClosed: reconfirm ? reconfirm.roundClosed : null,
      });
    }
  });

  it('pages with COLLATE C byte order, equal and sub-ms timestamps, and matches full-scan aggregates', async () => {
    // IDs chosen so locale collation (en_US) disagrees with C/JS UTF-16 byte order:
    // C byte order: 'A-1' < 'B_1' < 'Z:9' < 'a-1' < 'a.1' < 'a:1' < 'a_1'
    const trickyIds = ['a_1', 'A-1', 'a.1', 'Z:9', 'a-1', 'B_1', 'a:1'];
    const expectedByteOrder = [...trickyIds].sort((a, b) => compareVfItemId({ itemId: a }, { itemId: b }));
    expect(expectedByteOrder).toEqual(['A-1', 'B_1', 'Z:9', 'a-1', 'a.1', 'a:1', 'a_1']);

    const openA = await createTarget();
    const openASibling = await addRequestToRound(openA.roundId, openA.projectId, openA.modelId, openA.modelCode);
    const closedB = await createTarget();

    // Insert snapshots with exact equal timestamps and sub-millisecond timestamps in the same ms.
    const sameMsBase = '2026-11-10T12:00:00.123';
    const insertRawSnap = async (t: Target, revision: string, items: VfReviewItem[], recordedAtSql: string, predecessor?: string) => {
      const followupId = predecessor ? await createRemergeFollowup(t, predecessor) : undefined;
      await sql(
        `insert into log_lifecycle.vf_review_snapshot
          (workspace_id, request_id, attempt_id, verdict_revision, snapshot_digest, payload_digest, item_count, predecessor_verdict_revision, followup_id, recorded_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz)`,
        [workspaceId, t.requestId, t.attemptId, revision, digestA, digestA, items.length, predecessor ?? null, followupId ?? null, recordedAtSql],
      );
      await migrate.db.insert(vfReviewItems).values(items.map((item, ordinal) => ({
        ...item, workspaceId, requestId: t.requestId, verdictRevision: revision, ordinal,
      })));
    };

    // Open round A: trickyIds undecided (same ms, .123100Z) + sibling undecided (same ms, .123900Z)
    // Plus 3 confirmed defects and 2 stale confirmed defects, 1 hold, 1 rejected, 1 review_candidate.
    await insertRawSnap(openA, 'r0', [
      ...trickyIds.map(id => makeItem(id)),
      makeItem('def-A'),
      makeItem('def-B'),
      makeItem('def-a'),
      makeItem('stale-A'),
      makeItem('stale-a'),
      makeItem('held-item', { reviewState: 'hold' }),
      makeItem('rej-item'),
      makeItem('rev-item', { reviewKind: 'review_candidate' }),
    ], `${sameMsBase}100Z`);

    await insertRawSnap(openASibling, 'r0', [
      makeItem('sib-1'),
      makeItem('sib-2'),
    ], `${sameMsBase}900Z`);

    // Closed round B: 2 confirmed defects + 2 stale confirmed defects (so closedTotal = 2).
    await insertRawSnap(closedB, 'r0', [
      makeItem('cdef-1'),
      makeItem('cdef-2'),
      makeItem('cstale-1'),
      makeItem('cstale-2'),
    ], `${sameMsBase}100Z`);

    // Decisions with sub-ms timestamps in the exact same ms (.456100Z vs .456800Z).
    const insertRawDecision = async (t: Target, itemId: string, recordedAtSql: string, choice: 'confirm' | 'reject' = 'confirm') => {
      const decisionId = randomUUID();
      await sql(
        `insert into log_lifecycle.vf_item_decision
          (workspace_id, decision_id, request_id, item_id, verdict_revision, snapshot_digest, claim_digest, membership_digest, evidence_digest, rule_digest,
           actor_id, recorded_at, choice, reason, previous_decision_id, decision_version, decision_digest, receipt)
         values ($1,$2,$3,$4,'r0',$5,$5,$5,$5,$5,$6,$7::timestamptz,$8,$9,null,1,$5,$10::jsonb)`,
        [workspaceId, decisionId, t.requestId, itemId, digestA, reviewer.id, recordedAtSql, choice, reason, JSON.stringify({ decisionId })],
      );
      await sql(
        'insert into log_lifecycle.vf_item_decision_current (workspace_id, request_id, item_id, decision_id, decision_version) values ($1,$2,$3,$4,1)',
        [workspaceId, t.requestId, itemId, decisionId],
      );
    };

    const decSameMs = '2026-11-11T08:00:00.456';
    await insertRawDecision(openA, 'def-A', `${decSameMs}100Z`);
    await insertRawDecision(openA, 'def-B', `${decSameMs}800Z`);
    await insertRawDecision(openA, 'def-a', `${decSameMs}400Z`);
    await insertRawDecision(openA, 'stale-A', `${decSameMs}200Z`);
    await insertRawDecision(openA, 'stale-a', `${decSameMs}700Z`);
    await insertRawDecision(openA, 'rej-item', `${decSameMs}300Z`, 'reject');
    await insertRawDecision(openA, 'rev-item', `${decSameMs}300Z`, 'confirm');
    await insertRawDecision(closedB, 'cdef-1', `${decSameMs}100Z`);
    await insertRawDecision(closedB, 'cdef-2', `${decSameMs}900Z`);
    await insertRawDecision(closedB, 'cstale-1', `${decSameMs}100Z`);
    await insertRawDecision(closedB, 'cstale-2', `${decSameMs}900Z`);

    // Publish r1 making stale-A/stale-a and cstale-1/cstale-2 stale.
    await insertRawSnap(openA, 'r1', [
      ...trickyIds.map(id => makeItem(id)),
      makeItem('def-A'),
      makeItem('def-B'),
      makeItem('def-a'),
      makeItem('stale-A', { ruleDigest: digestB }),
      makeItem('stale-a', { ruleDigest: digestB }),
      makeItem('held-item', { reviewState: 'hold' }),
      makeItem('rej-item'),
      makeItem('rev-item', { reviewKind: 'review_candidate' }),
    ], '2026-11-12T00:00:00.000Z', 'r0');

    await insertRawSnap(closedB, 'r1', [
      makeItem('cdef-1'),
      makeItem('cdef-2'),
      makeItem('cstale-1', { ruleDigest: digestB }),
      makeItem('cstale-2', { ruleDigest: digestB }),
    ], '2026-11-12T00:00:00.000Z', 'r0');
    await closeRound(closedB.roundId);

    // 1. Page through vfMyQueue (limit: 2) in both oldest and newest order.
    // Open round A has: 7 trickyIds (waitingSince = sameMsBase.123) + 2 sibling (sameMsBase.123) + 2 stale (2026-11-12) = 11 pending.
    for (const order of ['oldest', 'newest'] as const) {
      const collected: PageRow[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 20; guard++) {
        const p = okPage<QueuePage>(await queryQueue('vfMyQueue', { limit: 2, order, ...(cursor ? { cursor } : {}) }));
        expect(p.total).toBe(11);
        for (const row of p.rows) expect(row.roundPendingCount).toBe(11);
        collected.push(...p.rows);
        if (!p.nextCursor) break;
        cursor = p.nextCursor;
      }
      expect(collected).toHaveLength(11);
      // Verify no duplicates and exact JS compareKey order (same-ms ties broken by requestId ASC, itemId byte order ASC).
      const dir = order === 'newest' ? -1 : 1;
      const expectedKeys = [
        ...trickyIds.map(itemId => ({ time: Date.parse(`${sameMsBase}Z`), requestId: openA.requestId, itemId })),
        ...['sib-1', 'sib-2'].map(itemId => ({ time: Date.parse(`${sameMsBase}Z`), requestId: openASibling.requestId, itemId })),
        ...['stale-A', 'stale-a'].map(itemId => ({ time: Date.parse('2026-11-12T00:00:00.000Z'), requestId: openA.requestId, itemId })),
      ].sort((a, b) => (a.time - b.time) * dir || (a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : compareVfItemId(a, b)));

      expect(collected.map(({ requestId, itemId }) => ({ requestId, itemId })))
        .toEqual(expectedKeys.map(({ requestId, itemId }) => ({ requestId, itemId })));
      // Specifically prove the trickyIds appeared in strict C byte order (A-1, B_1, Z:9, a-1, a.1, a:1, a_1).
      expect(collected.filter(r => trickyIds.includes(r.itemId)).map(r => r.itemId)).toEqual(expectedByteOrder);
    }

    // 2. Page through vfDefects (limit: 2) in both newest and oldest order, proving sub-ms tie-breaks,
    // C byte order ('def-A' < 'def-B' < 'def-a'), modelCounts (unfiltered), reconfirm total & closedTotal.
    for (const order of ['newest', 'oldest'] as const) {
      const confirmedCollected: PageRow[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 10; guard++) {
        const p = okPage<DefectsPage>(await queryQueue('vfDefects', { limit: 2, order, ...(cursor ? { cursor } : {}) }));
        expect(p.total).toBe(5);
        expect(p.reconfirm.total).toBe(4);
        expect(p.reconfirm.closedTotal).toBe(2);
        expect(p.modelCounts).toEqual([
          { modelId: openA.modelId, modelCode: openA.modelCode, count: 3 },
          { modelId: closedB.modelId, modelCode: closedB.modelCode, count: 2 },
        ].sort((a, b) => a.modelId.localeCompare(b.modelId)));
        confirmedCollected.push(...p.rows);
        if (!p.nextCursor) break;
        cursor = p.nextCursor;
      }

      const reconfirmCollected: PageRow[] = [];
      let reconfirmCursor: string | undefined;
      for (let guard = 0; guard < 10; guard++) {
        const p = okPage<DefectsPage>(await queryQueue('vfDefects', { limit: 2, order, ...(reconfirmCursor ? { reconfirmCursor } : {}) }));
        expect(p.reconfirm.total).toBe(4);
        expect(p.reconfirm.closedTotal).toBe(2);
        reconfirmCollected.push(...p.reconfirm.rows);
        if (!p.reconfirm.nextCursor) break;
        reconfirmCursor = p.reconfirm.nextCursor;
      }

      const expectedConfirmed = [
        ...['def-A', 'def-B', 'def-a'].map(itemId => ({ requestId: openA.requestId, itemId })),
        ...['cdef-1', 'cdef-2'].map(itemId => ({ requestId: closedB.requestId, itemId })),
      ].sort((a, b) => (a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : compareVfItemId(a, b)));
      expect(confirmedCollected.map(({ requestId, itemId }) => ({ requestId, itemId }))).toEqual(expectedConfirmed);

      const expectedReconfirm = [
        ...['stale-A', 'stale-a'].map(itemId => ({ requestId: openA.requestId, itemId })),
        ...['cstale-1', 'cstale-2'].map(itemId => ({ requestId: closedB.requestId, itemId })),
      ].sort((a, b) => (a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : compareVfItemId(a, b)));
      expect(reconfirmCollected.map(({ requestId, itemId }) => ({ requestId, itemId }))).toEqual(expectedReconfirm);
    }

    // 3. Model filter keeps unfiltered modelCounts while narrowing total, reconfirm.total and closedTotal.
    const filteredOpen = okPage<DefectsPage>(await queryQueue('vfDefects', { modelId: openA.modelId, limit: 2 }));
    expect(filteredOpen.total).toBe(3);
    expect(filteredOpen.rows.map(r => r.itemId)).toEqual(['def-A', 'def-B']);
    expect(filteredOpen.reconfirm.total).toBe(2);
    expect(filteredOpen.reconfirm.closedTotal).toBe(0);
    expect(filteredOpen.modelCounts).toHaveLength(2);
  });

  it('refuses requestIds outside visible tips in readWorkspaceVfQueue closures (#3725)', async () => {
    const visibleOpen = await createTarget();
    const visibleClosed = await createTarget();
    const deniedOpen = await createTarget();
    for (const target of [visibleOpen, visibleClosed, deniedOpen]) {
      await publishViaRepo(target, [makeItem('item-1'), makeItem('item-2')], { revision: 'rev-0' });
      const decision = await decideItem(target, 'item-1');
      const followupId = randomUUID();
      const decisionSetDigest = vfDecisionSetDigest([decision]);
      await migrate.db.transaction(async tx => {
        await tx.insert(vfFollowupRequests).values({
          id: followupId, kind: 'apply', workspaceId, requestId: target.requestId,
          creationCommandId: randomUUID(), requestedByActorId: reviewer.id, verdictRevision: 'rev-0',
          creationInput: { requestId: target.requestId, verdictRevision: 'rev-0', kind: 'apply', decisionSetDigest },
          decisionSetDigest, frozenDecisions: [decision],
        });
        await tx.update(vfFollowupRequests).set({
          state: 'succeeded', attemptNo: 1, workerActorId: reviewer.id, resultDigest: digestA,
          resultOutcome: 'succeeded',
          resultResponse: { followupId, attemptNo: 1, state: 'succeeded', resultDigest: digestA },
          exportDigest: digestA, reportRef: artifact,
        }).where(eq(vfFollowupRequests.id, followupId));
      });
    }
    await closeRound(visibleClosed.roundId);
    await sql(`insert into knowledge.object_access_rule
      (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by)
      values ($1,'model',$2,'actor',$3,'deny',$3)`, [workspaceId, deniedOpen.modelId, reviewer.id]);

    const viewer = viewerOf({ workspace_id: workspaceId, actor_id: reviewer.id });
    const unknownRequestId = randomUUID();

    await runtime.db.transaction(async tx => {
      const allQueue = await readWorkspaceVfQueue(tx, viewer, { openOnly: false });
      expect(allQueue.tips.map(t => t.requestId).sort()).toEqual([visibleOpen.requestId, visibleClosed.requestId].sort());

      const okApplies = await allQueue.lastApplies([visibleOpen.requestId]);
      expect(okApplies.map(a => a.requestId)).toEqual([visibleOpen.requestId]);

      await expect(allQueue.lastApplies([deniedOpen.requestId])).rejects.toThrow(VfQueueScopeError);
      await expect(allQueue.lastApplies([deniedOpen.requestId])).rejects.toThrow(deniedOpen.requestId);
      await expect(allQueue.lastApplies([visibleOpen.requestId, deniedOpen.requestId])).rejects.toThrow(VfQueueScopeError);
      await expect(allQueue.lastApplies([unknownRequestId])).rejects.toThrow(VfQueueScopeError);

      // Mutating the returned tips array must not expand the closure's bound visible set.
      (allQueue.tips as WorkspaceVfTip[]).push({
        ...defined(allQueue.tips[0]),
        requestId: deniedOpen.requestId,
        modelId: deniedOpen.modelId,
      });
      await expect(allQueue.lastApplies([deniedOpen.requestId])).rejects.toThrow(VfQueueScopeError);
      const defects = await allQueue.defectsPage({
        modelId: undefined, periodStartMs: null, anchorMs: Date.now(), order: 'newest', limit: 50,
        afterConfirmed: null, afterReconfirm: null,
      });
      expect(defects.confirmed.map(r => r.item.requestId)).not.toContain(deniedOpen.requestId);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

    await runtime.db.transaction(async tx => {
      const openQueue = await readWorkspaceVfQueue(tx, viewer, { openOnly: true });
      expect(openQueue.tips.map(t => t.requestId)).toEqual([visibleOpen.requestId]);
      await expect(openQueue.lastApplies([visibleClosed.requestId])).rejects.toThrow(VfQueueScopeError);
      await expect(openQueue.lastApplies([visibleClosed.requestId])).rejects.toThrow(visibleClosed.requestId);
      const pending = await openQueue.pendingPage({ order: 'oldest', limit: 50, after: null });
      expect(pending.rows.map(r => r.item.requestId)).toEqual([visibleOpen.requestId]);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  it('isolates readWorkspaceVfQueue closures from mutated tip elements and viewer.workspaceId (#3725)', async () => {
    const visibleOpen = await createTarget();
    const visibleClosed = await createTarget();
    const deniedOpen = await createTarget();
    for (const target of [visibleOpen, visibleClosed, deniedOpen]) {
      await publishViaRepo(target, [makeItem('item-1'), makeItem('item-2')], { revision: 'rev-0' });
      const decision = await decideItem(target, 'item-1');
      const followupId = randomUUID();
      const decisionSetDigest = vfDecisionSetDigest([decision]);
      await migrate.db.transaction(async tx => {
        await tx.insert(vfFollowupRequests).values({
          id: followupId, kind: 'apply', workspaceId, requestId: target.requestId,
          creationCommandId: randomUUID(), requestedByActorId: reviewer.id, verdictRevision: 'rev-0',
          creationInput: { requestId: target.requestId, verdictRevision: 'rev-0', kind: 'apply', decisionSetDigest },
          decisionSetDigest, frozenDecisions: [decision],
        });
        await tx.update(vfFollowupRequests).set({
          state: 'succeeded', attemptNo: 1, workerActorId: reviewer.id, resultDigest: digestA,
          resultOutcome: 'succeeded',
          resultResponse: { followupId, attemptNo: 1, state: 'succeeded', resultDigest: digestA },
          exportDigest: digestA, reportRef: artifact,
        }).where(eq(vfFollowupRequests.id, followupId));
      });
    }
    await closeRound(visibleClosed.roundId);
    await sql(`insert into knowledge.object_access_rule
      (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by)
      values ($1,'model',$2,'actor',$3,'deny',$3)`, [workspaceId, deniedOpen.modelId, reviewer.id]);

    const otherWorkspaceId = randomUUID();
    const viewer = viewerOf({ workspace_id: workspaceId, actor_id: reviewer.id });

    await runtime.db.transaction(async tx => {
      const allQueue = await readWorkspaceVfQueue(tx, viewer, { openOnly: false });
      expect(allQueue.tips.map(t => t.requestId).sort()).toEqual([visibleOpen.requestId, visibleClosed.requestId].sort());

      for (const tip of allQueue.tips) {
        tip.requestId = deniedOpen.requestId;
        tip.verdictRevision = 'rev-tampered';
        tip.snapshotDigest = digestB;
        tip.modelId = deniedOpen.modelId;
        tip.roundStatus = 'closed';
        tip.recordedAt.setUTCFullYear(1999);
      }
      viewer.workspaceId = otherWorkspaceId;

      const defects = await allQueue.defectsPage({
        modelId: undefined, periodStartMs: null, anchorMs: Date.now(), order: 'newest', limit: 50,
        afterConfirmed: null, afterReconfirm: null,
      });
      expect(defects.confirmed.map(r => r.item.requestId).sort()).toEqual([visibleOpen.requestId, visibleClosed.requestId].sort());
      expect(defects.reconfirm).toEqual([]);
      expect(defects.modelCounts.map(m => m.modelId).sort()).toEqual([visibleOpen.modelId, visibleClosed.modelId].sort());

      const applies = await allQueue.lastApplies([visibleOpen.requestId]);
      expect(applies.map(a => a.requestId)).toEqual([visibleOpen.requestId]);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

    viewer.workspaceId = workspaceId;
    await runtime.db.transaction(async tx => {
      const openQueue = await readWorkspaceVfQueue(tx, viewer, { openOnly: true });
      const tip = defined(openQueue.tips[0]);
      tip.requestId = deniedOpen.requestId;
      tip.verdictRevision = 'rev-tampered';
      tip.snapshotDigest = digestB;
      tip.recordedAt.setUTCFullYear(1999);
      viewer.workspaceId = otherWorkspaceId;

      const pending = await openQueue.pendingPage({ order: 'oldest', limit: 50, after: null });
      expect(pending.rows.map(r => ({ requestId: r.item.requestId, itemId: r.item.itemId }))).toEqual([
        { requestId: visibleOpen.requestId, itemId: 'item-2' },
      ]);
      expect(pending.requestCounts).toEqual([{ requestId: visibleOpen.requestId, pendingCount: 1 }]);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  it('validates a defensive copy of requestIds in lastApplies against sparse holes and post-call mutation (#3725)', async () => {
    const visibleOpen = await createTarget();
    const visibleClosed = await createTarget();
    const deniedOpen = await createTarget();
    for (const target of [visibleOpen, visibleClosed, deniedOpen]) {
      await publishViaRepo(target, [makeItem('item-1')], { revision: 'rev-0' });
      const decision = await decideItem(target, 'item-1');
      const followupId = randomUUID();
      const decisionSetDigest = vfDecisionSetDigest([decision]);
      await migrate.db.transaction(async tx => {
        await tx.insert(vfFollowupRequests).values({
          id: followupId, kind: 'apply', workspaceId, requestId: target.requestId,
          creationCommandId: randomUUID(), requestedByActorId: reviewer.id, verdictRevision: 'rev-0',
          creationInput: { requestId: target.requestId, verdictRevision: 'rev-0', kind: 'apply', decisionSetDigest },
          decisionSetDigest, frozenDecisions: [decision],
        });
        await tx.update(vfFollowupRequests).set({
          state: 'succeeded', attemptNo: 1, workerActorId: reviewer.id, resultDigest: digestA,
          resultOutcome: 'succeeded',
          resultResponse: { followupId, attemptNo: 1, state: 'succeeded', resultDigest: digestA },
          exportDigest: digestA, reportRef: artifact,
        }).where(eq(vfFollowupRequests.id, followupId));
      });
    }
    await closeRound(visibleClosed.roundId);
    await sql(`insert into knowledge.object_access_rule
      (workspace_id, target_kind, target_id, grantee_kind, grantee_id, effect, created_by)
      values ($1,'model',$2,'actor',$3,'deny',$3)`, [workspaceId, deniedOpen.modelId, reviewer.id]);

    const viewer = viewerOf({ workspace_id: workspaceId, actor_id: reviewer.id });

    await runtime.db.transaction(async tx => {
      const allQueue = await readWorkspaceVfQueue(tx, viewer, { openOnly: false });

      const sparseWithDenied = new Array<string>(3);
      sparseWithDenied[0] = visibleOpen.requestId;
      sparseWithDenied[2] = deniedOpen.requestId;
      expect(1 in sparseWithDenied).toBe(false);
      await expect(allQueue.lastApplies(sparseWithDenied)).rejects.toThrow(VfQueueScopeError);

      const trailingHole = new Array<string>(2);
      trailingHole[0] = visibleOpen.requestId;
      expect(1 in trailingHole).toBe(false);
      await expect(allQueue.lastApplies(trailingHole)).rejects.toThrow(VfQueueScopeError);

      const explicitUndefined = [visibleOpen.requestId, undefined as unknown as string];
      await expect(allQueue.lastApplies(explicitUndefined)).rejects.toThrow(VfQueueScopeError);

      const callerIds = [visibleOpen.requestId];
      const pendingApplies = allQueue.lastApplies(callerIds);
      callerIds[0] = deniedOpen.requestId;
      callerIds.push(visibleClosed.requestId);
      const applies = await pendingApplies;
      expect(applies.map(a => a.requestId)).toEqual([visibleOpen.requestId]);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  describe('waiting_since single-writer trigger spec (#3727)', () => {
    const rootAt = '2026-11-02T00:00:00.000Z';
    const parentAt = '2026-11-01T00:00:00.000Z';
    const tipAt = '2026-11-03T00:00:00.000Z';

    async function publishChainViaTrigger(
      t: Target,
      chain: readonly { revision: string; recordedAtSql: string; snapshotDigest?: string; items: VfReviewItem[] }[],
      initialPredecessor?: string,
    ) {
      await sql(`
        create or replace function log_lifecycle._test_vf_snap_ts_3727() returns trigger language plpgsql as $$
        declare override_ts text;
        begin
          override_ts := nullif(current_setting('app.test_vf_snap_ts', true), '');
          if override_ts is not null then
            NEW.recorded_at := override_ts::timestamptz;
          end if;
          return NEW;
        end $$;
        drop trigger if exists _test_vf_snap_ts_3727 on log_lifecycle.vf_review_snapshot;
        create trigger _test_vf_snap_ts_3727
          before insert on log_lifecycle.vf_review_snapshot
          for each row execute function log_lifecycle._test_vf_snap_ts_3727();
      `);
      try {
        let predecessor = initialPredecessor;
        for (const snap of chain) {
          const followupId = predecessor ? await createRemergeFollowup(t, predecessor) : undefined;
          await runtime.db.transaction(async tx => {
            await tx.execute(drizzleSql`select set_config('app.test_vf_snap_ts', ${snap.recordedAtSql}, true)`);
            await insertVfReviewSnapshot(
              tx,
              {
                workspaceId, requestId: t.requestId, attemptId: t.attemptId,
                ...(predecessor && followupId ? { predecessorVerdictRevision: predecessor, followupId } : {}),
              },
              { schemaVersion: 1, verdictRevision: snap.revision, snapshotDigest: snap.snapshotDigest ?? digestA, items: snap.items },
              digestA,
            );
          });
          predecessor = snap.revision;
        }
      } finally {
        await sql('drop trigger if exists _test_vf_snap_ts_3727 on log_lifecycle.vf_review_snapshot');
        await sql('drop function if exists log_lifecycle._test_vf_snap_ts_3727()');
      }
    }

    async function readWaitingSinceIso(requestId: string, revision: string, itemId: string) {
      const { rows } = await sql(
        'select waiting_since from log_lifecycle.vf_review_item where workspace_id = $1 and request_id = $2 and verdict_revision = $3 and item_id = $4',
        [workspaceId, requestId, revision, itemId],
      );
      return new Date(defined(rows[0]).waiting_since as string | Date).toISOString();
    }

    it.each(['snapshotDigest', 'claimDigest', 'membershipDigest', 'evidenceDigest', 'ruleDigest'] as const)(
      'starts again when %s changes, even if the same binding appeared earlier',
      async field => {
        const t = await createTarget();
        await publishChainViaTrigger(t, [
          { revision: 'root', recordedAtSql: rootAt, items: [makeItem('a')] },
          {
            revision: 'parent',
            recordedAtSql: parentAt,
            snapshotDigest: field === 'snapshotDigest' ? digestB : digestA,
            items: [makeItem('a', field === 'snapshotDigest' ? {} : { [field]: digestB })],
          },
          { revision: 'tip', recordedAtSql: tipAt, items: [makeItem('a')] },
        ]);
        expect(await readWaitingSinceIso(t.requestId, 'tip', 'a')).toBe(tipAt);
      },
    );

    it('keeps a binding across revisions and follows chain order instead of timestamps', async () => {
      const t = await createTarget();
      await publishChainViaTrigger(t, [
        { revision: 'root', recordedAtSql: rootAt, items: [makeItem('a')] },
        { revision: 'parent', recordedAtSql: parentAt, items: [makeItem('a')] },
        { revision: 'tip', recordedAtSql: tipAt, items: [makeItem('a')] },
      ]);
      expect(await readWaitingSinceIso(t.requestId, 'tip', 'a')).toBe(rootAt);
    });

    it.each([
      { name: 'hold', parentItems: () => [makeItem('a', { reviewState: 'hold' })] },
      { name: 'missing item', parentItems: () => [makeItem('other')] },
    ])('ends the prior run at $name', async ({ parentItems }) => {
      const t = await createTarget();
      await publishChainViaTrigger(t, [
        { revision: 'root', recordedAtSql: rootAt, items: [makeItem('a')] },
        { revision: 'parent', recordedAtSql: parentAt, items: parentItems() },
        { revision: 'tip', recordedAtSql: tipAt, items: [makeItem('a')] },
      ]);
      expect(await readWaitingSinceIso(t.requestId, 'tip', 'a')).toBe(tipAt);
    });

    it('starts the new binding run for an item whose previous confirmation went stale', async () => {
      const t = await createTarget();
      await publishChainViaTrigger(t, [
        { revision: 'root', recordedAtSql: rootAt, items: [makeItem('a')] },
      ]);
      await decideItem(t, 'a', { revision: 'root', recordedAt: new Date(rootAt) });
      const changed = makeItem('a', { ruleDigest: digestB });
      await publishChainViaTrigger(t, [
        { revision: 'parent', recordedAtSql: parentAt, items: [changed] },
        { revision: 'tip', recordedAtSql: tipAt, items: [changed] },
      ], 'root');
      const confirm = {
        ...baseDigests, itemId: 'a', verdictRevision: 'root',
        decisionId: 'd', decisionVersion: 1, decisionDigest: 'd', choice: 'confirm' as const,
      };
      expect(deriveVfReviewItem(changed, { verdictRevision: 'tip', snapshotDigest: digestA }, confirm, 'open'))
        .toMatchObject({ pending: true, waitingReason: 'binding_changed' });
      expect(await readWaitingSinceIso(t.requestId, 'tip', 'a')).toBe(parentAt);
    });

    it('starts a fresh waiting_since for a hold item or when no predecessor exists', async () => {
      const tNoPred = await createTarget();
      await publishChainViaTrigger(tNoPred, [
        { revision: 'tip', recordedAtSql: tipAt, items: [makeItem('a')] },
      ]);
      expect(await readWaitingSinceIso(tNoPred.requestId, 'tip', 'a')).toBe(tipAt);

      const tHold = await createTarget();
      await publishChainViaTrigger(tHold, [
        { revision: 'root', recordedAtSql: rootAt, items: [makeItem('a')] },
        { revision: 'parent', recordedAtSql: parentAt, items: [makeItem('a')] },
        { revision: 'tip', recordedAtSql: tipAt, items: [makeItem('a', { reviewState: 'hold' })] },
      ]);
      expect(await readWaitingSinceIso(tHold.requestId, 'tip', 'a')).toBe(tipAt);
    });
  });
});
