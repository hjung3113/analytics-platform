import {
  PREVIEW_ERROR_CODES, ROW_REFERENCE_LIMITS, type ActionOutcome, type ActionResult, type ApiResponse, type FieldError,
  type FilePreviewRequest, type FilePreviewWindow, type RowReference, type RowReferenceRead, type Text, type UploadedFile,
} from '@ap/contracts';
import { useI18n } from '@ap/kernel';
import { Button, useRowRemoval } from '@ap/ui';
import { X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FilePreview, type FilePreviewProps } from '../file-preview/FilePreview';
import { RowReferenceChip } from '../file-preview/RowReferenceChip';
import type { FilePreviewInitialRange } from '../file-preview/rowRange';
import { attachmentMessages } from './messages';

export type PreviewFile = FilePreviewProps['file'];
type OpenFile = { file: PreviewFile; range?: FilePreviewInitialRange };
export type AttachmentFileRow = { id: string; fileName: string; sizeBytes: number };

/** The caller stores this with the composer draft. Clear it when the comment is saved. */
export type FileCitationDraft = {
  /** A null file is a confirmed archive. Keep its row reference so the author can remove it. */
  citations: readonly { reference: RowReference; file: PreviewFile | null }[];
  overLimit: boolean;
};

type FileAttachmentPreviewOptions = {
  files: readonly AttachmentFileRow[];
  /** Confirmed tombstones from a protected read. An id missing from `files` is inconclusive. */
  archivedAttachmentIds?: ReadonlySet<string>;
  /** Hold names and new sends while checking restored citations against the protected read. */
  citationCheckPending?: boolean;
  /**
   * The protected read refused or lost the file list. Closes the preview for good, hides draft file names and holds new
   * sends. The draft keeps its references, and the author can still remove them. Wins over `citationCheckPending`.
   */
  fileListRefused?: boolean;
  canCite: boolean;
  draft: FileCitationDraft | null;
  updateDraft: (update: (current: FileCitationDraft | null) => FileCitationDraft | null) => void;
  fetchPreview: (request: FilePreviewRequest, signal: AbortSignal) => Promise<ApiResponse<FilePreviewWindow | null>>;
};

type FileLinkOptions = {
  linkFile: (id: string) => Promise<ActionResult<unknown>>;
  linkPending: boolean;
  onLinked?: (() => void) | undefined;
};

type LinkAdmission = () => 'send' | 'wait' | 'discard';

type LinkAdmissionOptions = {
  /** Consult committed authority for every link or replay. A wait keeps its place in the queue. */
  admitLink?: LinkAdmission | undefined;
};

export type FileLinkQueueOptions = FileLinkOptions & LinkAdmissionOptions;
export type FileAttachmentsOptions = FileAttachmentPreviewOptions & FileLinkOptions;

export function attachmentReferenceError(errors: readonly FieldError[]): Text | undefined {
  const error = errors.find(field => field.path[0] === 'references');
  if (!error) return undefined;
  if (error.code === 'not_found' || error.code === 'mismatch') return attachmentMessages.referenceMissing;
  if (error.code === 'too_many_rows') return attachmentMessages.referenceTooLong(ROW_REFERENCE_LIMITS.rowSpan);
  if (error.code === 'too_many') return attachmentMessages.referenceLimit(ROW_REFERENCE_LIMITS.perComment);
  return attachmentMessages.referenceInvalid;
}

function archiveCitations(draft: FileCitationDraft | null, ids: ReadonlySet<string> | undefined) {
  if (!ids?.size || !draft?.citations.some(({ file, reference }) => file && ids.has(reference.attachmentId))) return draft;
  return { ...draft, citations: draft.citations.map(citation => ids.has(citation.reference.attachmentId)
    ? { reference: citation.reference, file: null } : citation) };
}

/** Keep this owner mounted through a list re-read, and key it by target, session and Scope. */
export function useFileAttachments({ linkFile, linkPending, admitLink, onLinked, ...preview }: FileAttachmentsOptions & LinkAdmissionOptions) {
  const link = useFileLinkQueue({ linkFile, linkPending, admitLink, onLinked });
  return { ...useFileAttachmentPreview(preview), link };
}

/** The chips are drawn where the caller puts them, which can be a component that renders later than the one that keeps the draft. */
function CitationChips({ children }: { children: (rows: ReturnType<typeof useRowRemoval>) => ReactNode }) {
  return <div className="flex flex-wrap items-center gap-1">{children(useRowRemoval())}</div>;
}

