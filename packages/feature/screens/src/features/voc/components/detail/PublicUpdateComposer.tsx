// PublicUpdateComposer — public-update tab body for <ComposerSection>.
//
// C5.2 (slice3 #21) — initial implementation
// C5.5 (slice3 #21) — PreviewModal wire-up + error matrix (invalid_transition, gate_blocked,
//                     idempotency_key_reuse)
//
// Spec: PLAN-21-SUBCHUNKS.md C5.2 / C5.5
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:415-468 (composer body + footer)
//               docs/design/history/feedbackops-prototype/screen-voc.jsx:486-504 (PreviewModal mount)
//
// Verbatim prototype JSX (lines 415-468, Pack 17 translation):
//
//   <RichEditor
//     surface="public-update"
//     key={composerTab}
//     minHeight={84}
//     onChange={setPublicDraft}
//   />
//   {composerTab === 'public' && (
//     <ReporterStatusChangeBlock
//       voc={voc}
//       nextStatus={nextReporterStatus}
//       onChangeStatus={setNextReporterStatus}
//       draftHtml={publicDraft}
//       owner={owner || reporter}
//     />
//   )}
//   <div className="composer-footer">
//     <div className="composer-status-row">
//       {nextReporterStatus === voc.reporterStatus ? (
//         <span className="text-xs muted">Reporter-facing status는 그대로 유지됩니다.</span>
//       ) : (
//         <span className="text-xs hstack" style={{ gap: 4, color: 'var(--color-neon-lime)' }}>
//           <Icon name="megaphone" size={10} />
//           <strong>{window.ReporterStatusLabels[voc.reporterStatus].label}</strong>
//           <span style={{ color: 'var(--text-muted)' }}>→</span>
//           <strong>{window.ReporterStatusLabels[nextReporterStatus].label}</strong>
//           <span style={{ color: 'var(--text-muted)' }}>로 함께 공개</span>
//         </span>
//       )}
//     </div>
//     <div className="hstack">
//       <button className="btn btn-subtle btn-sm" onClick={() => setPreviewOpen(true)}>
//         <Icon name="expand" size={11} />Preview
//       </button>
//       <Button variant="primary" size="sm"
//         disabled={window.reporterStatusGate(nextReporterStatus, voc, task)}>
//         Publish update
//       </Button>
//     </div>
//   </div>
//
// Two submission paths:
//   body-only:   nextStatus === voc.reporter_facing_status  →  status field sent unchanged
//   body+status: nextStatus !== voc.reporter_facing_status  →  new status sent
//
// On success: invalidate ['voc', voc.id], clear draft, toast 답변이 공개되었습니다.
//
// Error matrix (D-5.6: Callout copy sourced from backend detail.reason, not errorMapper):
//   reporter_facing_status.invalid_transition → red Callout inline
//   reporter_facing_status.gate_blocked       → amber Callout inline
//   conflict.idempotency_key_reuse            → lock Submit + Preview for the conflicted content until edited or VOC switch

