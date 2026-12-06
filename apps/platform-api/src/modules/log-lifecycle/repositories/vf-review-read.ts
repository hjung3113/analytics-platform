import { and, asc, desc, eq, inArray, sql, type SQLWrapper } from 'drizzle-orm';

import { actors } from '../../../db/schema/core.js';
import { equipmentModels, softwareVersions } from '../../../db/schema/knowledge.js';
import {
  developmentProjects as projects, executionAttempts as attempts, executionRequests as requests,
  ruleResults, validationRounds as rounds, vfItemDecisionCurrent as pointers, vfItemDecisions as decisions,
  vfFollowupRequests as followups, vfReviewItems as items, vfReviewSnapshots as snapshots,
} from '../../../db/schema/log-lifecycle.js';
import type { DrizzleTx, Tx } from '../../../db/tx.js';
import { ref, type Viewer } from '../../log-knowledge/index.js';
import type { VfDecisionInput } from '../domain/vf-item-decision.js';
import type { VfReviewItem } from '../domain/vf-review-snapshot.js';
import { attemptVisibleSql, requestVisibleSql, roundVisibleSql } from './access-visibility.js';
import {
  vfConfirmCandidateSql, vfConfirmedDefectSql, vfKeysetAfterSql, vfOrderBySql, vfPendingSql,
  vfStaleReconfirmEligibleSql, vfUtcMsParamSql, vfUtcMsSql, type VfKeysetAfter, type VfQueueOrder,
  type VfSqlDecisionRefs, type VfSqlItemRefs,
} from './vf-review-predicates.js';

type VfAttemptTarget = { roundId: string; requestId: string; attemptId: string };

export async function readVfAttemptTarget(tx: Tx, viewer: Viewer, target: VfAttemptTarget) {
  const modelId = sql<string>`coalesce(${rounds.ownerModelId}, ${projects.modelId})`;
  const [row] = await tx.select({
    projectId: rounds.projectId, modelId: equipmentModels.id, modelCode: equipmentModels.code,
    softwareLabel: softwareVersions.versionLabel, roundSeq: rounds.seq, roundStatus: rounds.status,
  }).from(attempts)
    .innerJoin(requests, and(eq(requests.workspaceId, attempts.workspaceId), eq(requests.id, attempts.requestId)))
    .innerJoin(rounds, and(eq(rounds.workspaceId, requests.workspaceId), eq(rounds.id, requests.roundId)))
    .innerJoin(projects, and(eq(projects.workspaceId, rounds.workspaceId), eq(projects.id, rounds.projectId)))
    .innerJoin(equipmentModels, and(eq(equipmentModels.workspaceId, rounds.workspaceId), eq(equipmentModels.id, modelId)))
    .leftJoin(softwareVersions, and(eq(softwareVersions.workspaceId, rounds.workspaceId), eq(softwareVersions.id, rounds.ownerSoftwareId)))
    .where(and(eq(attempts.workspaceId, viewer.workspaceId), eq(attempts.id, target.attemptId),
      eq(requests.id, target.requestId), eq(rounds.id, target.roundId), roundVisibleSql(viewer, ref(rounds.id))));
  return row ?? null;
}

const classification = {
  itemId: items.itemId, itemKind: items.itemKind, reviewKind: items.reviewKind, reviewState: items.reviewState,
  claimDigest: items.claimDigest, membershipDigest: items.membershipDigest,
  evidenceDigest: items.evidenceDigest, ruleDigest: items.ruleDigest,
  verdictRevision: items.verdictRevision,
};

export function readCurrentVfItems(tx: Tx, viewer: Viewer, requestId: string, revision: string) {
  return tx.select(classification).from(items).where(and(
    eq(items.workspaceId, viewer.workspaceId), eq(items.requestId, requestId), eq(items.verdictRevision, revision),
    requestVisibleSql(viewer, ref(items.requestId)),
  ));
}

