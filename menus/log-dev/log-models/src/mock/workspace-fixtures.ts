import { readRoundLogWindow, roundLogSampleSet, type RoundLogEntryPreviewRequest } from '@ap/contracts';
import type { RuleResult } from '../endpoints';
import { DEVELOPER, fixtureId, projects, requests, roundOwner, rounds } from './fixtures';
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
export const workspaceFixtureRules: Record<string, RuleResult[]> = {
  [failedAttempt]: [{ id: fixtureId(393372), ruleId: 'SYN-01', result: 'FAIL', required: true, expected: '합성 기대값', observed: '합성 실패',
    evidence: [{ fileRef, fileSha256: hash, line: 2, hasExcerpt: false }], hasExcerpt: false }],
};

// Direct fixture routes do not add rows to the shared model list and hierarchy fixtures.
export function seedWorkspaceFixtures() {
  const baseline = projects[0]!;
  const states = ['empty', 'ready', 'no-files', 'failed', 'complete'] as const;
  for (const [index, state] of states.entries()) {
    const projectId = fixtureId(393310 + index);
    const roundId = fixtureId(393320 + index);
    const hasRound = ['no-files', 'failed', 'complete'].includes(state);
    const seq = state === 'complete' ? 2 : 1;
    const hasLogs = state === 'failed' || state === 'complete';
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
    if (!hasLogs) continue;
    const template = requests[0]!;
    const verdict = state === 'failed' ? 'fail' : 'pass';
    const attemptId = state === 'failed' ? failedAttempt : fixtureId(393373);
    const requestId = fixtureId(393350 + index);
    requests.push({ ...structuredClone(template), id: requestId, roundId, projectId, modelId: project.modelId,
      modelCode: project.model.code, roundSeq: seq, createdAt: at, endedAt: at, latestVerdict: verdict,
      attempts: [{ ...template.attempts[0]!, id: attemptId, verdict, counts: verdict === 'fail' ? { FAIL: 1 } : { PASS: 1 },
        ruleCount: 1, requiredUnchecked: 0, startedAt: at, endedAt: at }] });
    if (state === 'complete') {
      rounds.push({ ...structuredClone(round), id: fixtureId(393325), seq: 1, status: 'closed',
        hasReceivedLogs: false, receivedEntries: [], sampleSet: roundLogSampleSet([]) });
      seedWorkspaceVfSnapshot(requestId, attemptId);
      round.gateDecisions.push({ id: fixtureId(393374), decision: 'approved', targetStage: 'beta', reason: '합성 검수 완료',
        selfApproved: false, decidedBy: DEVELOPER, at, exception: null, basis: {}, basisSummary: { attemptCount: 1, decisiveVerdict: 'pass', evidenceLinkCount: 0 } });
    }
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
