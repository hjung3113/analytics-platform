import { isUuid } from '@ap/contracts';
import type { Project, ProjectRegistrationInput, WriteResult } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { useI18n, useMenuAction, useMenuFetch } from '@ap/kernel';
import { useLayoutEffect, useRef, useState } from 'react';
import { actionNamed, endpointNamed } from '../endpoints';
import { registrationText as text } from './registration.messages';

const createProject = actionNamed('projectCreate');
const setProjectStage = actionNamed('projectSetStage');
const attachMaterials = actionNamed('projectMaterialAttach');
const openRound = actionNamed('roundOpen');
const createRequest = actionNamed('requestCreate');
const projectDetail = endpointNamed('projectDetail');
const DEFAULT_PRIORITY = 1;
const KICKOFF_STAGE = 'kickoff';

export const registrationWrites = [
  { id: 'create', label: text.create, permission: createProject.permission },
  { id: 'kickoff', label: text.kickoff, permission: setProjectStage.permission },
  { id: 'attach', label: text.attach, permission: attachMaterials.permission },
  { id: 'open', label: text.open, permission: openRound.permission },
  { id: 'request', label: text.request, permission: createRequest.permission },
] as const;

type Step = typeof registrationWrites[number]['id'];
type Cursor =
  | { next: 'create' }
  | { next: 'kickoff'; projectId: string; projectVersion: string }
  | { next: 'attach' | 'open'; projectId: string }
  | { next: 'request'; projectId: string; roundId: string };
type State =
  | { status: 'idle' | 'running'; cursor: Cursor }
  | { status: 'failed'; cursor: Cursor; result: WriteResult; submittedAttachmentIds: readonly string[] };
type KickoffStateCheck =
  | { kind: 'already_kickoff' }
  | { kind: 'registered_version'; version: string }
  | { kind: 'other' };

const missingReceipt: WriteResult = { outcome: 'unknown', data: null, version: null, fieldErrors: [] };
type Input = { modelId: string; fields: ProjectRegistrationInput; documents: string[]; logs: string[] };

function isKickoffRecheckable(result: WriteResult): boolean {
  return result.outcome === 'conflict'
    || (result.outcome === 'invalid' && result.fieldErrors.some(field => field.path[0] === 'toStage' && field.code === 'illegal_transition'));
}

function createdVersion(result: WriteResult): string | null {
  if (typeof result.data?.version === 'string' && result.data.version) return result.data.version;
  if (typeof result.version === 'string' && result.version) return result.version;
  return null;
}

function attachmentsForStep(step: Step, documents: readonly string[], logs: readonly string[]): readonly string[] {
  if (step === 'attach') return documents;
  if (step === 'open') return logs;
  return [];
}

