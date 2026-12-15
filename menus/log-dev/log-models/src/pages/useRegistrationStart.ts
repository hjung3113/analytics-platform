import { isUuid } from '@ap/contracts';
import {
  evaluateSubject, hasReadAnswer, isClosedProjectStage, proveRead, requireRight, useSubject,
  type Model, type Project, type ProjectRegistrationInput, type ReadState, type RoundDetail, type SubjectHandle, type WriteResult,
} from '@ap/feature-screens/operator-screens/log-lifecycle';
import { useI18n, useMenuAction, usePlatform } from '@ap/kernel';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { actionNamed } from '../endpoints';
import { protectedLifecycleApi } from './lifecycleApi';
import { registrationText as text } from './registration.messages';

const createProject = actionNamed('projectCreate');
const attachMaterials = actionNamed('projectMaterialAttach');
const openRound = actionNamed('roundOpen');
const createRequest = actionNamed('requestCreate');
const DEFAULT_PRIORITY = 1;

export const registrationWrites = [
  { id: 'create', label: text.create, permission: createProject.permission },
  { id: 'attach', label: text.attach, permission: attachMaterials.permission },
  { id: 'open', label: text.open, permission: openRound.permission },
  { id: 'request', label: text.request, permission: createRequest.permission },
] as const;

type Step = typeof registrationWrites[number]['id'];
type Cursor =
  | { next: 'create' }
  | { next: 'attach' | 'open'; projectId: string }
  | { next: 'request'; projectId: string; roundId: string }
  | { next: 'done'; projectId: string; roundId?: string };

const initialCursor = { next: 'create' } as const;
const missingReceipt: WriteResult = { outcome: 'unknown', data: null, version: null, fieldErrors: [] };
const stageChanged: WriteResult = {
  outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['expectedStage'], code: 'project_stage_changed' }],
};
export function registrationModel(data: { rows: Model[] } | null, modelId: string): Model | null {
  return Array.isArray(data?.rows) ? data.rows.find(item => item.id === modelId) ?? null : null;
}

type Input = { modelId: string; fields: ProjectRegistrationInput; documents: string[]; logs: string[] };
type Submission = {
  input: Input;
  onSuccess(projectId: string): void;
  onFailure(step: Step, result: WriteResult): void;
  retry?: WriteResult['retry'];
};
type Running = { status: 'running'; cursor: Cursor; submission: Submission; previousModelEpoch?: number };
type Failure = {
  status: 'failed'; cursor: Cursor & { next: Step }; submission: Submission; result: WriteResult;
  submittedAttachmentIds: readonly string[]; recheckProject: boolean;
};
type State = { status: 'idle' | 'retired'; cursor: Cursor } | Running | Failure;

function attachmentsForStep(step: Step, { documents, logs }: Input): readonly string[] {
  if (step === 'attach') return documents;
  if (step === 'open') return logs;
  return [];
}

