import { compareNaturalText, formatNumber, isRecord, LOG_ARCHIVE_REFUSALS, randomUuidV4, UPLOAD_FILE_MAX_BYTES_BY_PROFILE, UPLOAD_RELOGIN_REQUIRED, type ActionResponse, type PlatformAdapter, type Text, type UploadedFile, type UploadFileProfile } from '@ap/contracts';
import { formatFileSize, useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformSelector, useScreenIdentity } from '@ap/kernel/host';
import { Button, cn, ProgressMeter } from '@ap/ui';
import { CircleAlert, File, Loader2, Paperclip, RotateCw, Upload, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { FILE_ATTACH_MESSAGES } from './messages';
import { readDroppedFiles } from './droppedFiles';
import { UploadBatchStatus } from './UploadBatchStatus';
import { compareUploadNames, createUploadQueue, type UploadEntry, type UploadPause, type UploadSettled } from './uploadQueue';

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
  /** Orders pending rows and sends by filename, including numeric segments. Toggling starts a new session. */
  sortPending?: 'name';
  /** Enables upload progress, bounded capacity waits and batch status. Toggling starts a new session. */
  waitStatus?: {
    pendingBatchHint?: Text;
    onWaitingReasonChange?: (reason: string | undefined) => void;
  };
  /** Reports locally valid files and refusals from the original selection. */
  onFiles?: (files: File[], rejected: FileAttachRejection[]) => void;
};

/** Stored file reference. A recovered receipt may only have its ID and display name. */
export type FileAttachBatchReceipt = Pick<UploadedFile, 'id' | 'name'> & Partial<Omit<UploadedFile, 'id' | 'name'>> & {
  /** Filename from the local pick, for display. The stored name remains canonical. */
  selectedName?: string;
};

/** The consumer decides whether the SDK can release the uploaded receipts. */
export type FileAttachBatchDecision =
  | { status: 'accepted' }
  | { status: 'refused'; items: readonly { attachmentId: string; reason: Text }[] }
  | { status: 'held'; reason: Text };

type BatchOptions = DropZoneIntake & {
  /** Called when the user cancels the batch or removes its last unresolved row with no receipts left. */
  onBatchCancelled?: () => void;
  /** Where the visible batch notice appears. Defaults to 'before-rows'. */
  noticePlacement?: 'before-rows' | 'after-rows';
};

export type FileAttachDropZoneOptions = DropZoneIntake & { onBatchUploaded?: never; onBatchHandoff?: never; onBatchCancelled?: never };
export type FileAttachBatchDropZoneOptions = BatchOptions & {
  /** Receives remaining files in selection order once all remaining rows are stored. */
  onBatchUploaded: (files: UploadedFile[]) => void;
  onBatchHandoff?: never;
};
export type FileAttachStagedBatch = {
  /** Keep this ID across renders for the same owner. Retire it on owner change and use a new object for a retry. */
  requestId: object;
  /** Unlinked receipts owned by the caller. The uploader snapshots them on admission. */
  receipts: readonly FileAttachBatchReceipt[];
  /** The uploader has left the draft with the caller. Busy includes a host without an upload port. */
  onUnavailable?: (reason: 'busy' | 'invalid') => void;
};

export type FileAttachHandoffDropZoneOptions = BatchOptions & {
  /** Optional staged inspection request, consumed once by the current upload owner. */
  stagedBatch?: FileAttachStagedBatch;
  /** Include the locally selected filename with newly uploaded handoff receipts. */
  includeSelection?: boolean;
  onBatchUploaded?: never;
  /**
   * Receives stored files in selection order. Return void or accepted to release them, refused to
   * return only the identified rows for removal or replacement, or held to offer Continue or discard.
   * Continue redelivers the same receipts. The consumer owns confirmation of any uncertain write.
   * Disposal aborts the signal. An exception or an unusable decision holds every receipt.
   * Only the initial delivery of a staged request includes its request ID.
   */
  onBatchHandoff: (files: FileAttachBatchReceipt[], signal: AbortSignal, stagedRequestId?: object) => FileAttachBatchDecision | void | Promise<FileAttachBatchDecision | void>;
};

type FileAttachCommonProps = {
  profile: UploadFileProfile;
  /** Allowed filename suffixes, including their leading dots. Matched case-insensitively. */
  accept: readonly `.${string}`[];
  multiple?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  /** For a plain picker, place the disabled reason at the start of the rows slot. */
  disabledReasonPlacement?: 'button' | 'rows';
  /** Recheck committed selection authority before opening, accepting or starting an upload. */
  canPickFile?: (() => boolean) | undefined;
  label?: string;
  /** Change this when a mounted section switches to another target on the same screen. */
  generation?: string | number;
  /** Place the button in a header action slot and rows below; rows are null when empty. */
  children: (slots: { button: ReactNode; rows: ReactNode }) => ReactNode;
};

/** The drop zone takes a multi-file selection. The caller owns linking the received files. */
export type FileAttachButtonProps = FileAttachCommonProps & (
  | { onUploaded: (file: UploadedFile) => void; dropZone?: FileAttachDropZoneOptions }
  | { onUploaded?: never; dropZone: FileAttachBatchDropZoneOptions | FileAttachHandoffDropZoneOptions }
);

