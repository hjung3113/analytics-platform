import { LOG_ARCHIVE_REFUSALS, randomUuidV4, UPLOAD_FILE_MAX_BYTES_BY_PROFILE, UPLOAD_RELOGIN_REQUIRED, type ActionResponse, type PlatformAdapter, type Text, type UploadedFile, type UploadFileProfile } from '@ap/contracts';
import { formatFileSize, useI18n, useMessages } from '@ap/kernel';
import { useHostPlatform, useScreenIdentity } from '@ap/kernel/host';
import { Button, cn, ProgressMeter } from '@ap/ui';
import { CircleAlert, File, Loader2, Paperclip, RotateCw, Upload, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { COMPONENTS_MESSAGES } from '../messages';
import { readDroppedFiles } from './droppedFiles';
import { createUploadQueue, type UploadSettled } from './uploadQueue';

export type FileAttachRejection =
  | { file: File; reason: 'size' | 'type' | 'count' }
  | { name: string; reason: 'read' };

type DropZoneIntake = {
  /** Optional lower per-file byte cap. The upload profile cap still applies. */
  maxFileBytes?: number;
  /** Nonnegative safe-integer batch cap. Omit for unlimited intake. An invalid cap admits zero files. */
  maxFiles?: number;
  idleText?: Text;
  hint?: Text;
  /** Reports locally valid files and refusals, even when batch intake is refused. */
  onFiles?: (files: File[], rejected: FileAttachRejection[]) => void;
};

export type FileAttachDropZoneOptions = DropZoneIntake & { onBatchUploaded?: never };
export type FileAttachBatchDropZoneOptions = DropZoneIntake & {
  /** Receives the whole selection in selection order once every file is stored. */
  onBatchUploaded: (files: UploadedFile[]) => void;
  /** Where the visible batch notice appears. Defaults to 'before-rows'. */
  noticePlacement?: 'before-rows' | 'after-rows';
};

type FileAttachCommonProps = {
  profile: UploadFileProfile;
  /** Allowed filename suffixes, including their leading dots. Matched case-insensitively. */
  accept: readonly `.${string}`[];
  multiple?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  label?: string;
  /** Change this when a mounted section switches to another target on the same screen. */
  generation?: string | number;
  /** Place the button in a header action slot and rows below; rows are null when empty. */
  children: (slots: { button: ReactNode; rows: ReactNode }) => ReactNode;
};

/** The drop zone takes a multi-file selection. The caller owns linking the received files. */
export type FileAttachButtonProps = FileAttachCommonProps & (
  | { onUploaded: (file: UploadedFile) => void; dropZone?: FileAttachDropZoneOptions }
  | { onUploaded?: never; dropZone: FileAttachBatchDropZoneOptions }
);

type UploadFailureReason = 'relogin' | 'upload';
type LocalRefusal =
  | { reason: 'size' | 'count'; limit: number }
  | { reason: 'type'; extensions: string };
type ServerRefusal = 'profile-size' | 'format' | 'content' | 'name' | 'archive';
type Refusal = LocalRefusal | { reason: ServerRefusal };
type PickedFile = { id: string; file: File };
type UploadRow = PickedFile & (
  | { state: 'queued' }
  | { state: 'uploading'; percent?: number }
  | { state: 'failed'; reason: UploadFailureReason }
  | { state: 'refused'; refusal: Refusal }
) | { id: string; name: string; state: 'unreadable' };

type BatchReceipts = { count: number; pending: Map<string, number>; received: UploadedFile[] };
type SelectionNotice = { kind: 'refused' | 'abandoned' | 'cancelled'; count: number };

const SELECTION_NOTICE_MESSAGES = {
  refused: 'fileAttachSelectionRefused',
  abandoned: 'fileAttachSelectionAbandoned',
  cancelled: 'fileAttachSelectionCancelled',
} as const;

type DropStatus = 'reading' | { batch: number; accepted: number; rejected: number } | null;

/** Server refusals of the file itself: sending the same file again cannot succeed, so the row offers no retry. */
const FILE_REFUSALS: Readonly<Record<string, ServerRefusal>> = {
  too_large: 'profile-size', unsupported_type: 'format', type_mismatch: 'content', invalid_filename: 'name',
};
const ARCHIVE_REFUSALS = new Set<string>(LOG_ARCHIVE_REFUSALS);

const BYTES_PER_MIB = 1024 ** 2;
const BYTES_PER_GIB = 1024 ** 3;

/** Keep a file just over the cap visibly above it at one decimal place. */
function formatOversizeFile(bytes: number): string {
  if (bytes < BYTES_PER_MIB) return formatFileSize(bytes);
  const bytesPerTenth = (bytes < BYTES_PER_GIB ? BYTES_PER_MIB : BYTES_PER_GIB) / 10;
  return formatFileSize(Math.ceil(bytes / bytesPerTenth) * bytesPerTenth);
}

function fileRefusal(response: ActionResponse<UploadedFile>): ServerRefusal | undefined {
  if (response.outcome !== 'invalid') return undefined;
  for (const { path, code } of response.fieldErrors) {
    if (path[0] !== 'file') continue;
    if (Object.hasOwn(FILE_REFUSALS, code)) return FILE_REFUSALS[code];
    if (ARCHIVE_REFUSALS.has(code)) return 'archive';
  }
  return undefined;
}

function batchFileLimit(limit: number | undefined): number {
  if (limit === undefined) return Infinity;
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : 0;
}

export function FileAttachButton(props: FileAttachButtonProps) {
  const { adapter, isCurrentGeneration } = useHostPlatform();
  const screen = useScreenIdentity();
  const key = JSON.stringify([screen, props.generation, props.profile, props.accept, !!props.dropZone, !!props.dropZone?.onBatchUploaded]);
  return <FileUploadSession key={key} {...props} adapter={adapter} isCurrentGeneration={isCurrentGeneration} />;
}

function FileUploadSession({
  profile, accept, onUploaded, multiple, dropZone, disabled, disabledReason, label, children, adapter, isCurrentGeneration,
}: FileAttachButtonProps & { adapter: PlatformAdapter; isCurrentGeneration: () => boolean }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const { t, tx } = useI18n();
  const baseId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const requests = useRef(new Map<string, AbortController>());
  const receive = useRef({ onUploaded, onFiles: dropZone?.onFiles, onBatchUploaded: dropZone?.onBatchUploaded });
  const receipts = useRef<BatchReceipts | null>(null);
  const atomic = !!dropZone?.onBatchUploaded;
  const [selectionNotice, setSelectionNotice] = useState<SelectionNotice | null>(null);
  const [batchActive, setBatchActive] = useState(false);
  const scan = useRef<AbortController>(null);
  const dragDepth = useRef(0);
  const [queue] = useState(createUploadQueue);
  const batch = useRef(0);
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [dropStatus, setDropStatus] = useState<DropStatus>(null);
  const [dragOver, setDragOver] = useState(false);
  const profileMaxBytes = UPLOAD_FILE_MAX_BYTES_BY_PROFILE[profile];
  const configuredMaxBytes = dropZone?.maxFileBytes ?? profileMaxBytes;
  const maxBytes = configuredMaxBytes >= 0 && configuredMaxBytes < profileMaxBytes ? configuredMaxBytes : profileMaxBytes;
  const maxFiles = batchFileLimit(dropZone?.maxFiles);
  const pickerAccept = accept.join(',');
  const canPick = !disabled && !!adapter.uploadFile;
  const canDrop = canPick && !!dropZone;
  const canAccept = () => canPick && isCurrentGeneration() && !receipts.current;
  const reading = dropStatus === 'reading';

  useLayoutEffect(() => {
    receive.current = { onUploaded, onFiles: dropZone?.onFiles, onBatchUploaded: dropZone?.onBatchUploaded };
  }, [onUploaded, dropZone?.onFiles, dropZone?.onBatchUploaded]);
  useLayoutEffect(() => {
    const active = requests.current;
    return () => {
      queue.reset();
      for (const controller of active.values()) controller.abort();
      active.clear();
    };
  }, [queue]);
  useLayoutEffect(() => { queue.setEnabled(canPick); }, [queue, canPick]);
  useLayoutEffect(() => () => {
    scan.current?.abort();
    scan.current = null;
    dragDepth.current = 0;
  }, [canDrop]);
  if (!canDrop && reading) setDropStatus(null);
  if (!canPick && dragOver) setDragOver(false);

  const rowId = (id: string) => `${baseId}-${id}`;
  const refusalMessages: Record<Exclude<ServerRefusal, 'profile-size'>, keyof typeof COMPONENTS_MESSAGES> = {
    format: 'fileAttachFormatRefused', content: 'fileAttachWrongContent', name: 'fileAttachBadName', archive: 'fileAttachArchiveRefused',
  };
  const refusalMessage = (refusal: Refusal) => {
    const { reason } = refusal;
    if (reason === 'size' || reason === 'profile-size') {
      const limit = reason === 'size' ? refusal.limit : profileMaxBytes;
      return m('fileAttachTooLarge', { limit: formatFileSize(limit).replace('.0 ', ' ') });
    }
    if (reason === 'type') return m('fileAttachWrongType', { extensions: refusal.extensions });
    if (reason === 'count') return m('fileAttachTooMany', { limit: refusal.limit });
    return m(refusalMessages[reason]);
  };
  const restorePickerFocus = (id: string) => {
    const focused = list.current?.ownerDocument.activeElement;
    if (focused?.closest('li')?.id === rowId(id)) opener.current?.focus();
  };

  function putRow(row: UploadRow) {
    setRows(current => current.some(item => item.id === row.id)
      ? current.map(item => item.id === row.id ? row : item)
      : [...current, row]);
  }

  function removeRow(id: string) {
    requests.current.get(id)?.abort();
    requests.current.delete(id);
    restorePickerFocus(id);
    setRows(current => current.filter(row => row.id !== id));
  }

  function abandonBatch(kind: 'abandoned' | 'cancelled', retainId?: string) {
    const current = receipts.current;
    if (!current) return;
    receipts.current = null;
    setBatchActive(false);
    setSelectionNotice({ kind, count: current.count - (retainId ? 1 : 0) });
    const discarded = [...current.pending.keys()].filter(id => id !== retainId);
    // Drop all waiting rows before dispatch. Aborted uploads keep their slots until settlement.
    queue.remove(discarded.filter(id => !requests.current.has(id)));
    for (const id of discarded) removeRow(id);
  }

  function dismiss(id: string) {
    if (receipts.current?.pending.has(id)) return abandonBatch('cancelled');
    if (!requests.current.has(id)) queue.remove([id]);
    removeRow(id);
  }

  function receiveFile(id: string, stored: UploadedFile) {
    removeRow(id);
    if (!atomic) {
      receive.current.onUploaded?.(stored);
      return;
    }
    const current = receipts.current;
    if (!current) return;
    const index = current.pending.get(id);
    if (index === undefined) return;
    current.received[index] = stored;
    current.pending.delete(id);
    if (current.pending.size) return;
    receipts.current = null;
    setBatchActive(false);
    receive.current.onBatchUploaded?.(current.received);
  }

  async function upload({ id, file }: PickedFile, { queued }: { queued: boolean }): Promise<UploadSettled> {
    if (!adapter.uploadFile || !isCurrentGeneration() || requests.current.has(id)) return;
    const controller = new AbortController();
    requests.current.set(id, controller);
    const isCurrent = () => requests.current.get(id) === controller && !controller.signal.aborted && isCurrentGeneration();
    restorePickerFocus(id);
    putRow({ id, file, state: 'uploading' });

    let stored: UploadedFile | null = null;
    let failureReason: UploadFailureReason = 'upload';
    let refusal: ServerRefusal | undefined;
    let capacity: Exclude<UploadSettled, 'uploaded'>;
    try {
      const response = await adapter.uploadFile({
        file, name: file.name, profile, idempotencyKey: id,
        onProgress(sentBytes, totalBytes) {
          if (!isCurrent() || !Number.isFinite(sentBytes) || !Number.isFinite(totalBytes)
            || totalBytes <= 0 || sentBytes < 0 || sentBytes > totalBytes) return;
          const percent = Math.floor((sentBytes / totalBytes) * 100);
          setRows(rows => rows.map(row => row.id === id && row.state === 'uploading' && row.percent !== percent ? { ...row, percent } : row));
        },
      }, controller.signal);
      if (response.outcome === 'ok') stored = response.data;
      else if (response.message === UPLOAD_RELOGIN_REQUIRED) failureReason = 'relogin';
      else if (queued && response.capacity) capacity = response.capacity;
      else refusal = fileRefusal(response);
    } catch {
      // Some adapters reject on cancellation or transport failure. A live failure gets the same retry as a server error.
      // A lost sign-in gets no retry: signing in again may reload the page, so the row cannot promise the same file.
    }
    if (!isCurrent()) return;
    if (stored === null) {
      requests.current.delete(id);
      if (capacity) {
        putRow({ id, file, state: 'queued' });
        return capacity;
      }
      if (refusal || failureReason === 'relogin') abandonBatch('abandoned', id);
      putRow(refusal ? { id, file, state: 'refused', refusal: { reason: refusal } } : { id, file, state: 'failed', reason: failureReason });
      return;
    }
    receiveFile(id, stored);
    return 'uploaded';
  }

  function submit(picked: PickedFile) {
    if (!canPick || !isCurrentGeneration()) return;
    const queued = !!dropZone;
    if (queued) {
      restorePickerFocus(picked.id);
      putRow({ ...picked, state: 'queued' });
      queue.add(picked.id, () => upload(picked, { queued }), () => putRow({ ...picked, state: 'failed', reason: 'upload' }));
    } else {
      void upload(picked, { queued });
    }
  }

  function pickFiles(files: readonly File[], unreadable: readonly string[] = []) {
    if (!canAccept()) return;
    if (atomic) {
      setRows([]);
      setSelectionNotice(null);
    }
    const accepted: PickedFile[] = [];
    const rejected: FileAttachRejection[] = [];
    for (const file of files) {
      const picked = { file, id: randomUuidV4() };
      let refusal: LocalRefusal | undefined;
      if (file.size > maxBytes) {
        refusal = { reason: 'size', limit: maxBytes };
      } else if (!accept.some(extension => file.name.toLowerCase().endsWith(extension.toLowerCase()))) {
        refusal = { reason: 'type', extensions: accept.join(', ') };
      } else if (accepted.length >= maxFiles) {
        refusal = { reason: 'count', limit: maxFiles };
      }
      if (refusal) {
        rejected.push({ file, reason: refusal.reason });
        putRow({ ...picked, state: 'refused', refusal });
      } else {
        accepted.push(picked);
      }
    }
    for (const name of unreadable) {
      rejected.push({ name, reason: 'read' });
      putRow({ id: randomUuidV4(), name, state: 'unreadable' });
    }
    const admit = !atomic || (rejected.length === 0 && accepted.length > 0);
    if (atomic && admit) {
      receipts.current = { count: accepted.length, pending: new Map(accepted.map(({ id }, index) => [id, index])), received: [] };
      setBatchActive(true);
    } else if (atomic) {
      setSelectionNotice({ kind: 'refused', count: files.length + unreadable.length });
    }
    if (admit) for (const picked of accepted) submit(picked);
    if (dropZone) {
      batch.current += 1;
      setDropStatus({ batch: batch.current, accepted: admit ? accepted.length : 0, rejected: rejected.length });
      receive.current.onFiles?.(accepted.map(picked => picked.file), rejected);
    }
  }

  async function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (event.dataTransfer.types?.length && !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    if (!canAccept() || scan.current) return;
    const controller = new AbortController();
    scan.current = controller;
    setDropStatus('reading');
    const { files, unreadable } = await readDroppedFiles(event.dataTransfer, controller.signal);
    if (scan.current !== controller) return;
    scan.current = null;
    if (!isCurrentGeneration()) {
      setDropStatus(null);
      return;
    }
    pickFiles(files, unreadable);
  }

  const reasonId = disabled && disabledReason ? `${baseId}-disabled` : undefined;
  const hintId = dropZone ? `${baseId}-hint` : undefined;
  const titleId = `${baseId}-drop-title`;
  const allowsMultiple = !!dropZone || multiple;
  const describedBy = [hintId, reasonId].filter(Boolean).join(' ') || undefined;
  const pickerControl = <>
    <Button ref={opener} type="button" variant="outline" size="toolbar" disabled={disabled}
      aria-disabled={reading || batchActive || undefined} aria-busy={reading || batchActive || undefined}
      aria-describedby={describedBy} onClick={() => { if (!scan.current && canAccept()) picker.current?.click(); }}>
      {reading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Paperclip className="size-4" aria-hidden="true" />}
      {label ?? m(dropZone ? 'fileAttachSelect' : 'fileAttach')}
    </Button>
    <input ref={picker} hidden type="file" accept={pickerAccept} multiple={allowsMultiple} disabled={disabled || reading}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        if (!scan.current) pickFiles(allowsMultiple ? files : files.slice(0, 1));
      }} />
    {reasonId && <span id={reasonId} className="t-caption break-keep text-text-muted">{disabledReason}</span>}
  </>;
  const notice = selectionNotice && m(SELECTION_NOTICE_MESSAGES[selectionNotice.kind], { count: selectionNotice.count });
  let button = adapter.uploadFile ? pickerControl : <span className="t-caption break-keep text-text-muted">{m('fileAttachUnavailable')}</span>;
  if (adapter.uploadFile && dropZone) {
    const highlighting = dragOver && canPick && !reading && !batchActive;
    let status: ReactNode;
    if (reading) status = m('fileAttachReading');
    else if (dropStatus) status = <span key={dropStatus.batch}>{notice ?? m('fileAttachSelectionStatus', dropStatus)}</span>;
    button = <div role="group" aria-labelledby={titleId}
      className={cn('flex min-h-16 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md border px-3 py-2',
        highlighting ? 'border-solid border-accent-primary bg-accent-primary-soft' : 'border-dashed border-border-control bg-surface-sunken')}
      onDragEnter={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        if (!canAccept() || scan.current) return;
        dragDepth.current += 1;
        setDragOver(true);
      }}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = canAccept() && !scan.current ? 'copy' : 'none';
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragOver(false);
      }}
      onDrop={event => { void handleDrop(event); }}>
      <div className="flex min-w-0 grow basis-48 items-center gap-3">
        <Upload className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
        <div className="min-w-0">
          <p id={titleId} className="text-sm font-medium">{dropZone.idleText ? tx(dropZone.idleText) : m('fileAttachDropIdle')}</p>
          <p id={hintId} className="t-caption text-text-secondary">{dropZone.hint ? tx(dropZone.hint) : m('fileAttachDropHint', {
            extensions: accept.join(', '), limit: formatFileSize(maxBytes).replace('.0 ', ' '),
          })}</p>
        </div>
      </div>
      <div className="ml-auto flex min-w-0 max-w-full flex-col items-end gap-1">{pickerControl}</div>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{status}</span>
    </div>;
  }

  const uploadRows = rows.length === 0 ? null : <ul ref={list} className="grid w-full gap-1.5">
    {rows.map(row => {
      const { id, state } = row;
      const name = state === 'unreadable' ? row.name : row.file.name;
      const uploading = state === 'uploading';
      const pending = uploading || state === 'queued';
      const Icon = pending ? File : CircleAlert;
      const nameId = `${rowId(id)}-name`;
      const progressLabel = m('fileAttachProgress', { name });
      const oversize = state === 'refused' && row.refusal.reason === 'size';
      let error: string | undefined;
      if (state === 'failed') error = m(row.reason === 'relogin' ? 'fileAttachRelogin' : 'fileAttachFailed');
      if (state === 'refused') error = refusalMessage(row.refusal);
      if (state === 'unreadable') error = m('fileAttachReadFailed');
      return <li key={id} id={rowId(id)} className={cn('grid gap-1 rounded-md border px-2.5 py-2',
        pending ? 'border-border-subtle bg-surface-card' : 'border-text-danger-label bg-accent-danger-soft')}>
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Icon className={cn('size-4 shrink-0', pending ? 'text-text-muted' : 'text-text-danger-label')} aria-hidden="true" />
          <span id={nameId} title={name} className="min-w-0 truncate">{name}</span>
          {state !== 'unreadable' && <span className="t-caption shrink-0 tabular-nums text-text-secondary">
            {oversize ? formatOversizeFile(row.file.size) : formatFileSize(row.file.size)}
          </span>}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {uploading && row.percent !== undefined && <span aria-hidden="true" className="t-caption tabular-nums">{row.percent}%</span>}
            {state === 'failed' && row.reason === 'upload' && <Button type="button" variant="outline" size="toolbar" disabled={disabled} aria-describedby={nameId}
              onClick={() => submit(row)}>
              <RotateCw className="size-4" aria-hidden="true" />{t('retry')}
            </Button>}
            <Button type="button" variant="ghost" size="icon-xs" aria-describedby={nameId}
              aria-label={m(pending ? 'fileAttachCancel' : 'fileAttachDismiss')} onClick={() => dismiss(id)}>
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
        {state === 'queued' && <p className="t-caption break-keep text-text-secondary">{m('fileAttachQueued')}</p>}
        {uploading && (row.percent === undefined
          ? <progress aria-label={progressLabel} className="h-1 w-full accent-accent-primary" />
          : <ProgressMeter value={row.percent} size="thin" semantics={{ role: 'progressbar', label: progressLabel }} />)}
        {error && <p role="alert" className="t-caption break-keep text-text-danger-label">{error}</p>}
      </li>;
    })}
  </ul>;

  const noticeAfterRows = dropZone?.onBatchUploaded && dropZone.noticePlacement === 'after-rows';
  const visibleNotice = notice && <p className="t-caption break-keep text-text-secondary">{notice}</p>;
  return children({
    button,
    rows: visibleNotice ? <div className="grid gap-1.5">
      {!noticeAfterRows && visibleNotice}
      {uploadRows}
      {noticeAfterRows && visibleNotice}
    </div> : uploadRows,
  });
}
