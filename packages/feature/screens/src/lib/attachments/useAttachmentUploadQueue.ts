import * as React from 'react';

import { uploadAttachment } from '../api/attachments';
import { mapHostedError } from '../api/errorMapper';
import { mintIdempotencyKey, randomUuidV4 } from '../api/idempotency';
import type { ApiError } from '../api/types';
import { useHostSeam } from '../host/host-seam';
import { DiscardedEditorUploadError } from './rich-editor-upload';

const MAX_SIZE_BYTES = 25 * 1024 * 1024;

const COPY = {
  oversize: '첨부 파일 크기가 허용 한도를 초과했습니다.',
  unsupportedType: '허용되지 않는 파일 형식입니다.',
} as const;

export type AttachmentUploadQueueRowState =
  | { kind: 'uploading' }
  | { kind: 'uploaded'; serverId: string }
  | { kind: 'error'; code: string; message: string };

export interface AttachmentUploadQueueRow {
  rowId: string;
  file: File;
  idempotencyKey: string;
  state: AttachmentUploadQueueRowState;
  abort: AbortController;
}

export interface UseAttachmentUploadQueueOptions {
  onChange?: (serverAttachmentIds: string[]) => void;
  onUploadingChange?: (uploading: boolean) => void;
  onErrorCountChange?: (errorCount: number) => void;
  /** Where a failed upload is announced; the default is the host seam's `notifyError`. */
  notifyError?: (message: string) => void;
  /**
   * #354: bump this after a successful post to drop the rows whose attachments
   * the server has now linked to the published item. Only `uploaded` rows are
   * dropped — a row still uploading (the user may add files while the post is
   * in flight) and a row that failed both stay, so nothing is silently lost.
   */
  resetToken?: number;
  /**
   * #4801: when paired with `resetToken`, drops only the `uploaded` rows whose
   * `serverId` was actually linked by the completed post, preserving any newer
   * files uploaded while the post was in flight.
   */
  resetServerIds?: readonly string[];
  /**
   * #4801: bump this when the user discards a draft. Aborts every running upload,
   * drops all rows (uploading, uploaded, error), and ignores any late responses
   * from the discarded generation. Kept separate from `resetToken`.
   */
  discardToken?: number;
}

function mintRowId(): string {
  return randomUuidV4();
}

function clientSideRejection(file: File): { code: string; message: string } | null {
  if (file.size > MAX_SIZE_BYTES) {
    return { code: 'attachment.too_large', message: COPY.oversize };
  }
  return null;
}

