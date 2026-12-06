import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { executionAttempts, executionRequests, ruleResults, validationRounds, vfReviewItems, vfReviewSnapshots } from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import { ref, type Viewer } from '../../log-knowledge/index.js';
import type { VfReviewSnapshotBody } from '../domain/vf-review-snapshot.js';
import { type PredecessorWaitingItem, vfNextWaitingSince } from '../domain/vf-workspace-queue.js';
import { requestVisibleSql, workerRequestVisibleSql } from './access-visibility.js';

const snapshots = vfReviewSnapshots;
const items = vfReviewItems;

export type VfReviewSnapshotRow = typeof snapshots.$inferSelect;
export type VfReviewItemRow = typeof items.$inferSelect;

/** Keep the Round open until the transaction finishes. Round close updates this row. */
export async function lockVfReviewRound(tx: Tx, workspaceId: string, roundId: string) {
  const [round] = await tx.select({ status: validationRounds.status }).from(validationRounds)
    .where(and(eq(validationRounds.workspaceId, workspaceId), eq(validationRounds.id, roundId)))
    .for('share');
  return round;
}

export async function lockVfOriginalRequest(tx: Tx, viewer: Viewer, requestId: string, { includeSuite = false } = {}) {
  const visible = includeSuite ? workerRequestVisibleSql : requestVisibleSql;
  const [row] = await tx.select({ id: executionRequests.id, roundId: executionRequests.roundId }).from(executionRequests).where(and(
    eq(executionRequests.workspaceId, viewer.workspaceId), eq(executionRequests.id, requestId),
    visible(viewer, ref(executionRequests.id)),
  )).for('update');
  return row;
}

export async function lockVfSnapshotAttempt(tx: Tx, workspaceId: string, requestId: string, attemptNo: number) {
  const [attempt] = await tx.select().from(executionAttempts).where(and(
    eq(executionAttempts.workspaceId, workspaceId), eq(executionAttempts.requestId, requestId), eq(executionAttempts.attemptNo, attemptNo),
  )).for('update');
  return attempt;
}

type VfReviewAdmission =
  | { kind: 'access_lost' }
  | { kind: 'unpublished' }
  | { kind: 'published'; snapshot: VfReviewSnapshotRow };

/** Under the request lock, judge Round access and publication in the same statement.
 * Prefer the requested revision for replay. The root witnesses any other publication.
 */
export async function readVfReviewAdmission(
  tx: Tx, viewer: Viewer, requestId: string, verdictRevision: string | null,
): Promise<VfReviewAdmission> {
  const matchesRevision = sql`${snapshots.verdictRevision} = ${verdictRevision}`;
  const [row] = await tx.select({ snapshot: snapshots }).from(executionRequests)
    .leftJoin(snapshots, and(
      eq(snapshots.workspaceId, executionRequests.workspaceId), eq(snapshots.requestId, executionRequests.id),
      or(matchesRevision, isNull(snapshots.predecessorVerdictRevision)),
    ))
    .where(and(
      eq(executionRequests.workspaceId, viewer.workspaceId), eq(executionRequests.id, requestId),
      requestVisibleSql(viewer, ref(executionRequests.id)),
    ))
    .orderBy(desc(matchesRevision))
    .limit(1);
  if (!row) return { kind: 'access_lost' };
  if (!row.snapshot) return { kind: 'unpublished' };
  return { kind: 'published', snapshot: row.snapshot };
}

/** The tip of the publication chain, under the original Round's current ACL. */
export async function currentVfReviewSnapshot(tx: Tx, viewer: Viewer, requestId: string): Promise<VfReviewSnapshotRow | null> {
  const [row] = await tx.select().from(snapshots).where(and(
    eq(snapshots.workspaceId, viewer.workspaceId), eq(snapshots.requestId, requestId),
    requestVisibleSql(viewer, ref(snapshots.requestId)),
    sql`not exists (
      select 1 from log_lifecycle.vf_review_snapshot successor
      where successor.workspace_id = ${snapshots.workspaceId}
        and successor.request_id = ${snapshots.requestId}
        and successor.predecessor_verdict_revision = ${snapshots.verdictRevision}
    )`,
  ));
  return row ?? null;
}