import { useComposerEditorFocus } from '../../../cross-system/composer-editor/useComposerEditorFocus';
import { useDraftSendRevision } from '../../../cross-system/progress-notes/useDraftSendRevision';
import {
  isForbiddenTransition,
  useReporterStatusTransitions,
} from '../../hooks/useReporterStatusTransitions';
import { type PublishAccess, recordPublishRefusal } from '../../hooks/usePublicUpdateAccess';
import { useVocPublicUpdateMutation } from '../../hooks/useVocPublicUpdateMutation';
import { vocConversationPrefixKey, vocDetailQueryKey } from '../../../../lib/cross-system/vocQueryKeys';
import { mapUnknownError } from '../../../../lib/api/errorMapper';
import type { MeResponse } from '../../../../lib/api/me';
import { type ApiError, isPermissionDenied } from '../../../../lib/api/types';
import { REPORTER_STATUS_LABELS } from '../../../../lib/copy/reporter-status-labels';
import { useHostSeam } from '../../../../lib/host/host-seam';
import {
  type ReporterFacingStatusEnum,
  type VocDetailEnvelope,
  type VocSummaryEnvelope,
  isTipTapDocBlank,
} from '@ap/feature-shared';
import { Button, Callout, PreviewModal, RichEditor, personFallbackLabel, useFormSurface } from '@ap/ui';
import type { TipTapDoc } from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Megaphone } from 'lucide-react';
import { type ReactElement, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ComposerAttachmentDropzone } from './ComposerAttachmentDropzone';
import { ComposerFooter } from './ComposerFooter';
import { ComposerPublicPreview } from './ComposerPublicPreview';
import { ReporterStatusChangeBlock } from './ReporterStatusChangeBlock';
import { PublishAccessNotice } from './PublishAccessNotice';
import { PublicUpdateToolbar } from './rich-toolbars/PublicUpdateToolbar';
import { useComposerHold } from './useComposerHold';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface PublicUpdateComposerProps {
  voc: VocDetailEnvelope;
  me: MeResponse | null | undefined;
  /** Initial draft used when this composer is opened from triage. */
  initialDraftDoc?: TipTapDoc | null;
  /** Initial status used when this composer is opened from triage. */
  initialNextStatus?: ReporterFacingStatusEnum;
  /** Focus the editor as soon as its live editor instance registers. */
  focusOnOpen?: boolean;
  /**
   * REV-1 #7: controlled draft doc from parent ComposerSection (persists across tab switches).
   * When provided, this value drives the editor; onChange updates the parent instead of
   * local state.
   */
  draftDoc?: TipTapDoc | null;
  /** REV-1 #7: called when the editor content changes. */
  onDraftChange?: (doc: TipTapDoc | null) => void;
  /** Select the public conversation timeline after a successful post. */
  onPosted?: (tab: 'public') => void;
  /** Reports whether a successful post cleared the draft or preserved newer edits (#4801, C5). */
  onPublishSettled?: (result: { draftCleared: boolean }) => void;
  /** Reports whether a publish request from this composer is currently in flight. */
  onSendingChange?: (sending: boolean) => void;
  /** Reports user edits so a parent close action can ask before discarding. */
  onDirtyChange?: (dirty: boolean) => void;
  /** True when ComposerSection / useDetailCloseGuard owns the single detail guard. */
  guardedByParent?: boolean;
  /** Reports non-body edits (status change, attachments) to a parent composer guard. */
  onExtraDirtyChange?: (dirty: boolean) => void;
  /** Reports that the surface must stay shown (`useComposerHold`). Must be stable (a state setter). */
  onHeldChange?: (held: boolean) => void;
  /** Incremented by a parent guard on confirmed discard to reset non-body state in place. */
  discardGeneration?: number;
  /** Called when a confirmed route discard drops this standalone composer. */
  onRouteDiscard?: () => void;
  /** The access of this VOC (`usePublicUpdateAccess`). Publish is off unless it is allowed, and a failed read says so beside it. */
  access?: PublishAccess;
  /** Parent gate for writes: in triage, a fresh VOC version. */
  submissionBlocked?: boolean;
}

// Maps ApiError code to Callout tone for the inline error surface.
//
// #356: ReporterReplyComposer has a same-named local function, but it is NOT a
// copy of this one — it maps invalid_transition to amber because a status
// transition is not that surface's subject. Merging the two would take a
// `surface` parameter and hide the divergence inside a branch. Keep them local.
function getComposerErrorTone(code: string): 'red' | 'amber' | null {
  if (code === 'reporter_facing_status.invalid_transition') return 'red';
  if (code === 'reporter_facing_status.gate_blocked') return 'amber';
  return null;
}

