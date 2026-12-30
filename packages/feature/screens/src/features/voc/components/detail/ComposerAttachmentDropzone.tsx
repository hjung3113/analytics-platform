// ComposerAttachmentDropzone — compact attachment dropzone for the three
// Triage composers (PublicUpdate / InternalComment / ReporterReply).
//
// PLAN-22 C7a.
//
// Mirrors C6's <AttachmentDropzone> per-row state machine (pending →
// uploading → uploaded | error) and onChange / onUploadingChange contract.
// The compact variant drops the "첨부" FieldLabel + Card chrome since the
// composer container already implies the attachment context, and renders
// with tighter spacing to fit below the RichEditor body.
//
// Prototype anchor: docs/design/history/feedbackops-prototype/screen-voc-triage.jsx ComposerSection
// + screen-voc-detail-reporter.jsx Reply composer. Copy strings ("파일을 드래그하거나
// 클릭해서 추가", "최대 25MB · 다중 선택") are verbatim from screen-voc-create.jsx
// per C6.
//
// D1: parent sends the uploaded ids via `attachment_ids: string[]` on the
// composer POST body (widened from legacy `attachments: AttachmentRef[]` —
// schema is reconciled in C7b).

import { cn, useRowRemoval } from '@ap/ui';
import { Check, Paperclip, X } from 'lucide-react';
import * as React from 'react';

import { formatFileSize } from '../../lib/format-file-size';
import {
  type AttachmentUploadQueueRow,
  useAttachmentUploadQueue,
} from '../../../../lib/attachments/useAttachmentUploadQueue';

const COPY = {
  dropHint: '파일을 드래그하거나 클릭해서 추가',
  footer: '최대 25MB · 다중 선택',
  removeTitle: '첨부 제거',
} as const;

export interface ComposerAttachmentDropzoneProps {
  /**
   * Unique testid prefix per composer surface
   * (e.g. "public-update-attachment-dropzone").
   */
  testId: string;
  onChange?: (serverAttachmentIds: string[]) => void;
  onUploadingChange?: (uploading: boolean) => void;
  /** Rows whose upload failed: they stay listed but are in neither callback above. */
  onErrorCountChange?: (errorCount: number) => void;
  /**
   * #354: bump this after a successful post to drop the rows whose attachments
   * the server has now linked to the published item. Only `uploaded` rows are
   * dropped — a row still uploading (the user may add files while the post is
   * in flight) and a row that failed both stay, so nothing is silently lost.
   */
  resetToken?: number;
  /** When paired with `resetToken`, drops only the uploaded rows whose serverId is in this list. */
  resetServerIds?: readonly string[];
  /**
   * #4801: bump this when the user discards a draft so running uploads are aborted,
   * all rows are dropped, and late responses are ignored.
   */
  discardToken?: number;
}

// formatFileSize moved to lib/format-file-size.ts (PLAN-22 §Bug-1, 2026-05-22).

export function ComposerAttachmentDropzone({
  testId,
  onChange,
  onUploadingChange,
  onErrorCountChange,
  resetToken,
  resetServerIds,
  discardToken,
}: ComposerAttachmentDropzoneProps): React.ReactElement {
  const queue = useAttachmentUploadQueue({
    ...(onChange ? { onChange } : {}),
    ...(onUploadingChange ? { onUploadingChange } : {}),
    ...(onErrorCountChange ? { onErrorCountChange } : {}),
    ...(resetToken === undefined ? {} : { resetToken }),
    ...(resetServerIds === undefined ? {} : { resetServerIds }),
    ...(discardToken === undefined ? {} : { discardToken }),
  });
  const {
    rows,
    dragOver,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleInputChange,
    inputRef,
    removeRow,
  } = queue;
  const addButtonRef = React.useRef<HTMLButtonElement>(null);
  const removal = useRowRemoval(addButtonRef);

  return (
    <div data-testid={testId} className="flex flex-col gap-1.5 px-3 pb-2">
      {/* Compact dropzone — no FieldLabel; composer context implies "첨부".
          The button is the keyboard/mouse control; the file input stays out of the tab order. */}
      <div
        className={cn(
          'flex items-center rounded-md border border-dashed border-border-subtle transition-colors',
          dragOver && 'border-accent-primary bg-accent-primary/5',
        )}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        data-testid={`${testId}-drop`}
      >
        <button
          ref={addButtonRef}
          type="button"
          onClick={() => inputRef.current?.click()}
          className="flex flex-1 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <Paperclip className="h-3 w-3 shrink-0 text-text-muted" aria-hidden />
          <span className="break-keep text-xs text-text-primary">{COPY.dropHint}</span>
          <span className="flex-1" />
          <span className="break-keep text-tiny text-text-muted">{COPY.footer}</span>
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          tabIndex={-1}
          className="hidden"
          onChange={handleInputChange}
          data-testid={`${testId}-input`}
        />
      </div>

      {rows.length > 0 && (
        <ul className="mt-1 flex flex-col gap-1" data-testid={`${testId}-rows`}>
          {rows.map((row) => (
            <AttachmentRow key={row.rowId} row={row} onRemove={() => removeRow(row.rowId)} removeButtonRef={removal.control(row.rowId)} />
          ))}
        </ul>
      )}
    </div>
  );
}

interface AttachmentRowProps {
  row: AttachmentUploadQueueRow;
  onRemove: () => void;
  removeButtonRef?: React.Ref<HTMLButtonElement>;
}

function AttachmentRow({ row, onRemove, removeButtonRef }: AttachmentRowProps): React.ReactElement {
  const sizeText = formatFileSize(row.file.size);
  let statusText: React.ReactNode;
  if (row.state.kind === 'uploading') {
    statusText = <span className="ml-1.5 text-text-muted">· 업로드 중</span>;
  } else if (row.state.kind === 'uploaded') {
    statusText = (
      <span className="ml-1.5 inline-flex items-center gap-1 text-text-muted">
        <Check className="h-3 w-3" aria-hidden data-testid="attachment-row-check" /> 업로드 완료
      </span>
    );
  } else {
    statusText = <span className="ml-1.5 text-text-danger">· {row.state.message}</span>;
  }
  const showRemove = row.state.kind !== 'uploading';

  return (
    <li
      className="flex items-center gap-2 rounded-md bg-surface-card px-2 py-1.5"
      data-testid="attachment-row"
      data-state={row.state.kind}
      data-error-code={row.state.kind === 'error' ? row.state.code : undefined}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs font-medium">{row.file.name}</span>
        <span className="text-tiny">
          <span className="text-text-muted">{sizeText}</span>
          {statusText}
        </span>
      </div>
      {showRemove && (
        <button
          ref={removeButtonRef}
          type="button"
          onClick={onRemove}
          className="rounded p-0.5 text-text-muted hover:bg-surface-raised"
          aria-label="첨부 제거"
          title="첨부 제거"
        >
          <X className="h-3 w-3" aria-hidden />
        </button>
      )}
    </li>
  );
}
