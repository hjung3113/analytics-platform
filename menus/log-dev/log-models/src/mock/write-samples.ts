/** Menu-owned repeatable conformance inputs (#2010); never imported by production screens. */
import { stageLifecycleFixture } from './fixtures';
import { stageValidationIssue } from './issues';
import { stageVfIssueSample, stageVfSample } from './vf-review/model';

let conformanceIssueUploads: string[] = [];
let conformanceIssueFilesToDelete: { issueId: string; attachmentId: string }[] = [];
export function setConformanceIssueUploads(uploadIds: readonly string[]): void {
  conformanceIssueUploads = [...uploadIds];
}
export function setConformanceIssueFilesToDelete(files: readonly { issueId: string; attachmentId: string }[]): void {
  conformanceIssueFilesToDelete = [...files];
}

let conformanceProjectUploads: string[] = [];
let conformanceProjectFilesToDelete: { projectId: string; attachmentId: string }[] = [];
export function setConformanceProjectUploads(uploadIds: readonly string[]): void {
  conformanceProjectUploads = [...uploadIds];
}
export function setConformanceProjectFilesToDelete(files: readonly { projectId: string; attachmentId: string }[]): void {
  conformanceProjectFilesToDelete = [...files];
}

let conformanceRoundArchives: string[] = [];
export function setConformanceRoundArchives(ids: readonly string[]): void {
  conformanceRoundArchives = [...ids];
}

// #1447 lifecycle actions are stateful; stage fresh mock-only targets for each conformance request.
const lifecycleSamples: Record<string, () => Record<string, unknown>> = {
  projectCreate: () => ({ modelId: stageLifecycleFixture({ withoutProject: true }).modelId, kind: 'new', ownerActorId: 'admin' }),
  projectMaterialAttach: () => {
    const uploadId = conformanceProjectUploads.shift();
    if (uploadId === undefined) throw new Error('Conformance project uploads must be staged before sampling projectMaterialAttach');
    return { projectId: stageLifecycleFixture().projectId, attachmentIds: [uploadId] };
  },
  roundLogFileDelete: () => {
    const attachmentId = conformanceRoundArchives.shift();
    if (attachmentId === undefined) throw new Error('Conformance Round logs must be linked before sampling roundLogFileDelete');
    return { attachmentId, reason: 'Superseded copy' };
  },
  projectMaterialDelete: () => {
    const file = conformanceProjectFilesToDelete.shift();
    if (file === undefined) throw new Error('Conformance project files must be linked before sampling projectMaterialDelete');
    return { ...file, reason: 'Replaced with the approved revision' };
  },
  projectSetStage: () => ({ id: stageLifecycleFixture({ noOpenRound: true }).projectId, toStage: 'beta', reason: '적합성 단계 이동' }),
  projectReopen: () => ({ id: stageLifecycleFixture({ cancelled: true }).projectId, reason: '적합성 재개' }),
  projectUpdate: () => ({ id: stageLifecycleFixture().projectId, targetDate: '2026-12-01' }),
  roundOpen: () => ({ projectId: stageLifecycleFixture({ noOpenRound: true }).projectId, sampleSet: { sourceOwner: 'synthetic', files: [{ fileRef: 's3://synthetic/conformance.log', order: 1, sha256: 'a'.repeat(64) }] } }),
  roundClose: () => ({ id: stageLifecycleFixture().roundId }),
  roundResultSend: () => ({ roundId: stageLifecycleFixture().roundId, recipient: '검증팀' }),
  requestCreate: () => ({ roundId: stageLifecycleFixture().roundId, priority: 1, immediate: false }),
  requestCancel: () => ({ id: stageLifecycleFixture().requestId }),
  requestRestore: () => ({ id: stageLifecycleFixture({ cancelledRequest: true }).requestId }),
  itemDecide: () => stageVfSample('itemDecide'),
  vfFollowupCreate: () => stageVfSample('vfFollowupCreate'),
  vfFollowupCancel: () => stageVfSample('vfFollowupCancel'),
  vfItemCreateIssue: () => stageVfIssueSample('vfItemCreateIssue'),
  vfItemLinkIssue: () => stageVfIssueSample('vfItemLinkIssue'),
  gateDecide: () => ({ roundId: stageLifecycleFixture().roundId, targetStage: 'beta', decision: 'rejected', reason: '적합성 검토' }),
  // #1808 human validation records: each request gets a fresh Round and issue.
  validationIssueRegister: () => { const t = stageLifecycleFixture(); return { projectId: t.projectId, firstRoundId: t.roundId, title: '적합성 항목', body: '적합성 설명' }; },
  validationIssueComment: () => ({ issueId: stageValidationIssue(stageLifecycleFixture()).issueId, body: '적합성 댓글' }),
  validationIssueAttachFiles: () => {
    const uploadId = conformanceIssueUploads.shift();
    if (uploadId === undefined) throw new Error('Conformance issue uploads must be staged before sampling validationIssueAttachFiles');
    return { issueId: stageValidationIssue(stageLifecycleFixture()).issueId, attachmentIds: [uploadId] };
  },
  validationIssueDeleteFile: () => {
    const file = conformanceIssueFilesToDelete.shift();
    if (file === undefined) throw new Error('Conformance issue files must be linked before sampling validationIssueDeleteFile');
    return { ...file, reason: 'Conformance file removal' };
  },
  validationIssueCorrect: () => ({ issueId: stageValidationIssue(stageLifecycleFixture()).issueId, field: 'body', body: '적합성 정정' }),
  validationIssueLinkOccurrence: () => { const t = stageLifecycleFixture(); return { issueId: stageValidationIssue(t).issueId, roundId: t.roundId }; },
  validationIssueLinkEvidence: () => ({ occurrenceId: stageValidationIssue(stageLifecycleFixture()).occurrenceId, refs: [{ fileRef: 's3://synthetic/sample-01.log', line: 1, fileSha256: 'a'.repeat(64) }] }),
  roundDiscussionComment: () => ({ roundId: stageLifecycleFixture().roundId, body: '적합성 Round 의견' }),
  // A fresh issue is at stateVersion "0", the version the harness reads from its own fresh sample.
  validationIssueChangeState: () => ({ issueId: stageValidationIssue(stageLifecycleFixture()).issueId, toState: 'investigating', assigneeActorId: 'admin' }),
};

export const logModelsWriteSamples: Readonly<Record<string, () => Record<string, unknown>>> = Object.fromEntries(
  Object.entries({ ...lifecycleSamples }).map(([name, sample]) => [`logLifecycle.${name}`, sample]),
);
