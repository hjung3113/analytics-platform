import type { FileAttachBatchDropZoneOptions } from '@ap/components';
import { formatNumber, isUuid, ROUND_LOG_MAX_FILES, type UploadedFile } from '@ap/contracts';
import { useI18n, useMenuFetch } from '@ap/kernel';
import { Button } from '@ap/ui';
import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { PROJECT_MATERIALS_PER_ATTACH, PROJECT_MATERIAL_UPLOAD_PROFILE, roundLogInspectEndpoint } from '../endpoints';
import { WorkspaceUpload } from './WorkspaceUpload';
import { WORKSPACE_LOG_EXTENSIONS } from './WorkspaceLogs';
import { WORKSPACE_MATERIAL_EXTENSIONS, WorkspaceFileRow } from './WorkspaceMaterials';
import { fileRefusalText, workspaceFilesText as filesText, type AttachmentKind } from './workspace-files.messages';
import { registrationText as text } from './registration.messages';

type Refusal = { index: number; code: string };
type BatchState =
  | { status: 'ready'; count: number }
  | { status: 'unchecked' | 'checking' | 'failed' | 'uploading' }
  | { status: 'refused'; rows: Refusal[]; selected: number };

export function useRegistrationBatch(ids: string[], setIds: (ids: string[]) => void, kind: AttachmentKind) {
  const { lang, tx } = useI18n();
  const inspect = useMenuFetch(roundLogInspectEndpoint);
  const [state, setState] = useState<BatchState>({ status: 'unchecked' });
  const [files, setFiles] = useState<Pick<UploadedFile, 'id' | 'name' | 'size'>[]>([]);
  const [generation, setGeneration] = useState(0);
  const check = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => check.current?.abort(), []);
  const { status } = state;

  async function inspectLogs(attachmentIds: string[]) {
    if (check.current) return false;
    const controller = new AbortController();
    check.current = controller;
    setState({ status: 'checking' });
    try {
      const result = await inspect.fetch({ attachmentIds }, controller.signal);
      if (controller.signal.aborted) return false;
      const rows = result.data?.rows;
      if (result.outcome === 'ok' && rows?.length === attachmentIds.length && rows.every((row, i) => row.attachmentId === attachmentIds[i])) {
        const refused = rows.flatMap((row, index) => row.ok ? [] : [{ index, code: row.error.code }]);
        if (refused.length) {
          setState({ status: 'refused', rows: refused, selected: attachmentIds.length });
          return false;
        }
        const count = rows.reduce((sum, row) => sum + (row.totals?.files ?? 0), 0);
        setState({ status: 'ready', count });
        return true;
      }
    } catch {
      if (controller.signal.aborted) return false;
    } finally {
      check.current = null;
    }
    setState({ status: 'failed' });
    return false;
  }

  const label = (index: number) => files[index]?.name ?? tx(text.filePosition(formatNumber(index + 1, lang)));
  const onCancel = () => { setIds([]); setFiles([]); setState({ status: 'ready', count: 0 }); };
  const reset = () => { onCancel(); setGeneration(value => value + 1); };
  const remove = (id: string) => {
    const remaining = ids.filter(value => value !== id);
    if (!remaining.length) {
      reset();
      return;
    }
    setFiles(current => current.filter(file => file.id !== id));
    setIds(remaining);
    if (kind === 'logs') void inspectLogs(remaining);
    else setState({ status: 'ready', count: remaining.length });
  };
  const onReady = (uploaded: UploadedFile[]) => {
    const next = uploaded.map(file => file.id);
    setFiles(uploaded.map(({ id, name, size }) => ({ id, name, size })));
    if (!next.every(isUuid) || new Set(next).size !== next.length) { setState({ status: 'failed' }); return; }
    if (kind === 'logs') {
      void inspectLogs(next).then(accepted => { if (accepted) setIds(next); });
    } else {
      setIds(next);
      setState({ status: 'ready', count: next.length });
    }
  };

  let inspectionReason: string | undefined;
  if (status === 'checking') inspectionReason = tx(filesText.batchBusy);
  if (status === 'failed') inspectionReason = tx(filesText.batchFailed);
  if (state.status === 'refused') inspectionReason = tx(text.inspectionRefused(formatNumber(state.selected, lang)));

  return {
    label, size: (index: number) => files[index]?.size, remove, reset, onCancel, onReady, generation, inspectionReason, uploading: status === 'uploading',
    count: state.status === 'ready' ? state.count : 0, checking: status === 'checking',
    blocked: status === 'uploading' || status === 'checking' || status === 'failed' || status === 'refused',
    validate: () => ids.length && status === 'unchecked' && kind === 'logs' ? inspectLogs(ids) : Promise.resolve(true),
    onSelection: () => {
      setIds([]);
      setFiles([]);
      setState({ status: 'uploading' });
    },
    notice: state.status === 'refused' ? <FileRefusals rows={state.rows} label={label} kind={kind}
      summary={tx(text.inspectionRefused(formatNumber(state.selected, lang)))} />
      : status === 'failed' && <p role="alert" className="text-xs text-text-danger-label">{tx(filesText.batchFailed)}</p>,
  };
}