type UploadFailureReason = 'relogin' | 'upload' | 'network' | 'timeout' | 'unconfirmed' | 'refusal' | 'busy' | 'rate_limit';
type LocalRefusal =
  | { reason: 'size' | 'count'; limit: number }
  | { reason: 'type'; extensions: string };
type ServerRefusal = 'profile-size' | 'format' | 'content' | 'name' | 'archive' | 'archive-content';
type Refusal = LocalRefusal | { reason: ServerRefusal };
type PickedFile = { id: string; file: File; ordinal: number; attemptId?: string };
type UploadRow = PickedFile & (
  | { state: 'queued' }
  | { state: 'uploading'; percent?: number }
  | { state: 'failed'; reason: UploadFailureReason; code?: string | undefined }
  | { state: 'refused'; refusal: Refusal }
) | { id: string; name: string; state: 'unreadable' }
  | { id: string; state: 'declined'; receipt: FileAttachBatchReceipt; reason: Text };

type StoredReceipt = { state: 'stored'; receipt: UploadedFile & Pick<FileAttachBatchReceipt, 'selectedName'> } | { state: 'staged'; receipt: FileAttachBatchReceipt };
type BatchFile = StoredReceipt | { state: 'rejected' | 'pending' | 'failed' } | { state: 'declined'; receipt: FileAttachBatchReceipt };
const isStored = (file: BatchFile): file is StoredReceipt => file.state === 'stored' || file.state === 'staged';
type StagedClaim = { owner: object; attempted: boolean };
type HandoffStatus = { status: 'checking' } | { status: 'held'; reason?: Text };
type SelectionNotice = { kind: 'refused'; count: number } | { kind: 'cancelled' | 'discarded'; count: number; stored: number };

type DropStatus = 'reading' | { batch: number; accepted: number; rejected: number } | null;

/** Server refusals of the file itself: sending the same file again cannot succeed, so the row offers no retry. */
const FILE_REFUSALS: Readonly<Record<string, ServerRefusal>> = {
  too_large: 'profile-size', unsupported_type: 'format', type_mismatch: 'content', invalid_filename: 'name',
};
const ARCHIVE_REFUSALS = new Set<string>(LOG_ARCHIVE_REFUSALS);

const GIVE_UP_MS = 15 * 60 * 1000;
const FAILURE_MESSAGE = {
  relogin: 'fileAttachRelogin', upload: 'fileAttachServerFailed', network: 'fileAttachNetworkFailed',
  timeout: 'fileAttachTimeout', unconfirmed: 'fileAttachUnconfirmed', refusal: 'fileAttachServerRefused',
  busy: 'fileAttachBusyFailed', rate_limit: 'fileAttachRateLimitFailed',
} as const;

const BYTES_PER_MIB = 1024 ** 2;
const BYTES_PER_GIB = 1024 ** 3;

/** Keep a file just over the cap visibly above it at one decimal place. */
function formatOversizeFile(bytes: number): string {
  if (bytes < BYTES_PER_MIB) return formatFileSize(bytes);
  const bytesPerTenth = (bytes < BYTES_PER_GIB ? BYTES_PER_MIB : BYTES_PER_GIB) / 10;
  return formatFileSize(Math.ceil(bytes / bytesPerTenth) * bytesPerTenth);
}

function fileRefusal(response: ActionResponse<UploadedFile>, { archiveCopy }: { archiveCopy: boolean }): ServerRefusal | undefined {
  if (response.outcome !== 'invalid') return undefined;
  for (const { path, code } of response.fieldErrors) {
    if (path[0] !== 'file') continue;
    if (archiveCopy && (code === 'type_mismatch' || code === 'invalid_archive')) return 'archive-content';
    if (Object.hasOwn(FILE_REFUSALS, code)) return FILE_REFUSALS[code];
    if (ARCHIVE_REFUSALS.has(code)) return 'archive';
  }
  return undefined;
}

function copyReceipt<T extends FileAttachBatchReceipt>(receipt: T): T {
  return { ...receipt, ...(receipt.archiveEntries && { archiveEntries: receipt.archiveEntries.map(entry => ({ ...entry })) }) };
}

type HandoffDecision = { status: 'accepted' } | { status: 'held'; reason?: Text } | { status: 'refused'; reasons: Map<string, Text> };

function handoffText(value: unknown): value is Text {
  return isRecord(value) && typeof value.ko === 'string' && !!value.ko.trim() && typeof value.en === 'string' && !!value.en.trim();
}

