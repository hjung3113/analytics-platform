import { randomUuidV4, UPLOAD_FILE_MAX_BYTES_BY_PROFILE, UPLOAD_RELOGIN_REQUIRED, type ActionResponse, type PlatformAdapter, type Text, type UploadedFile, type UploadFileProfile } from '@ap/contracts';
import { formatFileSize, useI18n, useMessages } from '@ap/kernel';
import { useHostPlatform, useScreenIdentity } from '@ap/kernel/host';
import { Button, cn, ProgressMeter } from '@ap/ui';
import { CircleAlert, File, Paperclip, RotateCw, Upload, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { COMPONENTS_MESSAGES } from '../messages';
import { readDroppedFiles } from './droppedFiles';

export type FileAttachRejection =
  | { file: File; reason: 'size' | 'type' | 'count' }
  | { name: string; reason: 'read' };

export type FileAttachDropZoneOptions = {
  /** Optional lower per-file byte cap. The upload profile cap still applies. */
  maxFileBytes?: number;
  /** Maximum accepted files per drop or picker selection. */
  maxFiles?: number;
  idleText?: Text;
  hint?: Text;
  /** Reports local intake once per batch. Use onUploaded for stored files. */
  onFiles?: (files: File[], rejected: FileAttachRejection[]) => void;
};

export type FileAttachButtonProps = {
  profile: UploadFileProfile;
  /** Allowed filename suffixes, including their leading dots. Matched case-insensitively. */
  accept: readonly `.${string}`[];
  /** Hands off each stored file. The caller owns linking it to its record. */
  onUploaded: (file: UploadedFile) => void;
  multiple?: boolean;
  /** Renders the drop zone in the button slot and enables a multi-file picker. */
  dropZone?: FileAttachDropZoneOptions;
  disabled?: boolean;
  disabledReason?: string;
  label?: string;
  /** Change this when a mounted section switches to another target on the same screen. */
  generation?: string | number;
  /** Place the button in a header action slot and rows below; rows are null when empty. */
  children: (slots: { button: ReactNode; rows: ReactNode }) => ReactNode;
};

type UploadFailureReason = 'relogin' | 'upload';
/** `type`: the picker's suffix check before sending; `format`: the adapter or the upload policy refused the file's type. */
type RefusalReason = Exclude<FileAttachRejection, { reason: 'read' }>['reason'] | 'profile-size' | 'format' | 'content' | 'name';
type PickedFile = { id: string; file: File };
type UploadRow = PickedFile & (
  | { state: 'uploading'; percent?: number }
  | { state: 'failed'; reason: UploadFailureReason }
  | { state: 'refused'; reason: RefusalReason }
) | { id: string; name: string; state: 'unreadable' };

type DropStatus = 'reading' | { accepted: number; rejected: number } | null;

/** Server refusals of the file itself: sending the same file again cannot succeed, so the row offers no retry. */
const FILE_REFUSALS: Readonly<Record<string, RefusalReason>> = {
  too_large: 'profile-size', unsupported_type: 'format', type_mismatch: 'content', invalid_filename: 'name',
};

const BYTES_PER_MIB = 1024 ** 2;
const BYTES_PER_GIB = 1024 ** 3;

/** Keep a file just over the cap visibly above it at one decimal place. */
function formatOversizeFile(bytes: number): string {
  if (bytes < BYTES_PER_MIB) return formatFileSize(bytes);
  const bytesPerTenth = (bytes < BYTES_PER_GIB ? BYTES_PER_MIB : BYTES_PER_GIB) / 10;
  return formatFileSize(Math.ceil(bytes / bytesPerTenth) * bytesPerTenth);
}

function fileRefusal(response: ActionResponse<UploadedFile>): RefusalReason | undefined {
  if (response.outcome !== 'invalid') return undefined;
  for (const { path, code } of response.fieldErrors) if (path[0] === 'file' && Object.hasOwn(FILE_REFUSALS, code)) return FILE_REFUSALS[code];
  return undefined;
}

export function FileAttachButton(props: FileAttachButtonProps) {
  const { adapter, isCurrentGeneration } = useHostPlatform();
  const screen = useScreenIdentity();
  const key = JSON.stringify([screen, props.generation, props.profile, props.accept,
    props.dropZone && [props.dropZone.maxFileBytes, props.dropZone.maxFiles]]);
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
  const receive = useRef({ onUploaded, onFiles: dropZone?.onFiles });
  const scan = useRef<AbortController>(null);
  const dragDepth = useRef(0);
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [dropStatus, setDropStatus] = useState<DropStatus>(null);
  const [dragOver, setDragOver] = useState(false);
  const profileMaxBytes = UPLOAD_FILE_MAX_BYTES_BY_PROFILE[profile];
  const configuredMaxBytes = dropZone?.maxFileBytes ?? profileMaxBytes;
  const maxBytes = configuredMaxBytes >= 0 && configuredMaxBytes < profileMaxBytes ? configuredMaxBytes : profileMaxBytes;
  const maxFiles = dropZone?.maxFiles ?? Infinity;
  const pickerAccept = accept.join(',');
  const canPick = !disabled && !!adapter.uploadFile;
  const reading = dropStatus === 'reading';

  useLayoutEffect(() => { receive.current = { onUploaded, onFiles: dropZone?.onFiles }; }, [onUploaded, dropZone?.onFiles]);
  useLayoutEffect(() => {
    const active = requests.current;
    return () => {
      for (const controller of active.values()) controller.abort();
      active.clear();
    };
  }, []);
  useLayoutEffect(() => () => {
    scan.current?.abort();
    scan.current = null;
    dragDepth.current = 0;
  }, [canPick]);
  if (!canPick && reading) setDropStatus(null);
  if (!canPick && dragOver) setDragOver(false);

  const rowId = (id: string) => `${baseId}-${id}`;
  const refusalMessages: Record<'format' | 'content' | 'name', keyof typeof COMPONENTS_MESSAGES> = {
    format: 'fileAttachFormatRefused', content: 'fileAttachWrongContent', name: 'fileAttachBadName',
  };
  const refusalMessage = (reason: RefusalReason) => {
    if (reason === 'size' || reason === 'profile-size') {
      const limit = reason === 'size' ? maxBytes : profileMaxBytes;
      return m('fileAttachTooLarge', { limit: formatFileSize(limit).replace('.0 ', ' ') });
    }
    if (reason === 'type') return m('fileAttachWrongType', { extensions: accept.join(', ') });
    if (reason === 'count') return m('fileAttachTooMany', { limit: maxFiles });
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

  function dismiss(id: string) {
    requests.current.get(id)?.abort();
    requests.current.delete(id);
    restorePickerFocus(id);
    setRows(current => current.filter(row => row.id !== id));
  }

  async function upload({ id, file }: PickedFile) {
    if (disabled || !adapter.uploadFile || !isCurrentGeneration() || requests.current.has(id)) return;
    const controller = new AbortController();
    requests.current.set(id, controller);
    const isCurrent = () => requests.current.get(id) === controller && !controller.signal.aborted && isCurrentGeneration();
    restorePickerFocus(id);
    putRow({ id, file, state: 'uploading' });

    let stored: UploadedFile | null = null;
    let failureReason: UploadFailureReason = 'upload';
    let refusal: RefusalReason | undefined;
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
      else refusal = fileRefusal(response);
    } catch {
      // Some adapters reject on cancellation or transport failure. A live failure gets the same retry as a server error.
      // A lost sign-in gets no retry: signing in again may reload the page, so the row cannot promise the same file.
    }
    if (!isCurrent()) return;
    if (stored === null) {
      requests.current.delete(id);
      putRow(refusal ? { id, file, state: 'refused', reason: refusal } : { id, file, state: 'failed', reason: failureReason });
      return;
    }
    dismiss(id);
    receive.current.onUploaded(stored);
  }

  function pickFiles(files: readonly File[], unreadable: readonly string[] = []) {
    if (!canPick || !isCurrentGeneration()) return;
    const accepted: File[] = [];
    const rejected: FileAttachRejection[] = [];
    for (const file of files) {
      const picked = { file, id: randomUuidV4() };
      let reason: 'size' | 'type' | 'count' | undefined;
      if (file.size > maxBytes) {
        reason = 'size';
      } else if (!accept.some(extension => file.name.toLowerCase().endsWith(extension.toLowerCase()))) {
        reason = 'type';
      } else if (accepted.length >= maxFiles) {
        reason = 'count';
      }
      if (reason) {
        rejected.push({ file, reason });
        putRow({ ...picked, state: 'refused', reason });
      } else {
        accepted.push(file);
        void upload(picked);
      }
    }
    for (const name of unreadable) {
      rejected.push({ name, reason: 'read' });
      putRow({ id: randomUuidV4(), name, state: 'unreadable' });
    }
    if (dropZone) {
      setDropStatus({ accepted: accepted.length, rejected: rejected.length });
      receive.current.onFiles?.(accepted, rejected);
    }
  }

  async function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (event.dataTransfer.types?.length && !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    if (!canPick || !isCurrentGeneration() || scan.current) return;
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
    <Button ref={opener} type="button" variant="outline" size="toolbar" disabled={disabled} loading={reading}
      aria-describedby={describedBy} onClick={() => picker.current?.click()}>
      {!reading && <Paperclip className="size-4" aria-hidden="true" />}{label ?? m(dropZone ? 'fileAttachSelect' : 'fileAttach')}
    </Button>
    <input ref={picker} hidden type="file" accept={pickerAccept} multiple={allowsMultiple} disabled={disabled || reading}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        if (!scan.current) pickFiles(allowsMultiple ? files : files.slice(0, 1));
      }} />
    {reasonId && <span id={reasonId} className="t-caption break-keep text-text-muted">{disabledReason}</span>}
  </>;
  let button = adapter.uploadFile ? pickerControl : <span className="t-caption break-keep text-text-muted">{m('fileAttachUnavailable')}</span>;
  if (adapter.uploadFile && dropZone) {
    const highlighting = dragOver && canPick && !reading;
    const status = reading ? m('fileAttachReading') : dropStatus && m('fileAttachSelectionStatus', dropStatus);
    button = <div role="group" aria-labelledby={titleId}
      className={cn('flex min-h-16 min-w-0 items-center justify-between gap-3 rounded-md border px-3 py-2',
        highlighting ? 'border-solid border-accent-primary bg-accent-primary-soft' : 'border-dashed border-border-control bg-surface-sunken')}
      onDragEnter={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        if (!canPick || scan.current) return;
        dragDepth.current += 1;
        setDragOver(true);
      }}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = canPick && !scan.current ? 'copy' : 'none';
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragOver(false);
      }}
      onDrop={event => { void handleDrop(event); }}>
      <div className="flex min-w-0 items-center gap-3">
        <Upload className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
        <div className="min-w-0">
          <p id={titleId} className="text-sm font-medium">{dropZone.idleText ? tx(dropZone.idleText) : m('fileAttachDropIdle')}</p>
          <p id={hintId} className="t-caption text-text-secondary">{dropZone.hint ? tx(dropZone.hint) : m('fileAttachDropHint', {
            extensions: accept.join(', '), limit: formatFileSize(maxBytes).replace('.0 ', ' '),
          })}</p>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">{pickerControl}</div>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{status}</span>
    </div>;
  }

  const uploadRows = rows.length === 0 ? null : <ul ref={list} className="grid w-full gap-1.5">
    {rows.map(row => {
      const { id, state } = row;
      const name = state === 'unreadable' ? row.name : row.file.name;
      const uploading = state === 'uploading';
      const Icon = uploading ? File : CircleAlert;
      const nameId = `${rowId(id)}-name`;
      const progressLabel = m('fileAttachProgress', { name });
      const oversize = state === 'refused' && row.reason === 'size' && row.file.size > maxBytes;
      let error: string | undefined;
      if (state === 'failed') error = m(row.reason === 'relogin' ? 'fileAttachRelogin' : 'fileAttachFailed');
      if (state === 'refused') error = refusalMessage(row.reason);
      if (state === 'unreadable') error = m('fileAttachReadFailed');
      return <li key={id} id={rowId(id)} className={cn('grid gap-1 rounded-md border px-2.5 py-2',
        uploading ? 'border-border-subtle bg-surface-card' : 'border-text-danger-label bg-accent-danger-soft')}>
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Icon className={cn('size-4 shrink-0', uploading ? 'text-text-muted' : 'text-text-danger-label')} aria-hidden="true" />
          <span id={nameId} title={name} className="min-w-0 truncate">{name}</span>
          {state !== 'unreadable' && <span className="t-caption shrink-0 tabular-nums text-text-secondary">
            {oversize ? formatOversizeFile(row.file.size) : formatFileSize(row.file.size)}
          </span>}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {uploading && row.percent !== undefined && <span aria-hidden="true" className="t-caption tabular-nums">{row.percent}%</span>}
            {state === 'failed' && row.reason === 'upload' && <Button type="button" variant="outline" size="toolbar" disabled={disabled} aria-describedby={nameId}
              onClick={() => { void upload(row); }}>
              <RotateCw className="size-4" aria-hidden="true" />{t('retry')}
            </Button>}
            <Button type="button" variant="ghost" size="icon-xs" aria-describedby={nameId}
              aria-label={m(uploading ? 'fileAttachCancel' : 'fileAttachDismiss')} onClick={() => dismiss(id)}>
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
        {uploading && (row.percent === undefined
          ? <progress aria-label={progressLabel} className="h-1 w-full accent-accent-primary" />
          : <ProgressMeter value={row.percent} size="thin" semantics={{ role: 'progressbar', label: progressLabel }} />)}
        {error && <p role="alert" className="t-caption break-keep text-text-danger-label">{error}</p>}
      </li>;
    })}
  </ul>;

  return children({ button, rows: uploadRows });
}
