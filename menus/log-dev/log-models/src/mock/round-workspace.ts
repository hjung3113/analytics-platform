import type { RoundDetail } from '../endpoints';
import { roundLogFileRef, roundLogFileResult, type RoundWorkspace } from '@ap/contracts';
import type { RoleId } from '@ap/mock-server';

import { findMaterialProject, mockRoundOwnerVisible, OPINION_ATTEMPT_ID, requests, rounds, type StoredRound } from './fixtures';
import { opinionRules, unlinkedOpinions } from './opinions';
import { readProjectMaterials } from './project-materials';
import { latestMockRoundSend, mockLatestAttemptOrder } from './round-result-send';
import { mockRoundLogDeleted } from './round-logs';
import { catalogSoftwareLabel } from './software';
import { ruleResultsByAttempt } from './workspace-fixtures';
import { mockRoundVfSnapshot } from './vf-review/model';

const syntheticWorker = { workerKind: 'validator', workerName: 'SYNTHETIC FIXTURE', executorVersion: '1.0' };
const unknownWorker = { workerKind: null, workerName: null, executorVersion: null };
type FailureLocation = NonNullable<RoundWorkspace['rounds'][number]['roundLogFiles']['rows'][number]['firstFailure']>;

export function mockRoundState(round: StoredRound) {
  const roundRequests = requests.filter(request => request.roundId === round.id);
  const latestRequest = roundRequests.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id))[0];
  const attempts = roundRequests.flatMap(request => request.attempts);
  const success = attempts.filter(attempt => attempt.outcome === 'succeeded')
    .sort((a, b) => Date.parse(b.endedAt ?? '') - Date.parse(a.endedAt ?? '') ||
      Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.id.localeCompare(a.id))[0];
  const state = latestRequest?.state;
  const validation = state === 'queued' || state === 'claimed' ? state : success?.verdict ?? 'none';
  const gateDecision = [...round.gateDecisions]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id))[0]?.decision ?? null;
  const successRequest = success && roundRequests.find(request => request.attempts.includes(success));
  return { summary: { validation, gateDecision }, latestRequest, attempts, success, successRequest };
}

function failureEvidence(attemptId: string | undefined) {
  const byRule = new Map<string, number>();
  const byFile = new Map<string, Map<string, FailureLocation>>();
  const results = ruleResultsByAttempt[attemptId ?? ''] ?? [];
  for (const rule of results) {
    if (rule.result !== 'FAIL') continue;
    const { ruleId } = rule;
    byRule.set(ruleId, (byRule.get(ruleId) ?? 0) + rule.evidence.length);
    for (const { fileRef, fileSha256, line } of rule.evidence) {
      const hashes = byFile.get(fileRef) ?? new Map<string, FailureLocation>();
      const existing = hashes.get(fileSha256);
      if (!existing || line < existing.line || (line === existing.line && ruleId < existing.ruleId)) {
        hashes.set(fileSha256, { line, ruleId });
      }
      byFile.set(fileRef, hashes);
    }
  }
  return { byRule, byFile };
}

function resultsFor(round: StoredRound) {
  const { summary, latestRequest, attempts, success, successRequest } = mockRoundState(round);
  const latest = [...attempts].sort(mockLatestAttemptOrder)[0];
  return { summary, latestRequest, latest, success, successRequest, hasEnded: attempts.some(attempt => attempt.endedAt != null),
    ...failureEvidence(success?.id) };
}

export function nextMockRoundSeq(projectId: string): number {
  return rounds.reduce((max, round) => round.projectId === projectId ? Math.max(max, round.seq) : max, 0) + 1;
}