/** Items from one pinned revision, returned in their submission order. */
export async function vfReviewItemsById(
  tx: Tx, viewer: Viewer, target: { requestId: string; verdictRevision: string; itemIds: readonly string[] },
): Promise<VfReviewItemRow[]> {
  if (target.itemIds.length === 0) return [];
  return tx.select().from(items).where(and(
    eq(items.workspaceId, viewer.workspaceId), eq(items.requestId, target.requestId),
    eq(items.verdictRevision, target.verdictRevision),
    inArray(items.itemId, [...target.itemIds]),
    requestVisibleSql(viewer, ref(items.requestId)),
  )).orderBy(asc(items.ordinal));
}

export async function vfSnapshotRuleLinks(tx: Tx, workspaceId: string, attemptId: string, body: VfReviewSnapshotBody) {
  const ids = [...new Set(body.items.flatMap((item) => item.ruleResultIds ?? []))];
  if (ids.length === 0) return [];
  const rows = await tx.select({ id: ruleResults.id }).from(ruleResults).where(and(
    eq(ruleResults.workspaceId, workspaceId), eq(ruleResults.attemptId, attemptId), inArray(ruleResults.id, ids),
  ));
  const found = new Set(rows.map((row) => row.id));
  return body.items.flatMap((item, i) => (item.ruleResultIds ?? []).flatMap((id, j) =>
    found.has(id) ? [] : [{ path: ['items', i, 'ruleResultIds', j], code: 'not_in_attempt' }],
  ));
}

export async function insertVfReviewSnapshot(
  tx: Tx,
  key: { workspaceId: string; requestId: string; attemptId: string; predecessorVerdictRevision?: string; followupId?: string },
  body: VfReviewSnapshotBody,
  payloadDigest: string,
): Promise<void> {
  const publication = { workspaceId: key.workspaceId, requestId: key.requestId, verdictRevision: body.verdictRevision };
  const [inserted] = await tx.insert(snapshots).values({
    ...publication, attemptId: key.attemptId, snapshotDigest: body.snapshotDigest, payloadDigest, itemCount: body.items.length,
    predecessorVerdictRevision: key.predecessorVerdictRevision, followupId: key.followupId,
  }).returning({ recordedAt: snapshots.recordedAt });
  if (body.items.length === 0) return;

  const recordedAt = inserted?.recordedAt;
  if (!recordedAt) throw new Error('inserted VF review snapshot missing recorded_at');

  const predecessorItems = new Map<string, PredecessorWaitingItem>();
  if (key.predecessorVerdictRevision) {
    const [predecessor] = await tx.select({
      snapshotDigest: snapshots.snapshotDigest,
      recordedAt: snapshots.recordedAt,
    }).from(snapshots).where(and(
      eq(snapshots.workspaceId, key.workspaceId),
      eq(snapshots.requestId, key.requestId),
      eq(snapshots.verdictRevision, key.predecessorVerdictRevision),
    ));
    if (predecessor && predecessor.snapshotDigest === body.snapshotDigest) {
      const rows = await tx.select({
        itemId: items.itemId,
        reviewState: items.reviewState,
        claimDigest: items.claimDigest,
        membershipDigest: items.membershipDigest,
        evidenceDigest: items.evidenceDigest,
        ruleDigest: items.ruleDigest,
        waitingSince: items.waitingSince,
      }).from(items).where(and(
        eq(items.workspaceId, key.workspaceId),
        eq(items.requestId, key.requestId),
        eq(items.verdictRevision, key.predecessorVerdictRevision),
        eq(items.reviewState, 'decidable'),
      ));
      for (const row of rows) {
        predecessorItems.set(row.itemId, {
          snapshotDigest: predecessor.snapshotDigest,
          claimDigest: row.claimDigest,
          membershipDigest: row.membershipDigest,
          evidenceDigest: row.evidenceDigest,
          ruleDigest: row.ruleDigest,
          reviewState: row.reviewState,
          waitingSince: row.waitingSince ?? predecessor.recordedAt,
        });
      }
    }
  }

  await tx.insert(items).values(body.items.map((item, ordinal) => ({
    ...publication,
    ...item,
    ordinal,
    waitingSince: vfNextWaitingSince(
      {
        snapshotDigest: body.snapshotDigest,
        claimDigest: item.claimDigest,
        membershipDigest: item.membershipDigest,
        evidenceDigest: item.evidenceDigest,
        ruleDigest: item.ruleDigest,
        reviewState: item.reviewState,
        recordedAt,
      },
      predecessorItems.get(item.itemId),
    ),
  })));
}
