import { COMMENT_BODY_MAX, type RowReference } from '@ap/contracts';
import { RichCommentComposer, attachmentReferenceError, useCommentFieldErrorText, useCommentSends, useDetailReading, type FileCitationDraft, type FileAttachmentsOptions } from '@ap/components';
import { useI18n, usePlatform } from '@ap/kernel';
import { richContentPlainText, isFocusUnclaimed } from '@ap/ui';
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { LifecycleApi } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { TipTapDoc } from '../../endpoints';
import { issueText } from '../../messages';

type Result = Awaited<ReturnType<ReturnType<LifecycleApi['useAction']>['run']>>;

type CommentFocus = { drawer: HTMLElement; source: Element };

function rememberCommentFocus(node: HTMLDivElement | null, refreshFocus: RefObject<CommentFocus | null>) {
  const source = node?.ownerDocument.activeElement;
  const drawer = node?.closest<HTMLElement>('[role="dialog"]');
  if (drawer && source && node?.contains(source)) refreshFocus.current = { drawer, source };
}

/** A definite refusal: a refused body is worded by the SDK (`useCommentFieldErrorText`); the other answers are this menu's. */
function useSendErrorText() {
  const { tx } = useI18n();
  const fieldText = useCommentFieldErrorText();
  return (result: Result) => {
    if (result.outcome === 'forbidden') return tx(issueText.sendDenied);
    const citation = attachmentReferenceError(result.fieldErrors);
    if (citation) return tx(citation);
    const field = result.fieldErrors.find(error => error.path[0] === 'body' || error.path[0] === 'bodyRichContent');
    return field ? fieldText(field.code) : tx(issueText.sendError);
  };
}

/** A lost attachment list, and whether the draft cited it at any time since the loss: `cited` stays after the last citation is removed. */
export type FilesWithdrawal = 'cited' | 'uncited';

export type IssueCitations = Pick<FileAttachmentsOptions, 'draft' | 'updateDraft'> & {
  /**
   * The issue's attachment list was lost and no readable list has answered since; null otherwise. It lives as long as the
   * draft whose file names it withholds, so closing the drawer or a transient failure cannot bring them back.
   */
  filesWithdrawal: FilesWithdrawal | null;
  withdrawFiles(withdrawal: FilesWithdrawal | null): void;
};

/** For reading a slot through its composer binding; it is never submitted. */
const neverSent = () => Promise.reject(new Error('Reading the draft sends nothing'));

/**
 * Owned by the session-keyed page host, so closing or changing drawers, or the Scope, keeps the draft and an unconfirmed send (SDK
 * `useCommentSends`). Every record is kept by Scope and issue; a drawer reaches them only through `forScope`.
 */
export function useIssueComments(api: LifecycleApi) {
  const { toast } = usePlatform();
  const { tx } = useI18n();
  const action = api.useAction('validationIssueComment');
  const [citations, setCitations] = useState<Record<string, FileCitationDraft>>({});
  const [withdrawnFiles, setWithdrawnFiles] = useState<ReadonlyMap<string, FilesWithdrawal>>(() => new Map());
  function updateCitations(id: string, update: Parameters<FileAttachmentsOptions['updateDraft']>[0]) {
    setCitations(current => {
      const draft = current[id] ?? null;
      const next = update(draft);
      if (next === draft) return current;
      const updated = { ...current };
      if (next) updated[id] = next;
      else delete updated[id];
      return updated;
    });
  }
  function withdrawFiles(id: string, withdrawal: FilesWithdrawal | null) {
    setWithdrawnFiles(current => {
      if ((current.get(id) ?? null) === withdrawal) return current;
      const next = new Map(current);
      if (withdrawal) next.set(id, withdrawal);
      else next.delete(id);
      return next;
    });
  }
  const sends = useCommentSends<Result>({ errorText: useSendErrorText(), onPosted: id => {
    updateCitations(id, () => null);
    toast(tx(issueText.commentPosted));
  } });
  // The issues whose editor was used here. Their drafts are read from the send slots, so an edit, a send or a replay needs no second record.
  const [edited, setEdited] = useState<ReadonlySet<string>>(() => new Set());
  const composer: typeof sends.composer = (id, run, options) => {
    const binding = sends.composer(id, run, options);
    return { ...binding, props: { ...binding.props, onDraftChange: doc => {
      setEdited(current => (current.has(id) ? current : new Set(current).add(id)));
      binding.props.onDraftChange?.(doc);
    } } };
  };
  const hasText = (id: string) => {
    const { initialDraft } = sends.composer(id, neverSent).props;
    return !!initialDraft && richContentPlainText(initialDraft) !== '';
  };
  function withdraw(id: string) {
    const status = sends.state(id)?.status;
    if (status === 'sending' || status === 'unconfirmed') return;
    const { initialDraft, onDraftChange } = sends.composer(id, neverSent).props;
    if (initialDraft) onDraftChange?.(null);
    updateCitations(id, () => null);
  }
  const forScope = (scopeId: string | null) => {
    const keyOf = (issueId: string) => JSON.stringify([scopeId, issueId]);
    const scopedComposer: typeof sends.composer = (issueId, run, options) => composer(keyOf(issueId), run, options);
    return {
      busy: sends.busy,
      state: (issueId: string) => sends.state(keyOf(issueId)),
      composer: scopedComposer,
      citationDraft(issueId: string): IssueCitations {
        const id = keyOf(issueId);
        return {
          draft: citations[id] ?? null,
          updateDraft: update => updateCitations(id, update),
          filesWithdrawal: withdrawnFiles.get(id) ?? null,
          withdrawFiles: withdrawal => withdrawFiles(id, withdrawal),
        };
      },
      /** The issue was refused: its unsent text and citations go. A send whose answer is not certain keeps them. */
      withdraw: (issueId: string) => withdraw(keyOf(issueId)),
      run: (issueId: string, doc: TipTapDoc, references: readonly RowReference[] = []) =>
        action.run({ issueId, bodyRichContent: doc, ...(references.length ? { references } : {}) }),
    };
  };
  return {
    forScope,
    /** Some issue, in any Scope, holds comment text or a file reference that was not sent for certain. The blank rule is the composer's own. */
    unsent: [...edited].some(hasText) || Object.values(citations).some(draft => draft.citations.length > 0),
  };
}