function parseHandoffDecision(value: unknown, delivered: ReadonlyMap<string, number>): HandoffDecision {
  if (value === undefined) return { status: 'accepted' };
  if (!isRecord(value)) return { status: 'held' };
  switch (value.status) {
    case 'accepted': return { status: 'accepted' };
    case 'held': return handoffText(value.reason) ? { status: 'held', reason: value.reason } : { status: 'held' };
    case 'refused': {
      if (!Array.isArray(value.items) || !value.items.length) return { status: 'held' };
      const reasons = new Map<string, Text>();
      for (const item of value.items as unknown[]) {
        if (!isRecord(item) || typeof item.attachmentId !== 'string' || !handoffText(item.reason)) return { status: 'held' };
        const id = item.attachmentId;
        if (reasons.has(id) || delivered.get(id) !== 1) return { status: 'held' };
        reasons.set(id, item.reason);
      }
      return { status: 'refused', reasons };
    }
    default: return { status: 'held' };
  }
}

function batchFileLimit(limit: number | undefined): number {
  if (limit === undefined) return Infinity;
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : 0;
}

export function FileAttachButton(props: FileAttachButtonProps) {
  const { adapter, isCurrentGeneration } = useHostPlatformSelector(({ adapter, isCurrentGeneration }) => ({ adapter, isCurrentGeneration }), 'shallow');
  const screen = useScreenIdentity();
  const [stagedClaims] = useState(() => new WeakMap<object, StagedClaim>());
  const key = JSON.stringify([screen, props.generation, props.profile, props.accept, !!props.dropZone, !!props.dropZone?.onBatchUploaded, !!props.dropZone?.onBatchHandoff, !!props.dropZone?.waitStatus, props.dropZone?.sortPending, props.dropZone && 'includeSelection' in props.dropZone && props.dropZone.includeSelection === true]);
  return <FileUploadSession key={key} {...props} adapter={adapter} isCurrentGeneration={isCurrentGeneration} stagedClaims={stagedClaims} />;
}

