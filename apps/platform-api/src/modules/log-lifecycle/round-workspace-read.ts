import type { RoundWorkspace } from '@ap/contract-schemas';
import { roundLogFileRef, roundLogFileResult } from '@ap/contract-schemas/log-archive-inspector';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { executionAttempts as a, executionRequests as q, roundLogFiles as files, ruleResultEvidence as evidence, ruleResults as rules } from '../../db/schema/log-lifecycle.js';
import type { DrizzleTx } from '../../db/tx.js';
import { listAttachmentsByParent } from '../attachments/index.js';
import { viewerOf } from '../log-knowledge/index.js';
import { holdsMenuPermission, type PlatformActor } from '../platform-port/permissions.js';
import type { LogLifecycleDeps } from './deps.js';
import { readWorkspaceGateAvailability } from './gate-availability.js';
import { getProjectDetail, listRounds } from './repositories/lifecycle-read.js';
import { nextRoundSeq as readNextRoundSeq } from './repositories/lifecycle-write.js';
import { LIFECYCLE_ROUND_PERMISSION } from './round-actions.js';
import { listLatestOpinionSummaries } from './repositories/opinion-read.js';
import { readCompletedRequiredUnchecked } from './repositories/queue-read.js';
import { latestAttemptOrder, readLatestRoundSends } from './repositories/round-results.js';
import { getQueueSettings } from './repositories/queue-write.js';
import { readVfPendingCounts, readWorkspaceVfTips, workspaceVfTipOrder } from './repositories/vf-review-read.js';

type WorkspaceRound = RoundWorkspace['rounds'][number];
type FailureLocation = NonNullable<WorkspaceRound['roundLogFiles']['rows'][number]['firstFailure']>;
type FailureCounts = { byRule: Map<string, number>; byFile: Map<string, Map<string, FailureLocation>>; total: number };

function deltas(now: Map<string, number>, before: Map<string, number>): NonNullable<WorkspaceRound['ruleChanges']> {
  return [...new Set([...now.keys(), ...before.keys()])].sort().flatMap(ruleId => {
    const failDelta = (now.get(ruleId) ?? 0) - (before.get(ruleId) ?? 0);
    return failDelta ? [{ ruleId, failDelta }] : [];
  });
}

export async function readProjectMaterials(tx: DrizzleTx, workspaceId: string, projectId: string): Promise<RoundWorkspace['materials']> {
  const rows = await listAttachmentsByParent(tx, { workspaceId, parentKind: 'development_project', parentId: projectId });
  return { rows: rows.map(({ id, name, sizeBytes, mimeType, uploadedByActorId, linkedAt }) => ({ id, name, sizeBytes, mimeType, uploadedByActorId, linkedAt })) };
}