export function readMockRoundWorkspace(projectId: string, actor: RoleId, { canOpenRound }: { canOpenRound: boolean }, gateFor: (round: RoundDetail, actor: string) => RoundDetail['gateAvailability']): RoundWorkspace | null {
  const found = findMaterialProject(projectId, actor);
  if (!found) return null;
  const { id, modelId, model, softwareId, kind, stage, owner, targetDate, version } = found;
  const projectRounds = rounds.filter(round => round.projectId === projectId && mockRoundOwnerVisible(round, actor)).sort((a, b) => b.seq - a.seq);
  const nextRoundSeq = canOpenRound ? nextMockRoundSeq(projectId) : null;
  const activeRound = projectRounds.find(round => round.id === found.openRound?.id);
  const openRound = activeRound ? found.openRound : null;
  const gate = activeRound ? gateFor(activeRound, actor) : null;
  const gateAvailability = gate ? { allowed: Object.values(gate.decisions).some(decision => decision.allowed), reasons: gate.reasons } : null;
  const project = { id, modelId, model, softwareId, softwareLabel: catalogSoftwareLabel(modelId, softwareId), kind, stage, owner, targetDate, version, openRound, nextRoundSeq, gateAvailability };
  const results = projectRounds.map(resultsFor);
  return {
    project,
    materials: readProjectMaterials(projectId),
    rounds: projectRounds.map((round, index) => {
      const { summary, latestRequest, latest, success, successRequest, hasEnded, byRule, byFile } = results[index]!;
      const previous = projectRounds[index + 1]?.seq === round.seq - 1 ? results[index + 1] : undefined;
      const ruleChanges = previous ? [...new Set([...byRule.keys(), ...previous.byRule.keys()])].sort().flatMap(ruleId => {
        const failDelta = (byRule.get(ruleId) ?? 0) - (previous.byRule.get(ruleId) ?? 0);
        return failDelta ? [{ ruleId, failDelta }] : [];
      }) : null;
      const rows = (round.receivedEntries ?? []).map(({ order, ...entry }): RoundWorkspace['rounds'][number]['roundLogFiles']['rows'][number] => {
        const fileRef = roundLogFileRef(entry.attachmentId, entry.entryName);
        const failureLocation = byFile.get(fileRef)?.get(entry.contentSha256);
        const result = roundLogFileResult(success ?? (hasEnded ? { verdict: null } : undefined), failureLocation !== undefined);
        const deleted = mockRoundLogDeleted(round.id, entry.attachmentId);
        return { ...entry, seq: order, fileRef, result, deleted, change: null,
          firstFailure: deleted ? null : failureLocation ?? null };
      });
      const requiredCount = success?.requiredUnchecked ?? null;
      return {
        id: round.id, seq: round.seq, stage: round.stage, status: round.status, sampleCount: round.sampleSet.files.length,
        ...summary,
        roundLogFiles: { roundId: round.id, seq: round.seq, rows },
        resultSent: latestMockRoundSend(projectId, round.id),
        latestCompletedVerdict: success?.verdict ?? null,
        latestCompletedRequiredUnchecked: requiredCount,
        latestCompletedRequiredUncheckedSubject: success && successRequest && requiredCount !== null
          ? { requestId: successRequest.id, attemptId: success.id } : null,
        latestRequestCreatedAt: latestRequest?.createdAt ?? null,
        latestAttempt: latest ? {
          id: latest.id, outcome: latest.outcome, verdict: latest.verdict,
          startedAt: latest.startedAt, endedAt: latest.endedAt,
          ...(latest.id === OPINION_ATTEMPT_ID ? syntheticWorker : unknownWorker),
        } : null,
        latestOpinions: latest?.id === OPINION_ATTEMPT_ID ? [
          ...opinionRules.flatMap(rule => rule.opinion ? [{ itemKey: rule.ruleId, ...rule.opinion }] : []),
          ...unlinkedOpinions,
        ].sort((a, b) => b.at.localeCompare(a.at) || a.itemKey.localeCompare(b.itemKey)) : [],
        vfSnapshot: mockRoundVfSnapshot(round.id),
        failureCount: [...byRule.values()].reduce((sum, count) => sum + count, 0),
        ruleChanges,
      };
    }),
  };
}
