import type { RoundWorkspace } from '@ap/contract-schemas';
import { roundLogFileRef, roundLogFileResult } from '@ap/contract-schemas/log-archive-inspector';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { executionAttempts as a, executionRequests as q, roundLogFiles as files, ruleResultEvidence as evidence, ruleResults as rules, vfReviewSnapshots } from '../../db/schema/log-lifecycle.js';
import type { DrizzleTx } from '../../db/tx.js';
import { listAttachmentsByParent } from '../attachments/index.js';
import type { Viewer } from '../log-knowledge/index.js';
import { getProjectDetail, listRounds } from './repositories/lifecycle-read.js';
import { listLatestOpinionSummaries } from './repositories/opinion-read.js';
import { getQueueSettings } from './repositories/queue-write.js';
import { readWorkspaceVfTips } from './repositories/vf-review-read.js';

type WorkspaceRound = RoundWorkspace['rounds'][number];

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

export async function readRoundWorkspace(tx: DrizzleTx, viewer: Viewer, projectId: string): Promise<RoundWorkspace | null> {
  const { workspaceId } = viewer;
  const detail = await getProjectDetail(tx, workspaceId, projectId, viewer);
  if (!detail) return null;
  const { id, modelId, model, softwareId, softwareLabel, kind, stage, owner, targetDate, version, openRound } = detail;
  const project = { id, modelId, model, softwareId, softwareLabel, kind, stage, owner, targetDate, version, openRound };
  const materials = await readProjectMaterials(tx, workspaceId, projectId);
  const { rows: rounds } = await listRounds(tx, workspaceId, projectId, viewer);
  if (!rounds.length) return { project, materials, rounds: [] };

  const ids = rounds.map(round => round.id);
  const latest = (successful: boolean) => tx.selectDistinctOn([q.roundId], {
    roundId: q.roundId, id: a.id, outcome: a.outcome, verdict: a.verdict, workerKind: a.workerKind, workerName: a.workerName,
    executorVersion: a.executorVersion,
    hasEnded: sql<boolean>`bool_or(${a.endedAt} is not null) over (partition by ${q.roundId})`,
  }).from(a)
    .innerJoin(q, and(eq(q.workspaceId, a.workspaceId), eq(q.id, a.requestId)))
    .where(and(eq(q.workspaceId, workspaceId), inArray(q.roundId, ids), successful ? eq(a.outcome, 'succeeded') : undefined))
    .orderBy(q.roundId, successful ? sql`${a.endedAt} desc nulls last` : desc(a.startedAt), desc(a.startedAt), desc(a.id));
  const attempts = new Map((await latest(false)).map(({ roundId, hasEnded, ...attempt }) => [roundId, { hasEnded, attempt }]));
  const succeeded = new Map((await latest(true)).map(({ roundId, ...attempt }) => [roundId, attempt]));
  const pinned = await tx.select().from(files)
    .where(and(eq(files.workspaceId, workspaceId), inArray(files.roundId, ids))).orderBy(asc(files.order));
  const successfulIds = [...succeeded.values()].map(attempt => attempt.id);
  const failures = successfulIds.length ? await tx.select({
    attemptId: rules.attemptId, ruleId: rules.ruleId, fileRef: evidence.fileRef, fileSha256: evidence.fileSha256,
    count: sql<number>`count(*)::int`,
  }).from(rules)
    .innerJoin(evidence, and(eq(rules.workspaceId, evidence.workspaceId), eq(rules.id, evidence.ruleResultId)))
    .where(and(eq(rules.workspaceId, workspaceId), eq(rules.result, 'FAIL'), inArray(rules.attemptId, successfulIds)))
    .groupBy(rules.attemptId, rules.ruleId, evidence.fileRef, evidence.fileSha256) : [];
  const failureCounts = new Map<string, { byRule: Map<string, number>; byFile: Map<string, Set<string>>; total: number }>();
  for (const failure of failures) {
    const counts = failureCounts.get(failure.attemptId) ?? { byRule: new Map(), byFile: new Map(), total: 0 };
    counts.byRule.set(failure.ruleId, (counts.byRule.get(failure.ruleId) ?? 0) + failure.count);
    const hashes = counts.byFile.get(failure.fileRef) ?? new Set<string>();
    hashes.add(failure.fileSha256);
    counts.byFile.set(failure.fileRef, hashes);
    counts.total += failure.count;
    failureCounts.set(failure.attemptId, counts);
  }

  const { opinionScale } = await getQueueSettings(tx, workspaceId);
  const latestOpinions = await listLatestOpinionSummaries(tx, workspaceId, [...attempts.values()].map(({ attempt }) => attempt.id), opinionScale);
  const snapshots = new Map<string, NonNullable<WorkspaceRound['vfSnapshot']>>();
  const tips = await readWorkspaceVfTips(tx, viewer, { openOnly: false, roundIds: ids })
    .orderBy(desc(vfReviewSnapshots.recordedAt), desc(vfReviewSnapshots.verdictRevision), desc(vfReviewSnapshots.requestId));
  for (const tip of tips) {
    if (!snapshots.has(tip.roundId)) snapshots.set(tip.roundId, {
      requestId: tip.requestId, attemptId: tip.attemptId, verdictRevision: tip.verdictRevision,
      itemCount: tip.itemCount, recordedAt: tip.recordedAt.toISOString(),
    });
  }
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
  return { project, materials, rounds: rounds.map((round, index): WorkspaceRound => {
    const latest = attempts.get(round.id);
    const latestAttempt = latest?.attempt ?? null;
    const success = succeeded.get(round.id);
    const counts = failuresFor(round.id);
    // Compare consecutive Round numbers only. A hidden predecessor does not expose a delta.
    const previous = rounds[index + 1];
    const comparable = previous?.seq === round.seq - 1;
    const previousCounts = comparable ? failuresFor(previous.id) : undefined;
    const rows = (filesByRound.get(round.id) ?? []).map((row): RoundWorkspace['rounds'][number]['roundLogFiles']['rows'][number] => {
      const fileRef = roundLogFileRef(row.attachmentId, row.entryName);
      const cited = counts?.byFile.get(fileRef)?.has(row.contentSha256) ?? false;
      const result = roundLogFileResult(success ?? (latest?.hasEnded ? { verdict: null } : undefined), cited);
      return {
        seq: row.order, fileRef, entryName: row.entryName, attachmentId: row.attachmentId, contentSha256: row.contentSha256,
        lineCount: row.lineCount, byteCount: row.byteCount, result,
        deleted: attachmentMetadata.get(round.id)?.get(row.attachmentId) ?? true,
        change: null,
      };
    });
    return {
      id: round.id, seq: round.seq, status: round.status, stage: round.stage, sampleCount: round.sampleCount,
      validation: round.validation ?? null, gateDecision: round.gateDecision ?? null,
      roundLogFiles: { roundId: round.id, seq: round.seq, rows }, latestAttempt,
      latestOpinions: latestOpinions.get(latestAttempt?.id ?? '') ?? [], vfSnapshot: snapshots.get(round.id) ?? null,
      failureCount: counts?.total ?? 0,
      ruleChanges: comparable ? deltas(counts?.byRule ?? emptyCounts, previousCounts?.byRule ?? emptyCounts) : null,
    };
  }) };
}