export async function readRoundWorkspace(deps: LogLifecycleDeps, tx: DrizzleTx, actor: PlatformActor, projectId: string): Promise<RoundWorkspace | null> {
  const viewer = viewerOf(actor);
  const { workspaceId } = viewer;
  const detail = await getProjectDetail(tx, workspaceId, projectId, viewer);
  if (!detail) return null;
  const { id, modelId, model, softwareId, softwareLabel, kind, stage, owner, targetDate, version, openRound } = detail;
  const materials = await readProjectMaterials(tx, workspaceId, projectId);
  const { rows: rounds } = await listRounds(tx, workspaceId, projectId, viewer);
  const canOpenRound = await holdsMenuPermission(deps.checkService, actor, LIFECYCLE_ROUND_PERMISSION, { tx });
  const nextRoundSeq = canOpenRound ? await readNextRoundSeq(tx, workspaceId, projectId) : null;
  const project = { id, modelId, model, softwareId, softwareLabel, kind, stage, owner, targetDate, version, openRound, nextRoundSeq };
  if (!rounds.length) return { project: { ...project, gateAvailability: null }, materials, rounds: [] };

  const ids = rounds.map(round => round.id);
  const sends = await readLatestRoundSends(tx, workspaceId, projectId, ids);
  const latestRequests = await tx.selectDistinctOn([q.roundId], { roundId: q.roundId, createdAt: q.createdAt }).from(q)
    .where(and(eq(q.workspaceId, workspaceId), inArray(q.roundId, ids)))
    .orderBy(q.roundId, desc(q.createdAt), desc(q.id));
  const requestedAt = new Map(latestRequests.map(row => [row.roundId, row.createdAt.toISOString()]));
  const latest = (successful: boolean) => tx.selectDistinctOn([q.roundId], {
    roundId: q.roundId, id: a.id, outcome: a.outcome, verdict: a.verdict, workerKind: a.workerKind, workerName: a.workerName,
    executorVersion: a.executorVersion, startedAt: a.startedAt, endedAt: a.endedAt,
    hasEnded: sql<boolean>`bool_or(${a.endedAt} is not null) over (partition by ${q.roundId})`,
  }).from(a)
    .innerJoin(q, and(eq(q.workspaceId, a.workspaceId), eq(q.id, a.requestId)))
    .where(and(eq(q.workspaceId, workspaceId), inArray(q.roundId, ids), successful ? eq(a.outcome, 'succeeded') : undefined))
    .orderBy(q.roundId, ...(successful ? [sql`${a.endedAt} desc nulls last`] : []), ...latestAttemptOrder);
  const attempts = new Map((await latest(false)).map(({ roundId, hasEnded, ...attempt }) => [roundId, { hasEnded, attempt }]));
  const succeeded = new Map((await latest(true)).map(({ roundId, ...attempt }) => [roundId, attempt]));
  const activeRound = rounds.find(round => round.id === openRound?.id);
  const gateAvailability = activeRound
    ? await readWorkspaceGateAvailability(deps, tx, actor, { ...activeRound, projectId })
    : null;
  const pinned = await tx.select().from(files)
    .where(and(eq(files.workspaceId, workspaceId), inArray(files.roundId, ids))).orderBy(asc(files.order));
  const evidenceAttemptIds = [...succeeded.values()].map(attempt => attempt.id);
  const completedRequiredUnchecked = await readCompletedRequiredUnchecked(tx, viewer, evidenceAttemptIds);
  const failures = evidenceAttemptIds.length ? await tx.select({
    attemptId: rules.attemptId, ruleId: rules.ruleId, fileRef: evidence.fileRef, fileSha256: evidence.fileSha256,
    count: sql<number>`count(*)::int`, line: sql`min(${evidence.line})`.mapWith(evidence.line),
  }).from(rules)
    .innerJoin(evidence, and(eq(rules.workspaceId, evidence.workspaceId), eq(rules.id, evidence.ruleResultId)))
    .where(and(eq(rules.workspaceId, workspaceId), eq(rules.result, 'FAIL'), inArray(rules.attemptId, evidenceAttemptIds)))
    .groupBy(rules.attemptId, rules.ruleId, evidence.fileRef, evidence.fileSha256) : [];
  const failureCounts = new Map<string, FailureCounts>();
  for (const failure of failures) {
    const counts = failureCounts.get(failure.attemptId) ?? { byRule: new Map(), byFile: new Map(), total: 0 };
    counts.byRule.set(failure.ruleId, (counts.byRule.get(failure.ruleId) ?? 0) + failure.count);
    const hashes = counts.byFile.get(failure.fileRef) ?? new Map<string, FailureLocation>();
    const existing = hashes.get(failure.fileSha256);
    const { line, ruleId } = failure;
    if (!existing || line < existing.line || (line === existing.line && ruleId < existing.ruleId)) {
      hashes.set(failure.fileSha256, { line, ruleId });
    }
    counts.byFile.set(failure.fileRef, hashes);
    counts.total += failure.count;
    failureCounts.set(failure.attemptId, counts);
  }

  const { opinionScale } = await getQueueSettings(tx, workspaceId);
  const latestOpinions = await listLatestOpinionSummaries(tx, workspaceId, [...attempts.values()].map(({ attempt }) => attempt.id), opinionScale);
  const tips = await readWorkspaceVfTips(tx, viewer, { openOnly: false, roundIds: ids })
    .orderBy(...workspaceVfTipOrder);
  const selectedTips = new Map<string, typeof tips[number]>();
  for (const tip of tips) {
    if (!selectedTips.has(tip.roundId)) selectedTips.set(tip.roundId, tip);
  }
  const pending = await readVfPendingCounts(tx, workspaceId, [...selectedTips.values()]);
  const emptyCounts = new Map<string, number>();
  const failuresFor = (roundId: string) => failureCounts.get(succeeded.get(roundId)?.id ?? '');
  const attachmentMetadata = new Map<string, Map<string, boolean>>();
  const filesByRound = new Map<string, typeof pinned>();
  for (const row of pinned) {
    const rows = filesByRound.get(row.roundId) ?? [];
    rows.push(row);
    filesByRound.set(row.roundId, rows);
  }
  for (const roundId of filesByRound.keys()) {
    const rows = await listAttachmentsByParent(tx, { workspaceId, parentKind: 'validation_round_log', parentId: roundId, includeArchived: true });
    attachmentMetadata.set(roundId, new Map(rows.map(row => [row.id, row.archived])));
  }
  return { project: { ...project, gateAvailability }, materials, rounds: rounds.map((round, index): WorkspaceRound => {
    const latest = attempts.get(round.id);
    const attempt = latest?.attempt;
    const latestAttempt = attempt ? { ...attempt, startedAt: attempt.startedAt.toISOString(), endedAt: attempt.endedAt?.toISOString() ?? null } : null;
    const success = succeeded.get(round.id);
    const required = success && completedRequiredUnchecked.get(success.id);
    const counts = failuresFor(round.id);
    const tip = selectedTips.get(round.id);
    // Compare consecutive Round numbers only. A hidden predecessor does not expose a delta.
    const previous = rounds[index + 1];
    const comparable = previous?.seq === round.seq - 1;
    const previousCounts = comparable ? failuresFor(previous.id) : undefined;
    const rows = (filesByRound.get(round.id) ?? []).map((row): RoundWorkspace['rounds'][number]['roundLogFiles']['rows'][number] => {
      const fileRef = roundLogFileRef(row.attachmentId, row.entryName);
      const failureLocation = counts?.byFile.get(fileRef)?.get(row.contentSha256);
      const result = roundLogFileResult(success ?? (latest?.hasEnded ? { verdict: null } : undefined), failureLocation !== undefined);
      const deleted = attachmentMetadata.get(round.id)?.get(row.attachmentId) ?? true;
      return {
        seq: row.order, fileRef, entryName: row.entryName, attachmentId: row.attachmentId, contentSha256: row.contentSha256,
        lineCount: row.lineCount, byteCount: row.byteCount, result,
        deleted,
        change: null,
        firstFailure: deleted ? null : failureLocation ?? null,
      };
    });
    return {
      id: round.id, seq: round.seq, status: round.status, stage: round.stage, sampleCount: round.sampleCount,
      validation: round.validation ?? null, gateDecision: round.gateDecision ?? null,
      roundLogFiles: { roundId: round.id, seq: round.seq, rows }, latestAttempt,
      resultSent: sends.get(round.id) ?? null,
      latestCompletedVerdict: success?.verdict ?? null,
      latestCompletedRequiredUnchecked: required?.count ?? null,
      latestCompletedRequiredUncheckedSubject: required ? { requestId: required.requestId, attemptId: required.attemptId } : null,
      latestRequestCreatedAt: requestedAt.get(round.id) ?? null,
      latestOpinions: latestOpinions.get(latestAttempt?.id ?? '') ?? [],
      vfSnapshot: tip ? {
        requestId: tip.requestId, attemptId: tip.attemptId, verdictRevision: tip.verdictRevision,
        itemCount: tip.itemCount, pendingCount: pending.get(tip.requestId) ?? 0, recordedAt: tip.recordedAt.toISOString(),
      } : null,
      failureCount: counts?.total ?? 0,
      ruleChanges: comparable ? deltas(counts?.byRule ?? emptyCounts, previousCounts?.byRule ?? emptyCounts) : null,
    };
  }) };
}
