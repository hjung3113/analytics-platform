// ReporterReplyComposer — reporter-reply tab body for <ComposerSection>.
//
// C5.3 (slice3 #21) — initial implementation
// C5.5 (slice3 #21) — PreviewModal wire-up + error matrix (gate_blocked amber Callout,
//                     idempotency_key_reuse locks submit + preview)
//
// Spec: PLAN-21-SUBCHUNKS.md C5.3 / C5.5
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:415-468 (reply variant)
//               docs/design/history/feedbackops-prototype/screen-voc.jsx:486-504 (PreviewModal mount)
//
// Verbatim prototype JSX (lines 415-468, Pack 17 translation, reply variant):
//
//   <RichEditor
//     surface="reporter-reply"
//     key={composerTab}
//     minHeight={84}
//     onChange={setReplyDraft}
//   />
//   <div className="composer-footer">
//     <div className="composer-status-row">
//       <span className="text-xs muted">공개 타임라인에 기록됨</span>
//     </div>
//     <div className="hstack">
//       <button className="btn btn-subtle btn-sm" onClick={() => setPreviewOpen(true)}>
//         <Icon name="expand" size={11} />Preview
//       </button>
//       <Button variant="primary" size="sm">Send reply</Button>
//     </div>
//   </div>
//
// No ReporterStatusChangeBlock on this surface (reply is body-only, no status change).
//
// Submit endpoint: POST /vocs/:id/reporter-replies
// On success: invalidate ['voc', voc.id], clear draft, toast 답글이 등록되었습니다.
//
// Error matrix (D-5.6: Callout copy sourced from backend detail.reason, not errorMapper):
//   reporter_facing_status.gate_blocked → amber Callout inline
//   conflict.idempotency_key_reuse      → lock Submit + Preview for the conflicted content until edited or VOC switch

