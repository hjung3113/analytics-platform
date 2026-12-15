import { evidenceStateRows } from '../domain/evidence-states.js';
import type { SampleSet } from '../domain/sample-set.js';
import { projectWorkerSummary, type WorkerSummaryProjection } from '../domain/worker-summary-projection.js';
import { type Viewer, ref } from '../../log-knowledge/index.js';
import { requestVisibleSql, roundVisibleSql, attemptVisibleSql } from './access-visibility.js';
// Read side of the validation request queue (#1445 d). These reads are the ROUND requests': every list and detail joins the round, so a
// request whose subject is a suite run item (#1479, no round) is never listed or opened here; its run is read through log-datasets.
// Every read filters by the session workspace; an unknown or foreign
// id answers null (the dispatch has no `not_found` outcome). List responses expose `hasExcerpt` only: the excerpt body is
// read by `readExcerpt` alone, which the endpoint gates on the source owner's right and audits per read.

import { and, asc, count, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { equipmentModels, softwareVersions } from '../../../db/schema/knowledge.js';
import { actors } from '../../../db/schema/core.js';
import {
  developmentProjects,
  executionAttempts,
  executionRequests,
  ruleResultExcerpts,
  ruleResults,
  validationRounds,
} from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import { OPINION_GRADE_NONE, type RequestListQuery, type RuleResultListQuery } from '../domain/queue-params.js';
import { type OpinionSummary, opinionCounts, opinionSummaries, summaryOut } from './opinion-read.js';
import { type AttemptRow, type RequestRow, claimableRequestSql, getQueueSettings } from './queue-write.js';
import { isWithinRunWindow } from '../domain/run-window.js';

const q = executionRequests;
const a = executionAttempts;
const rr = ruleResults;
const requiredUnchecked = sql<number>`count(*) filter (where ${rr.required} and ${rr.result} in ('ERROR', 'NOT_CHECKED', 'SKIPPED'))::int`;
const iso = (d: Date) => d.toISOString();

// The lookback behind the «no worker claims this profile» signal, in lease periods (`leaseSeconds`, the one configured worker cadence;
// the claim poll interval is the worker's own and not stored): one period for a worker to finish or lose a run, one more to poll again.
// A request younger than the lookback is never flagged, and a profile with any attempt started inside it is not. The one place to change it.
const UNCLAIMED_PROFILE_LEASE_PERIODS = 2;
// Free-text profile refs are unbounded: beyond this many the oldest-waiting 50 are listed and the rest are omitted.
const MAX_UNCLAIMED_PROFILES = 50;

export async function readQueueStatus(tx: Tx, viewer: Viewer) {
  const { workspaceId, actorId } = viewer;
  const { runWindow, immediateLimit, engineProfiles, defaultEngineProfile, leaseSeconds } = await getQueueSettings(tx, workspaceId);
  const now = await tx.execute<{ at: Date }>(sql`select now() as at`);
  const at = new Date(String(now.rows[0]?.at));
  const withinWindow = isWithinRunWindow(runWindow, at);
  const cutoff = sql`now() - make_interval(secs => ${leaseSeconds * UNCLAIMED_PROFILE_LEASE_PERIODS})`;
  const claimed = alias(q, 'claimed_request');
  // Only visible queued requests may disclose their profile. Any recent workspace claim of the exact profile shows a worker handled it.
  const rows = await tx
    .select({ profile: sql<string>`${q.engineProfileRef}` })
    .from(q)
    .where(and(
      claimableRequestSql(workspaceId, withinWindow),
      isNotNull(q.engineProfileRef),
      // updated_at is set on registration and when a lease expires back to queued.
      sql`${q.updatedAt} <= ${cutoff}`,
      // A Round request follows its Round's access. A suite request has no knowledge parent and lifecycle never reads log-datasets,
      // so only the actor who registered the run may learn its profile (a shared reader sees no note until a design widens this).
      sql`(${roundVisibleSql(viewer, ref(q.roundId))} or (${q.suiteRunItemId} is not null and ${q.requestedByActorId} = ${actorId}))`,
      sql`not exists (
        select 1 from ${q} as claimed_request join ${a}
          on ${a.workspaceId} = ${claimed.workspaceId} and ${a.requestId} = ${claimed.id}
        where ${claimed.workspaceId} = ${workspaceId}
          and ${claimed.engineProfileRef} = ${q.engineProfileRef}
          and ${a.startedAt} >= ${cutoff}
      )`,
      // A worker busy with a long run of the profile keeps its lease alive: it is deployed, just not polling.
      sql`not exists (
        select 1 from ${q} as leased_request
        where leased_request.workspace_id = ${workspaceId}
          and leased_request.engine_profile_ref = ${q.engineProfileRef}
          and leased_request.state = 'claimed' and leased_request.lease_expires_at > now()
      )`,
    ))
    .groupBy(q.engineProfileRef)
    .orderBy(asc(sql`min(${q.updatedAt})`), asc(q.engineProfileRef))
    .limit(MAX_UNCLAIMED_PROFILES);
  return { runWindow, immediateLimit, engineProfiles, defaultEngineProfile, serverAt: at.toISOString(), withinWindow, unclaimedProfiles: rows.map(row => row.profile) };
}

export interface Page<T> {
  total: number;
  rows: T[];
}

export async function countRuleResults(tx: Tx, attemptId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(rr).where(eq(rr.attemptId, attemptId));
  return Number(row?.n ?? 0);
}

export interface RequestRowOut {
  id: string;
  roundId: string;
  projectId: string;
  modelId: string;
  modelCode: string;
  softwareLabel: string | null;
  roundSeq: number;
  engineProfileRef: string | null;
  priority: number;
  immediate: boolean;
  state: RequestRow['state'];
  attemptCount: number;
  maxAttempts: number;
  leaseExpiresAt: string | null;
  lastHeartbeatAt: string | null;
  requestedBy: { id: string; displayName: string };
  createdAt: string;
  endedAt: string | null;
  latestVerdict: AttemptRow['verdict'];
  version: string;
}

const verdictOfLatest = sql<AttemptRow['verdict']>`(select ea.verdict from log_lifecycle.execution_attempt ea where ea.request_id = ${q.id} order by ea.attempt_no desc limit 1)`;

/** The request queue, newest first, with the immediate share of the filtered set (the admin's abuse view). */
export async function listRequests(
  tx: Tx,
  workspaceId: string,
  query: RequestListQuery,
  viewer: Viewer,
): Promise<Page<RequestRowOut> & { immediateTotal: number }> {
  const who = alias(actors, 'requester');
  const p = developmentProjects;
  const where = and(
    eq(q.workspaceId, workspaceId),
    requestVisibleSql(viewer, ref(q.id)),
    query.states ? inArray(q.state, [...query.states]) : undefined,
    query.priority === undefined ? undefined : eq(q.priority, query.priority),
    query.immediate === undefined ? undefined : eq(q.immediate, query.immediate),
    query.roundId ? eq(q.roundId, query.roundId) : undefined,
    query.modelId ? eq(p.modelId, query.modelId) : undefined,
    query.from ? sql`${q.createdAt} >= ${query.from}` : undefined,
    query.to ? sql`${q.createdAt} < ${query.to}` : undefined,
  );
  const base = tx
    .select({ request: q, projectId: validationRounds.projectId, modelId: p.modelId, modelCode: sql<string>`(select m.code from ${equipmentModels} m where m.workspace_id = ${q.workspaceId} and m.id = ${developmentProjects.modelId})`, softwareLabel: sql<string | null>`(select s.version_label from ${softwareVersions} s where s.workspace_id = ${q.workspaceId} and s.id = ${validationRounds.ownerSoftwareId})`, roundSeq: validationRounds.seq, requesterName: who.displayName, latestVerdict: verdictOfLatest })
    .from(q)
    .innerJoin(validationRounds, and(eq(validationRounds.workspaceId, q.workspaceId), eq(validationRounds.id, q.roundId)))
    .innerJoin(p, and(eq(p.workspaceId, validationRounds.workspaceId), eq(p.id, validationRounds.projectId)))
    .leftJoin(who, and(eq(who.id, q.requestedByActorId), eq(who.workspaceId, q.workspaceId)))
    .where(where);
  const rows = await base
    .orderBy(desc(q.createdAt), desc(q.id))
    .limit(query.pageSize)
    .offset(query.page * query.pageSize);
  const [totals] = await tx
    .select({ n: count(), imm: sql<number>`count(*) filter (where ${q.immediate})::int` })
    .from(q)
    .innerJoin(validationRounds, and(eq(validationRounds.workspaceId, q.workspaceId), eq(validationRounds.id, q.roundId)))
    .innerJoin(p, and(eq(p.workspaceId, validationRounds.workspaceId), eq(p.id, validationRounds.projectId)))
    .where(where);
  return {
    total: Number(totals?.n ?? 0),
    immediateTotal: Number(totals?.imm ?? 0),
    rows: rows.map((r) => ({
      id: r.request.id,
      roundId: r.request.roundId as string, // the inner join on the round: a suite subject has none and never appears here
      projectId: r.projectId,
      modelId: r.modelId,
      modelCode: r.modelCode, softwareLabel: r.softwareLabel, roundSeq: r.roundSeq,
      engineProfileRef: r.request.engineProfileRef,
      priority: r.request.priority,
      immediate: r.request.immediate,
      state: r.request.state,
      attemptCount: r.request.attemptCount,
      maxAttempts: r.request.maxAttempts,
      leaseExpiresAt: r.request.leaseExpiresAt ? iso(r.request.leaseExpiresAt) : null,
      lastHeartbeatAt: r.request.lastHeartbeatAt ? iso(r.request.lastHeartbeatAt) : null,
      requestedBy: { id: r.request.requestedByActorId, displayName: r.requesterName ?? '' },
      createdAt: iso(r.request.createdAt),
      endedAt: r.request.endedAt ? iso(r.request.endedAt) : null,
      latestVerdict: r.latestVerdict,
      version: String(r.request.rowVersion),
    })),
  };
}

export interface AttemptOut extends WorkerSummaryProjection {
  id: string;
  attemptNo: number;
  workerActorId: string;
  startedAt: string;
  endedAt: string | null;
  outcome: AttemptRow['outcome'];
  executorVersion: string | null;
  executorDigest: string | null;
  ruleSetRevision: string | null;
  inputManifestDigest: string;
  /** The worker's manifest equals the request's; false = the verdict is `incomplete`. */
  manifestMatches: boolean;
  resultDigest: string | null;
  verdict: AttemptRow['verdict'];
  ruleCount: number;
  requiredUnchecked: number;
  /** Rule results by result value, e.g. `{ PASS: 8, FAIL: 1 }`. */
  counts: Record<string, number>;
  /** Opinion rows stored for this attempt (#1778); 0 = the screen shows no opinion UI. Never read by the verdict. */
  opinionCount: number;
}

export interface RequestDetail extends RequestRowOut {
  requestDigest: string;
  cancelReason: string | null;
  round: { id: string; seq: number; status: string; sampleManifestDigest: string; sourceOwner: string };
  attempts: AttemptOut[];
}

/** Project counts for selected successful attempts under the same request visibility as detail. */
export async function readCompletedRequiredUnchecked(tx: Tx, viewer: Viewer, attemptIds: string[]): Promise<Map<string, {
  attemptId: string;
  requestId: string;
  count: number;
}>> {
  if (attemptIds.length === 0) return new Map();
  // Start from admitted attempts so a successful attempt with no rule rows still proves a zero.
  const rows = await tx
    .select({ attemptId: a.id, requestId: a.requestId, count: requiredUnchecked })
    .from(a)
    .leftJoin(rr, and(eq(rr.workspaceId, a.workspaceId), eq(rr.attemptId, a.id)))
    .where(and(
      eq(a.workspaceId, viewer.workspaceId),
      inArray(a.id, attemptIds),
      eq(a.outcome, 'succeeded'),
      requestVisibleSql(viewer, ref(a.requestId)),
    ))
    .groupBy(a.id, a.requestId);
  return new Map(rows.map(row => [row.attemptId, row]));
}

export async function getRequestDetail(tx: Tx, workspaceId: string, requestId: string, viewer: Viewer): Promise<RequestDetail | null> {
  const list = await listRequestsById(tx, workspaceId, requestId, viewer);
  if (!list) return null;
  const [roundRow] = await tx
    .select()
    .from(validationRounds)
    .where(and(eq(validationRounds.workspaceId, workspaceId), eq(validationRounds.id, list.request.roundId as string)));
  if (!roundRow) return null;
  const attempts = await tx
    .select()
    .from(a)
    .where(and(eq(a.workspaceId, workspaceId), eq(a.requestId, requestId)))
    .orderBy(a.attemptNo);
  const tallies = await tx
    .select({ attemptId: rr.attemptId, result: rr.result, n: count(), unchecked: requiredUnchecked })
    .from(rr)
    .innerJoin(a, and(eq(a.workspaceId, rr.workspaceId), eq(a.id, rr.attemptId)))
    .where(and(eq(rr.workspaceId, workspaceId), eq(a.requestId, requestId)))
    .groupBy(rr.attemptId, rr.result);
  const opinionByAttempt = await opinionCounts(tx, workspaceId, requestId);
  const sourceOwner = (roundRow.sampleSet as { sourceOwner?: string }).sourceOwner ?? '';
  return {
    ...list.row,
    requestDigest: list.request.requestDigest,
    cancelReason: list.request.cancelReason,
    round: { id: roundRow.id, seq: roundRow.seq, status: roundRow.status, sampleManifestDigest: roundRow.sampleManifestDigest, sourceOwner },
    attempts: attempts.map((x) => {
      const mine = tallies.filter((t) => t.attemptId === x.id);
      return {
        id: x.id,
        attemptNo: x.attemptNo,
        workerActorId: x.workerActorId,
        startedAt: iso(x.startedAt),
        endedAt: x.endedAt ? iso(x.endedAt) : null,
        outcome: x.outcome,
        executorVersion: x.executorVersion,
        executorDigest: x.executorDigest,
        ruleSetRevision: x.ruleSetRevision,
        inputManifestDigest: x.inputManifestDigest,
        manifestMatches: x.inputManifestDigest === roundRow.sampleManifestDigest,
        resultDigest: x.resultDigest,
        verdict: x.verdict,
        requiredUnchecked: mine.reduce((s, t) => s + Number(t.unchecked), 0),
        ruleCount: mine.reduce((s, t) => s + Number(t.n), 0),
        counts: Object.fromEntries(mine.map((t) => [t.result, Number(t.n)])),
        opinionCount: opinionByAttempt.get(x.id) ?? 0,
        ...projectWorkerSummary(x.workerSummary),
      };
    }),
  };
}

async function listRequestsById(tx: Tx, workspaceId: string, requestId: string, viewer: Viewer) {
  const who = alias(actors, 'requester');
  const [found] = await tx
    .select({ request: q, projectId: validationRounds.projectId, modelId: developmentProjects.modelId, modelCode: sql<string>`(select m.code from ${equipmentModels} m where m.workspace_id = ${q.workspaceId} and m.id = ${developmentProjects.modelId})`, softwareLabel: sql<string | null>`(select s.version_label from ${softwareVersions} s where s.workspace_id = ${q.workspaceId} and s.id = ${validationRounds.ownerSoftwareId})`, roundSeq: validationRounds.seq, requesterName: who.displayName, latestVerdict: verdictOfLatest })
    .from(q)
    .innerJoin(validationRounds, and(eq(validationRounds.workspaceId, q.workspaceId), eq(validationRounds.id, q.roundId)))
    .innerJoin(developmentProjects, and(eq(developmentProjects.workspaceId, validationRounds.workspaceId), eq(developmentProjects.id, validationRounds.projectId)))
    .leftJoin(who, and(eq(who.id, q.requestedByActorId), eq(who.workspaceId, q.workspaceId)))
    .where(and(eq(q.workspaceId, workspaceId), eq(q.id, requestId), requestVisibleSql(viewer, ref(q.id))))
    .limit(1);
  if (!found) return null;
  const r = found.request;
  const row: RequestRowOut = {
    id: r.id,
    roundId: r.roundId as string, // the inner join on the round guarantees it
    projectId: found.projectId,
    modelId: found.modelId,
    modelCode: found.modelCode, softwareLabel: found.softwareLabel, roundSeq: found.roundSeq,
    engineProfileRef: r.engineProfileRef,
    priority: r.priority,
    immediate: r.immediate,
    state: r.state,
    attemptCount: r.attemptCount,
    maxAttempts: r.maxAttempts,
    leaseExpiresAt: r.leaseExpiresAt ? iso(r.leaseExpiresAt) : null,
    lastHeartbeatAt: r.lastHeartbeatAt ? iso(r.lastHeartbeatAt) : null,
    requestedBy: { id: r.requestedByActorId, displayName: found.requesterName ?? '' },
    createdAt: iso(r.createdAt),
    endedAt: r.endedAt ? iso(r.endedAt) : null,
    latestVerdict: found.latestVerdict,
    version: String(r.rowVersion),
  };
  return { request: r, row };
}

export interface RuleResultOut {
  id: string;
  ruleId: string;
  result: (typeof rr.$inferSelect)['result'];
  required: boolean;
  expected: string | null;
  observed: string | null;
  /** `[{ fileRef, line, fileSha256, hasExcerpt }]`: the body of an excerpt is never here. */
  evidence: (typeof rr.$inferSelect)['evidence'];
  hasExcerpt: boolean;
  /** The latest opinion of the linked item (#1778); `null` when there is none. A separate axis: `result` and `required` never change with it. */
  opinion: OpinionSummary | null;
}

/** `opinionGrade`: the grade of the item's latest opinion, or `none` for no opinion at all. Never touches `result`. */
function opinionGradeFilter(grade: string | undefined) {
  if (grade === undefined) return undefined;
  if (grade === OPINION_GRADE_NONE) return sql`not exists (select 1 from log_lifecycle.attempt_opinion fo where fo.rule_result_id = ${rr.id})`;
  return sql`(select fo.grade from log_lifecycle.attempt_opinion fo where fo.rule_result_id = ${rr.id} order by fo.created_at desc, fo.id desc limit 1) = ${grade}`;
}

/** The rule results of one attempt (server page, filter by result / required), rule id order. */
export async function listRuleResults(tx: Tx, workspaceId: string, query: RuleResultListQuery, viewer: Viewer): Promise<Page<RuleResultOut>> {
  const [owner] = await tx
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.workspaceId, workspaceId), eq(a.id, query.attemptId), attemptVisibleSql(viewer, ref(a.id))));
  if (!owner) return { total: 0, rows: [] };
  const where = and(
    eq(rr.workspaceId, workspaceId),
    eq(rr.attemptId, query.attemptId),
    query.results ? inArray(rr.result, [...query.results]) : undefined,
    query.required === undefined ? undefined : eq(rr.required, query.required),
    opinionGradeFilter(query.opinionGrade),
  );
  const sortColumns = { ruleId: rr.ruleId, result: rr.result, required: rr.required };
  const order = query.sorting.map((s) => (s.desc ? desc : asc)(sortColumns[s.id as keyof typeof sortColumns]));
  const rows = await tx.select().from(rr).where(where).orderBy(...order, asc(rr.id)).limit(query.pageSize).offset(query.page * query.pageSize);
  const [totalRow] = await tx.select({ n: count() }).from(rr).where(where);
  const summaries = await opinionSummaries(tx, workspaceId, query.attemptId, rows.map((r) => r.id));
  // The scale (for labels) is read only when some row on this page has an opinion: with none, no extra statement runs.
  const scale = summaries.size > 0 ? (await getQueueSettings(tx, workspaceId)).opinionScale : null;
  return {
    total: Number(totalRow?.n ?? 0),
    rows: rows.map((r) => ({
      id: r.id,
      ruleId: r.ruleId,
      result: r.result,
      required: r.required,
      expected: r.expected,
      observed: r.observed,
      evidence: r.evidence,
      hasExcerpt: Array.isArray(r.evidence) && r.evidence.some((e) => e.hasExcerpt === true),
      opinion: (() => {
        const s = summaries.get(r.id);
        return s && scale ? summaryOut(scale, s) : null;
      })(),
    })),
  };
}