/** Missing pointers use their most recent classification on the predecessor chain, even if it postdates the decision. */
export function readMissingVfItems(tx: Tx, viewer: Viewer, requestId: string, revision: string) {
  const chain = sql`(
    with recursive chain as (
      select s.verdict_revision, s.predecessor_verdict_revision, 0 as distance
      from log_lifecycle.vf_review_snapshot s
      where s.workspace_id = ${viewer.workspaceId} and s.request_id = ${requestId} and s.verdict_revision = ${revision}
      union all
      select parent.verdict_revision, parent.predecessor_verdict_revision, child.distance + 1
      from log_lifecycle.vf_review_snapshot parent
      join chain child on child.predecessor_verdict_revision = parent.verdict_revision
      where parent.workspace_id = ${viewer.workspaceId} and parent.request_id = ${requestId}
    )
    select verdict_revision, distance from chain where distance > 0
  ) as prior`;
  return tx.selectDistinctOn([items.itemId], classification).from(pointers)
    .innerJoin(items, and(eq(items.workspaceId, pointers.workspaceId), eq(items.requestId, pointers.requestId), eq(items.itemId, pointers.itemId)))
    .innerJoin(chain, sql`prior.verdict_revision = ${items.verdictRevision}`)
    .where(and(eq(pointers.workspaceId, viewer.workspaceId), eq(pointers.requestId, requestId),
      requestVisibleSql(viewer, ref(pointers.requestId)),
      sql`not exists (
        select 1 from log_lifecycle.vf_review_item current_item
        where current_item.workspace_id = ${pointers.workspaceId} and current_item.request_id = ${pointers.requestId}
          and current_item.verdict_revision = ${revision} and current_item.item_id = ${pointers.itemId}
      )`))
    .orderBy(asc(items.itemId), sql`prior.distance`);
}

export async function readVfItemDetail(tx: Tx, viewer: Viewer, key: { requestId: string; verdictRevision: string; itemId: string }) {
  const [row] = await tx.select({ item: items, snapshotDigest: snapshots.snapshotDigest, attemptId: snapshots.attemptId })
    .from(items).innerJoin(snapshots, and(eq(snapshots.workspaceId, items.workspaceId), eq(snapshots.requestId, items.requestId),
      eq(snapshots.verdictRevision, items.verdictRevision)))
    .where(and(eq(items.workspaceId, viewer.workspaceId), eq(items.requestId, key.requestId),
      eq(items.verdictRevision, key.verdictRevision), eq(items.itemId, key.itemId), requestVisibleSql(viewer, ref(items.requestId))));
  return row ?? null;
}

export async function readVfVisibleRuleLinks(tx: Tx, viewer: Viewer, attemptId: string, links: string[]) {
  if (links.length === 0) return [];
  const visible = await tx.select({ id: ruleResults.id }).from(ruleResults).where(and(
    eq(ruleResults.workspaceId, viewer.workspaceId), eq(ruleResults.attemptId, attemptId), inArray(ruleResults.id, links),
    attemptVisibleSql(viewer, ref(ruleResults.attemptId)),
  ));
  const ids = new Set(visible.map(row => row.id));
  return links.filter(id => ids.has(id));
}

const HISTORY_LIMIT = 50;

export async function readVfDecisionHistory(tx: Tx, viewer: Viewer, requestId: string, itemId: string) {
  const rows = await tx.select({
    decisionId: decisions.decisionId, actorId: decisions.actorId, recordedAt: decisions.recordedAt,
    choice: decisions.choice, decisionVersion: decisions.decisionVersion, reason: decisions.reason,
  }).from(decisions).where(and(
    eq(decisions.workspaceId, viewer.workspaceId), eq(decisions.requestId, requestId), eq(decisions.itemId, itemId),
    requestVisibleSql(viewer, ref(decisions.requestId)),
  )).orderBy(desc(decisions.decisionVersion)).limit(HISTORY_LIMIT + 1);
  return { entries: rows.slice(0, HISTORY_LIMIT), hasMoreDecisions: rows.length > HISTORY_LIMIT };
}

export async function readVfDecisionActorNames(tx: Tx, viewer: Viewer, actorIds: string[]) {
  if (actorIds.length === 0) return new Map<string, string>();
  const rows = await tx.select({ id: actors.id, name: actors.displayName }).from(actors)
    .where(and(eq(actors.workspaceId, viewer.workspaceId), inArray(actors.id, actorIds)));
  return new Map(rows.map(row => [row.id, row.name]));
}

