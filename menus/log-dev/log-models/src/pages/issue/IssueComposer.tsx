import { RichCommentComposer } from '@ap/components';
import { useI18n } from '@ap/kernel';
import { Button } from '@ap/ui';
import { useRef, useState } from 'react';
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
  const action = api.useAction('validationIssueComment');
  const { tx } = useI18n();
  const [slots, setSlots] = useState<Record<string, Slot>>({});
  // The Kernel action joins concurrent calls. Reserve this hook for its original issue before awaiting.
  const owner = useRef<string | null>(null);
  const patch = (id: string, update: (slot: Slot) => Slot) =>
    setSlots(all => ({ ...all, [id]: update(all[id] ?? EMPTY) }));

  async function send(id: string, run: () => Promise<Result>) {
    if (owner.current !== null) return { error: tx(issueText.sending) };
    owner.current = id;
    patch(id, current => ({ ...current, send: { status: 'pending' } }));
    try {
      const result = await run();
      if (result.outcome === 'ok') {
        patch(id, current => ({ draft: null, reset: current.reset + 1, send: { status: 'answered', result } }));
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
    retry: (id: string, replay: () => Promise<Result>) => send(id, replay),
  };
}

export type IssueComments = ReturnType<typeof useIssueComments>;

export function IssueComposer({ issueId, comments }: { issueId: string; comments: IssueComments }) {
  const { tx } = useI18n();
  const slot = comments.slot(issueId);
  const result = slot.send?.status === 'answered' ? slot.send.result : null;
  const unknown = result?.outcome === 'unknown';
  const replay = unknown ? result.retry : undefined;
  const pending = comments.busy || slot.send?.status === 'pending';
  return <div className="grid gap-2">
    <RichCommentComposer key={`${issueId}:${slot.reset}`} surface="comment" ariaLabel={tx(issueText.commentEditor)}
      placeholder={tx(issueText.commentPlaceholder)} limit={ISSUE_COMMENT_LIMIT} submitLabel={tx(issueText.postComment)}
      disabled={pending || unknown} disabledReason={pending || unknown ? tx(unknown ? issueText.unknownSend : issueText.sending) : undefined}
      initialDraft={slot.draft} onDraftChange={doc => comments.edit(issueId, doc)}
      onSubmit={doc => comments.submit(issueId, doc)} />
    {result?.outcome === 'ok' ? <p role="status" className="t-caption">{tx(issueText.commentPosted)}</p> : null}
    {result && result.outcome !== 'ok' ? <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="t-caption">{tx(sendError(result))}</p>
      {replay ? <Button variant="outline" size="sm" disabled={pending} onClick={() => { void comments.retry(issueId, replay); }}>{tx(issueText.retrySend)}</Button> : null}
    </div> : null}
  </div>;
}
