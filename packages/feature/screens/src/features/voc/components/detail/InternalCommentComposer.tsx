// InternalCommentComposer — internal-comment tab body for <ComposerSection>.
//
// C5.4 (slice3 #21)
// Spec: PLAN-21-SUBCHUNKS.md C5.4
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:415-468 (internal variant)
//
// Verbatim prototype JSX (internal variant, Pack 17 translation):
//
//   <RichEditor surface="internal-comment" key={composerTab} minHeight={84} />
//
//   <div className="composer-footer">
//     <div className="composer-status-row">
//       <span className="text-xs muted">팀원 6명에게 보임</span>
//     </div>
//     <div className="hstack">
//       <button className="btn btn-subtle btn-sm" disabled={composerTab === 'internal'}>
//         <Icon name="expand" size={11} />Preview
//       </button>
//       <Button variant="primary" size="sm">Add note</Button>
//     </div>
//   </div>
//
// Key spec notes:
//   - Preview button is DOM-disabled (NOT hidden) per D-5.4.
//   - Mentions submitted as deduplicated actor_id array via extractMentions(doc).
//   - @Mention via MentionPickerButton (Combobox click only — NOT inline @-autocomplete, spec §3.5).
//   - On 200: invalidate ['voc', voc.id], clear draft, toast 내부 코멘트가 추가되었습니다.