export interface ExcerptTarget {
  attemptId: string;
  requestId: string;
  sourceOwner: string;
}

/** The chain rule result -> attempt -> request -> round for the source owner of an excerpt; null when not in the workspace. */
export async function excerptTarget(tx: Tx, workspaceId: string, ruleResultId: string, viewer: Viewer): Promise<ExcerptTarget | null> {
  const [row] = await tx
    .select({ attemptId: rr.attemptId, requestId: a.requestId, sampleSet: validationRounds.sampleSet })
    .from(rr)
    .innerJoin(a, and(eq(a.workspaceId, rr.workspaceId), eq(a.id, rr.attemptId)))
    .innerJoin(q, and(eq(q.workspaceId, a.workspaceId), eq(q.id, a.requestId)))
    .innerJoin(validationRounds, and(eq(validationRounds.workspaceId, q.workspaceId), eq(validationRounds.id, q.roundId)))
    .where(and(eq(rr.workspaceId, workspaceId), eq(rr.id, ruleResultId), roundVisibleSql(viewer, ref(validationRounds.id))));
  if (!row) return null;
  return { attemptId: row.attemptId, requestId: row.requestId, sourceOwner: (row.sampleSet as { sourceOwner?: string }).sourceOwner ?? '' };
}

/** The excerpt row of one evidence entry: the text, or `deleted: true` once the retention purge removed it; null = none stored. */
export async function readExcerpt(
  tx: Tx,
  workspaceId: string,
  ruleResultId: string,
  evidenceIndex: number,
): Promise<{ excerpt: string | null; deleted: boolean } | null> {
  const [row] = await tx
    .select({ excerpt: ruleResultExcerpts.excerpt, deletedAt: ruleResultExcerpts.deletedAt })
    .from(ruleResultExcerpts)
    .where(
      and(
        eq(ruleResultExcerpts.workspaceId, workspaceId),
        eq(ruleResultExcerpts.ruleResultId, ruleResultId),
        eq(ruleResultExcerpts.evidenceIndex, evidenceIndex),
      ),
    );
  if (!row) return null;
  return row.deletedAt ? { excerpt: null, deleted: true } : { excerpt: row.excerpt, deleted: false };
}

