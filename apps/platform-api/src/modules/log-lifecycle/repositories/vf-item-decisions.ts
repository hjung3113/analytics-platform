import { and, asc, eq, sql } from 'drizzle-orm';

import { validationRounds, vfItemDecisionCurrent, vfItemDecisions } from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import { ref, type Viewer } from '../../log-knowledge/index.js';
import { requestVisibleSql } from './access-visibility.js';

const decisions = vfItemDecisions;
const pointers = vfItemDecisionCurrent;
type ItemKey = Pick<typeof pointers.$inferSelect, 'workspaceId' | 'requestId' | 'itemId'>;

export async function lockVfDecisionId(tx: Tx, workspaceId: string, decisionId: string): Promise<void> {
  // The one-bigint advisory key space is separate from the port's two-int key space.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`vf-decision:${workspaceId}:${decisionId}`}, 0))`);
}

export async function vfDecisionRequestVisible(tx: Tx, viewer: Viewer, requestId: string): Promise<boolean> {
  const result = await tx.execute(sql`select ${requestVisibleSql(viewer, sql`${requestId}::uuid`)} as visible`);
  return result.rows[0]?.visible === true;
}

export async function vfDecisionById(tx: Tx, workspaceId: string, decisionId: string) {
  const [row] = await tx.select({
    actorId: decisions.actorId,
    previousDecisionId: decisions.previousDecisionId,
    decisionVersion: decisions.decisionVersion,
    decisionDigest: decisions.decisionDigest,
    receipt: decisions.receipt,
  }).from(decisions).where(and(eq(decisions.workspaceId, workspaceId), eq(decisions.decisionId, decisionId)));
  return row;
}

/** Keep the Round open until the transaction finishes. Round close updates this row. */
export async function lockVfDecisionRound(tx: Tx, workspaceId: string, roundId: string) {
  const [round] = await tx.select({ status: validationRounds.status }).from(validationRounds)
    .where(and(eq(validationRounds.workspaceId, workspaceId), eq(validationRounds.id, roundId)))
    .for('share');
  return round;
}

/** The request lock also serializes the first decision, when no pointer exists to lock. */
export async function lockVfDecisionPointer(tx: Tx, key: ItemKey) {
  const [row] = await tx.select().from(pointers).where(and(
    eq(pointers.workspaceId, key.workspaceId), eq(pointers.requestId, key.requestId), eq(pointers.itemId, key.itemId),
  )).for('update');
  return row;
}

export async function insertVfDecision(tx: Tx, row: typeof decisions.$inferInsert): Promise<void> {
  await tx.insert(decisions).values(row);
  const { workspaceId, requestId, itemId, decisionId, decisionVersion } = row;
  if (row.previousDecisionId === null) {
    await tx.insert(pointers).values({ workspaceId, requestId, itemId, decisionId, decisionVersion });
    return;
  }
  await tx.update(pointers).set({ decisionId, decisionVersion }).where(and(
    eq(pointers.workspaceId, workspaceId), eq(pointers.requestId, requestId), eq(pointers.itemId, itemId),
  ));
}

/** Current recorded decisions under the original Round's ACL. Validity against a revision is determined by the consumer. */
export async function currentVfItemDecisions(tx: Tx, viewer: Viewer, requestId: string) {
  return tx.select({
    itemId: decisions.itemId,
    decisionId: decisions.decisionId,
    verdictRevision: decisions.verdictRevision,
    decisionVersion: decisions.decisionVersion,
    actorId: decisions.actorId,
    recordedAt: decisions.recordedAt,
    choice: decisions.choice,
    decisionDigest: decisions.decisionDigest,
  }).from(pointers).innerJoin(decisions, and(
    eq(decisions.workspaceId, pointers.workspaceId), eq(decisions.decisionId, pointers.decisionId),
  )).where(and(
    eq(pointers.workspaceId, viewer.workspaceId), eq(pointers.requestId, requestId),
    requestVisibleSql(viewer, ref(pointers.requestId)),
  )).orderBy(asc(pointers.itemId));
}
