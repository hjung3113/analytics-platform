import { randomUuidV4, UPLOAD_FILE_MAX_BYTES_BY_PROFILE, UPLOAD_RELOGIN_REQUIRED, type ActionResponse, type PlatformAdapter, type UploadedFile, type UploadFileProfile } from '@ap/contracts';
import { formatFileSize, useI18n, useMessages } from '@ap/kernel';
import { useHostPlatform, useScreenIdentity } from '@ap/kernel/host';
import { Button, cn, ProgressMeter } from '@ap/ui';
import { CircleAlert, File, Paperclip, RotateCw, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { COMPONENTS_MESSAGES } from '../messages';

export type FileAttachButtonProps = {
  profile: UploadFileProfile;
  /** Allowed filename suffixes, including their leading dots. Matched case-insensitively. */
  accept: readonly `.${string}`[];
  /** Hands off each stored file. The caller owns linking it to its record. */
  onUploaded: (file: UploadedFile) => void;
  multiple?: boolean;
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
type RefusalReason = 'size' | 'type' | 'format' | 'content' | 'name';
type PickedFile = { id: string; file: File };
type UploadRow = PickedFile & (
  | { state: 'uploading'; percent?: number }
  | { state: 'failed'; reason: UploadFailureReason }
  | { state: 'refused'; reason: RefusalReason }
);

/** Server refusals of the file itself: sending the same file again cannot succeed, so the row offers no retry. */
const FILE_REFUSALS: Readonly<Record<string, RefusalReason>> = {
  too_large: 'size', unsupported_type: 'format', type_mismatch: 'content', invalid_filename: 'name',
};

const BYTES_PER_MIB = 1024 ** 2;
const BYTES_PER_GIB = 1024 ** 3;

/** Keep a file just over the cap visibly above it at one decimal place. */
function formatOversizeFile(bytes: number): string {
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
  const key = JSON.stringify([screen, props.generation, props.profile, props.accept]);
  return <FileUploadSession key={key} {...props} adapter={adapter} isCurrentGeneration={isCurrentGeneration} />;
}

function FileUploadSession({
  profile, accept, onUploaded, multiple, disabled, disabledReason, label, children, adapter, isCurrentGeneration,
}: FileAttachButtonProps & { adapter: PlatformAdapter; isCurrentGeneration: () => boolean }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const { t } = useI18n();
  const baseId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const requests = useRef(new Map<string, AbortController>());
  const receive = useRef(onUploaded);
  const [rows, setRows] = useState<UploadRow[]>([]);
  const maxBytes = UPLOAD_FILE_MAX_BYTES_BY_PROFILE[profile];
  const pickerAccept = accept.join(',');

  useLayoutEffect(() => { receive.current = onUploaded; }, [onUploaded]);
  useLayoutEffect(() => {
    const active = requests.current;
    return () => {
      for (const controller of active.values()) controller.abort();
      active.clear();
    };
  }, []);

  const rowId = (id: string) => `${baseId}-${id}`;
  const refusalMessages: Record<Exclude<RefusalReason, 'size' | 'type'>, keyof typeof COMPONENTS_MESSAGES> = {
    format: 'fileAttachFormatRefused', content: 'fileAttachWrongContent', name: 'fileAttachBadName',
  };
  const refusalMessage = (reason: RefusalReason) => {
    if (reason === 'size') return m('fileAttachTooLarge', { limit: formatFileSize(maxBytes).replace('.0 ', ' ') });
    if (reason === 'type') return m('fileAttachWrongType', { extensions: accept.join(', ') });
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
    receive.current(stored);
  }

  function pickFiles(files: readonly File[]) {
    if (disabled || !adapter.uploadFile || !isCurrentGeneration()) return;
    for (const file of files) {
      const picked = { file, id: randomUuidV4() };
      if (file.size > maxBytes) {
        putRow({ ...picked, state: 'refused', reason: 'size' });
      } else if (!accept.some(extension => file.name.toLowerCase().endsWith(extension.toLowerCase()))) {
        putRow({ ...picked, state: 'refused', reason: 'type' });
      } else {
        void upload(picked);
      }
    }
  }

  const reasonId = disabled && disabledReason ? `${baseId}-disabled` : undefined;
  const button = adapter.uploadFile ? <>
    <Button ref={opener} type="button" variant="outline" size="toolbar" disabled={disabled}
      aria-describedby={reasonId} onClick={() => picker.current?.click()}>
      <Paperclip className="size-4" aria-hidden="true" />{label ?? m('fileAttach')}
    </Button>
    <input ref={picker} hidden type="file" accept={pickerAccept} multiple={multiple} disabled={disabled}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        pickFiles(multiple ? files : files.slice(0, 1));
      }} />
    {reasonId && <span id={reasonId} className="t-caption break-keep text-text-muted">{disabledReason}</span>}
  </> : <span className="t-caption break-keep text-text-muted">{m('fileAttachUnavailable')}</span>;

  const uploadRows = rows.length === 0 ? null : <ul ref={list} className="grid w-full gap-1.5">
    {rows.map(row => {
      const { id, file, state } = row;
      const uploading = state === 'uploading';
      const Icon = uploading ? File : CircleAlert;
      const nameId = `${rowId(id)}-name`;
      const progressLabel = m('fileAttachProgress', { name: file.name });
      const oversize = state === 'refused' && row.reason === 'size' && file.size > maxBytes;
      let error: string | undefined;
      if (state === 'failed') error = m(row.reason === 'relogin' ? 'fileAttachRelogin' : 'fileAttachFailed');
      if (state === 'refused') error = refusalMessage(row.reason);
      return <li key={id} id={rowId(id)} className={cn('grid gap-1 rounded-md border px-2.5 py-2',
        uploading ? 'border-border-subtle bg-surface-card' : 'border-text-danger-label bg-accent-danger-soft')}>
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Icon className={cn('size-4 shrink-0', uploading ? 'text-text-muted' : 'text-text-danger-label')} aria-hidden="true" />
          <span id={nameId} title={file.name} className="min-w-0 truncate">{file.name}</span>
          <span className="t-caption shrink-0 tabular-nums text-text-secondary">{oversize ? formatOversizeFile(file.size) : formatFileSize(file.size)}</span>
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