function isDetailLaterThanAnswer(
  detailUpdatedAt: string,
  answerVoc: VocDetailEnvelope | VocSummaryEnvelope,
): boolean {
  if (!('updated_at' in answerVoc) || typeof answerVoc.updated_at !== 'string') {
    return false;
  }
  const detailMs = Date.parse(detailUpdatedAt);
  const answerMs = Date.parse(answerVoc.updated_at);
  return Number.isFinite(detailMs) && Number.isFinite(answerMs) && detailMs > answerMs;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function PublicUpdateComposer({
  voc,
  me,
  draftDoc: controlledDraftDoc,
  onDraftChange,
  onPosted,
  onPublishSettled,
  onSendingChange,
  onDirtyChange,
  guardedByParent = false,
  onExtraDirtyChange,
  onHeldChange,
  discardGeneration = 0,
  onRouteDiscard,
  access,
  submissionBlocked = false,
  initialDraftDoc,
  initialNextStatus,
  focusOnOpen = false,
}: PublicUpdateComposerProps): ReactElement {
  const queryClient = useQueryClient();
  const { notifyError, notifySuccess } = useHostSeam();
  const { editorHandle, focusEditor } = useComposerEditorFocus({ focusOnRegister: focusOnOpen });

  // REV-1 #7: if parent provides controlled draft, use it; otherwise keep local state
  // for backward-compat when the composer is used standalone.
  const isControlled = controlledDraftDoc !== undefined;
  const [localDraftDoc, setLocalDraftDoc] = useState<TipTapDoc | null>(initialDraftDoc ?? null);
  const draftDoc = isControlled ? (controlledDraftDoc ?? null) : localDraftDoc;

  function setDraftDoc(doc: TipTapDoc | null) {
    if (isControlled) {
      onDraftChange?.(doc);
    } else {
      setLocalDraftDoc(doc);
    }
  }

  const initialStatus = initialNextStatus ?? voc.reporter_facing_status;
  const [stagedStatus, setStagedStatus] = useState<ReporterFacingStatusEnum>(initialStatus);
  const [pickedStatus, setPickedStatus] = useState<ReporterFacingStatusEnum | null>(null);
  const [savedStatus, setSavedStatus] = useState<ReporterFacingStatusEnum | null>(null);
  const [hasStartedSend, setHasStartedSend] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const submitInFlightRef = useRef(false);
  const latestVocRef = useRef({
    id: voc.id,
    status: voc.reporter_facing_status,
    updatedAt: voc.updated_at,
  });
  const sentToRef = useRef<{ vocId: string; managedSystemId: string; actorId: string | undefined } | null>(null);
  useLayoutEffect(() => {
    latestVocRef.current = {
      id: voc.id,
      status: voc.reporter_facing_status,
      updatedAt: voc.updated_at,
    };
  });

  // PLAN-22 C7a: composer-level attachment dropzone state.
  const [attachmentIds, setAttachmentIds] = useState<string[]>([]);
  const [attachmentsUploading, setAttachmentsUploading] = useState(false);
  const [failedAttachments, setFailedAttachments] = useState(0);
  // #354: bumped on publish success so the dropzone drops only the rows the server
  // has now linked to the published update.
  const [attachmentReset, setAttachmentReset] = useState<{ token: number; serverIds: readonly string[] }>({
    token: 0,
    serverIds: [],
  });
  const sentAttachmentIdsRef = useRef<readonly string[]>([]);
  // #4801: bumped on confirmed discard so the dropzone aborts running uploads
  // and drops all rows (kept separate from send-success resetToken).
  const [attachmentDiscardToken, setAttachmentDiscardToken] = useState(0);
  const [seenDiscardGeneration, setSeenDiscardGeneration] = useState(discardGeneration);
  if (seenDiscardGeneration !== discardGeneration) {
    setSeenDiscardGeneration(discardGeneration);
    setStagedStatus(initialStatus);
    setPickedStatus(null);
    setSavedStatus(null);
    setHasStartedSend(false);
    setPreviewOpen(false);
    setAttachmentDiscardToken((n) => n + 1);
    setAttachmentIds([]);
    setAttachmentsUploading(false);
  }

  // Reset state when VOC changes (status + preview; draft reset handled by parent for controlled).
  const [seenVocId, setSeenVocId] = useState(voc.id);
  if (seenVocId !== voc.id) {
    setSeenVocId(voc.id);
    if (!isControlled) {
      setLocalDraftDoc(initialDraftDoc ?? null);
    }
    setStagedStatus(initialStatus);
    setPickedStatus(null);
    setSavedStatus(null);
    setHasStartedSend(false);
    setPreviewOpen(false);
  }

  const [seenVocStatus, setSeenVocStatus] = useState(voc.reporter_facing_status);
  const [seenVocUpdatedAt, setSeenVocUpdatedAt] = useState(voc.updated_at);
  if (seenVocStatus !== voc.reporter_facing_status || seenVocUpdatedAt !== voc.updated_at) {
    setSeenVocStatus(voc.reporter_facing_status);
    setSeenVocUpdatedAt(voc.updated_at);
    setSavedStatus(null);
  }

  const nextStatus = pickedStatus ?? stagedStatus;
  const draftRevision = useDraftSendRevision(`${voc.id}:${discardGeneration}`, {
    body: draftDoc,
    status: nextStatus,
    attachmentIds,
    uploading: attachmentsUploading,
  });

  // Gate check: Publish is disabled when reporter_status_gate.blocking_for includes nextStatus.
  const isGateBlocked = voc.reporter_status_gate?.blocking_for.includes(nextStatus) ?? false;

  // #356: nextStatus is not resynced when another actor moves the VOC, so a
  // selection that was allowed at pick time can become a non-allowed transition
  // after a detail refetch. ReporterStatusChangeBlock already warns inline, but
  // that verdict lived inside the child, so Publish stayed enabled and the server
  // answered with a 422 the user saw as an opaque `validation.failed` toast —
  // the pair is usually absent from the transition matrix entirely, so it lands
  // in the backend's unknown branch rather than invalid_transition. Deriving it
  // here from the same helper blocks submit before the request is made.
  const transitions = useReporterStatusTransitions(voc);
  const isForbiddenSelected = isForbiddenTransition(
    transitions,
    voc.reporter_facing_status,
    nextStatus,
  );

  const isEmpty = isTipTapDocBlank(draftDoc);
  const statusBaseline =
    savedStatus ?? (hasStartedSend ? voc.reporter_facing_status : initialStatus);
  const statusDirty = pickedStatus !== null && pickedStatus !== statusBaseline;
  const extraDirty = statusDirty || attachmentIds.length > 0 || attachmentsUploading;
  const onExtraDirtyChangeRef = useRef(onExtraDirtyChange);
  onExtraDirtyChangeRef.current = onExtraDirtyChange;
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

  const bodyDirty = isEmpty
    ? false
    : hasStartedSend || !initialDraftDoc
      ? true
      : JSON.stringify(draftDoc) !== JSON.stringify(initialDraftDoc);
  const isDirty = bodyDirty || extraDirty;
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  useEffect(() => {
    onDirtyChangeRef.current?.(isDirty);
  }, [isDirty]);

  const surface = useFormSurface({
    values: { draftDoc, nextStatus, attachmentIds },
    dirty: isDirty,
    active: !guardedByParent,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onRouteDiscard: () => {
      draftRevision.markDiscarded();
      setDraftDoc(initialDraftDoc ?? null);
      setStagedStatus(initialStatus);
      setPickedStatus(null);
      setSavedStatus(null);
      setHasStartedSend(false);
      setAttachmentDiscardToken((n) => n + 1);
      setAttachmentIds([]);
      setAttachmentsUploading(false);
      onRouteDiscard?.();
    },
  });

  const mutation = useVocPublicUpdateMutation({
    onSuccess: (data, vars) => {
      submitInFlightRef.current = false;
      draftRevision.markSucceeded(vars.idempotencyKey);
      const sameGeneration = draftRevision.isSentGenerationCurrent();
      const sentVocId = sentToRef.current?.vocId ?? null;
      const latestVoc = latestVocRef.current;
      const sameVoc = sentVocId !== null && sentVocId === latestVoc.id;
      const receiptStatus =
        data.public_update.reporter_facing_status_after;
      const detailLaterThanAnswer =
        sameVoc && isDetailLaterThanAnswer(latestVoc.updatedAt, data.voc);
      const presentStatus = detailLaterThanAnswer
        ? latestVoc.status
        : data.voc.reporter_facing_status;
      if (sameVoc) {
        setStagedStatus(presentStatus);
      }
      const linkedIds = sentAttachmentIdsRef.current;
      if (sameGeneration && linkedIds.length > 0) {
        // #354: these attachments belong to the published update now. Drop only
        // the linked ids so files added while the publish was in flight survive.
        setAttachmentReset((prev) => ({ token: prev.token + 1, serverIds: linkedIds }));
      }
      const draftCleared = sameGeneration && draftRevision.isSentCurrent();
      if (sameGeneration) {
        setSavedStatus(
          !detailLaterThanAnswer && presentStatus !== latestVoc.status ? presentStatus : null,
        );
        setPickedStatus((prev) => (prev === receiptStatus ? null : prev));
        if (draftCleared) {
          surface.markSaved();
          // clear draft (calls onDraftChange?.(null) when controlled)
          setDraftDoc(null);
          focusEditor();
        }
      }
      notifySuccess('답변이 공개되었습니다.');
      onPosted?.('public');
      onPublishSettled?.({ draftCleared });
      onSendingChange?.(false);
    },
    onError: (error, vars) => {
      submitInFlightRef.current = false;
      onSendingChange?.(false);
      draftRevision.markFailed(error, vars.idempotencyKey);
      if (error.code === 'conflict.idempotency_key_reuse') {
        draftRevision.markConflict(vars.idempotencyKey);
        void queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(vars.vocId) });
        void queryClient.invalidateQueries({ queryKey: vocConversationPrefixKey(vars.vocId) });
      }
      if (getComposerErrorTone(error.code) == null) {
        notifyError(mapUnknownError(error).message);
      }
      if (isPermissionDenied(error) && sentToRef.current !== null) {
        recordPublishRefusal(queryClient, sentToRef.current.actorId, sentToRef.current.managedSystemId, error);
      }
    },
  });

  useComposerHold(draftRevision, mutation.isPending, failedAttachments, onHeldChange);

  const mutationError = mutation.error as ApiError | null;
  const isIdempotencyLocked = draftRevision.isConflictLocked;
  const isTransitionBlocked = isForbiddenSelected && !draftRevision.hasUnknownOutcome;
  const isSubmitBlocked =
    submissionBlocked ||
    (access !== undefined && access.state !== 'allowed') ||
    isEmpty ||
    mutation.isPending ||
    isGateBlocked ||
    isTransitionBlocked ||
    isIdempotencyLocked ||
    attachmentsUploading;

  function handleSubmit() {
    if (!draftDoc || isSubmitBlocked || submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setHasStartedSend(true);
    onSendingChange?.(true);
    sentToRef.current = { vocId: voc.id, managedSystemId: voc.primary_managed_system_id, actorId: me?.actor.id };
    const snapshot = {
      body: draftDoc,
      status: nextStatus,
      attachmentIds,
    };
    draftRevision.markSending(snapshot);
    const idempotencyKey = draftRevision.getIdempotencyKey(snapshot);
    sentAttachmentIdsRef.current = attachmentIds;
    mutation.mutate({
      vocId: voc.id,
      ifMatch: voc.updated_at,
      idempotencyKey,
      body: {
        skip_public_update: false,
        body_rich_content: draftDoc,
        next_reporter_facing_status: nextStatus,
        attachment_ids: attachmentIds,
      },
    });
  }

  function handlePreviewPublish() {
    if (isSubmitBlocked) return;
    setPreviewOpen(false);
    handleSubmit();
  }

  // Owner for the ReporterStatusChangeBlock preview card + ComposerPublicPreview.
  const owner: { id: string; display_name: string; email?: string } = {
    id: me?.actor.id ?? '',
    display_name: personFallbackLabel({
      id: me?.actor.id,
      displayName: me?.actor.display_name,
      email: me?.actor.email,
      unavailableText: '',
    }),
    ...(me?.actor.email ? { email: me.actor.email } : {}),
  };

  // Status hint: shows change preview or "status unchanged" copy.
  const currentStatus = voc.reporter_facing_status;
  const isStatusChanging = nextStatus !== currentStatus;

  const statusHint = isStatusChanging ? (
    <span className="inline-flex items-center gap-1 text-xs text-accent-primary">
      <Megaphone size={10} aria-hidden="true" />
      <strong>{REPORTER_STATUS_LABELS[currentStatus]}</strong>
      <span className="text-text-muted">→</span>
      <strong>{REPORTER_STATUS_LABELS[nextStatus]}</strong>
      <span className="text-text-muted">로 함께 공개</span>
    </span>
  ) : (
    <span className="text-xs text-text-muted">공개 상태는 그대로 유지됩니다.</span>
  );

  // ── Error matrix ─────────────────────────────────────────────────────────────
  // Inline Callout copy comes from backend detail.reason per D-5.6 in PLAN-21.
  // conflict.idempotency_key_reuse → lock Submit + Preview for the conflicted content until edited or VOC switch.

  const inlineCalloutTone = mutationError != null ? getComposerErrorTone(mutationError.code) : null;
  const inlineCalloutReason =
    inlineCalloutTone != null
      ? ((mutationError?.detail?.reason as string | undefined) ??
        mapUnknownError(mutationError).message)
      : null;

  return (
    <div data-testid="public-update-composer">
      {/* RichEditor with PublicUpdateToolbar — prototype: minHeight 84px */}
      <RichEditor
        surface="public-update"
        ariaLabel="담당자 답변 내용"
        // REV-3 Cluster Z: pass an explicit value (TipTapDoc | null) so the
        // editor honors an explicit clear after submit-success / VOC switch.
        // Omitting the prop left stale content visible.
        value={draftDoc}
        onChange={(doc) => {
          draftRevision.update({ body: doc });
          setDraftDoc(doc);
        }}
        placeholder="담당자 답변 내용을 입력하세요..."
        minHeight={84}
        // #745: the public-update allowlist has no attachmentRef, so the editor cannot hold an attachment here; files go
        // through the dropzone below (linked as chips).
        toolbar={(editor) => (
          <>
            {editorHandle(editor)}
            <PublicUpdateToolbar editor={editor} />
          </>
        )}
      />

      {/* PLAN-22 C7a: composer-level attachment dropzone (compact). */}
      <ComposerAttachmentDropzone
        testId="public-update-attachment-dropzone"
        onChange={handleAttachmentIdsChange}
        onUploadingChange={handleAttachmentsUploadingChange}
        onErrorCountChange={setFailedAttachments}
        resetToken={attachmentReset.token}
        resetServerIds={attachmentReset.serverIds}
        discardToken={attachmentDiscardToken}
      />

      {/* ReporterStatusChangeBlock — always shown in the public-update composer */}
      <ReporterStatusChangeBlock
        voc={voc}
        nextStatus={nextStatus}
        onChangeStatus={(status) => {
          draftRevision.update({ status });
          setPickedStatus(status);
        }}
        draftDoc={draftDoc}
        owner={owner}
      />

      {/* Inline error Callout — reporter_facing_status.invalid_transition (red)
                               or reporter_facing_status.gate_blocked (amber)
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

      {access?.failure && <PublishAccessNotice failure={access.failure} />}

      {/* ComposerFooter — shared across all three composer surfaces */}
      <ComposerFooter
        submitLabel="답변 공개"
        onPreview={() => setPreviewOpen(true)}
        onSubmit={handleSubmit}
        isEmpty={isEmpty}
        isSubmitting={mutation.isPending}
        isSubmitDisabled={isSubmitBlocked}
        isPreviewDisabled={isIdempotencyLocked}
        statusHint={statusHint}
      />

      {/* PreviewModal — Public update preview */}
      <PreviewModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        title="담당자 답변 — 신고자 미리보기"
      >
        <ComposerPublicPreview
          voc={voc}
          owner={owner}
          nextStatus={nextStatus}
          draftDoc={draftDoc}
        />
        {access?.failure && <PublishAccessNotice failure={access.failure} />}
        <div className="flex justify-end gap-2 border-t border-border-subtle pt-3">
          <Button type="button" variant="secondary" size="sm" onClick={() => setPreviewOpen(false)}>
            이어서 편집
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={isSubmitBlocked}
            onClick={handlePreviewPublish}
          >
            답변 공개
          </Button>
        </div>
      </PreviewModal>
      {surface.confirmation}
    </div>
  );
}
