import type { FileAttachBatchDecision, FileAttachBatchDropZoneOptions, FileAttachBatchReceipt, FileAttachStagedBatch } from '@ap/components';
import { formatNumber, isUuid, ROUND_LOG_MAX_FILES, type RoundLogInspectRow, type Text, type UploadedFile } from '@ap/contracts';
import { useI18n, useMenuFetch } from '@ap/kernel';
import { Button, isFocusUnclaimed, useFocusHome, useRowRemoval } from '@ap/ui';
import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { PROJECT_MATERIALS_PER_ATTACH, PROJECT_MATERIAL_UPLOAD_PROFILE, roundLogInspectEndpoint } from '../endpoints';
import { inspectRoundUploads, roundLogRefusals } from './round-log-handoff';
import { WorkspaceUpload } from './WorkspaceUpload';
import { WORKSPACE_LOG_EXTENSIONS } from './WorkspaceLogs';
import { WORKSPACE_MATERIAL_EXTENSIONS, WorkspaceFileRow } from './WorkspaceMaterials';
import { fileRefusalText, workspaceFilesText as filesText, type AttachmentKind } from './workspace-files.messages';
import { registrationText as text } from './registration.messages';

type Refusal = { index: number; code: string };
type EditableBatch = ({ status: 'ready'; count: number } | { status: 'unchecked' }) & { stagedNotice?: Text };
type BatchState = EditableBatch
  | { status: 'staged'; request: FileAttachStagedBatch; onAccepted: (() => void) | undefined }
  | { status: 'handoff'; stagedRows: FileAttachBatchReceipt[] | undefined }
  | { status: 'failed' | 'uploading' | 'repairing' | 'held' };

