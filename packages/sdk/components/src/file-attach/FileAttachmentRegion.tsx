import { DATA_FILE_EXTENSIONS, type ActionResult, type Text } from '@ap/contracts';
import { formatFileSize, useI18n } from '@ap/kernel';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger, FormField, Textarea, cn } from '@ap/ui';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
  status?: ReactNode;
  appearance?: 'plain' | 'card';
  renderMetadata?: (file: T) => ReactNode;
};

export function FileAttachmentRegion<T extends AttachmentFileRow>({
  generation, files, canAttach, canDelete, onPreview, link, linkFailed, deleteFile, deletePending, deleteHint,
  disabledReason, status, appearance = 'plain', renderMetadata,
}: FileAttachmentRegionProps<T>) {
  const { t, tx } = useI18n();
  const card = appearance === 'card';
  const busy = !!disabledReason || link.pending;
  if (!canAttach && !files.length && !status && !link.failures.length) return null;

  function region(button?: ReactNode, uploadRows?: ReactNode) {
    return <section aria-label={tx(attachmentMessages.region)}
      className={cn('grid min-w-0 gap-2', card && 'rounded-md border border-border-subtle bg-surface-card p-3')}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className={card ? 'flex items-center gap-2 text-xs font-semibold text-text-secondary' : 't-section-title'}>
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
            {canDelete && <DeleteFile file={file} run={deleteFile} pending={deletePending} hint={deleteHint} />}
          </div>
          {renderMetadata && <span className="t-caption tabular-nums text-text-muted">{renderMetadata(file)}</span>}
        </li>)}
      </ul>}
      {!files.length && canAttach && !status && <p className="t-caption text-text-secondary">{tx(attachmentMessages.empty)}</p>}
      {status}
    </section>;
  }

  return canAttach ? <FileAttachButton profile="data-file" accept={DATA_FILE_EXTENSIONS} generation={generation}
    disabled={busy} {...(disabledReason ? { disabledReason } : {})} onUploaded={link.attach}>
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

function DeleteFile({ file, run, pending, hint }: { file: AttachmentFileRow; run: DeleteAttachment; pending: boolean; hint: Text }) {
  const { t, tx } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<DeleteFailure | null>(null);
  const error = failure?.kind === 'field' ? failure.message : undefined;
  const reasonControl = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { if (error) reasonControl.current?.focus(); }, [error]);

  function setDialog(next: boolean) {
    setOpen(next);
    if (!next) { setReason(''); setFailure(null); }
  }
  function fieldError(message: Text) { setFailure({ kind: 'field', message: tx(message) }); }
  async function submit() {
    if (pending) return;
    if (!reason.trim()) { fieldError(attachmentMessages.required); return; }
    setFailure(null);
    try {
      const result = await run(file.id, reason);
      if (result.outcome === 'ok') {
        setDialog(false);
        return;
      }
      const field = result.fieldErrors.find(item => item.path[0] === 'reason');
      switch (field?.code) {
        case 'required': case 'contains_file_name': case 'contains_email': case 'too_long': case 'secret_detected':
          fieldError(attachmentMessages[field.code]); break;
        case undefined: setFailure({ kind: 'request' }); break;
        default: fieldError(attachmentMessages.reasonInvalid);
      }
    } catch {
      setFailure({ kind: 'request' });
    }
  }
  return <Dialog open={open} onOpenChange={next => { if (!pending) setDialog(next); }}>
    <DialogTrigger asChild>
      <Button type="button" size="sm" variant="ghost" aria-label={tx(attachmentMessages.removeFile(file.fileName))}>{tx(attachmentMessages.remove)}</Button>
    </DialogTrigger>
    {open && <DialogContent closeLabel={t('close')}>
      <DialogHeader>
        <DialogTitle>{tx(attachmentMessages.removeTitle)}</DialogTitle>
        <DialogDescription>{tx(hint)}</DialogDescription>
      </DialogHeader>
      <form className="grid gap-3" noValidate onSubmit={event => { event.preventDefault(); void submit(); }}>
        <FormField label={tx(attachmentMessages.reason)} required error={error}>
          {control => <Textarea {...control} ref={reasonControl} required value={reason} disabled={pending}
            onChange={event => { setReason(event.target.value); setFailure(current => current?.kind === 'field' ? null : current); }} />}
        </FormField>
        {failure?.kind === 'request' && <p role="alert" className="t-caption text-text-danger-label">{tx(attachmentMessages.removeFailed)}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setDialog(false)} disabled={pending}>{t('cancel')}</Button>
          <Button type="submit" variant="destructive" loading={pending}>{tx(attachmentMessages.remove)}</Button>
        </DialogFooter>
      </form>
    </DialogContent>}
  </Dialog>;
}
