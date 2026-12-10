import { and, desc, eq, sql, type SQL } from 'drizzle-orm';

import { vfFollowupOpenPredicate, vfFollowupRequests as followups, vfItemDecisions as decisions } from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import { ref, type Viewer } from '../../log-knowledge/index.js';
import { VF_REASON_REENTRY_CANCEL_REASON, type VfFrozenDecision } from '../domain/vf-followup.js';
import { requestVisibleSql } from './access-visibility.js';

export type VfFollowupRow = typeof followups.$inferSelect;
type NewFollowup = Pick<typeof followups.$inferInsert,
  'workspaceId' | 'requestId' | 'creationCommandId' | 'creationInput' | 'requestedByActorId' |
  'kind' | 'verdictRevision' | 'decisionSetDigest' | 'frozenDecisions'>;

export function vfHasCarriedDecisionSql(): SQL {
  return sql`exists (
    select 1
    from jsonb_array_elements(${ref(followups.frozenDecisions)}) as frozen(entry)
    join ${decisions} decision
      on decision.workspace_id = ${ref(followups.workspaceId)}
      and decision.request_id = ${ref(followups.requestId)}
      and decision.decision_id = (frozen.entry->>'decisionId')::uuid
    where decision.verdict_revision <> ${ref(followups.verdictRevision)}
  )`;
}

export async function lockVfFollowupCommandId(tx: Tx, workspaceId: string, commandId: string): Promise<void> {
  // Distinct from the VF decision-ID namespace and the port's two-integer key space.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`vf-followup:${workspaceId}:${commandId}`}, 0))`);
}

export async function vfFollowupByCommandId(tx: Tx, workspaceId: string, commandId: string) {
  const [row] = await tx.select().from(followups).where(and(
    eq(followups.workspaceId, workspaceId), eq(followups.creationCommandId, commandId),
  ));
  return row;
}

export async function vfFollowupVisible(tx: Tx, viewer: Viewer, followupId: string): Promise<boolean> {
  const [row] = await tx.select({ id: followups.id }).from(followups).where(and(
    eq(followups.workspaceId, viewer.workspaceId), eq(followups.id, followupId),
    requestVisibleSql(viewer, ref(followups.requestId)),
  ));
  return row !== undefined;
}

export async function lockVfFollowup(tx: Tx, workspaceId: string, followupId: string) {
  const [row] = await tx.select().from(followups)
    .where(and(eq(followups.workspaceId, workspaceId), eq(followups.id, followupId))).for('update');
  return row;
}

export async function insertVfFollowup(tx: Tx, row: NewFollowup) {
  const [inserted] = await tx.insert(followups).values({ ...row, createdAt: sql`clock_timestamp()` }).onConflictDoNothing({
    target: [followups.workspaceId, followups.requestId], where: vfFollowupOpenPredicate,
  }).returning();
  return inserted;
}

export async function cancelVfFollowup(tx: Tx, row: VfFollowupRow, actorId: string, reason: string): Promise<void> {
  await tx.update(followups).set({
    state: 'cancelled', leaseExpiresAt: null, cancelledAt: sql`clock_timestamp()`, cancelledByActorId: actorId, cancelReason: reason,
  }).where(and(eq(followups.workspaceId, row.workspaceId), eq(followups.id, row.id)));
}

const HISTORY_LIMIT = 50;
type Section = 'open' | 'last_apply' | 'history';

/** One statement gives the three bounded reads the same ACL and database snapshot. */
export async function readVfFollowups(tx: Tx, viewer: Viewer, requestId: string) {
  const newest = [desc(followups.createdAt), desc(followups.id)];
  const historyState = sql<VfFollowupRow['state'] | 'reason_reentry_required'>`
    case when ${followups.state} = 'cancelled' and ${followups.cancelReason} = ${VF_REASON_REENTRY_CANCEL_REASON}
      then 'reason_reentry_required' else ${followups.state} end`;
  const read = (section: Section, limit: number, filter?: SQL) => tx.select({
    section: sql<Section>`${section}::text`,
    followupId: followups.id,
    kind: followups.kind,
    state: (section === 'history' ? historyState : sql<VfFollowupRow['state']>`${followups.state}`).as('state'),
    verdictRevision: followups.verdictRevision,
    decisionSetDigest: followups.decisionSetDigest,
    createdAt: followups.createdAt,
    requestedByActorId: followups.requestedByActorId,
    cancelledAt: followups.cancelledAt,
    cancelledByActorId: followups.cancelledByActorId,
    attemptNo: followups.attemptNo,
    waitingReason: section === 'open' ? sql<'worker_capability' | null>`case
      when ${followups.state} = 'queued' and ${followups.kind} = 'apply' and ${vfHasCarriedDecisionSql()}
      then 'worker_capability' else null end` : sql<null>`null::text`,
    failureCode: followups.failureCode,
    unchanged: followups.unchanged,
    late: followups.late,
    exportDigest: followups.exportDigest,
    reportRef: followups.reportRef,
    frozenDecisions: section === 'last_apply' ? followups.frozenDecisions : sql<VfFrozenDecision[] | null>`null::jsonb`,
  }).from(followups).where(and(
    eq(followups.workspaceId, viewer.workspaceId), eq(followups.requestId, requestId),
    requestVisibleSql(viewer, ref(followups.requestId)), filter,
  )).orderBy(...newest).limit(limit);

  const rows = await read('history', HISTORY_LIMIT + 1)
    .unionAll(read('open', 1, vfFollowupOpenPredicate))
    .unionAll(read('last_apply', 1, sql`kind = 'apply' and state = 'succeeded'`))
    .orderBy(...newest);
  const project = ({ section, waitingReason, ...row }: typeof rows[number]) => ({
    ...row, ...(section === 'open' && { waitingReason }),
  });
  const history = rows.filter((row) => row.section === 'history').map(project);
  const pick = (section: Section) => {
    const found = rows.find((row) => row.section === section);
    if (!found) return null;
    return project(found);
  };
  return {
    open: pick('open'), lastSuccessfulApply: pick('last_apply'),
    history: history.slice(0, HISTORY_LIMIT), hasMoreHistory: history.length > HISTORY_LIMIT,
  };
}