function vfTipSql() {
  return sql`not exists (
    select 1 from log_lifecycle.vf_review_snapshot successor
    where successor.workspace_id = ${snapshots.workspaceId} and successor.request_id = ${snapshots.requestId}
      and successor.predecessor_verdict_revision = ${snapshots.verdictRevision}
  )`;
}

function inVfRequests(requestId: SQLWrapper, requestIds: readonly string[]) {
  return sql`${requestId} = any(${sql.param(requestIds)}::uuid[])`;
}

/** The first statement fixes the visible requests, including time-limited ACLs, for the page's transaction. */
export function readWorkspaceVfTips(tx: DrizzleTx, viewer: Viewer, { openOnly }: { openOnly: boolean }) {
  const modelId = sql<string>`coalesce(${rounds.ownerModelId}, ${projects.modelId})`;
  return tx.select({
    requestId: snapshots.requestId, verdictRevision: snapshots.verdictRevision, snapshotDigest: snapshots.snapshotDigest,
    recordedAt: snapshots.recordedAt, attemptId: snapshots.attemptId, roundId: rounds.id,
    roundStatus: sql<'open' | 'closed'>`${rounds.status}`,
    roundSeq: rounds.seq, projectId: projects.id, modelId: equipmentModels.id, modelCode: equipmentModels.code,
    softwareId: softwareVersions.id, softwareLabel: softwareVersions.versionLabel,
  }).from(snapshots)
    .innerJoin(requests, and(eq(requests.workspaceId, snapshots.workspaceId), eq(requests.id, snapshots.requestId)))
    .innerJoin(rounds, and(eq(rounds.workspaceId, requests.workspaceId), eq(rounds.id, requests.roundId)))
    .innerJoin(projects, and(eq(projects.workspaceId, rounds.workspaceId), eq(projects.id, rounds.projectId)))
    .innerJoin(equipmentModels, and(eq(equipmentModels.workspaceId, rounds.workspaceId), eq(equipmentModels.id, modelId)))
    .leftJoin(softwareVersions, and(eq(softwareVersions.workspaceId, rounds.workspaceId), eq(softwareVersions.id, rounds.ownerSoftwareId)))
    .where(and(eq(snapshots.workspaceId, viewer.workspaceId), roundVisibleSql(viewer, ref(rounds.id)),
      openOnly ? eq(rounds.status, 'open') : undefined, vfTipSql()));
}

export type WorkspaceVfTip = Awaited<ReturnType<typeof readWorkspaceVfTips>>[number];

export interface WorkspaceVfItemClassification {
  requestId: string;
  itemId: string;
  itemKind: VfReviewItem['itemKind'];
  reviewKind: VfReviewItem['reviewKind'];
  reviewState: VfReviewItem['reviewState'];
  claimDigest: string;
  membershipDigest: string;
  evidenceDigest: string;
  ruleDigest: string;
  verdictRevision: string;
}

export interface WorkspaceVfDecisionRow {
  decisionId: string;
  decisionVersion: number;
  decisionDigest: string;
  verdictRevision: string;
  itemId: string;
  choice: VfDecisionInput['choice'];
  reason: string;
  actorId: string;
  recordedAt: Date;
  snapshotDigest: string;
  claimDigest: string;
  membershipDigest: string;
  evidenceDigest: string;
  ruleDigest: string;
}

export interface WorkspaceVfPendingPageRow {
  item: WorkspaceVfItemClassification;
  waitingSince: Date;
  decision: WorkspaceVfDecisionRow | null;
}

export interface WorkspaceVfDefectPageRow {
  item: WorkspaceVfItemClassification;
  decision: WorkspaceVfDecisionRow;
  displayName: string | null;
}

const itemAliasRefs: VfSqlItemRefs = {
  reviewState: sql`i.review_state`,
  reviewKind: sql`i.review_kind`,
  claimDigest: sql`i.claim_digest`,
  membershipDigest: sql`i.membership_digest`,
  evidenceDigest: sql`i.evidence_digest`,
  ruleDigest: sql`i.rule_digest`,
};