import { useComposerEditorFocus } from '../../../cross-system/composer-editor/useComposerEditorFocus';
import { MentionPickerButton } from '../../../cross-system/mentions/MentionPickerButton';
import { extractMentions } from '../../../cross-system/mentions/extractMentions';
import { insertMention } from '../../../cross-system/mentions/insertMention';
import { useVocInternalCommentMutation } from '../../hooks/useVocInternalCommentMutation';
import { mapUnknownError } from '../../../../lib/api/errorMapper';
import type { MeResponse } from '../../../../lib/api/me';
import { useMentionLabelResolver } from '../../../../lib/cross-system/useMentionLabelResolver';
import { uploadRichEditorAttachment } from '../../../../lib/attachments/rich-editor-upload';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { type VocDetailEnvelope, isTipTapDocBlank } from '@ap/feature-shared';
import type { TipTapEditor } from '../../../../ui/index';
import type { TipTapDoc } from '@ap/ui';
import { RichEditor, useFormSurface } from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { mergeAttachmentIds, normalizeAttachmentRefs } from '../compose/attachment-refs';
import { ComposerAttachmentDropzone } from './ComposerAttachmentDropzone';
import { ComposerFooter } from './ComposerFooter';
import { InternalCommentToolbar } from './rich-toolbars/InternalCommentToolbar';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface InternalCommentComposerProps {
  voc: VocDetailEnvelope;
  me: MeResponse | null | undefined;
  /** REV-1 #7: controlled draft doc from parent ComposerSection. */
  draftDoc?: TipTapDoc | null;
  /** REV-1 #7: called when the editor content changes. */
  onDraftChange?: (doc: TipTapDoc | null) => void;
  /** Called after a comment is added (the conversation timeline switches to 내부). */
  onCommentAdded?: () => void;
  /** True when ComposerSection / useDetailCloseGuard owns the single detail guard. */
  guardedByParent?: boolean;
  /** Reports non-body edits (attachments) to a parent composer guard. */
  onExtraDirtyChange?: (dirty: boolean) => void;
  /** Incremented by a parent guard on confirmed discard to reset non-body state in place. */
  discardGeneration?: number;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function InternalCommentComposer({
  voc,
  // me unused directly here but kept in props for signature consistency with
  // PublicUpdateComposer / ReporterReplyComposer
  me: _me,
  draftDoc: controlledDraftDoc,
  onDraftChange,
  onCommentAdded,
  guardedByParent = false,
  onExtraDirtyChange,
  discardGeneration = 0,
}: InternalCommentComposerProps): React.ReactElement {
  const queryClient = useQueryClient();
  const { notifyError, notifySuccess } = useHostSeam();
  const { editorHandle, focusEditor } = useComposerEditorFocus();

  const resolveMentionLabel = useMentionLabelResolver();
  // Hold a ref to the editor instance to allow MentionPickerButton insertions.
  const editorRef = React.useRef<TipTapEditor | null>(null);

  // REV-1 #7: controlled draft support.
  const isControlled = controlledDraftDoc !== undefined;
  const [localDraftDoc, setLocalDraftDoc] = React.useState<TipTapDoc | null>(null);
  const draftDoc = isControlled ? (controlledDraftDoc ?? null) : localDraftDoc;

  function setDraftDoc(doc: TipTapDoc | null) {
    if (isControlled) {
      onDraftChange?.(doc);
    } else {
      setLocalDraftDoc(doc);
    }
  }

  // Reset state when VOC changes (draft reset handled by parent for controlled).
  const prevVocIdRef = React.useRef(voc.id);
  if (prevVocIdRef.current !== voc.id) {
    prevVocIdRef.current = voc.id;
    if (!isControlled) {
      setLocalDraftDoc(null);
    }
  }

  // PLAN-22 C7a: composer-level attachment dropzone state.
  const [attachmentIds, setAttachmentIds] = React.useState<string[]>([]);
  const [attachmentsUploading, setAttachmentsUploading] = React.useState(false);
  // #354: bumped on submit success so the dropzone drops the rows the server
  // has now linked to the added comment.
  const [attachmentResetToken, setAttachmentResetToken] = React.useState(0);
  const [seenDiscardGeneration, setSeenDiscardGeneration] = React.useState(discardGeneration);
  if (seenDiscardGeneration !== discardGeneration) {
    setSeenDiscardGeneration(discardGeneration);
    setAttachmentResetToken((n) => n + 1);
  }

  const isEmpty = isTipTapDocBlank(draftDoc);
  const extraDirty = attachmentIds.length > 0 || attachmentsUploading;
  const onExtraDirtyChangeRef = React.useRef(onExtraDirtyChange);
  onExtraDirtyChangeRef.current = onExtraDirtyChange;
  React.useEffect(() => {
    onExtraDirtyChangeRef.current?.(extraDirty);
  }, [extraDirty]);

  const surface = useFormSurface({
    values: { draftDoc, attachmentIds },
    dirty: !isEmpty || extraDirty,
    active: !guardedByParent,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onRouteDiscard: () => {
      setDraftDoc(null);
      setAttachmentResetToken((n) => n + 1);
    },
  });

  const mutation = useVocInternalCommentMutation({
    onSuccess: () => {
      surface.markSaved();
      queryClient.invalidateQueries({ queryKey: ['voc', voc.id] });
      setDraftDoc(null); // calls onDraftChange?.(null) when controlled
      // #354: linked to the added comment now — re-sending would be already_linked.
      // attachmentIds clears through the dropzone's onChange, not from here.
      setAttachmentResetToken((n) => n + 1);
      notifySuccess('내부 코멘트가 추가되었습니다.');
      onCommentAdded?.();
      focusEditor();
    },
    onError: (error) => {
      notifyError(mapUnknownError(error).message);
    },
  });

  function handleSubmit() {
    if (!draftDoc) return;
    const mentions = extractMentions(draftDoc);
    // The comment allowlist takes `{ id }` on attachmentRef; the editor's ids join the dropzone's.
    const { doc, ids: editorIds } = normalizeAttachmentRefs(draftDoc);
    mutation.mutate({
      vocId: voc.id,
      ifMatch: voc.updated_at,
      body: {
        body_rich_content: doc,
        mentions,
        // PLAN-22 C7a (D1): widened body field — schema reconciled in C7b.
        attachment_ids: mergeAttachmentIds(editorIds, attachmentIds),
      },
    });
  }

  // Handler for MentionPickerButton: inserts a mention node into the editor.
  function handleInsertMention(actor: { id: string; display_name: string }) {
    insertMention(editorRef.current, actor);
  }

  // Status hint: prototype "팀원 6명에게 보임" (visible to N team members).
  const statusHint = <span className="text-xs text-text-muted">팀원에게만 보임</span>;

  return (
    <div data-testid="internal-comment-composer">
      {/* RichEditor with InternalCommentToolbar — prototype: minHeight 84px */}
      <RichEditor
        surface="internal-comment"
        ariaLabel="내부 코멘트 내용"
        // REV-3 Cluster Z: explicit value (null = clear).
        value={draftDoc}
        onChange={(doc) => setDraftDoc(doc)}
        placeholder="내부 코멘트를 입력하세요..."
        minHeight={84}
        onAttach={uploadRichEditorAttachment}
        resolveMentionLabel={resolveMentionLabel}
        toolbar={(editor, api) => {
          // Keep editor ref in sync for mention insertion.
          editorRef.current = editor;
          return (
            <>
              {editorHandle(editor)}
              <InternalCommentToolbar
                editor={editor}
                onInsertMention={() => {
                  // MentionPickerButton is rendered outside the toolbar in the composer
                  // body; this callback is not used by the toolbar directly here.
                  // The toolbar's @Mention button will be handled via a shared state flag
                  // below.
                }}
                onAttach={(file) => api.attach(file)}
                onAttachError={(e) => notifyError(mapUnknownError(e).message)}
              />
            </>
          );
        }}
      />

      {/* MentionPickerButton — positioned below editor, Combobox-backed (spec §3.5) */}
      <div className="px-3 py-1.5 border-b border-border-subtle">
        <MentionPickerButton
          onSelect={handleInsertMention}
          onRestoreEditorFocus={() => {
            const editor = editorRef.current;
            if (editor && !editor.isDestroyed) editor.view.focus();
          }}
          disabled={mutation.isPending}
        />
      </div>

      {/* PLAN-22 C7a: composer-level attachment dropzone (compact). */}
      <ComposerAttachmentDropzone
        testId="internal-comment-attachment-dropzone"
        onChange={setAttachmentIds}
        onUploadingChange={setAttachmentsUploading}
        resetToken={attachmentResetToken}
      />

      {/* ComposerFooter — Preview disabled per D-5.4 */}
      <ComposerFooter
        submitLabel="내부 코멘트 추가"
        onPreview={() => {
          // Preview is DOM-disabled on internal composer per D-5.4; this is never called.
        }}
        onSubmit={handleSubmit}
        isEmpty={isEmpty}
        isSubmitting={mutation.isPending}
        isSubmitDisabled={attachmentsUploading}
        isPreviewDisabled={true}
        statusHint={statusHint}
      />
      {surface.confirmation}
    </div>
  );
}
