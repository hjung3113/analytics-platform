import { readRoundLogWindow, roundLogSampleSet, type RoundLogEntryPreviewRequest } from '@ap/contracts';
import type { RuleResult } from '../endpoints';
import { ATTEMPT_ID, OPINION_ATTEMPT_ID, DEVELOPER, events, fixtureId, projects, requests, roundOwner, rounds, rules } from './fixtures';
import { opinionRules } from './opinions';
import { seedProjectMaterial } from './project-materials';
import { seedWorkspaceVfSnapshot } from './vf-review/model';

const at = '2026-11-03T00:00:00Z';
const lineCount = 3;
const logText = '합성 시작\n합성 실패\n합성 종료';
const hash = '96fd9fac584e8a2f5061799b9b1d56f2b30f3d8cfbd872a59a906ddf962ed463';
const attachmentId = fixtureId(393380);
const entryName = 'log-2026-11-03T00.gz';
const file = { order: 1, attachmentId, entryName, contentSha256: hash, lineCount, byteCount: 41 };
const passedFile = { ...file, attachmentId: fixtureId(393381) };
const fileRef = `${attachmentId}#${entryName}`;
async function* fixtureText() { yield logText; }
const failedAttempt = fixtureId(393371);
export const ruleResultsByAttempt: Record<string, RuleResult[]> = {
  [ATTEMPT_ID]: rules,
  [OPINION_ATTEMPT_ID]: opinionRules,
  [failedAttempt]: [{ id: fixtureId(393372), ruleId: 'SYN-01', result: 'FAIL', required: true, expected: '합성 기대값', observed: '합성 실패',
    evidence: [{ fileRef, fileSha256: hash, line: 2, hasExcerpt: false }], hasExcerpt: false }],
};

// Direct fixture routes do not add rows to the shared model list and hierarchy fixtures.
export function seedWorkspaceFixtures() {
  const baseline = projects[0]!;
  const states = ['empty', 'ready', 'no-files', 'failed', 'complete', 'no-request', 'queued', 'running', 'execution-failed', 'expired', 'sent'] as const;
  for (const [index, state] of states.entries()) {
    const projectId = fixtureId(393310 + index);
    const roundId = fixtureId(393320 + index);
    const hasRound = state !== 'empty' && state !== 'ready';
    const seq = state === 'complete' ? 2 : 1;
    const hasLogs = hasRound && state !== 'no-files';
    const project = { ...structuredClone(baseline), id: projectId, modelId: fixtureId(393330 + index), softwareId: null,
      model: { code: `SYN-${index + 1}`, name: `합성 모델 ${String.fromCharCode(65 + index)}`, vendorName: '합성 설비사' },
      openRound: hasRound ? { id: roundId, seq } : null };
    projects.push(project);
    if (state !== 'empty') seedProjectMaterial(projectId, { id: fixtureId(393340 + index), name: '합성 명세서.txt',
      sizeBytes: 15, mimeType: 'text/plain', linkedAt: at, uploadedByActorId: DEVELOPER.id });
    if (!hasRound) continue;
    const entries = hasLogs ? [state === 'failed' ? file : passedFile] : [];
    const round = { ...structuredClone(rounds[0]!), ...roundOwner(project), id: roundId, projectId, seq,
      sampleSet: roundLogSampleSet(entries), hasReceivedLogs: hasLogs, receivedEntries: entries };
    rounds.push(round);
    if (!hasLogs || state === 'no-request') continue;
    const template = requests[0]!;
    const requestStates = { queued: 'queued', running: 'claimed', 'execution-failed': 'failed', expired: 'expired' };
    const outcomes = { running: 'running', 'execution-failed': 'failed', expired: 'lease_expired' };
    const requestState = state in requestStates ? requestStates[state as keyof typeof requestStates] : 'succeeded';
    const outcome = state in outcomes ? outcomes[state as keyof typeof outcomes] : 'succeeded';
    const verdict = requestState === 'succeeded' ? (state === 'failed' ? 'fail' : 'pass') : null;
    const attemptId = state === 'failed' ? failedAttempt : fixtureId(393390 + index);
    const waiting = requestState === 'queued';
    if (verdict === 'pass') ruleResultsByAttempt[attemptId] = [{ id: fixtureId(393410 + index), ruleId: 'SYN-01',
      result: 'PASS', required: true, expected: '합성 기대값', observed: '합성 일치', evidence: [], hasExcerpt: false }];
    const endedAt = waiting || requestState === 'claimed' ? null : at;
    const requestId = fixtureId(393350 + index);
    requests.push({ ...structuredClone(template), id: requestId, roundId, projectId, modelId: project.modelId,
      modelCode: project.model.code, roundSeq: seq, state: requestState, attemptCount: waiting ? 0 : 1, createdAt: at, endedAt, latestVerdict: verdict,
      attempts: waiting ? [] : [{ ...template.attempts[0]!, id: attemptId, outcome, verdict, counts: ruleResultsByAttempt[attemptId]?.[0] ? { [ruleResultsByAttempt[attemptId][0].result]: 1 } : {},
        ruleCount: ruleResultsByAttempt[attemptId]?.length ?? 0, requiredUnchecked: 0, startedAt: at, endedAt }] });
    if (state === 'complete') {
      rounds.push({ ...structuredClone(round), id: fixtureId(393360), seq: 1, status: 'closed',
        hasReceivedLogs: false, receivedEntries: [], sampleSet: roundLogSampleSet([]) });
    }
    if (state === 'complete' || state === 'sent') {
      seedWorkspaceVfSnapshot(requestId, attemptId);
      round.gateDecisions.push({ id: fixtureId(393440 + index), decision: 'approved', targetStage: 'beta', reason: '합성 검수 완료',
        selfApproved: false, decidedBy: DEVELOPER, at, exception: null, basis: {}, basisSummary: { attemptCount: 1, decisiveVerdict: 'pass', evidenceLinkCount: 0 } });
    }
    if (state === 'sent') events.push({ id: fixtureId(393375), projectId, kind: 'result_sent', actor: DEVELOPER, at, before: null, reason: null,
      after: { roundId, recipient: '합성 검증팀' } });
  }
}

export async function previewWorkspaceFixture({ roundId, fileRef: requested, line, limit }: RoundLogEntryPreviewRequest) {
  if (roundId !== fixtureId(393323) || requested !== fileRef) return null;
  if (line > lineCount) return { ok: false as const, code: 'preview.line_out_of_range' as const };
  const result = await readRoundLogWindow(fixtureText(), { from: line, lineCount, limit });
  if (!result.ok) return result;
  const { ok, ...window } = result;
  return { ok, data: { ...window, fileRef, sha256: hash, lineCount } };
}