const decisionAliasRefs: VfSqlDecisionRefs = {
  decisionId: sql`d.decision_id`,
  choice: sql`d.choice`,
  snapshotDigest: sql`d.snapshot_digest`,
  claimDigest: sql`d.claim_digest`,
  membershipDigest: sql`d.membership_digest`,
  evidenceDigest: sql`d.evidence_digest`,
  ruleDigest: sql`d.rule_digest`,
};

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

interface RawPendingRow {
  request_id: string;
  item_id: string;
  item_kind: VfReviewItem['itemKind'];
  review_kind: VfReviewItem['reviewKind'];
  review_state: VfReviewItem['reviewState'];
  claim_digest: string;
  membership_digest: string;
  evidence_digest: string;
  rule_digest: string;
  verdict_revision: string;
  waiting_since: Date | string;
  decision_id: string | null;
  decision_version: number | string | null;
  decision_digest: string | null;
  decision_verdict_revision: string | null;
  decision_choice: VfDecisionInput['choice'] | null;
  decision_reason: string | null;
  decision_actor_id: string | null;
  decision_recorded_at: Date | string | null;
  decision_snapshot_digest: string | null;
  decision_claim_digest: string | null;
  decision_membership_digest: string | null;
  decision_evidence_digest: string | null;
  decision_rule_digest: string | null;
}

export interface WorkspaceVfPendingKey {
  requestId: string;
  verdictRevision: string;
  itemId: string;
  waitingSince: Date;
  decisionId: string | null;
}

export async function readWorkspaceVfPendingPageAndCounts(
  tx: DrizzleTx,
  workspaceId: string,
  tips: readonly WorkspaceVfTip[],
  options: { order: VfQueueOrder; limit: number; after: VfKeysetAfter | null },
): Promise<{
  pageKeys: WorkspaceVfPendingKey[];
  requestCounts: { requestId: string; pendingCount: number }[];
}> {
  if (tips.length === 0) return { pageKeys: [], requestCounts: [] };
  const requestIds = tips.map(t => t.requestId);
  const verdictRevisions = tips.map(t => t.verdictRevision);
  const snapshotDigests = tips.map(t => t.snapshotDigest);
  const { order, limit, after } = options;
  const pageLimit = limit + 1;
  const pendingPredicate = vfPendingSql(sql`t.snapshot_digest`, itemAliasRefs, decisionAliasRefs);
  const cursorPredicate = vfKeysetAfterSql(sql`p.waiting_since`, sql`p.request_id`, sql`p.item_id`, order, after);
  const pageOrderBy = vfOrderBySql(sql`p.waiting_since`, sql`p.request_id`, sql`p.item_id`, order);
  const aggOrderBy = vfOrderBySql(sql`k."waitingSince"`, sql`k."requestId"`, sql`k."itemId"`, order);

  const result = await tx.execute(sql`
    with tips as (
      select *
      from unnest(
        ${sql.param(requestIds)}::uuid[],
        ${sql.param(verdictRevisions)}::text[],
        ${sql.param(snapshotDigests)}::text[]
      ) as t(request_id, verdict_revision, snapshot_digest)
    ),
    pending as materialized (
      select
        i.request_id,
        i.verdict_revision,
        i.item_id,
        i.waiting_since,
        d.decision_id
      from tips t
      join log_lifecycle.vf_review_item i
        on i.workspace_id = ${workspaceId}::uuid
       and i.request_id = t.request_id
       and i.verdict_revision = t.verdict_revision
      left join log_lifecycle.vf_item_decision_current ptr
        on ptr.workspace_id = i.workspace_id
       and ptr.request_id = i.request_id
       and ptr.item_id = i.item_id
      left join log_lifecycle.vf_item_decision d
        on d.workspace_id = ptr.workspace_id
       and d.decision_id = ptr.decision_id
      where ${pendingPredicate}
    ),
    page_keys as (
      select
        p.request_id as "requestId",
        p.verdict_revision as "verdictRevision",
        p.item_id as "itemId",
        p.waiting_since as "waitingSince",
        p.decision_id as "decisionId"
      from pending p
      where ${cursorPredicate}
      order by ${pageOrderBy}
      limit ${pageLimit}
    ),
    counts as (
      select p.request_id as "requestId", count(*)::int as "pendingCount"
      from pending p
      group by p.request_id
    )
    select
      coalesce((select jsonb_agg(to_jsonb(k) order by ${aggOrderBy}) from page_keys k), '[]'::jsonb) as page_keys,
      coalesce((select jsonb_agg(to_jsonb(c)) from counts c), '[]'::jsonb) as request_counts
  `);

  const row = result.rows[0] as unknown as {
    page_keys: { requestId: string; verdictRevision: string; itemId: string; waitingSince: string; decisionId: string | null }[];
    request_counts: { requestId: string; pendingCount: number }[];
  };
  return {
    pageKeys: (row?.page_keys ?? []).map(entry => ({
      requestId: entry.requestId,
      verdictRevision: entry.verdictRevision,
      itemId: entry.itemId,
      waitingSince: toDate(entry.waitingSince),
      decisionId: entry.decisionId,
    })),
    requestCounts: row?.request_counts ?? [],
  };
}

