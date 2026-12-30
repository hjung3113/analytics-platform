import { DATA_FILE_EXTENSIONS, type ActionResult, type Text } from '@ap/contracts';
import { formatFileSize, useI18n, useScopeValidationId } from '@ap/kernel';
import { useHostPlatformOptional, useScreenIdentity } from '@ap/kernel/host';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger, FormField, Textarea, cn, useFormSurface, useRowRemoval } from '@ap/ui';
import { isValidElement, useCallback, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefCallback } from 'react';
import { LoadingBlock } from '../state/StateMessage';
import { useDetailReading } from '../drawer/DetailRegions';
import { FileAttachButton } from './FileAttachButton';
import { FileLink } from './FileLink';
import { attachmentMessages } from './messages';
import type { AttachmentFileRow, PreviewFile, useFileAttachments } from './useFileAttachments';

type OpenPreview = (file: PreviewFile) => void;
type DeleteAttachment = (id: string, reason: string) => Promise<ActionResult<unknown>>;

export type FileAttachmentRegionProps<T extends AttachmentFileRow> = {
  generation: string | number;
  files: readonly T[];
  canAttach: boolean;
  canDelete: boolean;
  onPreview: OpenPreview;
  link: ReturnType<typeof useFileAttachments>['link'];
  linkFailed: Text;
  deleteFile: DeleteAttachment;
  deletePending: boolean;
  deleteHint: Text;
  disabledReason?: string | undefined;
  /** Control fresh selection independently of uploaded receipts. The picker reason appears below the header. */
  picker?: { disabledReason?: string | undefined; canPickFile(): boolean };
  /** Whether the attachment list is awaiting a result for the current owner. */
  attachmentQueryPending?: boolean;
  status?: ReactNode;
  appearance?: 'plain' | 'card';
  renderMetadata?: (file: T) => ReactNode;
};

export function FileAttachmentRegion<T extends AttachmentFileRow>(props: FileAttachmentRegionProps<T>) {
  return useHostPlatformOptional()
    ? <HostedAttachmentRegion {...props} />
    : <AttachmentRegion {...props} draftOwnerKey={JSON.stringify(props.generation)} />;
}

function HostedAttachmentRegion<T extends AttachmentFileRow>(props: FileAttachmentRegionProps<T>) {
  const screen = useScreenIdentity();
  const scopeValidation = useScopeValidationId();
  return <AttachmentRegion {...props} draftOwnerKey={JSON.stringify([screen, scopeValidation, props.generation])} />;
}

type DeleteDraft = { token: symbol; reason: string };
type UpdateDraft = (id: string, token: symbol, reason: string | null) => void;
type Drafts = { ownerKey: string; owner: symbol; held: boolean; reasons: ReadonlyMap<string, DeleteDraft> };

function emptyDrafts(ownerKey: string): Drafts {
  return { ownerKey, owner: Symbol('attachment draft owner'), held: false, reasons: new Map() };
}