/** Preview and citations belong to the rendered attachment region. */
export function useFileAttachmentPreview({
  files, archivedAttachmentIds, citationCheckPending, fileListRefused, canCite, draft, updateDraft, fetchPreview,
}: FileAttachmentPreviewOptions) {
  const { tx } = useI18n();
  const [open, setOpen] = useState<OpenFile | null>(null);
  const checkedDraft = archiveCitations(draft, archivedAttachmentIds);
  const draftChanged = checkedDraft !== draft;
  useEffect(() => {
    // Persist the tombstone with the draft in case the confirming page is later replaced.
    if (draftChanged) updateDraft(current => archiveCitations(current, archivedAttachmentIds));
  }, [archivedAttachmentIds, draftChanged, updateDraft]);
  if (open && (fileListRefused || archivedAttachmentIds?.has(open.file.id))) setOpen(null);

  function openFile(file: PreviewFile) { setOpen({ file }); }
  function openReference(id: string, name: string, range: FilePreviewInitialRange) {
    const row = files.find(file => file.id === id);
    // A reference in activity can open a file from another page of the attachment list.
    setOpen({ file: { id, name, sizeBytes: row?.sizeBytes ?? Number.NaN }, range });
  }
  function readChip(ref: RowReferenceRead, index: number) {
    return <RowReferenceChip key={`${ref.attachmentId}:${index}`} {...ref}
      onOpen={() => { if (!ref.deleted && ref.fileName !== null) openReference(ref.attachmentId, ref.fileName, ref); }} />;
  }
  function removeCitation(index: number) {
    updateDraft(current => {
      if (!current) return null;
      const citations = current.citations.filter((_, at) => at !== index);
      return citations.length ? { citations, overLimit: false } : null;
    });
  }
  const citations = checkedDraft?.citations ?? [];
  const references = citations.map(({ reference }) => reference);
  const citationsHidden = citationCheckPending && !fileListRefused;
  let submitBlockedReason: string | undefined;
  if (citations.some(({ file }) => file === null)) submitBlockedReason = tx(attachmentMessages.referenceArchived);
  else if (fileListRefused && citations.length) submitBlockedReason = tx(attachmentMessages.referenceMissing);
  else if (citationCheckPending && citations.length) submitBlockedReason = tx(attachmentMessages.referenceChecking);
  function composer(locked: boolean) {
    if (!citations.length) return null;
    return <CitationChips>{rows => <>
      {citations.map(({ file, reference }, index) => citationsHidden && file ? null : <span key={JSON.stringify(reference)} className="inline-flex min-w-0 items-center gap-1">
        {fileListRefused && file
          // The sheet name comes from the file, so it is withheld with the file name.
          ? <RowReferenceChip fileName={null} deleted={false} sheet={null} rowFrom={reference.rowFrom} rowTo={reference.rowTo} />
          : <RowReferenceChip {...reference} fileName={file?.name ?? null} deleted={file === null}
              onOpen={() => { if (file) setOpen({ file, range: reference }); }} />}
        <Button ref={rows.control(JSON.stringify(reference))} type="button" variant="ghost" size="icon-xs" aria-label={tx(attachmentMessages.removeCitation)} disabled={locked}
          onClick={() => removeCitation(index)}>
          <X className="size-3.5" aria-hidden />
        </Button>
      </span>)}
      {checkedDraft?.overLimit && <p role="alert" className="t-caption text-text-danger-label">{tx(attachmentMessages.referenceLimit(ROW_REFERENCE_LIMITS.perComment))}</p>}
    </>}</CitationChips>;
  }

  const dialog = open ? <FilePreview file={open.file} open onOpenChange={next => { if (!next) setOpen(null); }}
    {...(open.range ? { initialRange: open.range } : {})}
    fetchWindow={async (request, signal) => {
      const response = await fetchPreview(request, signal);
      if (response.outcome === 'forbidden') return 'forbidden';
      const code = PREVIEW_ERROR_CODES.find(candidate => candidate === response.message);
      if (code) return code;
      if (response.outcome === 'ok') return response.data ?? 'preview.not_found';
      if (response.outcome === 'too_large') return 'preview.too_large';
      if (response.outcome === 'timeout') return 'preview.timeout';
      throw new Error('Attachment preview failed');
    }}
    {...(canCite && !open.range ? { rowPicking: {
      maxRows: ROW_REFERENCE_LIMITS.rowSpan,
      onCite: (range, source) => {
        const reference = { ...range, ...source };
        const file = open.file;
        updateDraft(current => {
          const citations = current?.citations ?? [];
          if (citations.length >= ROW_REFERENCE_LIMITS.perComment) return { citations, overLimit: true };
          if (citations.some(entry => JSON.stringify(entry.reference) === JSON.stringify(reference))) return current;
          return { citations: [...citations, { file, reference }], overLimit: false };
        });
        setOpen(null);
      },
    } } : {})}
  /> : null;

  return { openFile, openReference, readChip, references, composer, submitBlockedReason, dialog };
}