export async function readWorkspaceVfPendingItemsByKey(
  tx: DrizzleTx,
  workspaceId: string,
  keys: readonly WorkspaceVfPendingKey[],
  order: VfQueueOrder,
): Promise<WorkspaceVfPendingPageRow[]> {
  if (keys.length === 0) return [];
  const requestIds = keys.map(k => k.requestId);
  const verdictRevisions = keys.map(k => k.verdictRevision);
  const itemIds = keys.map(k => k.itemId);
  const decisionIds = keys.map(k => k.decisionId);
  const orderBy = vfOrderBySql(sql`i.waiting_since`, sql`i.request_id`, sql`i.item_id`, order);

  const result = await tx.execute(sql`
    with page_keys as (
      select *
      from unnest(
        ${sql.param(requestIds)}::uuid[],
        ${sql.param(verdictRevisions)}::text[],
        ${sql.param(itemIds)}::text[],
        ${sql.param(decisionIds)}::uuid[]
      ) as k(request_id, verdict_revision, item_id, decision_id)
    )
    select
      i.request_id,
      i.item_id,
      i.item_kind,
      i.review_kind,
      i.review_state,
      i.claim_digest,
      i.membership_digest,
      i.evidence_digest,
      i.rule_digest,
      i.verdict_revision,
      i.waiting_since,
      d.decision_id,
      d.decision_version,
      d.decision_digest,
      d.verdict_revision as decision_verdict_revision,
      d.choice as decision_choice,
      d.reason as decision_reason,
      d.actor_id as decision_actor_id,
      d.recorded_at as decision_recorded_at,
      d.snapshot_digest as decision_snapshot_digest,
      d.claim_digest as decision_claim_digest,
      d.membership_digest as decision_membership_digest,
      d.evidence_digest as decision_evidence_digest,
      d.rule_digest as decision_rule_digest
    from page_keys k
    join log_lifecycle.vf_review_item i
      on i.workspace_id = ${workspaceId}::uuid
     and i.request_id = k.request_id
     and i.verdict_revision = k.verdict_revision
     and i.item_id = k.item_id
    left join log_lifecycle.vf_item_decision d
      on d.workspace_id = ${workspaceId}::uuid
     and d.decision_id = k.decision_id
    order by ${orderBy}
  `);

  return (result.rows as unknown as RawPendingRow[]).map(row => ({
    item: {
      requestId: row.request_id,
      itemId: row.item_id,
      itemKind: row.item_kind,
      reviewKind: row.review_kind,
      reviewState: row.review_state,
      claimDigest: row.claim_digest,
      membershipDigest: row.membership_digest,
      evidenceDigest: row.evidence_digest,
      ruleDigest: row.rule_digest,
      verdictRevision: row.verdict_revision,
    },
    waitingSince: toDate(row.waiting_since),
    decision: row.decision_id ? {
      decisionId: row.decision_id,
      decisionVersion: Number(row.decision_version),
      decisionDigest: row.decision_digest as string,
      verdictRevision: row.decision_verdict_revision as string,
      itemId: row.item_id,
      choice: row.decision_choice as VfDecisionInput['choice'],
      reason: row.decision_reason as string,
      actorId: row.decision_actor_id as string,
      recordedAt: toDate(row.decision_recorded_at as Date | string),
      snapshotDigest: row.decision_snapshot_digest as string,
      claimDigest: row.decision_claim_digest as string,
      membershipDigest: row.decision_membership_digest as string,
      evidenceDigest: row.decision_evidence_digest as string,
      ruleDigest: row.decision_rule_digest as string,
    } : null,
  }));
}

