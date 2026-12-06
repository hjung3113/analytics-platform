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
import { attemptVisibleSql, requestVisibleSql, roundVisibleSql } from './access-visibility.js';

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

function readWorkspaceVfTips(tx: Tx, viewer: Viewer, { openOnly }: { openOnly: boolean }) {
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

/** Each tip item has at most one current decision pointer. */
function readWorkspaceVfTipItems(tx: Tx, workspaceId: string, requestIds: readonly string[]) {
  return tx.select({
    item: { requestId: items.requestId, ...classification },
    decision: {
      decisionId: decisions.decisionId, decisionVersion: decisions.decisionVersion, decisionDigest: decisions.decisionDigest,
      verdictRevision: decisions.verdictRevision, itemId: decisions.itemId, choice: decisions.choice, reason: decisions.reason,
      actorId: decisions.actorId, recordedAt: decisions.recordedAt, snapshotDigest: decisions.snapshotDigest,
      claimDigest: decisions.claimDigest, membershipDigest: decisions.membershipDigest,
      evidenceDigest: decisions.evidenceDigest, ruleDigest: decisions.ruleDigest,
    },
    displayName: actors.displayName,
  }).from(snapshots)
    .innerJoin(items, and(eq(items.workspaceId, snapshots.workspaceId), eq(items.requestId, snapshots.requestId),
      eq(items.verdictRevision, snapshots.verdictRevision)))
    .leftJoin(pointers, and(eq(pointers.workspaceId, items.workspaceId), eq(pointers.requestId, items.requestId),
      eq(pointers.itemId, items.itemId)))
    .leftJoin(decisions, and(eq(decisions.workspaceId, pointers.workspaceId), eq(decisions.decisionId, pointers.decisionId)))
    .leftJoin(actors, and(eq(actors.workspaceId, decisions.workspaceId), eq(actors.id, decisions.actorId)))
    .where(and(eq(snapshots.workspaceId, workspaceId), inVfRequests(snapshots.requestId, requestIds), vfTipSql()));
}

function readWorkspaceVfLastApplies(tx: Tx, workspaceId: string, requestIds: readonly string[]) {
  return tx.selectDistinctOn([followups.requestId], {
    requestId: followups.requestId, frozenDecisions: followups.frozenDecisions,
  }).from(followups).where(and(
    eq(followups.workspaceId, workspaceId), inVfRequests(followups.requestId, requestIds),
    eq(followups.kind, 'apply'), eq(followups.state, 'succeeded'),
  )).orderBy(asc(followups.requestId), desc(followups.createdAt), desc(followups.id));
}

type WorkspaceVfItemKey = { requestId: string; itemId: string };

function readWorkspaceVfWaitingHistory(tx: Tx, workspaceId: string, pending: readonly WorkspaceVfItemKey[]) {
  const requestIds = [...new Set(pending.map(({ requestId }) => requestId))];
  const chain = sql`(
    with recursive chain as (
      select workspace_id, request_id, verdict_revision, predecessor_verdict_revision, recorded_at, snapshot_digest, 0 as distance
      from log_lifecycle.vf_review_snapshot
      where ${snapshots.workspaceId} = ${workspaceId}
        and ${inVfRequests(snapshots.requestId, requestIds)} and ${vfTipSql()}
      union all
      select parent.workspace_id, parent.request_id, parent.verdict_revision, parent.predecessor_verdict_revision,
        parent.recorded_at, parent.snapshot_digest, child.distance + 1
      from log_lifecycle.vf_review_snapshot parent
      join chain child on parent.workspace_id = child.workspace_id and parent.request_id = child.request_id
        and parent.verdict_revision = child.predecessor_verdict_revision
    )
    select * from chain where distance > 0
  ) as prior`;
  const keys = sql`jsonb_to_recordset(${JSON.stringify(pending)}::jsonb) as pending("requestId" uuid, "itemId" text)`;
  return tx.select({
    requestId: items.requestId, ...classification, snapshotDigest: sql<string>`prior.snapshot_digest`,
    distance: sql<number>`prior.distance`, recordedAt: sql`prior.recorded_at`.mapWith(snapshots.recordedAt),
  }).from(items)
    .innerJoin(chain, sql`prior.workspace_id = ${items.workspaceId} and prior.request_id = ${items.requestId}
      and prior.verdict_revision = ${items.verdictRevision}`)
    .innerJoin(keys, sql`pending."requestId" = ${items.requestId} and pending."itemId" = ${items.itemId}`)
    .where(eq(items.workspaceId, workspaceId))
    .orderBy(sql`prior.distance`);
}

/** The first statement fixes the visible requests, including time-limited ACLs, for the page's transaction. */
export async function readWorkspaceVfQueue(tx: DrizzleTx, viewer: Viewer, options: { openOnly: boolean }) {
  const { workspaceId } = viewer;
  const tips = await readWorkspaceVfTips(tx, viewer, options);
  const requestIds = new Set(tips.map(({ requestId }) => requestId));
  const tipItems = await readWorkspaceVfTipItems(tx, workspaceId, [...requestIds]);
  return {
    tips, items: tipItems,
    lastApplies: () => readWorkspaceVfLastApplies(tx, workspaceId, [...requestIds]),
    waitingHistory: (pending: readonly WorkspaceVfItemKey[]) => readWorkspaceVfWaitingHistory(
      tx, workspaceId, pending.filter(({ requestId }) => requestIds.has(requestId)),
    ),
  };
}