export function useAttachmentUploadQueue({
  onChange,
  onUploadingChange,
  onErrorCountChange,
  notifyError,
  resetToken,
  resetServerIds,
  discardToken,
}: UseAttachmentUploadQueueOptions = {}) {
  const [rows, setRows] = React.useState<AttachmentUploadQueueRow[]>([]);
  const [dragOver, setDragOver] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  // `addFiles` is a stable callback, so it reads the notifier and the host language through refs.
  const host = useHostSeam();
  const effectiveNotifyError = notifyError ?? host.notifyError;
  const notifyErrorRef = React.useRef(effectiveNotifyError);
  const { lang = 'ko' } = host;
  const langRef = React.useRef(lang);
  React.useEffect(() => {
    notifyErrorRef.current = effectiveNotifyError;
    langRef.current = lang;
  }, [effectiveNotifyError, lang]);

  const uploadedIds = React.useMemo(
    () =>
      rows
        .filter(
          (
            row,
          ): row is AttachmentUploadQueueRow & {
            state: { kind: 'uploaded'; serverId: string };
          } => row.state.kind === 'uploaded',
        )
        .map((row) => row.state.serverId),
    [rows],
  );
  const anyUploading = rows.some((row) => row.state.kind === 'uploading');
  // PLAN-22 §Bug-3: track error rows so the parent can render an inline alert.
  const errorCount = rows.filter((row) => row.state.kind === 'error').length;

  // Refs to skip the initial mount-firing of useEffect (no-op notify on mount).
  const lastUploadedRef = React.useRef<string>('');
  const lastUploadingRef = React.useRef<boolean | null>(null);
  const lastErrorCountRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    if (lastErrorCountRef.current !== errorCount) {
      lastErrorCountRef.current = errorCount;
      onErrorCountChange?.(errorCount);
    }
  }, [errorCount, onErrorCountChange]);

  React.useEffect(() => {
    const key = uploadedIds.join(',');
    if (lastUploadedRef.current !== key) {
      lastUploadedRef.current = key;
      onChange?.(uploadedIds);
    }
  }, [uploadedIds, onChange]);

  React.useEffect(() => {
    if (lastUploadingRef.current !== anyUploading) {
      lastUploadingRef.current = anyUploading;
      onUploadingChange?.(anyUploading);
    }
  }, [anyUploading, onUploadingChange]);

  // #354: the parent bumps resetToken after a successful post. Rows that are
  // still uploading or that errored are kept — only the linked ones go away.
  // When resetServerIds is provided (#4801), only those linked ids are dropped
  // so a file uploaded while the post was in flight stays.
  // Dropping them re-runs the uploadedIds effect above, so the parent's
  // attachment id list clears through the same onChange path as any other edit.
  const lastResetTokenRef = React.useRef(resetToken);
  React.useEffect(() => {
    if (resetToken === undefined || lastResetTokenRef.current === resetToken) return;
    lastResetTokenRef.current = resetToken;
    const linked = resetServerIds ? new Set(resetServerIds) : null;
    const isLinked = (row: AttachmentUploadQueueRow) =>
      row.state.kind === 'uploaded' && (linked === null || linked.has(row.state.serverId));
    setRows((current) =>
      current.some(isLinked) ? current.filter((row) => !isLinked(row)) : current,
    );
  }, [resetToken, resetServerIds]);

  // #4801: discarding a draft empties the entire queue, aborts running uploads,
  // and invalidates the current generation so late responses are ignored.
  // The queue lives as long as its owner: unmount ends the last generation the same way (#5010).
  const queueGenerationRef = React.useRef(0);
  const runningRef = React.useRef(new Set<AbortController>());
  const mountedRef = React.useRef(false);
  const endGeneration = React.useCallback((): void => {
    queueGenerationRef.current += 1;
    for (const abort of runningRef.current) abort.abort();
    runningRef.current.clear();
  }, []);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      endGeneration();
    };
  }, [endGeneration]);
  const lastDiscardTokenRef = React.useRef(discardToken);
  React.useLayoutEffect(() => {
    if (discardToken === undefined || lastDiscardTokenRef.current === discardToken) return;
    lastDiscardTokenRef.current = discardToken;
    endGeneration();
    setRows((current) => (current.length === 0 ? current : []));
  }, [discardToken, endGeneration]);

  const uploadFile = React.useCallback(async (file: File) => {
    if (!mountedRef.current) throw new DiscardedEditorUploadError();
    const generation = queueGenerationRef.current;
    const rejection = clientSideRejection(file);
    const row: AttachmentUploadQueueRow = {
      rowId: mintRowId(), file, idempotencyKey: mintIdempotencyKey(), abort: new AbortController(),
      state: rejection ? { kind: 'error', ...rejection } : { kind: 'uploading' },
    };
    setRows(current => [...current, row]);
    if (rejection) throw new Error(rejection.message);
    const ended = () => queueGenerationRef.current !== generation || row.abort.signal.aborted;
    runningRef.current.add(row.abort);
    try {
      const result = await uploadAttachment(file, { idempotencyKey: row.idempotencyKey, signal: row.abort.signal });
      if (ended()) throw new DiscardedEditorUploadError();
      setRows(current => current.map(item => item.rowId === row.rowId ? { ...item, state: { kind: 'uploaded', serverId: result.id } } : item));
      return result;
    } catch (err) {
      if (ended()) throw new DiscardedEditorUploadError();
      const apiErr = err as ApiError;
      const mapped = mapHostedError(err, { lang: langRef.current });
      if (apiErr.code === 'storage.unavailable') notifyErrorRef.current(mapped.message);
      const message = apiErr.code === 'attachment.too_large' ? COPY.oversize : apiErr.code === 'attachment.unsupported_type' ? COPY.unsupportedType : mapped.message;
      setRows(current => current.map(item => item.rowId === row.rowId ? { ...item, state: { kind: 'error', code: apiErr.code ?? 'internal.unexpected', message } } : item));
      throw err;
    } finally {
      runningRef.current.delete(row.abort);
    }
  }, []);
  const addFiles = React.useCallback((fileList: FileList | File[] | null): void => {
    for (const file of Array.from(fileList ?? [])) void uploadFile(file).catch(() => {});
  }, [uploadFile]);

  function handleDragOver(event: React.DragEvent<HTMLElement>): void {
    event.preventDefault();
    setDragOver(true);
  }

  function handleDragLeave(): void {
    setDragOver(false);
  }

  function handleDrop(event: React.DragEvent<HTMLElement>): void {
    event.preventDefault();
    setDragOver(false);
    addFiles(event.dataTransfer?.files ?? null);
  }

  function handleInputChange(event: React.ChangeEvent<HTMLInputElement>): void {
    addFiles(event.target.files);
    event.target.value = '';
  }

  function removeRow(rowId: string): void {
    setRows((current) => {
      const row = current.find((currentRow) => currentRow.rowId === rowId);
      if (row && row.state.kind === 'uploading') row.abort.abort();
      return current.filter((currentRow) => currentRow.rowId !== rowId);
    });
  }

  return {
    uploadFile,
    rows,
    dragOver,
    inputRef,
    addFiles,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleInputChange,
    removeRow,
  };
}
