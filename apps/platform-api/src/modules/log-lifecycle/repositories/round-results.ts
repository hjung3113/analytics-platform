import type { RoundWorkspace } from '@ap/contract-schemas';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import {
  developmentEvents as events, executionAttempts as attempts, executionRequests as requests, gateDecisions,
} from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import type { Viewer } from '../../log-knowledge/index.js';
import { readWorkspaceVfTips, workspaceVfTipOrder } from './vf-review-read.js';

export const latestAttemptOrder = [desc(attempts.startedAt), desc(attempts.id)] as const;

export async function readRoundSummaryRef(tx: Tx, viewer: Viewer, roundId: string) {
  const { workspaceId } = viewer;
  const [attempt] = await tx.select({ id: attempts.id, verdict: attempts.verdict }).from(attempts)
    .innerJoin(requests, and(eq(requests.workspaceId, attempts.workspaceId), eq(requests.id, attempts.requestId)))
    .where(and(eq(requests.workspaceId, workspaceId), eq(requests.roundId, roundId)))
    .orderBy(...latestAttemptOrder).limit(1);
  const [gate] = await tx.select({ id: gateDecisions.id }).from(gateDecisions)
    .where(and(eq(gateDecisions.workspaceId, workspaceId), eq(gateDecisions.roundId, roundId)))
    .orderBy(desc(gateDecisions.at), desc(gateDecisions.id)).limit(1);
  const [vf] = await readWorkspaceVfTips(tx, viewer, { openOnly: false, roundIds: [roundId] })
    .orderBy(...workspaceVfTipOrder).limit(1);
  return {
    attemptId: attempt?.id ?? null, verdict: attempt?.verdict ?? null,
    gateDecisionId: gate?.id ?? null, verdictRevision: vf?.verdictRevision ?? null,
  };
}

type ResultSent = NonNullable<RoundWorkspace['rounds'][number]['resultSent']>;

/** Round IDs come from the viewer-bound workspace read in the same snapshot. */
export async function readLatestRoundSends(
  tx: Tx, workspaceId: string, projectId: string, roundIds: string[],
): Promise<Map<string, ResultSent>> {
  const roundId = sql<string>`${events.after}->>'roundId'`;
  const recipient = sql<string>`${events.after}->>'recipient'`;
  const rows = await tx.selectDistinctOn([roundId], { roundId, recipient, at: events.at, actorId: events.actorId })
    .from(events)
    .where(and(eq(events.workspaceId, workspaceId), eq(events.projectId, projectId), eq(events.kind, 'result_sent'), inArray(roundId, roundIds)))
    .orderBy(roundId, desc(events.seq));
  return new Map<string, ResultSent>(rows.map(({ roundId: id, at, actorId, recipient: to }) =>
    [id, { at: at.toISOString(), actorId, recipient: to }]));
}