interface RawDefectJsonRow {
  requestId: string;
  itemId: string;
  itemKind: VfReviewItem['itemKind'];
  reviewKind: VfReviewItem['reviewKind'];
  reviewState: VfReviewItem['reviewState'];
  claimDigest: string;
  membershipDigest: string;
  evidenceDigest: string;
  ruleDigest: string;
  verdictRevision: string;
  decisionId: string;
  decisionVersion: number | string;
  decisionDigest: string;
  decisionVerdictRevision: string;
  choice: VfDecisionInput['choice'];
  reason: string;
  actorId: string;
  recordedAt: string;
  decisionSnapshotDigest: string;
  decisionClaimDigest: string;
  decisionMembershipDigest: string;
  decisionEvidenceDigest: string;
  decisionRuleDigest: string;
  displayName: string | null;
}

function mapRawDefectRow(raw: RawDefectJsonRow): WorkspaceVfDefectPageRow {
  return {
    item: {
      requestId: raw.requestId,
      itemId: raw.itemId,
      itemKind: raw.itemKind,
      reviewKind: raw.reviewKind,
      reviewState: raw.reviewState,
      claimDigest: raw.claimDigest,
      membershipDigest: raw.membershipDigest,
      evidenceDigest: raw.evidenceDigest,
      ruleDigest: raw.ruleDigest,
      verdictRevision: raw.verdictRevision,
    },
    decision: {
      decisionId: raw.decisionId,
      decisionVersion: Number(raw.decisionVersion),
      decisionDigest: raw.decisionDigest,
      verdictRevision: raw.decisionVerdictRevision,
      itemId: raw.itemId,
      choice: raw.choice,
      reason: raw.reason,
      actorId: raw.actorId,
      recordedAt: toDate(raw.recordedAt),
      snapshotDigest: raw.decisionSnapshotDigest,
      claimDigest: raw.decisionClaimDigest,
      membershipDigest: raw.decisionMembershipDigest,
      evidenceDigest: raw.decisionEvidenceDigest,
      ruleDigest: raw.decisionRuleDigest,
    },
    displayName: raw.displayName,
  };
}