export function useRegistrationStart() {
  const { tx } = useI18n();
  const create = useMenuAction(createProject);
  const setStage = useMenuAction(setProjectStage);
  const attach = useMenuAction(attachMaterials);
  const open = useMenuAction(openRound);
  const request = useMenuAction(createRequest);
  const readProject = useMenuFetch(projectDetail);
  const [state, setState] = useState<State>({ status: 'idle', cursor: { next: 'create' } });
  const flight = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => flight.current?.abort(), []);

  async function checkKickoffState(projectId: string, signal: AbortSignal): Promise<KickoffStateCheck> {
    const response = await readProject.fetch({ projectId }, signal);
    if (response.outcome !== 'ok') return { kind: 'other' };
    const detail = response.data as Project | null;
    if (!detail || detail.id.toLowerCase() !== projectId.toLowerCase()) return { kind: 'other' };
    if (detail.stage === KICKOFF_STAGE) return { kind: 'already_kickoff' };
    if (detail.stage === 'registered' && typeof detail.version === 'string' && detail.version) {
      return { kind: 'registered_version', version: detail.version };
    }
    return { kind: 'other' };
  }

  async function start({ modelId, fields, documents, logs }: Input, onSuccess: (projectId: string) => void, onFailure: (step: Step, result: WriteResult) => void) {
    if (flight.current || (state.status === 'failed' && state.result.outcome === 'unknown' && !state.result.retry)) return;
    const controller = new AbortController();
    flight.current = controller;
    let cursor = state.cursor;
    let retry = state.status === 'failed' && state.result.outcome === 'unknown' ? state.result.retry : undefined;
    try {
      while (true) {
        setState({ status: 'running', cursor });
        const submittedAttachmentIds = retry && state.status === 'failed'
          ? state.submittedAttachmentIds
          : attachmentsForStep(cursor.next, documents, logs);
        let result: WriteResult;
        switch (cursor.next) {
          case 'create':
            result = await (retry?.() ?? create.run({ modelId, kind: fields.kind, ownerActorId: fields.owner?.userId, softwareId: fields.software?.id ?? null, targetDate: fields.targetDate || null }));
            break;
          case 'kickoff': {
            const reason = tx(text.kickoffReason);
            result = await (retry?.() ?? setStage.run(
              { id: cursor.projectId, toStage: KICKOFF_STAGE, reason },
              { expectedVersion: cursor.projectVersion },
            ));
            if (controller.signal.aborted) return;
            if (isKickoffRecheckable(result)) {
              const checked = await checkKickoffState(cursor.projectId, controller.signal);
              if (controller.signal.aborted) return;
              if (checked.kind === 'already_kickoff') {
                cursor = { next: 'attach', projectId: cursor.projectId };
                retry = undefined;
                continue;
              }
              if (checked.kind === 'registered_version' && checked.version !== cursor.projectVersion) {
                cursor = { ...cursor, projectVersion: checked.version };
                result = await setStage.run(
                  { id: cursor.projectId, toStage: KICKOFF_STAGE, reason },
                  { expectedVersion: checked.version },
                );
                if (controller.signal.aborted) return;
                if (isKickoffRecheckable(result)) {
                  const after = await checkKickoffState(cursor.projectId, controller.signal);
                  if (controller.signal.aborted) return;
                  if (after.kind === 'already_kickoff') {
                    cursor = { next: 'attach', projectId: cursor.projectId };
                    retry = undefined;
                    continue;
                  }
                }
              }
            }
            break;
          }
          case 'attach':
            if (!documents.length) { cursor = { next: 'open', projectId: cursor.projectId }; continue; }
            result = await (retry?.() ?? attach.run({ projectId: cursor.projectId, attachmentIds: documents }));
            break;
          case 'open':
            if (!logs.length) { onSuccess(cursor.projectId); return; }
            result = await (retry?.() ?? open.run({ projectId: cursor.projectId, logUploads: { attachmentIds: logs } }));
            break;
          case 'request':
            result = await (retry?.() ?? request.run({ roundId: cursor.roundId, priority: DEFAULT_PRIORITY }));
            break;
        }
        if (controller.signal.aborted) return;
        const next = acknowledge(cursor, result);
        if (!next) {
          const failure = result.outcome === 'ok' ? missingReceipt : result;
          setState({ status: 'failed', cursor, result: failure, submittedAttachmentIds });
          onFailure(cursor.next, failure);
          return;
        }
        if (next.next === 'done') { onSuccess(next.projectId); return; }
        cursor = next;
        retry = undefined;
      }
    } catch (error) {
      // The Kernel rejects delivery if the generation changed. A same-generation exception has no confirmed receipt.
      if (!controller.signal.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
        setState({ status: 'failed', cursor, result: missingReceipt, submittedAttachmentIds: [] });
      }
    } finally {
      flight.current = null;
    }
  }
  return { state, start };
}

function acknowledge(cursor: Cursor, result: WriteResult): Cursor | { next: 'done'; projectId: string } | null {
  if (result.outcome !== 'ok') return null;
  switch (cursor.next) {
    case 'create': {
      const id = result.data?.projectId;
      const version = createdVersion(result);
      return typeof id === 'string' && isUuid(id) && version !== null
        ? { next: 'kickoff', projectId: id, projectVersion: version }
        : null;
    }
    case 'kickoff': return { next: 'attach', projectId: cursor.projectId };
    case 'attach': return { next: 'open', projectId: cursor.projectId };
    case 'open': {
      const id = result.data?.roundId;
      return typeof id === 'string' && isUuid(id) ? { ...cursor, next: 'request', roundId: id } : null;
    }
    case 'request': return { next: 'done', projectId: cursor.projectId };
  }
}