function AttachmentRegion<T extends AttachmentFileRow>({
  generation, files, canAttach, canDelete, onPreview, link, linkFailed, deleteFile, deletePending, deleteHint,
  disabledReason, picker, attachmentQueryPending, status, appearance = 'plain', renderMetadata, draftOwnerKey,
}: FileAttachmentRegionProps<T> & { draftOwnerKey: string }) {
  const { t, tx } = useI18n();
  const reading = useDetailReading();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const removal = useRowRemoval(headingRef, draftOwnerKey);
  const [drafts, setDrafts] = useState(() => emptyDrafts(draftOwnerKey));
  // The attachment read can still be pending after its containing detail is revealed.
  const waitingForFiles = attachmentQueryPending
    ?? (files.length === 0 && isValidElement(status) && status.type === LoadingBlock);
  const held = drafts.reasons.size > 0 && (reading || (drafts.held && waitingForFiles));
  if (drafts.ownerKey !== draftOwnerKey) {
    // A Scope check can change after reveal. Reset just the drafts, keeping the upload and file controls mounted.
    setDrafts(emptyDrafts(draftOwnerKey));
  } else {
    const retired = [...drafts.reasons.keys()].filter(id => !canDelete || (!held && !files.some(file => file.id === id)));
    if (held !== drafts.held || retired.length) {
      const reasons = new Map(drafts.reasons);
      for (const id of retired) reasons.delete(id);
      setDrafts({ ...drafts, held, reasons });
    }
  }
  const { owner } = drafts;
  const updateDraft: UpdateDraft = useCallback((id, token, reason) => {
    setDrafts(current => {
      if (current.owner !== owner) return current;
      const previous = current.reasons.get(id);
      if (reason === null ? previous?.token !== token : previous?.token === token && previous.reason === reason) {
        return current;
      }
      const reasons = new Map(current.reasons);
      if (reason === null) reasons.delete(id);
      else reasons.set(id, { token, reason });
      return { ...current, reasons };
    });
  }, [owner]);
  const card = appearance === 'card';
  const busy = !!disabledReason || link.pending;
  const pickerReason = picker?.disabledReason ?? disabledReason;
  if (!canAttach && !files.length && !status && !link.failures.length) return null;

  function region(button?: ReactNode, uploadRows?: ReactNode) {
    return <section aria-label={tx(attachmentMessages.region)}
      className={cn('grid min-w-0 gap-2', card && 'rounded-md border border-border-subtle bg-surface-card p-3')}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 ref={headingRef} tabIndex={-1} className={cn('rounded-sm forced-focus-outline focus-visible:ring-2 focus-visible:ring-focus-ring', card ? 'flex items-center gap-2 text-xs font-semibold text-text-secondary' : 't-section-title')}>
          {tx(attachmentMessages.region)}
          {card && files.length > 0 && <span className="tabular font-normal text-text-muted">{files.length}</span>}
        </h3>
        {button}
      </div>
      {uploadRows}
      {link.failures.map(failure => <div key={failure.file.id} className="flex flex-wrap items-center gap-2">
        <p role="alert" className="t-caption break-keep wrap-anywhere text-text-danger-label">
          {failure.file.name} · {tx(linkFailed)}{failure.kind === 'refused' ? ` ${tx(failure.reason)}` : ''}
        </p>
        {failure.kind === 'retryable' && (
          <Button type="button" size="sm" variant="outline" disabled={!canAttach || busy} onClick={failure.retry}>{t('retry')}</Button>
        )}
      </div>)}
      {files.length > 0 && <ul className="grid min-w-0 gap-2">
        {files.map(file => <li key={file.id} className="grid min-w-0 gap-0.5 text-sm">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2">
            <ActiveFile file={{ id: file.id, name: file.fileName, sizeBytes: file.sizeBytes }} onPreview={onPreview} />
            {canDelete && <DeleteFile file={file} run={deleteFile} pending={deletePending} hint={deleteHint}
              owner={owner} retainedDraft={drafts.reasons.get(file.id)} updateDraft={updateDraft} removeRef={removal.control(file.id)}
              confirmationRef={removal.confirmation(file.id)} />}
          </div>
          {renderMetadata && <span className="t-caption tabular-nums text-text-muted">{renderMetadata(file)}</span>}
        </li>)}
      </ul>}
      {!files.length && canAttach && !status && !picker?.disabledReason && <p className="t-caption text-text-secondary">{tx(attachmentMessages.empty)}</p>}
      {status}
    </section>;
  }

  return canAttach ? <FileAttachButton profile="data-file" accept={DATA_FILE_EXTENSIONS} generation={generation}
    disabled={busy || !!pickerReason} canPickFile={picker?.canPickFile}
    disabledReasonPlacement={picker ? 'rows' : 'button'}
    {...(pickerReason ? { disabledReason: pickerReason } : {})} onUploaded={link.attach}>
    {({ button, rows }) => region(button, rows)}
  </FileAttachButton> : region();
}