/** The receipt chooses IDs. Only these separately authorized read proofs may admit the next step. */
function useRegistrationProof(modelId: string, modelRead: ReadState<{ rows: Model[] }>, model: SubjectHandle<Model>, state: State) {
  const { can } = usePlatform();
  const { cursor } = state;
  const projectId = cursor.next === 'create' ? undefined : cursor.projectId;
  const roundId = 'roundId' in cursor ? cursor.roundId : undefined;
  const projected = model.value?.project;
  // A stage refusal supersedes the old projection. Only a new exact Project read can authorize the workspace link.
  const recheckProject = state.status === 'failed' && state.recheckProject;
  const matchingProject = !recheckProject && projectId !== undefined && projected?.projectId === projectId && typeof projected.stage === 'string'
    ? projected : null;
  const useExactProject = state.status !== 'retired' && model.isHeld && projectId !== undefined && !matchingProject;
  const projectRead = protectedLifecycleApi.useRead<Project>('projectDetail', { projectId }, useExactProject, recheckProject ? 'registration-stage-change' : undefined);
  const projectProof = proveRead(projectRead, item =>
    item && item.id === projectId && item.modelId === modelId && typeof item.stage === 'string' ? item : null);
  const project = matchingProject ?? (hasReadAnswer(projectProof) ? projectProof.value : null);

  const latest = matchingProject?.latestRound;
  const matchingRound = roundId !== undefined && latest?.id === roundId && typeof latest.status === 'string' ? latest : null;
  const useExactRound = state.status !== 'retired' && !!project && roundId !== undefined && !matchingRound;
  const roundRead = protectedLifecycleApi.useRead<RoundDetail>('roundDetail', { roundId }, useExactRound);
  const roundProof = proveRead(roundRead, item =>
    item && item.id === roundId && item.projectId === projectId && typeof item.status === 'string' ? item : null);
  const round = matchingRound ?? (hasReadAnswer(roundProof) ? roundProof.value : null);

  const replayCreate = state.status === 'running' ? !!state.submission.retry
    : state.status === 'failed' && state.result.outcome === 'unknown' && !!state.result.retry;
  const modelProof = proveRead(modelRead, data => registrationModel(data, modelId));
  const requiresFreshModel = state.status === 'running' && state.previousModelEpoch === modelRead.protection?.refreshEpoch;
  const input = state.status === 'running' ? state.submission.input : undefined;
  const skipsWrite = input && ((cursor.next === 'attach' && !input.documents.length) || (cursor.next === 'open' && !input.logs.length));
  const right = skipsWrite ? undefined : registrationWrites.find(write => write.id === cursor.next);
  const prerequisites = [
    ...(right ? [requireRight(can(right.permission))] : []),
    ...(useExactProject ? [projectProof] : []),
    ...(useExactRound ? [roundProof] : []),
    ...(cursor.next === 'request' && round ? [requireRight(round.status === 'open')] : []),
    ...(requiresFreshModel ? [{ kind: 'proving', gateClosed: false } as const] : []),
  ];
  const subject = evaluateSubject(JSON.stringify([modelId, projectId, roundId]), modelProof, ...prerequisites);
  const eligible = cursor.next !== 'create' || (model.value?.active !== false &&
    (replayCreate || !projected || isClosedProjectStage(projected.stage)));
  const notice = useExactProject && project === null ? projectRead : useExactRound && round === null ? roundRead : null;

  return { subject, project, eligible, notice };
}

