import { isUuid } from '@ap/contracts';
import type { ProjectRegistrationInput, WriteResult } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { useI18n, useMenuAction } from '@ap/kernel';
import { useLayoutEffect, useRef, useState } from 'react';
import { actionNamed } from '../endpoints';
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
  | { next: 'request'; projectId: string; roundId: string };
type State =
  | { status: 'idle' | 'running'; cursor: Cursor }
  | { status: 'failed'; cursor: Cursor; result: WriteResult; submittedAttachmentIds: readonly string[] };

const missingReceipt: WriteResult = { outcome: 'unknown', data: null, version: null, fieldErrors: [] };
type Input = { modelId: string; fields: ProjectRegistrationInput; documents: string[]; logs: string[] };

function attachmentsForStep(step: Step, documents: readonly string[], logs: readonly string[]): readonly string[] {
  if (step === 'attach') return documents;
  if (step === 'open') return logs;
  return [];
}

export function useRegistrationStart() {
  const { tx } = useI18n();
  const create = useMenuAction(createProject);
  const attach = useMenuAction(attachMaterials);
  const open = useMenuAction(openRound);
  const request = useMenuAction(createRequest);
  const [state, setState] = useState<State>({ status: 'idle', cursor: { next: 'create' } });
  const flight = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => flight.current?.abort(), []);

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
            result = await (retry?.() ?? create.run({
              modelId,
              kind: fields.kind,
              ownerActorId: fields.owner?.userId,
              softwareId: fields.software?.id ?? null,
              targetDate: fields.targetDate || null,
              kickoff: { reason: tx(text.kickoffReason) },
            }));
            break;
          case 'attach':
            if (!documents.length) { cursor = { next: 'open', projectId: cursor.projectId }; continue; }
            result = await (retry?.() ?? attach.run({ projectId: cursor.projectId, attachmentIds: documents }));
            break;
          case 'open':
            if (!logs.length) { onSuccess(cursor.projectId); return; }
            result = await (retry?.() ?? open.run({ projectId: cursor.projectId, expectedStage: 'kickoff', logUploads: { attachmentIds: logs } }));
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
      return typeof id === 'string' && isUuid(id) ? { next: 'attach', projectId: id } : null;
    }
    case 'attach': return { next: 'open', projectId: cursor.projectId };
    case 'open': {
      const id = result.data?.roundId;
      return typeof id === 'string' && isUuid(id) ? { ...cursor, next: 'request', roundId: id } : null;
    }
    case 'request': return { next: 'done', projectId: cursor.projectId };
  }
}
