import { COMMENT_BODY_MAX } from '@ap/contracts';
import { RichCommentComposer, useCommentFieldErrorText } from '@ap/components';
import { useI18n, usePlatform } from '@ap/kernel';
import { Button } from '@ap/ui';
import { Loader2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { LifecycleApi } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { TipTapDoc } from '../../endpoints';
import { issueText } from '../../messages';

type Result = Awaited<ReturnType<ReturnType<LifecycleApi['useAction']>['run']>>;
type Uncertain = { status: 'uncertain'; result: Result; replay: () => Promise<Result> };
type Send = Uncertain | { status: 'pending'; previous?: Uncertain | undefined }
  | { status: 'answered'; result: Result; via: 'submit' | 'retry' };
type Slot = { draft: TipTapDoc | null; send?: Send | undefined; reset: number };
const EMPTY: Slot = { draft: null, reset: 0 };

function rememberCommentFocus(node: HTMLDivElement | null, refreshFocus: RefObject<HTMLElement | null>) {
  if (node?.matches(':focus-within')) refreshFocus.current = node.closest<HTMLElement>('[role="dialog"]');
}

const commentFieldError = (result: Result) =>
  result.fieldErrors.find(error => error.path[0] === 'body' || error.path[0] === 'bodyRichContent');

/** A refused comment body is worded by the SDK (`useCommentFieldErrorText`); the other answers are this menu's send states. */
function useSendErrorText() {
  const { tx } = useI18n();
  const fieldText = useCommentFieldErrorText();
  return (result: Result) => {
    if (result.outcome === 'unknown') return tx(issueText.unknownSend);
    if (result.outcome === 'forbidden') return tx(issueText.sendDenied);
    const field = commentFieldError(result);
    return field ? fieldText(field.code) : tx(issueText.sendError);
  };
}

/** Owned by the session-keyed Round host so closing or changing drawers does not abandon a send. */
export function useIssueComments(api: LifecycleApi) {
  const { toast } = usePlatform();
  const action = api.useAction('validationIssueComment');
  const { tx } = useI18n();
  const sendError = useSendErrorText();
  const [slots, setSlots] = useState<Record<string, Slot>>({});
  // The Kernel action joins concurrent calls. Reserve this hook for its original issue before awaiting.
  const owner = useRef<string | null>(null);
  const patch = (id: string, update: (slot: Slot) => Slot) =>
    setSlots(all => ({ ...all, [id]: update(all[id] ?? EMPTY) }));

  async function send(id: string, run: () => Promise<Result>, retry?: { previous: Uncertain }) {
    if (owner.current !== null) return { error: tx(issueText.sending) };
    owner.current = id;
    patch(id, current => ({ ...current, send: { status: 'pending', previous: retry?.previous } }));
    const via = retry ? 'retry' : 'submit';
    try {
      const result = await run();
      if (result.outcome === 'ok') {
        patch(id, current => ({ draft: null, reset: current.reset + Number(!!retry), send: { status: 'answered', result, via } }));
        toast(tx(issueText.commentPosted));
        return 'ok' as const;
      }
      const replay = retry?.previous.replay ?? result.retry;
      const uncertain = result.outcome === 'unknown' || (retry && result.outcome === 'error');
      const answer: Send = uncertain && replay ? { status: 'uncertain', result, replay } : { status: 'answered', result, via };
      patch(id, current => ({ ...current, send: answer }));
      return { error: sendError(result) };
    } catch {
      // Kernel rejects delivery when the originating session or host is replaced.
      patch(id, current => ({ ...current, send: retry?.previous }));
      return { error: tx(issueText.sendError) };
    } finally {
      owner.current = null;
    }
  }

  return {
    busy: action.pending,
    slot: (id: string) => slots[id] ?? EMPTY,
    edit: (id: string, draft: TipTapDoc | null) => patch(id, current => ({
      ...current, draft, send: draft && current.send?.status === 'answered' ? undefined : current.send,
    })),
    submit: (id: string, doc: TipTapDoc) => send(id, () => action.run({ issueId: id, bodyRichContent: doc })),
    retry: (id: string, previous: Uncertain) => send(id, previous.replay, { previous }),
  };
}

export type IssueComments = ReturnType<typeof useIssueComments>;

export function IssueComposer({ issueId, comments, refreshFocus }: {
  issueId: string; comments: IssueComments; refreshFocus: RefObject<HTMLElement | null>;
}) {
  const { tx } = useI18n();
  const sendError = useSendErrorText();
  const root = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const slot = comments.slot(issueId);
  const send = slot.send;
  const previous = send?.status === 'pending' ? send.previous : undefined;
  const replaying = !!previous;
  const uncertain = send?.status === 'uncertain' ? send : previous;
  const result = send?.status === 'answered' ? send.result : uncertain?.result;
  const pending = comments.busy || send?.status === 'pending';
  // A definite answer to a direct send is announced by the SDK composer's own alert (its `onSubmit` error); the menu's
  // status line is only for an unconfirmed send and for retry answers, so no answer is read twice.
  const sdkAnnounced = send?.status === 'answered' && send.via === 'submit';
  const showStatus = result && result.outcome !== 'ok' && !sdkAnnounced;
  useLayoutEffect(() => {
    const drawer = refreshFocus.current;
    const node = root.current;
    if (!drawer || !node || pending) return;
    if (result?.outcome !== 'ok') {
      refreshFocus.current = null;
      return;
    }
    const restore = () => {
      // The drawer parks focus on itself when the protected region is removed.
      if (document.activeElement !== drawer && document.activeElement !== document.body) {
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
  }, [pending, refreshFocus, result]);

  return <div ref={root} className="grid gap-2">
    <RichCommentComposer key={`${issueId}:${slot.reset}`} surface="comment" label={tx(issueText.commentEditor)}
      placeholder={tx(issueText.commentPlaceholder)} limit={COMMENT_BODY_MAX} submitLabel={tx(issueText.postComment)}
      disabled={pending || !!uncertain} disabledReason={pending || uncertain ? tx(uncertain ? issueText.unknownSend : issueText.sending) : undefined}
      initialDraft={slot.draft} onDraftChange={doc => {
        if (doc !== null) sending.current = false;
        comments.edit(issueId, doc);
      }}
      onSubmit={async doc => {
        // A write recreates the protected activity region while the drawer stays open. Record the intent now: the send turns
        // the editor read-only first, so by the time the region goes, the browser has already moved focus out of it.
        rememberCommentFocus(root.current, refreshFocus);
        sending.current = true;
        const answer = await comments.submit(issueId, doc);
        if (answer !== 'ok') sending.current = false;
        return answer;
      }} />
    {showStatus || uncertain ? <div className="flex flex-wrap items-center gap-2">
      {showStatus ? <p role="status" className="t-caption">{sendError(result)}</p> : null}
      {uncertain ? <Button variant="outline" size="sm" disabled={pending && !replaying}
        aria-busy={replaying || undefined} aria-disabled={replaying || undefined} className="aria-disabled:opacity-50"
        onClick={async () => {
          if (pending || sending.current) return;
          // As for a send: record the intent before the replay can disable or remove what holds focus.
          rememberCommentFocus(root.current, refreshFocus);
          sending.current = true;
          const answer = await comments.retry(issueId, uncertain);
          if (answer !== 'ok') sending.current = false;
        }}>
        {replaying ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
        {tx(issueText.retrySend)}
      </Button> : null}
    </div> : null}
  </div>;
}