function ActiveFile({ file, onPreview }: { file: PreviewFile; onPreview?: OpenPreview | undefined }) {
  const { tx } = useI18n();
  return <>
    <FileLink id={file.id} name={file.name} />
    <span className="t-caption tabular-nums text-text-muted">{formatFileSize(file.sizeBytes)}</span>
    {onPreview && <Button type="button" size="sm" variant="link" aria-label={tx(attachmentMessages.previewFile(file.name))}
      onClick={() => onPreview(file)}>{tx(attachmentMessages.preview)}</Button>}
  </>;
}

/** File content for an attachment history entry, including an inert tombstone and the deletion reason. */
export function FileAttachmentEntry({ entry, onPreview }: {
  entry: { attachmentId: string; fileName: string | null; action: 'attached' | 'deleted'; sizeBytes: number; reason?: string | null };
  onPreview?: OpenPreview | undefined;
}) {
  return <div className="grid gap-1">
    {entry.fileName === null ? <FileLink deleted /> : <div className="flex min-w-0 flex-wrap items-center gap-x-2">
      <ActiveFile file={{ id: entry.attachmentId, name: entry.fileName, sizeBytes: entry.sizeBytes }} onPreview={onPreview} />
    </div>}
    {entry.action === 'deleted' && entry.reason && <p className="whitespace-pre-wrap break-words">{entry.reason}</p>}
  </div>;
}

type DeleteFailure = { kind: 'field'; message: string } | { kind: 'request' };
type DeleteDialog = DeleteDraft & { owner: symbol; resumed: boolean; failure: DeleteFailure | null };