import { useComposerEditorFocus } from '../../../cross-system/composer-editor/useComposerEditorFocus';
import { useDraftSendRevision } from '../../../cross-system/progress-notes/useDraftSendRevision';
import { vocConversationPrefixKey, vocDetailQueryKey } from '../../../../lib/cross-system/vocQueryKeys';
import { useVocReporterReplyMutation } from '../../hooks/useVocReporterReplyMutation';
import { mapUnknownError } from '../../../../lib/api/errorMapper';
import type { MeResponse } from '../../../../lib/api/me';
import type { ApiError } from '../../../../lib/api/types';
import {
  isDiscardedEditorUpload,
  useRichEditorUpload,
} from '../../../../lib/attachments/rich-editor-upload';
import { VOC_REPLY_COPY } from '../../../../lib/copy/voc';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { type VocDetailEnvelope, isTipTapDocBlank } from '@ap/feature-shared';
import { Callout, PreviewModal, RichEditor, personFallbackLabel, useFormSurface } from '@ap/ui';
import type { TipTapDoc } from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { type ReactElement, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { mergeAttachmentIds, normalizeAttachmentRefs } from '../compose/attachment-refs';
import { ComposerAttachmentDropzone } from './ComposerAttachmentDropzone';
import { ComposerFooter } from './ComposerFooter';
import { ComposerReplyPreview } from './ComposerReplyPreview';
import { ReporterReplyToolbar } from './rich-toolbars/ReporterReplyToolbar';
import { useComposerHold } from './useComposerHold';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface ReporterReplyComposerProps {
  voc: VocDetailEnvelope;
  me: MeResponse | null | undefined;
  /** REV-1 #7: controlled draft doc from parent ComposerSection. */
  draftDoc?: TipTapDoc | null;
  /** REV-1 #7: called when the editor content changes. */
  onDraftChange?: (doc: TipTapDoc | null) => void;
  /** Select the public conversation timeline after a successful post. */
  onPosted?: (tab: 'public') => void;
  /** True when ComposerSection / useDetailCloseGuard owns the single detail guard. */
  guardedByParent?: boolean;
  /** Reports non-body edits (attachments) to a parent composer guard. */
  onExtraDirtyChange?: (dirty: boolean) => void;
  /** Reports that the surface must stay shown (`useComposerHold`). Must be stable (a state setter). */
  onHeldChange?: (held: boolean) => void;
  /** Incremented by a parent guard on confirmed discard to reset non-body state in place. */
  discardGeneration?: number;
}

// Maps ApiError code to Callout tone for the inline error surface.
//
// #356: deliberately diverges from the same-named function in
// PublicUpdateComposer — see the note there before merging the two.
function getComposerErrorTone(code: string): 'amber' | null {
  if (code === 'reporter_facing_status.gate_blocked') return 'amber';
  // invalid_transition is primarily a public-update error; treat as amber fallback on reply surface.
  if (code === 'reporter_facing_status.invalid_transition') return 'amber';
  return null;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ReporterReplyComposer({
  voc,
  me,
  draftDoc: controlledDraftDoc,
  onDraftChange,
  onPosted,
  guardedByParent = false,
  onExtraDirtyChange,
  onHeldChange,
  discardGeneration = 0,
}: ReporterReplyComposerProps): ReactElement {
  const queryClient = useQueryClient();
  const { notifyError, notifySuccess } = useHostSeam();
  const { editorHandle, focusEditor } = useComposerEditorFocus();

  // REV-1 #7: controlled draft support.
  const isControlled = controlledDraftDoc !== undefined;
  const [localDraftDoc, setLocalDraftDoc] = useState<TipTapDoc | null>(null);
  const draftDoc = isControlled ? (controlledDraftDoc ?? null) : localDraftDoc;

  function setDraftDoc(doc: TipTapDoc | null) {
    if (isControlled) {
      onDraftChange?.(doc);
    } else {
      setLocalDraftDoc(doc);
    }
  }

  const [previewOpen, setPreviewOpen] = useState(false);
  const submitInFlightRef = useRef(false);

  // PLAN-22 C7a: composer-level attachment dropzone state.
  const [attachmentIds, setAttachmentIds] = useState<string[]>([]);
  const [attachmentsUploading, setAttachmentsUploading] = useState(false);
  const [failedAttachments, setFailedAttachments] = useState(0);
  // #354: bumped on send success so the dropzone drops only the rows the server
  // has now linked to the sent reply.
  const [attachmentReset, setAttachmentReset] = useState<{ token: number; serverIds: readonly string[] }>({
    token: 0,
    serverIds: [],
  });
  const sentAttachmentIdsRef = useRef<readonly string[]>([]);
  // #4801: bumped on confirmed discard so the dropzone aborts running uploads
  // and drops all rows (kept separate from send-success resetToken).
  const [attachmentDiscardToken, setAttachmentDiscardToken] = useState(0);
  const scopeKey = `${voc.id}:${discardGeneration}`;
  const editorUpload = useRichEditorUpload(scopeKey, {
    onUploadingChange: (uploading) => {
      draftRevision.update({ editorUploading: uploading });
    },
  });
  const draftRevision = useDraftSendRevision(scopeKey, {
    body: draftDoc,
    attachmentIds,
    uploading: attachmentsUploading,
    editorUploading: editorUpload.isUploading,
  });
  const [seenDiscardGeneration, setSeenDiscardGeneration] = useState(discardGeneration);
  if (seenDiscardGeneration !== discardGeneration) {
    setSeenDiscardGeneration(discardGeneration);
    setAttachmentDiscardToken((n) => n + 1);
    setAttachmentIds([]);
    setAttachmentsUploading(false);
    setPreviewOpen(false);
  }

  // Reset state when VOC changes (preview; draft reset handled by parent for controlled).
  const [seenVocId, setSeenVocId] = useState(voc.id);
  if (seenVocId !== voc.id) {
    setSeenVocId(voc.id);
    if (!isControlled) {
      setLocalDraftDoc(null);
    }
    setPreviewOpen(false);
  }

  const isEmpty = isTipTapDocBlank(draftDoc);
  const extraDirty = attachmentIds.length > 0 || attachmentsUploading || editorUpload.isUploading;
  const onExtraDirtyChangeRef = useRef(onExtraDirtyChange);
  useLayoutEffect(() => {
    onExtraDirtyChangeRef.current = onExtraDirtyChange;
  });
  useEffect(() => {
    onExtraDirtyChangeRef.current?.(extraDirty);
  }, [extraDirty, discardGeneration]);

  const handleAttachmentIdsChange = useCallback(
    (ids: string[]) => {
      draftRevision.update({ attachmentIds: ids });
      setAttachmentIds(ids);
    },
    [draftRevision],
  );
  const handleAttachmentsUploadingChange = useCallback(
    (uploading: boolean) => {
      draftRevision.update({ uploading });
      setAttachmentsUploading(uploading);
    },
    [draftRevision],
  );

  const surface = useFormSurface({
    values: { draftDoc, attachmentIds },
    dirty: !isEmpty || extraDirty,
    active: !guardedByParent,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onRouteDiscard: () => {
      draftRevision.markDiscarded();
      editorUpload.discard();
      setDraftDoc(null);
      setAttachmentDiscardToken((n) => n + 1);
      setAttachmentIds([]);
      setAttachmentsUploading(false);
      setPreviewOpen(false);
    },
  });

  const mutation = useVocReporterReplyMutation({
    onSuccess: (_data, vars) => {
      submitInFlightRef.current = false;
      draftRevision.markSucceeded(vars.idempotencyKey);
      queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(voc.id) });
      const linkedIds = sentAttachmentIdsRef.current;
      if (linkedIds.length > 0) {
        setAttachmentReset((prev) => ({ token: prev.token + 1, serverIds: linkedIds }));
      }
      if (draftRevision.isSentCurrent()) {
        surface.markSaved();
        setDraftDoc(null); // calls onDraftChange?.(null) when controlled
        focusEditor();
      }
      notifySuccess('답글이 등록되었습니다.');
      onPosted?.('public');
    },
    onError: (error, vars) => {
      submitInFlightRef.current = false;
      draftRevision.markFailed(error, vars.idempotencyKey);
      if (error.code === 'conflict.idempotency_key_reuse') {
        draftRevision.markConflict(vars.idempotencyKey);
        void queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(vars.vocId) });
        void queryClient.invalidateQueries({ queryKey: vocConversationPrefixKey(vars.vocId) });
      }
      if (getComposerErrorTone(error.code) == null) {
        notifyError(mapUnknownError(error).message);
      }
    },
  });

  useComposerHold(draftRevision, mutation.isPending, failedAttachments, onHeldChange);

  function handleSubmit() {
    if (
      !draftDoc ||
      draftRevision.isConflictLocked ||
      mutation.isPending ||
      submitInFlightRef.current ||
      attachmentsUploading ||
      editorUpload.isUploading
    ) {
      return;
    }
    const snapshot = { body: draftDoc, attachmentIds };
    draftRevision.markSending(snapshot);
    const idempotencyKey = draftRevision.getIdempotencyKey(snapshot);
    sentAttachmentIdsRef.current = attachmentIds;
    // The reply allowlist takes `{ id }` on attachmentRef; the editor's ids join the dropzone's.
    const { doc, ids: editorIds } = normalizeAttachmentRefs(draftDoc);
    submitInFlightRef.current = true;
    mutation.mutate({
      vocId: voc.id,
      ifMatch: voc.updated_at,
      idempotencyKey,
      body: {
        body_rich_content: doc,
        attachment_ids: mergeAttachmentIds(editorIds, attachmentIds),
      },
    });
  }

  // Status hint: a Reporter Reply is private to the reporter and the operators (ADR-0110 decision 3), never the public timeline.
  const statusHint = <span className="text-xs text-text-muted">나와 담당자에게만 보입니다</span>;

  // ── Error matrix ─────────────────────────────────────────────────────────────
  const mutationError = mutation.error as ApiError | null;
  const isIdempotencyLocked = draftRevision.isConflictLocked;

  const inlineCalloutTone = mutationError != null ? getComposerErrorTone(mutationError.code) : null;
  const inlineCalloutReason =
    inlineCalloutTone != null
      ? ((mutationError?.detail?.reason as string | undefined) ??
        mapUnknownError(mutationError).message)
      : null;

  // Owner for preview card — resolved through the shared person fallback rule.
  const owner = {
    id: me?.actor.id ?? '',
    display_name: personFallbackLabel({
      id: me?.actor.id,
      displayName: me?.actor.display_name,
      email: me?.actor.email,
      unavailableText: '',
    }),
    ...(me?.actor.email ? { email: me.actor.email } : {}),
  };
  // The envelope carries no reporter display name, so the preview identifies the role.
  const reporter = {
    id: voc.reporter_id,
    display_name: '신고자',
  };

  return (
    <div data-testid="reporter-reply-composer">
      {/* RichEditor with ReporterReplyToolbar — prototype: minHeight 84px */}
      <RichEditor
        surface="reporter-reply"
        ariaLabel="신고자 답글 내용"
        // REV-3 Cluster Z: explicit value (null = clear).
        value={draftDoc}
        onChange={(doc) => {
          draftRevision.update({ body: doc });
          setDraftDoc(doc);
        }}
        placeholder={
          me?.actor.id === voc.reporter_id
            ? VOC_REPLY_COPY.reporterPlaceholder
            : '신고자에게 보낼 답글 내용을 입력하세요...'
        }
        minHeight={84}
        onAttach={editorUpload.onAttach}
        toolbar={(editor, api) => (
          <>
            {editorHandle(editor)}
            <ReporterReplyToolbar
              editor={editor}
              onAttach={(file) => api.attach(file)}
              onAttachError={(e) => {
                if (!isDiscardedEditorUpload(e)) notifyError(mapUnknownError(e).message);
              }}
            />
          </>
        )}
      />

      {/* PLAN-22 C7a: composer-level attachment dropzone (compact). */}
      <ComposerAttachmentDropzone
        testId="reporter-reply-attachment-dropzone"
        onChange={handleAttachmentIdsChange}
        onUploadingChange={handleAttachmentsUploadingChange}
        onErrorCountChange={setFailedAttachments}
        resetToken={attachmentReset.token}
        resetServerIds={attachmentReset.serverIds}
        discardToken={attachmentDiscardToken}
      />

      {/* Inline error Callout — reporter_facing_status.gate_blocked (amber)
          D-5.6: copy from backend detail.reason, not errorMapper message */}
      {inlineCalloutTone != null && inlineCalloutReason != null && (
        <div
          className="mt-2 px-1"
          data-testid="composer-error-callout"
          data-tone={inlineCalloutTone}
        >
          <Callout tone={inlineCalloutTone} icon={<AlertCircle size={12} />}>
            {inlineCalloutReason}
          </Callout>
        </div>
      )}

      {/* ComposerFooter — shared across all three composer surfaces */}
      <ComposerFooter
        submitLabel="답글 보내기"
        onPreview={() => setPreviewOpen(true)}
        onSubmit={handleSubmit}
        isEmpty={isEmpty}
        isSubmitting={mutation.isPending}
        isSubmitDisabled={isIdempotencyLocked || attachmentsUploading || editorUpload.isUploading}
        isPreviewDisabled={isIdempotencyLocked}
        statusHint={statusHint}
      />

      {/* PreviewModal — Reporter reply preview */}
      <PreviewModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        title="신고자 미리보기"
      >
        <ComposerReplyPreview voc={voc} owner={owner} reporter={reporter} draftDoc={draftDoc} />
      </PreviewModal>
      {surface.confirmation}
    </div>
  );
}
