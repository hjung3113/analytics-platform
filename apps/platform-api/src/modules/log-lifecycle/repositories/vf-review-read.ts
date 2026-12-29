import type { VfDecisionClass, VfReviewKind } from '@ap/feature-shared';
import { and, asc, desc, eq, inArray, sql, type SQLWrapper } from 'drizzle-orm';

import { actors } from '../../../db/schema/core.js';
import { equipmentModels, softwareVersions } from '../../../db/schema/knowledge.js';
import {
  developmentProjects as projects, executionAttempts as attempts, executionRequests as requests,
  ruleResults, validationRounds as rounds, vfItemDecisionCurrent as pointers, vfItemDecisions as decisions,
  vfFollowupRequests as followups, vfReviewItems as items, vfReviewSnapshots as snapshots,
} from '../../../db/schema/log-lifecycle.js';
import type { DrizzleTx, Tx } from '../../../db/tx.js';
import { ref, visibleItemSql, type Viewer } from '../../log-knowledge/index.js';
import type { VfDecisionInput } from '../domain/vf-item-decision.js';
import type { VfReviewItem, VfStoredRecommendation } from '../domain/vf-review-snapshot.js';
import { attemptVisibleSql, requestVisibleSql, roundVisibleSql } from './access-visibility.js';
import {
  vfConfirmCandidateSql, vfConfirmedDefectSql, vfDecidedReviewKindSql, vfKeysetAfterSql, vfOrderBySql, vfPendingSql,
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
  itemId: items.itemId, title: items.title, itemKind: items.itemKind, reviewKind: items.reviewKind, reviewState: items.reviewState,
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

export async function readVfRecommendation(
  tx: Tx, viewer: Viewer, recommendation: VfStoredRecommendation | null,
) {
  if (!recommendation?.similarCases?.length) return recommendation;
  const similarCases = [];
  for (const candidate of recommendation.similarCases) {
    const visible = candidate.kind === 'knowledge_item'
      ? visibleItemSql(viewer, sql`${candidate.itemId}::uuid`)
      : sql`exists (
          select 1 from log_lifecycle.vf_review_item candidate
          where candidate.workspace_id = ${viewer.workspaceId}::uuid
            and candidate.request_id = ${candidate.requestId}::uuid
            and candidate.item_id = ${candidate.itemId}
            and ${requestVisibleSql(viewer, sql`candidate.request_id`)}
        )`;
    const result = await tx.execute<{ visible: boolean }>(sql`select ${visible} as visible`);
    if (result.rows[0]?.visible) similarCases.push(candidate);
  }
  return { ...recommendation, similarCases };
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
    choice: decisions.choice, classification: decisions.classification, decisionVersion: decisions.decisionVersion, reason: decisions.reason,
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

export const workspaceVfTipOrder = [desc(snapshots.recordedAt), desc(snapshots.verdictRevision), desc(snapshots.requestId)] as const;

/** The first statement fixes the visible requests, including time-limited ACLs, for the page's transaction. */
export function readWorkspaceVfTips(tx: Tx, viewer: Viewer, { openOnly, roundIds }: { openOnly: boolean; roundIds?: string[] }) {
  const modelId = sql<string>`coalesce(${rounds.ownerModelId}, ${projects.modelId})`;
  return tx.select({
    requestId: snapshots.requestId, verdictRevision: snapshots.verdictRevision, snapshotDigest: snapshots.snapshotDigest,
    recordedAt: snapshots.recordedAt, itemCount: snapshots.itemCount, attemptId: snapshots.attemptId, roundId: rounds.id,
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
      openOnly ? eq(rounds.status, 'open') : undefined,
      roundIds ? sql`${rounds.id} = any(${sql.param(roundIds)}::uuid[])` : undefined, vfTipSql()));
}

export type WorkspaceVfTip = Omit<Awaited<ReturnType<typeof readWorkspaceVfTips>>[number], 'itemCount'>;

export class VfQueueScopeError extends Error {
  readonly requestId: string;

  constructor(requestId: string) {
    super(`VF queue requestId is outside visible tips: ${requestId}`);
    this.name = 'VfQueueScopeError';
    this.requestId = requestId;
  }
}

export interface WorkspaceVfItemClassification {
  requestId: string;
  itemId: string;
  title?: string;
  itemKind: VfReviewItem['itemKind'];
  reviewKind: VfReviewKind;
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
  classification?: VfDecisionClass | null;
  /** The raw `review_kind` of the item row at `verdictRevision`, the decision's own revision (`null`: no such row). */
  decidedReviewKind?: VfReviewKind | null;
  reason: string;
  actorId: string;
  recordedAt: Date;
  snapshotDigest: string;
  claimDigest: string;
  membershipDigest: string;
  evidenceDigest: string;
  ruleDigest: string;
}

/**
 * `hasIssueLink` (#3809 d): the item has a discussion-issue link, judged without object access. It only spares the caller the
 * visibility read of a page without links (every row then reports `none`); the link state and issue id reach the wire only through `vfItemIssueLinkStates`.
 */
export interface WorkspaceVfPendingPageRow {
  checkIds: string[];
  item: WorkspaceVfItemClassification;
  waitingSince: Date;
  decision: WorkspaceVfDecisionRow | null;
  hasIssueLink: boolean;
}

export interface WorkspaceVfDefectPageRow {
  item: WorkspaceVfItemClassification;
  decision: WorkspaceVfDecisionRow;
  displayName: string | null;
  hasIssueLink: boolean;
}

const itemAliasRefs: VfSqlItemRefs = {
  reviewState: sql`i.review_state`,
  claimDigest: sql`i.claim_digest`,
  membershipDigest: sql`i.membership_digest`,
  evidenceDigest: sql`i.evidence_digest`,
  ruleDigest: sql`i.rule_digest`,
};

const decisionAliasRefs: VfSqlDecisionRefs = {
  decisionId: sql`d.decision_id`,
  choice: sql`d.choice`,
  classification: sql`d.classification`,
  decidedReviewKind: vfDecidedReviewKindSql({
    workspaceId: sql`d.workspace_id`, requestId: sql`d.request_id`, verdictRevision: sql`d.verdict_revision`, itemId: sql`d.item_id`,
  }),
  claimDigest: sql`d.claim_digest`,
  membershipDigest: sql`d.membership_digest`,
  evidenceDigest: sql`d.evidence_digest`,
  ruleDigest: sql`d.rule_digest`,
};

/** Count the pending items of the caller's already-visible, selected snapshots in the same read transaction. */
export async function readVfPendingCounts(
  tx: DrizzleTx, workspaceId: string, tips: readonly Pick<WorkspaceVfTip, 'requestId' | 'verdictRevision'>[],
) {
  if (tips.length === 0) return new Map<string, number>();
  const result = await tx.execute<{ request_id: string; pending_count: number }>(sql`
    select i.request_id, count(*)::int as pending_count
    from unnest(${sql.param(tips.map(tip => tip.requestId))}::uuid[],
      ${sql.param(tips.map(tip => tip.verdictRevision))}::text[]) t(request_id, verdict_revision)
    join log_lifecycle.vf_review_item i on i.workspace_id = ${workspaceId}::uuid
      and i.request_id = t.request_id and i.verdict_revision = t.verdict_revision
    left join log_lifecycle.vf_item_decision_current ptr on ptr.workspace_id = i.workspace_id
      and ptr.request_id = i.request_id and ptr.item_id = i.item_id
    left join log_lifecycle.vf_item_decision d on d.workspace_id = ptr.workspace_id and d.decision_id = ptr.decision_id
    where ${vfPendingSql(itemAliasRefs, decisionAliasRefs)}
    group by i.request_id
  `);
  return new Map(result.rows.map(row => [row.request_id, row.pending_count]));
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

const queueItemDecisionColumnsSql = sql`
  i.request_id as "requestId",
  i.item_id as "itemId",
  i.title,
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
  d.classification as "classification",
  ${decisionAliasRefs.decidedReviewKind} as "decidedReviewKind",
  d.reason as "reason",
  d.actor_id as "actorId",
  d.recorded_at as "recordedAt",
  d.snapshot_digest as "decisionSnapshotDigest",
  d.claim_digest as "decisionClaimDigest",
  d.membership_digest as "decisionMembershipDigest",
  d.evidence_digest as "decisionEvidenceDigest",
  d.rule_digest as "decisionRuleDigest",
  exists (select 1 from log_lifecycle.vf_item_issue_link l
    where l.workspace_id = i.workspace_id and l.request_id = i.request_id and l.item_id = i.item_id) as "hasIssueLink"
`;

interface RawQueueRowJson {
  requestId: string;
  itemId: string;
  title: string | null;
  itemKind: VfReviewItem['itemKind'];
  reviewKind: VfReviewKind;
  reviewState: VfReviewItem['reviewState'];
  claimDigest: string;
  membershipDigest: string;
  evidenceDigest: string;
  ruleDigest: string;
  verdictRevision: string;
  decisionId: string | null;
  decisionVersion: number | string | null;
  decisionDigest: string | null;
  decisionVerdictRevision: string | null;
  choice: VfDecisionInput['choice'] | null;
  classification: VfDecisionClass | null;
  decidedReviewKind: VfReviewKind | null;
  reason: string | null;
  actorId: string | null;
  recordedAt: string | null;
  decisionSnapshotDigest: string | null;
  decisionClaimDigest: string | null;
  decisionMembershipDigest: string | null;
  decisionEvidenceDigest: string | null;
  decisionRuleDigest: string | null;
  hasIssueLink: boolean;
  waitingSince?: string;
  displayName?: string | null;
}

function mapRawQueueRow(raw: RawQueueRowJson): {
  item: WorkspaceVfItemClassification;
  decision: WorkspaceVfDecisionRow | null;
} {
  return {
    item: {
      requestId: raw.requestId,
      itemId: raw.itemId,
      ...(raw.title == null ? {} : { title: raw.title }),
      itemKind: raw.itemKind,
      reviewKind: raw.reviewKind,
      reviewState: raw.reviewState,
      claimDigest: raw.claimDigest,
      membershipDigest: raw.membershipDigest,
      evidenceDigest: raw.evidenceDigest,
      ruleDigest: raw.ruleDigest,
      verdictRevision: raw.verdictRevision,
    },
    decision: raw.decisionId === null ? null : {
      decisionId: raw.decisionId,
      decisionVersion: Number(raw.decisionVersion),
      decisionDigest: raw.decisionDigest as string,
      verdictRevision: raw.decisionVerdictRevision as string,
      itemId: raw.itemId,
      choice: raw.choice as VfDecisionInput['choice'],
      classification: raw.classification,
      decidedReviewKind: raw.decidedReviewKind ?? null,
      reason: raw.reason as string,
      actorId: raw.actorId as string,
      recordedAt: toDate(raw.recordedAt as string),
      snapshotDigest: raw.decisionSnapshotDigest as string,
      claimDigest: raw.decisionClaimDigest as string,
      membershipDigest: raw.decisionMembershipDigest as string,
      evidenceDigest: raw.decisionEvidenceDigest as string,
      ruleDigest: raw.decisionRuleDigest as string,
    },
  };
}

function mapRawPendingRow(raw: RawQueueRowJson & { checkIds: string[] }): WorkspaceVfPendingPageRow {
  const { item, decision } = mapRawQueueRow(raw);
  return { item, checkIds: raw.checkIds, waitingSince: toDate(raw.waitingSince as string), decision, hasIssueLink: raw.hasIssueLink };
}

function mapRawDefectRow(raw: RawQueueRowJson): WorkspaceVfDefectPageRow {
  const { item, decision } = mapRawQueueRow(raw);
  if (decision === null) throw new Error(`VF defect row missing decision: ${raw.requestId}/${raw.itemId}`);
  return { item, decision, displayName: raw.displayName ?? null, hasIssueLink: raw.hasIssueLink };
}

interface PendingKey {
  requestId: string;
  verdictRevision: string;
  itemId: string;
  decisionId: string | null;
}

async function readPendingPageKeysAndCounts(
  tx: DrizzleTx,
  workspaceId: string,
  tips: readonly WorkspaceVfTip[],
  options: { order: VfQueueOrder; limit: number; after: VfKeysetAfter | null },
): Promise<{
  pageKeys: PendingKey[];
  requestCounts: { requestId: string; pendingCount: number }[];
}> {
  if (tips.length === 0) return { pageKeys: [], requestCounts: [] };
  const requestIds = tips.map(t => t.requestId);
  const verdictRevisions = tips.map(t => t.verdictRevision);
  const { order, limit, after } = options;
  const pageLimit = limit + 1;
  const pendingPredicate = vfPendingSql(itemAliasRefs, decisionAliasRefs);
  const cursorPredicate = vfKeysetAfterSql(sql`p.waiting_since`, sql`p.request_id`, sql`p.item_id`, order, after);
  const pageOrderBy = vfOrderBySql(sql`p.waiting_since`, sql`p.request_id`, sql`p.item_id`, order);
  const aggOrderBy = vfOrderBySql(sql`k."waitingSince"`, sql`k."requestId"`, sql`k."itemId"`, order);

  const result = await tx.execute(sql`
    with tips as (
      select *
      from unnest(
        ${sql.param(requestIds)}::uuid[],
        ${sql.param(verdictRevisions)}::text[]
      ) as t(request_id, verdict_revision)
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
    page_keys: PendingKey[];
    request_counts: { requestId: string; pendingCount: number }[];
  };
  return {
    pageKeys: row?.page_keys ?? [],
    requestCounts: row?.request_counts ?? [],
  };
}

async function readPendingItemsByKey(
  tx: DrizzleTx,
  workspaceId: string,
  keys: readonly PendingKey[],
  order: VfQueueOrder,
): Promise<WorkspaceVfPendingPageRow[]> {
  if (keys.length === 0) return [];
  const requestIds = keys.map(k => k.requestId);
  const verdictRevisions = keys.map(k => k.verdictRevision);
  const itemIds = keys.map(k => k.itemId);
  const decisionIds = keys.map(k => k.decisionId);
  const aggOrderBy = vfOrderBySql(sql`r."waitingSince"`, sql`r."requestId"`, sql`r."itemId"`, order);

  const result = await tx.execute(sql`
    with page_keys as (
      select *
      from unnest(
        ${sql.param(requestIds)}::uuid[],
        ${sql.param(verdictRevisions)}::text[],
        ${sql.param(itemIds)}::text[],
        ${sql.param(decisionIds)}::uuid[]
      ) as k(request_id, verdict_revision, item_id, decision_id)
    ),
    page_rows as (
      select
        ${queueItemDecisionColumnsSql},
        i.check_ids as "checkIds",
        i.waiting_since as "waitingSince"
      from page_keys k
      join log_lifecycle.vf_review_item i
        on i.workspace_id = ${workspaceId}::uuid
       and i.request_id = k.request_id
       and i.verdict_revision = k.verdict_revision
       and i.item_id = k.item_id
      left join log_lifecycle.vf_item_decision d
        on d.workspace_id = ${workspaceId}::uuid
       and d.decision_id = k.decision_id
    )
    select
      coalesce((select jsonb_agg(to_jsonb(r) order by ${aggOrderBy}) from page_rows r), '[]'::jsonb) as rows
  `);

  const row = result.rows[0] as unknown as { rows: (RawQueueRowJson & { checkIds: string[] })[] } | undefined;
  return (row?.rows ?? []).map(mapRawPendingRow);
}

async function readDefectsPage(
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
  const isConfirmedExpr = vfConfirmedDefectSql(itemAliasRefs, decisionAliasRefs);
  const isReconfirmExpr = vfStaleReconfirmEligibleSql(itemAliasRefs, decisionAliasRefs);

  const result = await tx.execute(sql`
    with tips as (
      select *
      from unnest(
        ${sql.param(requestIds)}::uuid[],
        ${sql.param(verdictRevisions)}::text[],
        ${sql.param(modelIds)}::uuid[],
        ${sql.param(roundStatuses)}::text[]
      ) as t(request_id, verdict_revision, model_id, round_status)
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
    page_keys as (
      select 'confirmed'::text as list_kind, request_id, verdict_revision, item_id, decision_id from confirmed_keys
      union all
      select 'reconfirm'::text as list_kind, request_id, verdict_revision, item_id, decision_id from reconfirm_keys
    ),
    page_rows as materialized (
      select
        k.list_kind,
        ${queueItemDecisionColumnsSql},
        a.display_name as "displayName"
      from page_keys k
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
      coalesce((select jsonb_agg(to_jsonb(r) - 'list_kind' order by ${aggOrderBy}) from page_rows r where r.list_kind = 'confirmed'), '[]'::jsonb) as confirmed_rows,
      coalesce((select jsonb_agg(to_jsonb(r) - 'list_kind' order by ${aggOrderBy}) from page_rows r where r.list_kind = 'reconfirm'), '[]'::jsonb) as reconfirm_rows,
      coalesce((select jsonb_agg(to_jsonb(m)) from model_counts m), '[]'::jsonb) as model_counts,
      (select total from reconfirm_agg) as reconfirm_total,
      (select closed_total from reconfirm_agg) as closed_total
  `);

  const row = result.rows[0] as unknown as {
    confirmed_rows: RawQueueRowJson[];
    reconfirm_rows: RawQueueRowJson[];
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

function readLastApplies(tx: DrizzleTx, workspaceId: string, requestIds: readonly string[]) {
  if (requestIds.length === 0) return Promise.resolve([]);
  return tx.selectDistinctOn([followups.requestId], {
    requestId: followups.requestId, frozenDecisions: followups.frozenDecisions,
  }).from(followups).where(and(
    eq(followups.workspaceId, workspaceId), inVfRequests(followups.requestId, requestIds),
    eq(followups.kind, 'apply'), eq(followups.state, 'succeeded'),
  )).orderBy(asc(followups.requestId), desc(followups.createdAt), desc(followups.id));
}

/** Viewer-bound workspace VF queue reader: fixes the visible tips once and scopes every page/apply read to them. */
export async function readWorkspaceVfQueue(
  tx: DrizzleTx,
  viewer: Viewer,
  { openOnly }: { openOnly: boolean },
) {
  const workspaceId = viewer.workspaceId;
  const tips: readonly WorkspaceVfTip[] = await readWorkspaceVfTips(tx, viewer, { openOnly });
  const visibleRequestIds = new Set(tips.map(tip => tip.requestId));

  return {
    tips,
    async pendingPage(options: { order: VfQueueOrder; limit: number; after: VfKeysetAfter | null }) {
      const { pageKeys, requestCounts } = await readPendingPageKeysAndCounts(tx, workspaceId, tips, options);
      const rows = await readPendingItemsByKey(tx, workspaceId, pageKeys, options.order);
      return { rows, requestCounts };
    },
    defectsPage(options: {
      modelId: string | undefined;
      periodStartMs: number | null;
      anchorMs: number;
      order: VfQueueOrder;
      limit: number;
      afterConfirmed: VfKeysetAfter | null;
      afterReconfirm: VfKeysetAfter | null;
    }) {
      return readDefectsPage(tx, workspaceId, tips, options);
    },
    async lastApplies(requestIds: readonly string[]) {
      for (const id of requestIds) {
        if (!visibleRequestIds.has(id)) throw new VfQueueScopeError(id);
      }
      return readLastApplies(tx, workspaceId, requestIds);
    },
  };
}