export function useRegistrationBatch(
  ids: string[], setIds: (ids: string[]) => void, kind: AttachmentKind,
  admitModel: () => 'send' | 'wait' | 'discard', canInspect: boolean,
) {
  const { lang, tx } = useI18n();
  const inspect = useMenuFetch(roundLogInspectEndpoint);
  const [state, setState] = useState<BatchState>({ status: 'unchecked' });
  const [files, setFiles] = useState<FileAttachBatchReceipt[]>([]);
  const [generation, setGeneration] = useState(0);
  const { status } = state;
  const inspectAllowed = useRef(false);
  const resume = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { inspectAllowed.current = canInspect; }, [canInspect]);
  useEffect(() => { resume.current?.(); });

  function admission() {
    const decision = admitModel();
    return decision === 'send' && !inspectAllowed.current ? 'wait' : decision;
  }
  function waitForCommit(signal: AbortSignal) {
    return new Promise<void>(resolve => {
      const wake = () => {
        resume.current = null;
        signal.removeEventListener('abort', wake);
        resolve();
      };
      resume.current = wake;
      signal.addEventListener('abort', wake, { once: true });
    });
  }

  const lookup = (id: string) => files.find(file => file.id === id);
  const label = (index: number) => lookup(ids[index] ?? '')?.name ?? tx(text.filePosition(formatNumber(index + 1, lang)));
  const onCancel = () => { setIds([]); setFiles([]); setState({ status: 'ready', count: 0 }); };
  const reset = () => { onCancel(); setGeneration(value => value + 1); };
  function retireHandoff(signal: AbortSignal) {
    if (signal.aborted) return;
    // Replacing the picker aborts its handoff. Keep it pending until then so void cannot acknowledge the receipts.
    return new Promise<void>(resolve => {
      signal.addEventListener('abort', () => resolve(), { once: true });
      reset();
    });
  }
  function inspectStaged(attachmentIds: string[], onAccepted?: () => void) {
    if (state.status !== 'ready' && state.status !== 'unchecked') return;
    const requestId = {};
    const receipts = attachmentIds.map(id => lookup(id) ?? { id, name: label(ids.indexOf(id)) });
    setState({
      status: 'staged', onAccepted,
      request: {
        requestId, receipts,
        onUnavailable(reason) {
          const stagedNotice = reason === 'busy' ? text.stagedBusy : text.stagedInvalid;
          setState(current => {
            if (current.status !== 'staged' || current.request.requestId !== requestId) return current;
            return { ...state, stagedNotice };
          });
        },
      },
    });
  }
  const remove = (id: string) => {
    const remaining = ids.filter(value => value !== id);
    if (!remaining.length) {
      reset();
      return;
    }
    if (kind === 'logs') {
      inspectStaged(remaining);
      return;
    }
    setFiles(current => current.filter(file => file.id !== id));
    setIds(remaining);
    setState({ status: 'ready', count: remaining.length });
  };
  const onReady = (uploaded: UploadedFile[]) => {
    const next = uploaded.map(file => file.id);
    setFiles(uploaded.map(({ id, name, size }) => ({ id, name, size })));
    if (!next.every(isUuid) || new Set(next).size !== next.length) { setState({ status: 'failed' }); return; }
    setIds(next);
    setState({ status: 'ready', count: next.length });
  };
  async function onHandoff(uploaded: FileAttachBatchReceipt[], signal: AbortSignal, requestId?: object): Promise<FileAttachBatchDecision | void> {
    if (signal.aborted) return;
    if (admitModel() === 'discard') return retireHandoff(signal);
    const staged = state.status === 'staged' && state.request.requestId === requestId ? state : undefined;
    const attachmentIds = uploaded.map(file => file.id);
    if (staged) setIds(attachmentIds);
    setState({ status: 'handoff', stagedRows: staged ? uploaded : undefined });
    while (!signal.aborted && admission() === 'wait') await waitForCommit(signal);
    if (signal.aborted) return;
    if (admission() === 'discard') return retireHandoff(signal);
    const rows = await inspectRoundUploads(inspect.fetch, attachmentIds, signal);
    // A hold that starts during inspection keeps the receipts and the answer until their owner can apply it.
    while (!signal.aborted && admission() === 'wait') await waitForCommit(signal);
    if (signal.aborted) return;
    if (admission() === 'discard') return retireHandoff(signal);
    if (!rows) {
      setState({ status: 'held' });
      return { status: 'held', reason: filesText.inspectionFailed };
    }
    const refused = roundLogRefusals(rows);
    if (refused) {
      setState({ status: 'repairing' });
      return refused;
    }
    setFiles(uploaded);
    setIds(attachmentIds);
    setState({ status: 'ready', count: logCount(rows) });
    staged?.onAccepted?.();
    return { status: 'accepted' };
  }

  let inspectionReason: string | undefined;
  const checking = status === 'staged' || status === 'handoff';
  if (checking) inspectionReason = tx(filesText.batchBusy);
  if (status === 'held') inspectionReason = tx(filesText.inspectionFailed);
  if (status === 'failed') inspectionReason = tx(filesText.batchFailed);

  return {
    label, lookup, remove, reset, onCancel, onReady, onHandoff, generation, inspectionReason,
    uploading: status === 'uploading' || status === 'repairing',
    count: state.status === 'ready' ? state.count : 0, checking,
    stagedBatch: state.status === 'staged' ? state.request : undefined,
    checkingRows: state.status === 'handoff' ? state.stagedRows : undefined,
    stagedNotice: (state.status === 'ready' || state.status === 'unchecked') && state.stagedNotice,
    ownsStagedRows: status === 'repairing' || status === 'held' || (state.status === 'handoff' && !state.stagedRows),
    blocked: status !== 'unchecked' && status !== 'ready',
    validate(onAccepted: () => void) {
      if (ids.length && status === 'unchecked' && kind === 'logs') inspectStaged(ids, onAccepted);
      else onAccepted();
    },
    onSelection: () => {
      setIds([]);
      setFiles([]);
      setState({ status: 'uploading' });
    },
    notice: status === 'failed' && <p role="alert" className="text-xs text-text-danger-label">{tx(filesText.batchFailed)}</p>,
  };
}

function logCount(rows: readonly RoundLogInspectRow[]) {
  return rows.reduce((sum, row) => sum + (row.totals?.files ?? 0), 0);
}