function FileUploadSession({
  profile, accept, onUploaded, multiple, dropZone, disabled, disabledReason, disabledReasonPlacement, canPickFile, label, children, adapter, isCurrentGeneration, stagedClaims,
}: FileAttachButtonProps & { adapter: PlatformAdapter; isCurrentGeneration: () => boolean; stagedClaims: WeakMap<object, StagedClaim> }) {
  const m = useMessages(FILE_ATTACH_MESSAGES);
  const { t, tx, lang } = useI18n();
  const baseId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const activeSession = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  const handoffPanel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const restoreFocus = useRef(false);
  const restoreListFocus = useCallback((node: HTMLUListElement | null) => {
    list.current = node;
    return () => {
      if (node && node.ownerDocument.activeElement === node) restoreFocus.current = true;
      list.current = null;
    };
  }, []);
  const restorePanelFocus = useCallback((node: HTMLDivElement | null) => {
    handoffPanel.current = node;
    return () => {
      if (node?.contains(node.ownerDocument.activeElement)) restoreFocus.current = true;
      handoffPanel.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    (handoffPanel.current ?? list.current ?? opener.current)?.focus();
  });
  const uncertain = useRef(new Set<string>());
  const [abandoned, setAbandoned] = useState(false);
  const [excluded, setExcluded] = useState(0);
  const handoff = useRef<AbortController>(null);
  const [handoffStatus, setHandoffStatus] = useState<HandoffStatus | null>(null);
  const requests = useRef(new Map<string, AbortController>());
  const receive = useRef({ onUploaded, onFiles: dropZone?.onFiles, onBatchUploaded: dropZone?.onBatchUploaded, onBatchHandoff: dropZone?.onBatchHandoff, onBatchCancelled: dropZone?.onBatchCancelled });
  const receipts = useRef<Map<string, BatchFile> | null>(null);
  const replacement = useRef<string | null>(null);
  const atomic = !!(dropZone?.onBatchUploaded || dropZone?.onBatchHandoff);
  const [selectionNotice, setSelectionNotice] = useState<SelectionNotice | null>(null);
  const [successful, setSuccessful] = useState(0);
  const [batchActive, setBatchActive] = useState(false);
  const scan = useRef<AbortController>(null);
  const dragDepth = useRef(0);
  const waitStatus = dropZone?.waitStatus;
  const sortByName = dropZone?.sortPending === 'name';
  const ordinal = useRef(0);
  const [pause, setPause] = useState<UploadPause | null>(null);
  const [queue] = useState(() => createUploadQueue({
    ...(waitStatus && { giveUpAfterMs: GIVE_UP_MS, onPause: setPause }),
    ...(sortByName && { compare: compareNaturalText }),
  }));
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
  const canStartUpload = () => activeSession.current && isCurrentGeneration() && (canPickFile?.() ?? true);
  const canPickNow = () => canPick && canStartUpload();
  const canAccept = () => canPickNow() && !receipts.current;
  const reading = dropStatus === 'reading';
  const pending = rows.filter(row => row.state === 'queued' || row.state === 'uploading').length;
  const failed = rows.length - pending;
  const retryable = rows.filter(row => row.state === 'failed').filter(row => row.reason !== 'relogin');
  const needsResolution = failed > retryable.length;
  const blocker = (() => {
    if (handoffStatus?.status === 'checking') return m('fileAttachHandoffChecking');
    if (handoffStatus || (!pending && !failed)) return undefined;
    if (!batchActive && !pending) return undefined;
    if (needsResolution) return m('fileAttachResolveSubmit');
    if (failed) return m('fileAttachFailedSubmit', { waiting: formatNumber(pending, lang), failed: formatNumber(failed, lang) });
    return m('fileAttachWaitSubmit', { count: formatNumber(pending, lang) });
  })();
  const pauseUntil = pause?.until;
  useEffect(() => {
    if (pauseUntil === undefined) return;
    const timer = setInterval(() => {
      const seconds = Math.max(0, Math.ceil((pauseUntil - performance.now()) / 1000));
      if (!seconds) clearInterval(timer);
      setPause(current => current?.until === pauseUntil && current.seconds !== seconds ? { ...current, seconds } : current);
    }, 1000);
    return () => clearInterval(timer);
  }, [pauseUntil]);

  useLayoutEffect(() => {
    receive.current = { onUploaded, onFiles: dropZone?.onFiles, onBatchUploaded: dropZone?.onBatchUploaded, onBatchHandoff: dropZone?.onBatchHandoff, onBatchCancelled: dropZone?.onBatchCancelled };
  }, [onUploaded, dropZone?.onFiles, dropZone?.onBatchUploaded, dropZone?.onBatchHandoff, dropZone?.onBatchCancelled]);
  useLayoutEffect(() => {
    const active = requests.current;
    activeSession.current = true;
    return () => {
      activeSession.current = false;
      handoff.current?.abort();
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
  const refusalMessages: Record<Exclude<ServerRefusal, 'profile-size'>, keyof typeof FILE_ATTACH_MESSAGES> = {
    format: 'fileAttachFormatRefused', content: 'fileAttachWrongContent', name: 'fileAttachBadName', archive: 'fileAttachArchiveRefused', 'archive-content': 'fileAttachArchiveWrongContent',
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
    const focused = opener.current?.ownerDocument.activeElement;
    if (focused?.closest('li')?.id === rowId(id)) (receipts.current ? list.current : opener.current)?.focus();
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

  function cancelBatch() {
    const current = receipts.current;
    if (!current || handoff.current) return;
    receipts.current = null;
    setHandoffStatus(null);
    replacement.current = null;
    setBatchActive(false);
    setSelectionNotice({ kind: handoffStatus?.status === 'held' ? 'discarded' : 'cancelled', count: current.size,
      stored: [...current.values()].filter(entry => isStored(entry) || entry.state === 'declined').length });
    if (uncertain.current.size || requests.current.size) setAbandoned(true);
    uncertain.current.clear();
    setSuccessful(0);
    queue.cancel();
    for (const controller of requests.current.values()) controller.abort();
    requests.current.clear();
    opener.current?.focus();
    setRows([]);
    receive.current.onBatchCancelled?.();
  }

  function completeBatch() {
    receipts.current = null;
    setHandoffStatus(null);
    setBatchActive(false);
  }

  async function handOff(current: Map<string, BatchFile>, files: FileAttachBatchReceipt[], decide: FileAttachHandoffDropZoneOptions['onBatchHandoff'], ...staged: [requestId?: object]) {
    const controller = new AbortController();
    handoff.current = controller;
    setHandoffStatus({ status: 'checking' });
    const delivered = new Map<string, number>();
    for (const { id } of files) delivered.set(id, (delivered.get(id) ?? 0) + 1);
    let decision: HandoffDecision;
    try {
      decision = parseHandoffDecision(await decide(files.map(copyReceipt), controller.signal, ...staged), delivered);
    } catch {
      // A failed handoff keeps every receipt for an explicit retry or discard.
      decision = { status: 'held' };
    } finally {
      handoff.current = null;
    }
    if (controller.signal.aborted || !isCurrentGeneration() || receipts.current !== current) return;
    if (decision.status === 'accepted') {
      completeBatch();
    } else if (decision.status === 'held') {
      setHandoffStatus(decision);
    } else {
      const refused = [...current].flatMap(([id, entry]) => {
        if (!isStored(entry)) return [];
        const reason = decision.reasons.get(entry.receipt.id);
        return reason ? [{ id, receipt: entry.receipt, reason }] : [];
      });
      setHandoffStatus(null);
      setSuccessful(count => count - refused.length);
      for (const row of refused) {
        current.set(row.id, { state: 'declined', receipt: row.receipt });
        putRow({ ...row, state: 'declined' });
      }
    }
  }

  function finishBatch(current: Map<string, BatchFile>, ...staged: [requestId?: object]) {
    if (handoff.current || !isCurrentGeneration()) return;
    const entries = [...current.values()];
    if (!entries.every(isStored)) return;
    const decide = receive.current.onBatchHandoff;
    if (entries.length && decide) {
      void handOff(current, entries.map(entry => entry.receipt), decide, ...staged);
      return;
    }
    completeBatch();
    if (!entries.length) receive.current.onBatchCancelled?.();
    else if (entries.every(entry => entry.state === 'stored')) {
      receive.current.onBatchUploaded?.(entries.map(entry => entry.receipt));
    }
  }

  const stagedBatch = dropZone?.onBatchHandoff ? dropZone.stagedBatch : undefined;
  useEffect(() => {
    if (!stagedBatch) return;
    const { requestId, receipts: stagedReceipts, onUnavailable } = stagedBatch;
    const claim = stagedClaims.get(requestId) ?? { owner: picker, attempted: false };
    if (claim.owner !== picker || claim.attempted) return;
    stagedClaims.set(requestId, claim);

    // Start after effect setup and cleanup replay. Only the current committed owner can admit work.
    let active = true;
    queueMicrotask(() => {
      if (!active || !isCurrentGeneration()) return;
      claim.attempted = true;
      if (!canAccept() || scan.current) {
        onUnavailable?.('busy');
        return;
      }
      const current = new Map<string, BatchFile>();
      for (const receipt of stagedReceipts) {
        if (!receipt.id.trim() || current.has(receipt.id)) {
          onUnavailable?.('invalid');
          return;
        }
        current.set(receipt.id, { state: 'staged', receipt: copyReceipt(receipt) });
      }
      if (!current.size) {
        onUnavailable?.('invalid');
        return;
      }
      receipts.current = current;
      setRows([]);
      setAbandoned(false);
      setExcluded(0);
      setSelectionNotice(null);
      setDropStatus(null);
      setSuccessful(current.size);
      setBatchActive(true);
      finishBatch(current, requestId);
    });
    return () => { active = false; };
  });

  function excludeStored(row: BatchFile | undefined) {
    if (row?.state === 'declined') setExcluded(count => count + 1);
  }

  function dismiss(row: UploadRow) {
    const current = receipts.current;
    if (uncertain.current.delete(row.id) || requests.current.has(row.id)) setAbandoned(true);
    if (current?.has(row.id)) {
      if (row.state === 'queued' || row.state === 'uploading') return cancelBatch();
      excludeStored(current.get(row.id));
      current.delete(row.id);
      setSelectionNotice(null);
      removeRow(row.id);
      finishBatch(current);
      return;
    }
    if (!requests.current.has(row.id)) queue.remove([row.id]);
    removeRow(row.id);
  }

  function receiveFile({ id, file }: PickedFile, stored: UploadedFile) {
    uncertain.current.delete(id);
    removeRow(id);
    if (atomic || waitStatus) setSuccessful(count => count + 1);
    if (!atomic) {
      receive.current.onUploaded?.(stored);
      return;
    }
    const current = receipts.current;
    if (!current?.has(id)) return;
    const receipt = copyReceipt(stored);
    const includeSelection = dropZone && 'includeSelection' in dropZone && dropZone.includeSelection;
    current.set(id, { state: 'stored', receipt: includeSelection
      ? { ...receipt, selectedName: file.name }
      : receipt });
    finishBatch(current);
  }

  async function upload(picked: PickedFile, { queued }: { queued: boolean }): Promise<UploadSettled> {
    const { id, file, attemptId = id } = picked;
    if (!adapter.uploadFile || !canStartUpload() || requests.current.has(id)) return;
    const controller = new AbortController();
    requests.current.set(id, controller);
    const isCurrent = () => requests.current.get(id) === controller && !controller.signal.aborted && isCurrentGeneration();
    restorePickerFocus(id);
    putRow({ ...picked, state: 'uploading' });

    let stored: UploadedFile | null = null;
    let failureReason: UploadFailureReason = 'upload';
    let refusal: ServerRefusal | undefined;
    let capacity: Exclude<UploadSettled, 'uploaded'>;
    let code: string | undefined;
    let unconfirmed = true;
    try {
      const response = await adapter.uploadFile({
        file, name: file.name, profile, idempotencyKey: attemptId,
        onProgress(sentBytes, totalBytes) {
          if (!isCurrent() || !Number.isFinite(sentBytes) || !Number.isFinite(totalBytes)
            || totalBytes <= 0 || sentBytes < 0 || sentBytes > totalBytes) return;
          const percent = Math.floor((sentBytes / totalBytes) * 100);
          setRows(rows => rows.map(row => row.id === id && row.state === 'uploading' && row.percent !== percent ? { ...row, percent } : row));
        },
      }, controller.signal);
      unconfirmed = response.outcome === 'unknown' || response.outcome === 'error';
      if (response.outcome === 'ok') {
        stored = response.data;
        unconfirmed = !stored;
        if (!stored) failureReason = 'unconfirmed';
      } else if (response.message === UPLOAD_RELOGIN_REQUIRED) failureReason = 'relogin';
      else if (queued && response.capacity) capacity = response.capacity;
      else {
        refusal = fileRefusal(response, { archiveCopy: profile === 'log-archive' && (atomic || !!waitStatus) });
        if (response.message === 'client_timeout') failureReason = 'timeout';
        else if (response.message === 'network_error') failureReason = 'network';
        else if (response.outcome === 'unknown') failureReason = 'unconfirmed';
        else if (response.outcome !== 'error') {
          failureReason = 'refusal';
          const field = response.fieldErrors.find(({ path }) => path[0] === 'file') ?? response.fieldErrors[0];
          if (field && /^[a-z][a-z0-9_.-]{0,63}$/i.test(field.code)) code = field.code;
        }
      }
    } catch {
      // A thrown adapter error gives no authoritative outcome. The same key can confirm the write.
      failureReason = 'unconfirmed';
    }
    if (!isCurrent()) return;
    if (stored === null) {
      requests.current.delete(id);
      if (capacity) {
        putRow({ ...picked, state: 'queued' });
        return capacity;
      }
      if (unconfirmed) uncertain.current.add(id);
      receipts.current?.set(id, { state: 'failed' });
      putRow(refusal ? { ...picked, state: 'refused', refusal: { reason: refusal } } : { ...picked, state: 'failed', reason: failureReason, code });
      return;
    }
    receiveFile(picked, stored);
    return 'uploaded';
  }

  function submit(picked: readonly PickedFile[]) {
    if (!canPickNow()) return;
    if (!dropZone) {
      for (const file of picked) void upload(file, { queued: false });
      return;
    }
    const entries: UploadEntry[] = picked.map(file => {
      const { id, ordinal } = file;
      restorePickerFocus(id);
      putRow({ ...file, state: 'queued' });
      return {
        id, name: file.file.name, ordinal,
        send: () => upload(file, { queued: true }),
        fail: reason => {
          receipts.current?.set(id, { state: 'failed' });
          putRow({ ...file, state: 'failed', reason });
        },
      };
    });
    queue.addBatch(entries);
  }

  function localRefusal(file: File, admitted: number): LocalRefusal | undefined {
    if (file.size > maxBytes) return { reason: 'size', limit: maxBytes };
    if (!accept.some(extension => file.name.toLowerCase().endsWith(extension.toLowerCase()))) {
      return { reason: 'type', extensions: accept.join(', ') };
    }
    if (admitted >= maxFiles) return { reason: 'count', limit: maxFiles };
    return undefined;
  }

  function replaceFile(id: string, file: File) {
    const current = receipts.current;
    const entry = current?.get(id);
    if (!canPickNow() || !current || (entry?.state !== 'rejected' && entry?.state !== 'failed' && entry?.state !== 'declined')) return;
    const admitted = [...current].filter(([key, file]) => key !== id && file.state !== 'rejected').length;
    const refusal = localRefusal(file, admitted);
    excludeStored(entry);
    if (uncertain.current.delete(id)) setAbandoned(true);
    const picked = { file, id, ordinal: ordinal.current++, attemptId: randomUuidV4() };
    setSelectionNotice(null);
    if (refusal) {
      current.set(id, { state: 'rejected' });
      putRow({ ...picked, state: 'refused', refusal });
    } else {
      current.set(id, { state: 'pending' });
      submit([picked]);
    }
  }

  function pickFiles(files: readonly File[], unreadable: readonly string[] = []) {
    if (!canAccept() || (!files.length && !unreadable.length)) return;
    setAbandoned(false);
    setExcluded(0);
    const current = atomic ? new Map<string, BatchFile>() : null;
    if (current || (waitStatus && !pending)) setSuccessful(0);
    if (current) {
      setRows([]);
      setSelectionNotice(null);
    }
    const accepted: PickedFile[] = [];
    const rejected: FileAttachRejection[] = [];
    for (const file of files) {
      const picked = { file, id: randomUuidV4(), ordinal: ordinal.current++ };
      const refusal = localRefusal(file, accepted.length);
      current?.set(picked.id, { state: refusal ? 'rejected' : 'pending' });
      if (refusal) {
        rejected.push({ file, reason: refusal.reason });
        putRow({ ...picked, state: 'refused', refusal });
      } else {
        accepted.push(picked);
      }
    }
    for (const name of unreadable) {
      const id = randomUuidV4();
      current?.set(id, { state: 'rejected' });
      rejected.push({ name, reason: 'read' });
      putRow({ id, name, state: 'unreadable' });
    }
    if (current) {
      receipts.current = current;
      setBatchActive(true);
      if (!accepted.length) setSelectionNotice({ kind: 'refused', count: current.size });
    }
    if (dropZone) {
      batch.current += 1;
      setDropStatus({ batch: batch.current, accepted: accepted.length, rejected: rejected.length });
      receive.current.onFiles?.(accepted.map(picked => picked.file), rejected);
    }
    submit(accepted);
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
    setDropStatus(null);
    if (isCurrentGeneration()) pickFiles(files, unreadable);
  }

  let pickerReason = disabled ? disabledReason : undefined;
  if (!disabled && waitStatus && batchActive) {
    pickerReason = failed ? blocker : m('fileAttachWaitPicker');
  }
  const reasonId = pickerReason ? `${baseId}-disabled` : undefined;
  const reason = reasonId ? <span id={reasonId} className="t-caption break-keep text-text-muted">{pickerReason}</span> : null;
  const reasonInRows = !!adapter.uploadFile && !dropZone && disabledReasonPlacement === 'rows';
  const hintId = dropZone ? `${baseId}-hint` : undefined;
  const titleId = `${baseId}-drop-title`;
  const allowsMultiple = !!dropZone || multiple;
  const describedBy = [hintId, reasonId].filter(Boolean).join(' ') || undefined;
  const openPicker = (id?: string) => {
    if (scan.current || !canPickNow() || !picker.current) return;
    if (id === undefined && !canAccept()) return;
    replacement.current = id ?? null;
    picker.current.multiple = id === undefined && allowsMultiple === true;
    picker.current.click();
  };
  const pickerControl = <>
    <Button ref={opener} type="button" variant="outline" size="toolbar" disabled={disabled}
      aria-disabled={reading || batchActive || undefined} aria-busy={reading || batchActive || undefined}
      aria-describedby={describedBy} onClick={() => openPicker()}>
      {reading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Paperclip className="size-4" aria-hidden="true" />}
      {label ?? m(dropZone ? 'fileAttachSelect' : 'fileAttach')}
    </Button>
    <input ref={picker} hidden type="file" accept={pickerAccept} multiple={allowsMultiple} disabled={disabled || reading}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        const id = replacement.current;
        replacement.current = null;
        if (scan.current || !canPickNow()) return;
        if (id && files[0]) replaceFile(id, files[0]);
        else if (!id) pickFiles(allowsMultiple ? files : files.slice(0, 1));
      }} />
    {!reasonInRows && reason}
  </>;
  let notice: string | undefined;
  if (selectionNotice?.kind === 'discarded') notice = m('fileAttachDiscardedWithStored', selectionNotice);
  else if (selectionNotice?.kind === 'cancelled') {
    notice = selectionNotice.stored
      ? m('fileAttachCancelledWithStored', selectionNotice)
      : m('fileAttachSelectionCancelled', selectionNotice);
  } else if (selectionNotice?.kind === 'refused' && !waitStatus) notice = m('fileAttachSelectionRefused', selectionNotice);
  else if (!waitStatus && batchActive && failed) notice = m('fileAttachResolveBatch', { rejected: failed, successful });
  const storageWarning = [
    abandoned && m('fileAttachAbandonedUnconfirmed'),
    excluded > 0 && m('fileAttachExcludedStored', { count: formatNumber(excluded, lang) }),
  ].filter(Boolean).join(' ');
  const held = handoffStatus?.status === 'held';
  let holdReason: string | undefined;
  if (held) holdReason = handoffStatus.reason ? tx(handoffStatus.reason) : m('fileAttachHandoffFailed');
  const checking = handoffStatus?.status === 'checking';
  let button = adapter.uploadFile ? pickerControl : <span className="t-caption break-keep text-text-muted">{m('fileAttachUnavailable')}</span>;
  if (adapter.uploadFile && dropZone) {
    const highlighting = dragOver && canPick && !reading && !batchActive;
    let status: ReactNode;
    if (checking) status = m('fileAttachHandoffChecking');
    else if (holdReason) status = holdReason;
    else if (reading) status = m('fileAttachReading');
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
      {!waitStatus && batchActive && failed > 0 && !pending &&
        <Button type="button" variant="secondary" size="toolbar" onClick={cancelBatch}>{m('fileAttachCancel')}</Button>}
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{status}{storageWarning && <> {storageWarning}</>}</span>
    </div>;
  }

  const capacitySummary = [...new Set(retryable.map(row => row.reason))]
    .filter(reason => reason === 'busy' || reason === 'rate_limit').map(reason => m(FAILURE_MESSAGE[reason])).join(' ');
  const handoffNotice = handoffStatus ? <div ref={restorePanelFocus} tabIndex={-1} className="flex flex-wrap items-center gap-2">
    <p className="t-caption text-text-secondary">{held ? holdReason : m('fileAttachHandoffChecking')}</p>
    {held && <>
      <Button type="button" size="toolbar" variant="secondary" disabled={!canPick} onClick={() => {
        handoffPanel.current?.focus();
        if (canPick && receipts.current) finishBatch(receipts.current);
      }}>{m('fileAttachHandoffContinue')}</Button>
      <Button type="button" size="toolbar" variant="outline" onClick={cancelBatch}>{m('fileAttachHandoffDiscard')}</Button>
    </>}
  </div> : null;

  const orderedRows = sortByName ? [...rows].sort((left, right) => {
    const leftPending = left.state === 'queued' || left.state === 'uploading';
    const rightPending = right.state === 'queued' || right.state === 'uploading';
    if (leftPending && rightPending) return compareUploadNames(compareNaturalText,
      { name: left.file.name, ordinal: left.ordinal }, { name: right.file.name, ordinal: right.ordinal });
    return Number(rightPending) - Number(leftPending);
  }) : rows;
  const uploadRows = rows.length === 0 ? null : <ul ref={restoreListFocus}
    aria-label={waitStatus ? m('fileAttachRows') : undefined} tabIndex={atomic || waitStatus ? 0 : undefined}
    className={cn('grid w-full gap-1.5', waitStatus && 'max-h-40 overflow-y-auto focus-visible:rounded-md focus-visible:outline focus-visible:outline-accent-primary')}>
    {orderedRows.map(row => {
      const { id, state } = row;
      const named = state === 'declined' ? row.receipt : row;
      const item = 'file' in named ? named.file : named;
      const size = 'size' in item ? item.size : undefined;
      const { name } = item;
      const uploading = state === 'uploading';
      const pending = uploading || state === 'queued';
      const Icon = pending ? File : CircleAlert;
      const nameId = `${rowId(id)}-name`;
      const progressLabel = m('fileAttachProgress', { name });
      const oversize = state === 'refused' && row.refusal.reason === 'size';
      let error: string | undefined;
      if (state === 'failed') {
        error = m(row.reason === 'relogin' || waitStatus ? FAILURE_MESSAGE[row.reason] : 'fileAttachFailed');
        if (waitStatus && row.code) error = m('fileAttachServerRefusedCode', { code: row.code });
      }
      if (state === 'refused') error = refusalMessage(row.refusal);
      if (state === 'unreadable') error = m('fileAttachReadFailed');
      if (state === 'declined') error = tx(row.reason);
      const replaceable = !pending;
      return <li key={id} id={rowId(id)} aria-describedby={waitStatus && error ? `${rowId(id)}-error` : undefined} className={cn('grid gap-1 rounded-md border px-2.5 py-2',
        pending ? 'border-border-subtle bg-surface-card' : 'border-text-danger-label bg-accent-danger-soft')}>
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Icon className={cn('size-4 shrink-0', pending ? 'text-text-muted' : 'text-text-danger-label')} aria-hidden="true" />
          <span id={nameId} title={name} className="min-w-0 truncate">{name}</span>
          {size !== undefined && <span className="t-caption shrink-0 tabular-nums text-text-secondary">
            {oversize ? formatOversizeFile(size) : formatFileSize(size)}
          </span>}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {uploading && row.percent !== undefined && <span aria-hidden="true" className="t-caption tabular-nums">{row.percent}%</span>}
            {state === 'failed' && row.reason !== 'relogin' && <Button type="button" variant="outline" size="toolbar" disabled={disabled} aria-describedby={nameId}
              onClick={() => submit([row])}>
              <RotateCw className="size-4" aria-hidden="true" />{t('retry')}
            </Button>}
            {batchActive && replaceable && <Button type="button" variant="outline" size="toolbar" disabled={!canPick}
              aria-describedby={nameId} onClick={() => openPicker(id)}>{m('fileAttachReplace')}</Button>}
            {(!waitStatus || !batchActive || !pending) && <Button type="button" variant="ghost" size="icon-xs" aria-describedby={nameId}
              aria-label={m(pending ? 'fileAttachCancel' : 'fileAttachDismiss')} onClick={() => dismiss(row)}>
              <X className="size-4" aria-hidden="true" />
            </Button>}
          </div>
        </div>
        {state === 'queued' && <p className="t-caption break-keep text-text-secondary">{m('fileAttachQueued')}</p>}
        {uploading && (row.percent === undefined
          ? <progress aria-label={progressLabel} className="h-1 w-full accent-accent-primary" />
          : <ProgressMeter value={row.percent} size="thin" semantics={{ role: 'progressbar', label: progressLabel }} />)}
        {error && <p role={waitStatus ? undefined : 'alert'} id={waitStatus ? `${rowId(id)}-error` : undefined} className="t-caption break-keep text-text-danger-label">{error}</p>}
      </li>;
    })}
  </ul>;

  const noticeAfterRows = atomic && dropZone?.noticePlacement === 'after-rows';
  const visibleNotice = notice && <p className="t-caption break-keep text-text-secondary">{notice}</p>;
  const warning = storageWarning && <p role={dropZone ? undefined : 'status'} className="t-caption break-keep text-text-secondary">{storageWarning}</p>;
  const hasButtonSiblings = !!(dropZone?.onBatchHandoff || waitStatus);
  function renderSlots(announcement: ReactNode, waitSummary: ReactNode) {
    const rows = (atomic && (visibleNotice || uploadRows || (noticeAfterRows && waitSummary))) || warning ? <div className="grid gap-1.5">
      {!noticeAfterRows && visibleNotice}
      {uploadRows}
      {noticeAfterRows && <>{visibleNotice}{waitSummary}</>}
      {warning}
    </div> : uploadRows;
    return children({
      button: hasButtonSiblings ? <>{button}{handoffNotice}{announcement}{announcement && !noticeAfterRows && waitSummary}</> : button,
      rows: reasonInRows && (reason || rows) ? <>{reason}{rows}</> : rows,
    });
  }
  if (!waitStatus) return renderSlots(null, null);
  return <UploadBatchStatus successful={successful} waiting={pending} failed={failed}
    archive={atomic && profile === 'log-archive'} reason={blocker} subscribe={waitStatus.onWaitingReasonChange}
    hint={batchActive ? waitStatus.pendingBatchHint : undefined} pause={pause} capacitySummary={capacitySummary}
    onCancel={batchActive && !handoffStatus ? cancelBatch : undefined} onRetryAll={canPick && retryable.length >= 2 ? () => {
      (batchActive ? list.current : opener.current)?.focus();
      submit(retryable);
    } : undefined}>{renderSlots}</UploadBatchStatus>;
}