export function RegistrationAttachments({ kind, ids, batch, locked, reason, stepHeading, onWaitingReasonChange }: {
  kind: AttachmentKind; ids: string[]; batch: ReturnType<typeof useRegistrationBatch>; locked: boolean; reason?: string | undefined;
  stepHeading: RefObject<HTMLHeadingElement | null>;
  onWaitingReasonChange?: NonNullable<FileAttachBatchDropZoneOptions['waitStatus']>['onWaitingReasonChange'];
}) {
  const { lang, tx } = useI18n();
  const listLabelId = useId();
  const logs = kind === 'logs';
  const upload = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const stagedCount = batch.notice ? 0 : ids.length;
  const { checking } = batch;

  useLayoutEffect(() => {
    if (!restoreFocus.current || checking) return;
    restoreFocus.current = false;
    const region = upload.current;
    if (stagedCount || !region || region.closest('[hidden]')) return;
    if (region.ownerDocument.activeElement !== region.ownerDocument.body) return;
    const chooser = region.querySelector<HTMLButtonElement>('[role="group"] button:not(:disabled):not([aria-disabled="true"])');
    (chooser ?? stepHeading.current)?.focus();
  }, [checking, stagedCount, stepHeading]);

  return <>
    <div ref={upload} className="contents">
      <WorkspaceUpload profile={logs ? 'log-archive' : PROJECT_MATERIAL_UPLOAD_PROFILE}
        accept={logs ? WORKSPACE_LOG_EXTENSIONS : WORKSPACE_MATERIAL_EXTENSIONS}
        label={logs ? filesText.logDrop : filesText.materialDrop}
        limit={logs ? ROUND_LOG_MAX_FILES : PROJECT_MATERIALS_PER_ATTACH}
        {...(!logs ? { hint: filesText.materialHint } : {})} pending={checking} disabled={locked} reason={reason}
        {...(logs ? { waitStatus: {
          pendingBatchHint: text.confirmAfterLogs, ...(onWaitingReasonChange ? { onWaitingReasonChange } : {}),
        } } : {})}
        generation={batch.generation} notice={batch.notice} noticePlacement="after-rows" onSelection={batch.onSelection}
        onBatchUploaded={batch.onReady} onCancel={batch.onCancel} onReset={batch.reset} />
    </div>
    {stagedCount > 0 && <>
      <div className="grid gap-1">
        <p id={listLabelId} className="t-caption text-text-secondary">{tx(text.selectedFiles(formatNumber(ids.length, lang)))}</p>
        <ul aria-labelledby={listLabelId} tabIndex={0} className="grid max-h-40 gap-1 overflow-y-auto text-sm">
          {ids.map((id, index) => {
            const name = batch.label(index);
            return <WorkspaceFileRow key={id} id={id} name={name} size={batch.size(index)}
              action={<Button type="button" size="icon-xs" variant="ghost" aria-label={tx(text.removeFile(name))}
                disabled={locked || batch.checking} onClick={event => {
                  const button = event.currentTarget;
                  if (button.ownerDocument.activeElement === button) {
                    restoreFocus.current = true;
                    if (ids.length > 1) button.closest('ul')?.focus();
                  }
                  batch.remove(id);
                }}><X className="size-4" aria-hidden /></Button>} />;
          })}
        </ul>
      </div>
      <Button type="button" size="toolbar" variant="outline" className="justify-self-start self-start" disabled={locked || batch.checking} onClick={batch.reset}>{tx(logs ? filesText.clearLogBatch : filesText.clearBatch)}</Button>
    </>}
  </>;
}

export function FileRefusals({ rows, label, kind, summary }: { rows: Refusal[]; label(index: number): string; kind: AttachmentKind; summary?: string }) {
  const { tx } = useI18n();
  return <div role="alert" className="grid gap-1 text-sm text-text-danger-label">
    {summary && <p>{summary}</p>}
    <ul className="grid gap-1">{rows.map(({ index, code }) =>
      <li key={index}>{label(index)} · {tx(fileRefusalText(kind, code))}</li>
    )}</ul>
  </div>;
}