export function RegistrationAttachments({ kind, ids, batch, locked, reason, stepHeading, onWaitingReasonChange }: {
  kind: AttachmentKind; ids: string[]; batch: ReturnType<typeof useRegistrationBatch>; locked: boolean; reason?: string | undefined;
  stepHeading: RefObject<HTMLHeadingElement | null>;
  onWaitingReasonChange?: NonNullable<FileAttachBatchDropZoneOptions['waitStatus']>['onWaitingReasonChange'];
}) {
  const { lang, tx } = useI18n();
  const listLabelId = useId();
  const logs = kind === 'logs';
  // «다시 선택» and the rows leave when pressed; this part stays.
  const home = useFocusHome<HTMLDivElement>();
  const upload = home.ref;
  const listRef = useRef<HTMLUListElement>(null);
  const removal = useRowRemoval(listRef);
  const restoreFocus = useRef(false);
  const displayedRows = batch.stagedBatch?.receipts ?? batch.checkingRows ?? ids.map((id, index) => ({
    ...batch.lookup(id), id, name: batch.label(index),
  }));
  const stagedCount = batch.notice || batch.ownsStagedRows ? 0 : displayedRows.length;
  const { checking } = batch;

  useLayoutEffect(() => {
    if (!restoreFocus.current || checking) return;
    restoreFocus.current = false;
    const region = upload.current;
    if (stagedCount || !region || region.closest('[hidden]')) return;
    if (!isFocusUnclaimed(region.ownerDocument) && region.ownerDocument.activeElement !== region) return;
    const rows = region.querySelector<HTMLUListElement>('ul[tabindex="0"]');
    const chooser = region.querySelector<HTMLButtonElement>('[role="group"] button:not(:disabled):not([aria-disabled="true"])');
    (rows ?? chooser ?? stepHeading.current)?.focus();
  }, [checking, stagedCount, stepHeading, upload]);

  return <div className="grid min-w-0 gap-4 outline-hidden" {...home}>
      <WorkspaceUpload profile={logs ? 'log-archive' : PROJECT_MATERIAL_UPLOAD_PROFILE}
        accept={logs ? WORKSPACE_LOG_EXTENSIONS : WORKSPACE_MATERIAL_EXTENSIONS}
        label={logs ? filesText.logDrop : filesText.materialDrop}
        limit={logs ? ROUND_LOG_MAX_FILES : PROJECT_MATERIALS_PER_ATTACH}
        {...(!logs ? { hint: filesText.materialHint } : {})} pending={false} disabled={locked} reason={reason}
        {...(logs ? { onBatchHandoff: batch.onHandoff, includeSelection: true,
          ...(batch.stagedBatch && { stagedBatch: batch.stagedBatch }), waitStatus: {
          pendingBatchHint: text.confirmAfterLogs, ...(onWaitingReasonChange ? { onWaitingReasonChange } : {}),
        } } : { onBatchUploaded: batch.onReady })}
        generation={batch.generation} notice={batch.notice} noticePlacement="after-rows" onSelection={batch.onSelection}
        onCancel={batch.onCancel} onReset={batch.reset} />
    {batch.stagedNotice && <p role="status" className="t-caption text-text-secondary">{tx(batch.stagedNotice)}</p>}
    {stagedCount > 0 && <>
      <div className="grid gap-1">
        <p id={listLabelId} className="t-caption text-text-secondary">{tx(text.selectedFiles(formatNumber(stagedCount, lang)))}</p>
        <ul ref={listRef} aria-labelledby={listLabelId} tabIndex={0} className="grid max-h-40 gap-1 overflow-y-auto text-sm">
          {displayedRows.map(({ id, name, size, selectedName }) =>
            <WorkspaceFileRow key={id} id={id} name={name} displayName={selectedName} size={size}
              action={<Button ref={removal.control(id)} type="button" size="icon-xs" variant="ghost" aria-label={tx(text.removeFile(selectedName ?? name))}
                // Marked, not disabled, while the remaining logs are checked again: a disabled button could not take the focus of the removed row.
                disabled={locked} aria-disabled={batch.checking || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" onClick={event => {
                  if (batch.checking) return;
                  const button = event.currentTarget;
                  if (button.ownerDocument.activeElement === button) restoreFocus.current = true;
                  batch.remove(id);
                }}><X className="size-4" aria-hidden /></Button>} />)}
        </ul>
      </div>
      <Button type="button" size="toolbar" variant="outline" className="justify-self-start self-start" disabled={locked || batch.checking} onClick={batch.reset}>{tx(logs ? filesText.clearLogBatch : filesText.clearBatch)}</Button>
    </>}
  </div>;
}

export function FileRefusals({ rows, label, kind }: { rows: Refusal[]; label(index: number): string; kind: AttachmentKind }) {
  const { tx } = useI18n();
  return <div role="alert" className="grid gap-1 text-sm text-text-danger-label">
    <ul className="grid gap-1">{rows.map(({ index, code }) =>
      <li key={index}>{label(index)} · {tx(fileRefusalText(kind, code))}</li>
    )}</ul>
  </div>;
}