export async function readWorkspaceVfDefectsPageAndCounts(
  tx: DrizzleTx,
  workspaceId: string,
  tips: readonly WorkspaceVfTip[],
  options: {
    modelId: string | undefined;
    periodStartMs: number | null;
    anchorMs: number;
    order: VfQueueOrder;
    limit: number;
    afterConfirmed: VfKeysetAfter | null;
    afterReconfirm: VfKeysetAfter | null;
  },
): Promise<{
  confirmed: WorkspaceVfDefectPageRow[];
  reconfirm: WorkspaceVfDefectPageRow[];
  modelCounts: { modelId: string; count: number }[];
  reconfirmTotal: number;
  closedTotal: number;
}> {
  if (tips.length === 0) {
    return { confirmed: [], reconfirm: [], modelCounts: [], reconfirmTotal: 0, closedTotal: 0 };
  }
  const requestIds = tips.map(t => t.requestId);
  const verdictRevisions = tips.map(t => t.verdictRevision);
  const snapshotDigests = tips.map(t => t.snapshotDigest);
  const modelIds = tips.map(t => t.modelId);
  const roundStatuses = tips.map(t => t.roundStatus);

  const { modelId, periodStartMs, anchorMs, order, limit, afterConfirmed, afterReconfirm } = options;
  const pageLimit = limit + 1;
  const periodPredicate = periodStartMs === null
    ? sql`true`
    : sql`(${vfUtcMsSql(sql`d.recorded_at`)} >= ${vfUtcMsParamSql(periodStartMs)} and ${vfUtcMsSql(sql`d.recorded_at`)} <= ${vfUtcMsParamSql(anchorMs)})`;
  const modelPredicate = modelId === undefined ? sql`true` : sql`b.model_id = ${modelId}::uuid`;
  const confirmedCursor = vfKeysetAfterSql(sql`b.recorded_at`, sql`b.request_id`, sql`b.item_id`, order, afterConfirmed);
  const reconfirmCursor = vfKeysetAfterSql(sql`b.recorded_at`, sql`b.request_id`, sql`b.item_id`, order, afterReconfirm);
  const baseOrderBy = vfOrderBySql(sql`b.recorded_at`, sql`b.request_id`, sql`b.item_id`, order);
  const aggOrderBy = vfOrderBySql(sql`r."recordedAt"`, sql`r."requestId"`, sql`r."itemId"`, order);

  const candidateGate = vfConfirmCandidateSql(itemAliasRefs, decisionAliasRefs);
  const isConfirmedExpr = vfConfirmedDefectSql(sql`t.snapshot_digest`, itemAliasRefs, decisionAliasRefs);
  const isReconfirmExpr = vfStaleReconfirmEligibleSql(sql`t.snapshot_digest`, itemAliasRefs, decisionAliasRefs);

  const result = await tx.execute(sql`
    with tips as (
      select *
      from unnest(
        ${sql.param(requestIds)}::uuid[],
        ${sql.param(verdictRevisions)}::text[],
        ${sql.param(snapshotDigests)}::text[],
        ${sql.param(modelIds)}::uuid[],
        ${sql.param(roundStatuses)}::text[]
      ) as t(request_id, verdict_revision, snapshot_digest, model_id, round_status)
    ),
    base as materialized (
      select
        i.request_id,
        i.verdict_revision,
        i.item_id,
        t.model_id,
        t.round_status,
        d.decision_id,
        d.recorded_at,
        ${isConfirmedExpr} as is_confirmed,
        ${isReconfirmExpr} as is_reconfirm
      from tips t
      join log_lifecycle.vf_item_decision_current p
        on p.workspace_id = ${workspaceId}::uuid
       and p.request_id = t.request_id
      join log_lifecycle.vf_item_decision d
        on d.workspace_id = p.workspace_id
       and d.decision_id = p.decision_id
      join log_lifecycle.vf_review_item i
        on i.workspace_id = ${workspaceId}::uuid
       and i.request_id = t.request_id
       and i.verdict_revision = t.verdict_revision
       and i.item_id = p.item_id
      where ${candidateGate}
        and ${periodPredicate}
    ),
    confirmed_keys as (
      select b.request_id, b.verdict_revision, b.item_id, b.decision_id
      from base b
      where b.is_confirmed
        and ${modelPredicate}
        and ${confirmedCursor}
      order by ${baseOrderBy}
      limit ${pageLimit}
    ),
    reconfirm_keys as (
      select b.request_id, b.verdict_revision, b.item_id, b.decision_id
      from base b
      where b.is_reconfirm
        and ${modelPredicate}
        and ${reconfirmCursor}
      order by ${baseOrderBy}
      limit ${pageLimit}
    ),
    confirmed_rows as (
      select
        i.request_id as "requestId",
        i.item_id as "itemId",
        i.item_kind as "itemKind",
        i.review_kind as "reviewKind",
        i.review_state as "reviewState",
        i.claim_digest as "claimDigest",
        i.membership_digest as "membershipDigest",
        i.evidence_digest as "evidenceDigest",
        i.rule_digest as "ruleDigest",
        i.verdict_revision as "verdictRevision",
        d.decision_id as "decisionId",
        d.decision_version as "decisionVersion",
        d.decision_digest as "decisionDigest",
        d.verdict_revision as "decisionVerdictRevision",
        d.choice as "choice",
        d.reason as "reason",
        d.actor_id as "actorId",
        d.recorded_at as "recordedAt",
        d.snapshot_digest as "decisionSnapshotDigest",
        d.claim_digest as "decisionClaimDigest",
        d.membership_digest as "decisionMembershipDigest",
        d.evidence_digest as "decisionEvidenceDigest",
        d.rule_digest as "decisionRuleDigest",
        a.display_name as "displayName"
      from confirmed_keys k
      join log_lifecycle.vf_review_item i
        on i.workspace_id = ${workspaceId}::uuid
       and i.request_id = k.request_id
       and i.verdict_revision = k.verdict_revision
       and i.item_id = k.item_id
      join log_lifecycle.vf_item_decision d
        on d.workspace_id = ${workspaceId}::uuid
       and d.decision_id = k.decision_id
      left join core.actors a
        on a.workspace_id = d.workspace_id
       and a.id = d.actor_id
    ),
    reconfirm_rows as (
      select
        i.request_id as "requestId",
        i.item_id as "itemId",
        i.item_kind as "itemKind",
        i.review_kind as "reviewKind",
        i.review_state as "reviewState",
        i.claim_digest as "claimDigest",
        i.membership_digest as "membershipDigest",
        i.evidence_digest as "evidenceDigest",
        i.rule_digest as "ruleDigest",
        i.verdict_revision as "verdictRevision",
        d.decision_id as "decisionId",
        d.decision_version as "decisionVersion",
        d.decision_digest as "decisionDigest",
        d.verdict_revision as "decisionVerdictRevision",
        d.choice as "choice",
        d.reason as "reason",
        d.actor_id as "actorId",
        d.recorded_at as "recordedAt",
        d.snapshot_digest as "decisionSnapshotDigest",
        d.claim_digest as "decisionClaimDigest",
        d.membership_digest as "decisionMembershipDigest",
        d.evidence_digest as "decisionEvidenceDigest",
        d.rule_digest as "decisionRuleDigest",
        a.display_name as "displayName"
      from reconfirm_keys k
      join log_lifecycle.vf_review_item i
        on i.workspace_id = ${workspaceId}::uuid
       and i.request_id = k.request_id
       and i.verdict_revision = k.verdict_revision
       and i.item_id = k.item_id
      join log_lifecycle.vf_item_decision d
        on d.workspace_id = ${workspaceId}::uuid
       and d.decision_id = k.decision_id
      left join core.actors a
        on a.workspace_id = d.workspace_id
       and a.id = d.actor_id
    ),
    model_counts as (
      select b.model_id as "modelId", count(*)::int as count
      from base b
      where b.is_confirmed
      group by b.model_id
    ),
    reconfirm_agg as (
      select
        count(*)::int as total,
        count(*) filter (where b.round_status = 'closed')::int as closed_total
      from base b
      where b.is_reconfirm
        and ${modelPredicate}
    )
    select
      coalesce((select jsonb_agg(to_jsonb(r) order by ${aggOrderBy}) from confirmed_rows r), '[]'::jsonb) as confirmed_rows,
      coalesce((select jsonb_agg(to_jsonb(r) order by ${aggOrderBy}) from reconfirm_rows r), '[]'::jsonb) as reconfirm_rows,
      coalesce((select jsonb_agg(to_jsonb(m)) from model_counts m), '[]'::jsonb) as model_counts,
      (select total from reconfirm_agg) as reconfirm_total,
      (select closed_total from reconfirm_agg) as closed_total
  `);

  const row = result.rows[0] as unknown as {
    confirmed_rows: RawDefectJsonRow[];
    reconfirm_rows: RawDefectJsonRow[];
    model_counts: { modelId: string; count: number }[];
    reconfirm_total: number;
    closed_total: number;
  };
  return {
    confirmed: (row?.confirmed_rows ?? []).map(mapRawDefectRow),
    reconfirm: (row?.reconfirm_rows ?? []).map(mapRawDefectRow),
    modelCounts: row?.model_counts ?? [],
    reconfirmTotal: Number(row?.reconfirm_total ?? 0),
    closedTotal: Number(row?.closed_total ?? 0),
  };
}

export function readWorkspaceVfLastApplies(tx: DrizzleTx, workspaceId: string, requestIds: readonly string[]) {
  if (requestIds.length === 0) return Promise.resolve([]);
  return tx.selectDistinctOn([followups.requestId], {
    requestId: followups.requestId, frozenDecisions: followups.frozenDecisions,
  }).from(followups).where(and(
    eq(followups.workspaceId, workspaceId), inVfRequests(followups.requestId, requestIds),
    eq(followups.kind, 'apply'), eq(followups.state, 'succeeded'),
  )).orderBy(asc(followups.requestId), desc(followups.createdAt), desc(followups.id));
}