/** Visibility is checked again here; denied callers never query excerpt storage or learn erasure metadata. */
export async function readEvidenceStates(tx: Tx, workspaceId: string, ruleResultId: string, viewer: Viewer, allowed: boolean) {
  const [row] = await tx
    .select({ evidence: rr.evidence, sampleSet: validationRounds.sampleSet })
    .from(rr)
    .innerJoin(a, and(eq(a.workspaceId, rr.workspaceId), eq(a.id, rr.attemptId)))
    .innerJoin(q, and(eq(q.workspaceId, a.workspaceId), eq(q.id, a.requestId)))
    .innerJoin(validationRounds, and(eq(validationRounds.workspaceId, q.workspaceId), eq(validationRounds.id, q.roundId)))
    .where(and(eq(rr.workspaceId, workspaceId), eq(rr.id, ruleResultId), roundVisibleSql(viewer, ref(validationRounds.id))));
  if (!row) return null;
  const metadata = allowed ? await tx
    .select({ evidenceIndex: ruleResultExcerpts.evidenceIndex, deletedAt: ruleResultExcerpts.deletedAt })
    .from(ruleResultExcerpts)
    .where(and(eq(ruleResultExcerpts.workspaceId, workspaceId), eq(ruleResultExcerpts.ruleResultId, ruleResultId))) : [];
  return { rows: evidenceStateRows(ruleResultId, row.evidence, (row.sampleSet as SampleSet).files, allowed, metadata) };
}