type DefiniteLinkRefusal = 'forbidden' | 'not_found' | 'invalid' | 'conflict';

/** Exhaustive over `ActionOutcome`: refusals that a retry cannot overturn. */
function isDefiniteLinkRefusal(outcome: ActionOutcome): outcome is DefiniteLinkRefusal {
  switch (outcome) {
    case 'forbidden':
    case 'not_found':
    case 'invalid':
    case 'conflict':
      return true;
    case 'ok':
    case 'error':
    case 'unknown':
      return false;
  }
}

function linkRefusalReason(outcome: DefiniteLinkRefusal, fieldErrors: readonly FieldError[]): Text {
  switch (outcome) {
    case 'forbidden':
      return attachmentMessages.linkForbidden;
    case 'not_found':
      return attachmentMessages.linkTargetMissing;
    case 'invalid': {
      if (fieldErrors.some(field => field.path[0] === 'id' && field.code === 'not_found')) {
        return attachmentMessages.linkTargetMissing;
      }
      if (fieldErrors.some(field => field.path[0] === 'id' && field.code === 'archived')) {
        return attachmentMessages.linkTargetArchived;
      }
      if (fieldErrors.some(field => field.path[0] === 'attachmentIds')) {
        return attachmentMessages.linkFileRejected;
      }
      return attachmentMessages.linkRefused;
    }
    case 'conflict':
      return attachmentMessages.linkRefused;
  }
}

type LinkFailure =
  | { kind: 'retryable'; file: UploadedFile; retry: () => void }
  | { kind: 'refused'; file: UploadedFile; reason: Text };
type LinkReplay = NonNullable<ActionResult<unknown>['retry']>;
type LinkFailureEntry = { row: LinkFailure; admit: LinkAdmission | undefined };

type FileLinkQueue = {
  attach: (file: UploadedFile) => void;
  pending: boolean;
  failures: LinkFailure[];
};

/** Keep the queue and its action slot under the same owner when the attachment region can unmount on its own. */
export function useFileLinkQueue({ linkFile, linkPending: pending, admitLink, onLinked }: FileLinkQueueOptions): FileLinkQueue {
  const queue = useRef(Promise.resolve());
  const mounted = useRef(false);
  const resume = useRef<(() => void) | null>(null);
  const [failures, setFailures] = useState<LinkFailureEntry[]>([]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; resume.current?.(); };
  }, []);
  useEffect(() => { resume.current?.(); });
  useEffect(() => {
    const retired = failures.filter(failure => failure.admit?.() === 'discard');
    if (retired.length) setFailures(current => current.filter(failure => !retired.includes(failure)));
  }, [admitLink, failures]);

  // A second upload can finish while the first is linking. Kernel actions join concurrent calls to one slot.
  const enqueue = useCallback((file: UploadedFile, replay?: LinkReplay) => {
    if (!mounted.current || admitLink?.() === 'discard') return;
    setFailures(current => current.filter(failure => failure.row.file.id !== file.id));
    queue.current = queue.current.then(async () => {
      while (mounted.current && admitLink?.() === 'wait') {
        await new Promise<void>(resolve => {
          resume.current = () => { resume.current = null; resolve(); };
        });
      }
      if (!mounted.current || admitLink?.() === 'discard') return;
      let retry = replay;
      try {
        const result = await (replay?.() ?? linkFile(file.id));
        if (!mounted.current || admitLink?.() === 'discard') return;
        if (result.outcome === 'ok') {
          onLinked?.();
          return;
        }
        const { outcome } = result;
        if (isDefiniteLinkRefusal(outcome)) {
          const reason = linkRefusalReason(outcome, result.fieldErrors);
          setFailures(current => [...current, { row: { kind: 'refused', file, reason }, admit: admitLink }]);
          return;
        }
        retry = result.retry ?? replay;
      } catch {
        // A live caller gets a retry row when the transport rejects without an action result.
      }
      if (mounted.current && admitLink?.() !== 'discard') {
        setFailures(current => [...current, { row: { kind: 'retryable', file, retry: () => enqueue(file, retry) }, admit: admitLink }]);
      }
    });
  }, [admitLink, linkFile, onLinked]);
  return useMemo(() => ({ attach: (file: UploadedFile) => enqueue(file), failures: failures.map(({ row }) => row), pending }), [enqueue, failures, pending]);
}
