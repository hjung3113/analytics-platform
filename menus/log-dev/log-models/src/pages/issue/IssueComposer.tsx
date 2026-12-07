import { RichCommentComposer } from '@ap/components';
import { useI18n, usePlatform } from '@ap/kernel';
import { Button } from '@ap/ui';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { LifecycleApi } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { ISSUE_COMMENT_LIMIT, type TipTapDoc } from '../../endpoints';
import { issueText } from '../../messages';

type Result = Awaited<ReturnType<ReturnType<LifecycleApi['useAction']>['run']>>;
type Send = { status: 'pending' } | { status: 'answered'; result: Result };
type Slot = { draft: TipTapDoc | null; send?: Send | undefined; reset: number };
const EMPTY: Slot = { draft: null, reset: 0 };

function sendError(result: Result) {
  if (result.outcome === 'unknown') return issueText.unknownSend;
  if (result.outcome === 'forbidden') return issueText.sendDenied;
  const field = result.fieldErrors.find(error => error.path[0] === 'body' || error.path[0] === 'bodyRichContent');
  switch (field?.code) {
    case undefined: return issueText.sendError;
    case 'required': return issueText.commentRequired;
    case 'too_long': return issueText.commentTooLong;
    case 'secret_detected': return issueText.commentSecret;
    default: return issueText.commentFormat;
  }
}

/** Owned by the session-keyed Round host so closing or changing drawers does not abandon a send. */
export function useIssueComments(api: LifecycleApi) {
  const { toast } = usePlatform();
  const action = api.useAction('validationIssueComment');
  const { tx } = useI18n();
  const [slots, setSlots] = useState<Record<string, Slot>>({});
  // The Kernel action joins concurrent calls. Reserve this hook for its original issue before awaiting.
  const owner = useRef<string | null>(null);
  const patch = (id: string, update: (slot: Slot) => Slot) =>
    setSlots(all => ({ ...all, [id]: update(all[id] ?? EMPTY) }));

  async function send(id: string, run: () => Promise<Result>, replaying = false) {
    if (owner.current !== null) return { error: tx(issueText.sending) };
    owner.current = id;
    patch(id, current => ({ ...current, send: { status: 'pending' } }));
    try {
      const result = await run();
      if (result.outcome === 'ok') {
        patch(id, current => ({ draft: null, reset: current.reset + Number(replaying), send: { status: 'answered', result } }));
        toast(tx(issueText.commentPosted));
        return 'ok' as const;
      }
      patch(id, current => ({ ...current, send: { status: 'answered', result } }));
      return { error: tx(sendError(result)) };
    } catch {
      // Kernel rejects delivery when the originating session or host is replaced.
      patch(id, current => ({ ...current, send: undefined }));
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
    retry: (id: string, replay: () => Promise<Result>) => send(id, replay, true),
  };
}

export type IssueComments = ReturnType<typeof useIssueComments>;

export function IssueComposer({ issueId, comments, refreshFocus }: {
  issueId: string; comments: IssueComments; refreshFocus: RefObject<HTMLElement | null>;
}) {
  const { tx } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const slot = comments.slot(issueId);
  const result = slot.send?.status === 'answered' ? slot.send.result : null;
  const unknown = result?.outcome === 'unknown';
  const replay = unknown ? result.retry : undefined;
  const pending = comments.busy || slot.send?.status === 'pending';
  // A write can recreate the protected activity region while the drawer itself stays open.
  useLayoutEffect(() => {
    const node = root.current;
    return () => {
      if (sending.current && node?.matches(':focus-within')) {
        refreshFocus.current = node.closest<HTMLElement>('[role="dialog"]');
      }
    };
  }, [refreshFocus]);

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
      placeholder={tx(issueText.commentPlaceholder)} limit={ISSUE_COMMENT_LIMIT} submitLabel={tx(issueText.postComment)}
      disabled={pending || unknown} disabledReason={pending || unknown ? tx(unknown ? issueText.unknownSend : issueText.sending) : undefined}
      initialDraft={slot.draft} onDraftChange={doc => {
        if (doc !== null) sending.current = false;
        comments.edit(issueId, doc);
      }}
      onSubmit={async doc => {
        sending.current = true;
        const answer = await comments.submit(issueId, doc);
        if (answer !== 'ok') sending.current = false;
        return answer;
      }} />
    {result && result.outcome !== 'ok' ? <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="t-caption">{tx(sendError(result))}</p>
      {replay ? <Button variant="outline" size="sm" disabled={pending} onClick={() => { void comments.retry(issueId, replay); }}>{tx(issueText.retrySend)}</Button> : null}
    </div> : null}
  </div>;
}