export type IssueComments = Pick<ReturnType<ReturnType<typeof useIssueComments>['forScope']>, 'busy' | 'state' | 'composer' | 'run'>;

export function IssueComposer({ issueId, comments, references, referenceChips, submitBlockedReason, withheld, canDispatch }: {
  issueId: string; comments: IssueComments; withheld?: boolean; canDispatch?(): boolean;
  references?: readonly RowReference[]; referenceChips?: ReactNode; submitBlockedReason?: string | undefined;
}) {
  const { tx } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  // The drawer a send left focus on, until the editor takes it back after the re-read the send causes. A ref of this
  // composer: the drawer keeps it mounted behind that re-read's loading (SDK `regions.reading`), with the props it had,
  // so the answer reaches it once the activity shows again.
  const refreshFocus = useRef<CommentFocus | null>(null);
  const reading = useDetailReading();
  const send = comments.state(issueId);
  const pending = comments.busy;
  let result: Result | undefined;
  if (send?.status === 'answered' || send?.status === 'unconfirmed') result = send.result;
  else if (send?.status === 'sending') result = send.previous?.result;
  useLayoutEffect(() => {
    const focus = refreshFocus.current;
    const node = root.current;
    if (!focus || !node || pending || reading) return;
    if (result?.outcome !== 'ok') {
      refreshFocus.current = null;
      return;
    }
    const restore = () => {
      // The send can finish before the drawer has parked focus from its source.
      const doc = node.ownerDocument;
      if (doc.activeElement !== focus.drawer && doc.activeElement !== focus.source && !isFocusUnclaimed(doc)) {
        refreshFocus.current = null;
        observer.disconnect();
        return;
      }
      const editor = node.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]');
      if (!editor) return;
      refreshFocus.current = null;
      editor.focus();
      observer.disconnect();
    };
    const observer = new MutationObserver(restore);
    observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['contenteditable'] });
    restore();
    return () => observer.disconnect();
  }, [pending, reading, result]);

  // A send re-reads the protected detail, and the drawer hides the activity behind the loading meanwhile. Record the intent
  // before a send or a replay leaves: it turns the editor read-only first, so by the time the region hides, focus has left it.
  const { key, props } = comments.composer(issueId, doc => comments.run(issueId, doc, references), { beforeSend: () => rememberCommentFocus(root.current, refreshFocus) });
  return <div ref={root} className="grid gap-2">
    <RichCommentComposer key={key} {...props} disabled={withheld || props.disabled}
      onSubmit={doc => canDispatch?.() === false ? Promise.resolve({ error: tx(issueText.sendError) }) : props.onSubmit(doc)}
      unconfirmed={props.unconfirmed && { ...props.unconfirmed, waiting: withheld || props.unconfirmed.waiting,
        onRetry: () => { if (canDispatch?.() !== false) props.unconfirmed?.onRetry(); } }}
      surface="comment" label={tx(issueText.commentEditor)}
      references={referenceChips} submitBlockedReason={submitBlockedReason} placeholder={tx(issueText.commentPlaceholder)}
      limit={COMMENT_BODY_MAX} submitLabel={tx(issueText.postComment)} />
  </div>;
}
