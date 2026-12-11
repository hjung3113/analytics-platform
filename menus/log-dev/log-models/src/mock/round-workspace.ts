import type { RoundWorkspace } from '@ap/contracts';
import type { RoleId } from '@ap/mock-server';

import { ATTEMPT_ID, findMaterialProject, OPINION_ATTEMPT_ID, requests, rounds, rules, type StoredRound } from './fixtures';
import { opinionRules, unlinkedOpinions } from './opinions';
import { readProjectMaterials } from './project-materials';
import { mockRoundLogDeleted } from './round-logs';
import { catalogSoftwareLabel } from './software';
import { mockRoundVfSnapshot } from './vf-review/model';

const syntheticWorker = { workerKind: 'validator', workerName: 'SYNTHETIC FIXTURE', executorVersion: '1.0' };
const unknownWorker = { workerKind: null, workerName: null, executorVersion: null };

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
  return { summary: { validation, gateDecision }, attempts, success };
}

function resultsFor(round: StoredRound) {
  const { summary, attempts, success } = mockRoundState(round);
  const latest = [...attempts].sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))[0];
  const byRule = new Map<string, number>();
  const byFile = new Map<string, number>();
  const results = success?.id === ATTEMPT_ID ? rules : success?.id === OPINION_ATTEMPT_ID ? opinionRules : [];
  for (const rule of results) {
    if (rule.result !== 'FAIL') continue;
    byRule.set(rule.ruleId, rule.evidence.length);
    for (const location of rule.evidence) byFile.set(location.fileRef, (byFile.get(location.fileRef) ?? 0) + 1);
  }
  return { summary, latest, success, hasEnded: attempts.some(attempt => attempt.endedAt != null), byRule, byFile };
}

export function readMockRoundWorkspace(projectId: string, actor: RoleId): RoundWorkspace | null {
  const found = findMaterialProject(projectId, actor);
  if (!found) return null;
  const { id, modelId, model, softwareId, kind, stage, owner, targetDate, version, openRound } = found;
  const project = { id, modelId, model, softwareId, softwareLabel: catalogSoftwareLabel(modelId, softwareId), kind, stage, owner, targetDate, version, openRound };
  const projectRounds = rounds.filter(round => round.projectId === projectId).sort((a, b) => b.seq - a.seq);
  const results = projectRounds.map(resultsFor);
  return {
    project,
    materials: readProjectMaterials(projectId),
    rounds: projectRounds.map((round, index) => {
      const { summary, latest, success, hasEnded, byRule, byFile } = results[index]!;
      const previous = projectRounds[index + 1]?.seq === round.seq - 1 ? results[index + 1] : undefined;
      const ruleChanges = previous ? [...new Set([...byRule.keys(), ...previous.byRule.keys()])].sort().flatMap(ruleId => {
        const failDelta = (byRule.get(ruleId) ?? 0) - (previous.byRule.get(ruleId) ?? 0);
        return failDelta ? [{ ruleId, failDelta }] : [];
      }) : null;
      const rows = (round.receivedEntries ?? []).map(({ order, ...entry }): RoundWorkspace['rounds'][number]['roundLogFiles']['rows'][number] => {
        const fileRef = `${entry.attachmentId}#${entry.entryName}`;
        const failed = byFile.get(fileRef) ?? 0;
        let result: RoundWorkspace['rounds'][number]['roundLogFiles']['rows'][number]['result'] = 'unconfirmed';
        if (failed) result = 'fail';
        else if (success?.verdict === 'pass') result = 'pass';
        else if (!hasEnded) result = 'pending';
        return { ...entry, seq: order, fileRef, result, deleted: mockRoundLogDeleted(round.id, entry.attachmentId), change: null };
      });
      return {
        id: round.id, seq: round.seq, stage: round.stage, status: round.status, sampleCount: round.sampleSet.files.length,
        ...summary,
        roundLogFiles: { roundId: round.id, seq: round.seq, rows },
        latestAttempt: latest ? {
          id: latest.id, outcome: latest.outcome, verdict: latest.verdict,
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