function DeleteFile({ file, run, pending, hint, owner, retainedDraft, updateDraft, removeRef, confirmationRef }: {
  file: AttachmentFileRow; run: DeleteAttachment; pending: boolean; hint: Text;
  owner: symbol; retainedDraft: DeleteDraft | undefined; updateDraft: UpdateDraft;
  removeRef?: Ref<HTMLButtonElement>;
  confirmationRef: RefCallback<HTMLDivElement>;
}) {
  const { t, tx } = useI18n();
  const reading = useDetailReading();
  const [dialog, setDialog] = useState<DeleteDialog | null>(null);
  const active = dialog?.owner === owner && (!dialog.resumed || retainedDraft?.token === dialog.token) ? dialog : null;
  if (dialog && !active) setDialog(null);
  const failure = active?.failure ?? null;
  const visibleFailure = reading ? null : failure;
  const dialogContent = useRef<HTMLDivElement>(null);
  const reasonControl = useRef<HTMLTextAreaElement>(null);
  const handledFailure = useRef<DeleteFailure | null>(null);
  const deferredClose = useRef<HTMLButtonElement | null>(null);
  const latestSubmission = useRef<symbol | null>(null);
  const committed = useRef({ owner, reading });
  useLayoutEffect(() => {
    committed.current = { owner, reading };
    if (reading && active) updateDraft(file.id, active.token, active.reason);
  }, [owner, reading, active, updateDraft, file.id]);
  useLayoutEffect(() => {
    if (failure === handledFailure.current) {
      if (!reading) {
        const close = deferredClose.current;
        deferredClose.current = null;
        if (close && close === close.ownerDocument.activeElement) reasonControl.current?.focus();
      }
      return;
    }
    handledFailure.current = failure;
    deferredClose.current = null;
    if (failure?.kind !== 'field') return;
    if (!reading) {
      reasonControl.current?.focus();
      return;
    }
    // DialogContent renders its Close button beside the header and form.
    const close = dialogContent.current?.querySelector<HTMLButtonElement>(':scope > button');
    if (!close || close !== close.ownerDocument.activeElement) return;
    deferredClose.current = close;
    const forget = () => { deferredClose.current = null; };
    close.addEventListener('blur', forget);
    return () => close.removeEventListener('blur', forget);
  }, [failure, reading]);

  function discard() {
    const token = active?.token ?? retainedDraft?.token;
    if (token) updateDraft(file.id, token, null);
    setDialog(null);
  }
  const reasonText = active?.reason ?? retainedDraft?.reason ?? '';
  const surface = useFormSurface({ values: reasonText, dirty: reasonText.trim() !== '', modal: true, onClose: discard, onSubmit: submit });
  function changeOpen(next: boolean) {
    // The drawer scope removes its portal before requesting close. A retained page portal can still close explicitly.
    if (reading) {
      if (!next) {
        if (reasonControl.current) surface.requestExit();
        else setDialog(null);
      }
      return;
    }
    if (pending) return;
    if (!next) {
      surface.requestExit();
      return;
    }
    const draft = retainedDraft ?? { token: Symbol('file delete draft'), reason: '' };
    setDialog({ ...draft, owner, resumed: !!retainedDraft, failure: null });
  }
  function setFailure(failure: DeleteFailure | null) {
    if (!active) return;
    setDialog(current => current && current.owner === owner && current.token === active.token
      && (failure?.kind !== 'field' || current.reason === active.reason) ? { ...current, failure } : current);
  }
  function fieldError(message: Text) { setFailure({ kind: 'field', message: tx(message) }); }
  async function submit() {
    const control = reasonControl.current;
    if (committed.current.reading || pending || !control || !active) return;
    const { reason, token } = active;
    const submission = Symbol('file delete submission');
    latestSubmission.current = submission;
    function stillCurrent() {
      return latestSubmission.current === submission && reasonControl.current === control && committed.current.owner === owner;
    }
    if (!reason.trim()) { fieldError(attachmentMessages.required); return; }
    setFailure(null);
    try {
      const result = await run(file.id, reason);
      if (result.outcome === 'ok') {
        // A hold can unmount the row. Only clear the retained copy of this submission's draft.
        updateDraft(file.id, token, null);
        if (stillCurrent()) setDialog(current => current?.token === token ? null : current);
        return;
      }
      if (!stillCurrent()) return;
      const field = result.fieldErrors.find(item => item.path[0] === 'reason');
      switch (field?.code) {
        case 'required': case 'contains_file_name': case 'contains_email': case 'too_long': case 'secret_detected':
          fieldError(attachmentMessages[field.code]); break;
        case undefined: setFailure({ kind: 'request' }); break;
        default: fieldError(attachmentMessages.reasonInvalid);
      }
    } catch {
      if (stillCurrent()) setFailure({ kind: 'request' });
    }
  }
  return <><Dialog open={!!active} onOpenChange={changeOpen}>
    <DialogTrigger ref={removeRef} asChild>
      <Button type="button" size="sm" variant="ghost" aria-label={tx(attachmentMessages.removeFile(file.fileName))}>{tx(attachmentMessages.remove)}</Button>
    </DialogTrigger>
    {active && <DialogContent ref={element => {
      dialogContent.current = element;
      if (!element) return;
      const unregister = confirmationRef(element);
      return () => {
        unregister?.();
        dialogContent.current = null;
      };
    }} closeLabel={t('close')} onCloseAutoFocus={event => {
      if (committed.current.reading || committed.current.owner !== owner) event.preventDefault();
    }}>
      <DialogHeader>
        <DialogTitle>{tx(attachmentMessages.removeTitle)}</DialogTitle>
        <DialogDescription>{tx(hint)}</DialogDescription>
      </DialogHeader>
      {/* `submit` tells an older send from a newer one itself, so the surface's one-send lock stays out. */}
      <form {...surface.formProps} className="grid gap-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <FormField label={tx(attachmentMessages.reason)} required error={visibleFailure?.kind === 'field' ? visibleFailure.message : undefined}>
          {control => <Textarea {...control} ref={reasonControl} required value={active.reason} disabled={pending}
            onChange={event => {
              setDialog({ ...active, reason: event.target.value, failure: failure?.kind === 'field' ? null : active.failure });
            }} />}
        </FormField>
        {visibleFailure?.kind === 'request' && <p role="alert" className="t-caption text-text-danger-label">{tx(attachmentMessages.removeFailed)}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => surface.requestExit()} disabled={pending}>{t('cancel')}</Button>
          <Button type="submit" variant="destructive" disabled={reading} loading={pending}>{tx(attachmentMessages.remove)}</Button>
        </DialogFooter>
      </form>
    </DialogContent>}
  </Dialog>{surface.confirmation}</>;
}