export function useRegistrationStart(modelId: string, modelRead: ReadState<{ rows: Model[] }>, model: SubjectHandle<Model>) {
  const { tx } = useI18n();
  const create = useMenuAction(createProject);
  const attach = useMenuAction(attachMaterials);
  const open = useMenuAction(openRound);
  const request = useMenuAction(createRequest);
  const [state, setState] = useState<State>({ status: 'idle', cursor: initialCursor });
  const proof = useRegistrationProof(modelId, modelRead, model, state);
  const { send } = useSubject(proof.subject);
  const flight = useRef<Running | null>(null);
  const reported = useRef<Failure | null>(null);
  useLayoutEffect(() => () => { flight.current = null; }, []);

  useLayoutEffect(() => {
    if (state.status !== 'running' && state.status !== 'failed') return;
    if (proof.subject.isLost) {
      flight.current = null;
      setState({ status: 'retired', cursor: state.cursor });
    }
  }, [proof.subject.isLost, state]);

  useEffect(() => {
    if (state.status === 'failed' && model.isHeld && !proof.subject.isLost && reported.current !== state) {
      reported.current = state;
      state.submission.onFailure(state.cursor.next, state.result);
    }
    if (state.status !== 'running' || flight.current === state || !proof.eligible) return;
    const { cursor, submission } = state;
    const { input, retry } = submission;
    const { documents, logs, fields } = input;
    send(() => {
      // Consume this committed cursor once. The slot is cleared on owner retirement or when a later cursor commits.
      flight.current = state;
      const advance = (next: Cursor, previousModelEpoch?: number) => setState(current => current === state
        ? { status: 'running', cursor: next, submission: { ...submission, retry: undefined },
            ...(previousModelEpoch === undefined ? {} : { previousModelEpoch }) } : current);
      if (cursor.next === 'done') {
        submission.onSuccess(cursor.projectId);
        return;
      }
      if (cursor.next === 'attach' && !documents.length) {
        advance({ next: 'open', projectId: cursor.projectId });
        return;
      }
      if (cursor.next === 'open' && !logs.length) {
        advance({ next: 'done', projectId: cursor.projectId });
        return;
      }
      const step = cursor.next;
      const submittedAttachmentIds = attachmentsForStep(step, input);
      const fail = (result: WriteResult, recheckProject = false) => setState(current => current === state
        ? { status: 'failed', cursor, submission, result, submittedAttachmentIds, recheckProject } : current);
      if (step === 'open' && proof.project?.stage !== 'kickoff') {
        fail(stageChanged);
        return;
      }
      const modelEpoch = modelRead.protection?.refreshEpoch;
      async function dispatch(): Promise<WriteResult> {
        if (retry) return retry();
        switch (cursor.next) {
          case 'create': return create.run({
            modelId: input.modelId, kind: fields.kind, ownerActorId: fields.owner?.userId,
            softwareId: fields.software?.id ?? null, targetDate: fields.targetDate || null,
            kickoff: { reason: tx(text.kickoffReason) },
          });
          case 'attach': return attach.run({ projectId: cursor.projectId, attachmentIds: documents });
          case 'open': return open.run({ projectId: cursor.projectId, expectedStage: 'kickoff', logUploads: { attachmentIds: logs } });
          case 'request': return request.run({ roundId: cursor.roundId, priority: DEFAULT_PRIORITY });
          case 'done': return missingReceipt;
        }
      }
      void dispatch().then(result => {
        if (flight.current !== state) return;
        if (refusesRegistrationTarget(step, result)) {
          setState(current => current === state ? { status: 'retired', cursor } : current);
          return;
        }
        const next = acknowledge(cursor, result, submittedAttachmentIds);
        if (next) advance(next, step === 'request' ? undefined : modelEpoch);
        else fail(result.outcome === 'ok' ? missingReceipt : result, step === 'open' && rejectsField(result, 'expectedStage', 'project_stage_changed'));
      }, error => {
        // Kernel still records invalidation for writes whose delivery is rejected with their owner.
        if (flight.current === state && !(error instanceof DOMException && error.name === 'AbortError')) fail(missingReceipt);
      });
    });
  });

  function start(input: Input, onSuccess: Submission['onSuccess'], onFailure: Submission['onFailure']) {
    if (input.modelId !== modelId || state.status === 'running' || state.status === 'retired' || (state.status === 'failed' && state.recheckProject) || !proof.eligible) return;
    const unknown = state.status === 'failed' && state.result.outcome === 'unknown' ? state : null;
    if (unknown && !unknown.result.retry) return;
    send(() => setState(current => current === state ? {
      status: 'running', cursor: state.cursor,
      submission: { input: unknown?.submission.input ?? structuredClone(input), onSuccess, onFailure, retry: unknown?.result.retry },
    } : current));
  }
  const frozen = state.status === 'running'
    || (state.status === 'failed' && (state.cursor.next !== 'create' || state.result.outcome === 'unknown'));
  const frozenKind = frozen ? state.submission.input.fields.kind : undefined;
  return { state, start, proof: proof.subject, proofNotice: proof.notice, frozenKind };
}

function rejectsField(result: WriteResult, field: string, ...codes: string[]): boolean {
  return result.outcome === 'invalid' && result.fieldErrors.some(({ path, code }) =>
    path.length === 1 && path[0] === field && codes.includes(code));
}

function refusesRegistrationTarget(step: Step, result: WriteResult): boolean {
  switch (step) {
    case 'create': return rejectsField(result, 'modelId', 'not_found', 'inactive');
    case 'attach': return result.outcome === 'not_found';
    case 'open': return rejectsField(result, 'projectId', 'not_found');
    case 'request': return rejectsField(result, 'roundId', 'not_found', 'round_closed');
  }
}

function acknowledge(cursor: Cursor, result: WriteResult, submittedAttachmentIds: readonly string[]): Cursor | null {
  if (result.outcome !== 'ok') return null;
  switch (cursor.next) {
    case 'create': {
      const id = result.data?.projectId;
      return typeof id === 'string' && isUuid(id) ? { next: 'attach', projectId: id.toLowerCase() } : null;
    }
    case 'attach': {
      const attachmentIds = result.data?.attachmentIds;
      if (!Array.isArray(attachmentIds) || attachmentIds.length !== submittedAttachmentIds.length) return null;
      const confirmed = new Set<unknown>(attachmentIds);
      return submittedAttachmentIds.every(id => confirmed.has(id)) ? { next: 'open', projectId: cursor.projectId } : null;
    }
    case 'open': {
      const id = result.data?.roundId;
      return typeof id === 'string' && isUuid(id) ? { next: 'request', projectId: cursor.projectId, roundId: id.toLowerCase() } : null;
    }
    case 'request': {
      const id = result.data?.requestId;
      return typeof id === 'string' && isUuid(id) ? { ...cursor, next: 'done' } : null;
    }
    case 'done': return null;
  }
}
