import { COMMENT_BODY_MAX } from '@ap/contracts';
import { RichCommentComposer, useCommentFieldErrorText, useCommentSends } from '@ap/components';
import { useI18n, usePlatform } from '@ap/kernel';
import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { LifecycleApi } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { TipTapDoc } from '../../endpoints';
import { issueText } from '../../messages';

type Result = Awaited<ReturnType<ReturnType<LifecycleApi['useAction']>['run']>>;

function rememberCommentFocus(node: HTMLDivElement | null, refreshFocus: RefObject<HTMLElement | null>) {
  if (node?.matches(':focus-within')) refreshFocus.current = node.closest<HTMLElement>('[role="dialog"]');
}

/** A definite refusal: a refused body is worded by the SDK (`useCommentFieldErrorText`); the other answers are this menu's. */
function useSendErrorText() {
  const { tx } = useI18n();
  const fieldText = useCommentFieldErrorText();
  return (result: Result) => {
    if (result.outcome === 'forbidden') return tx(issueText.sendDenied);
    const field = result.fieldErrors.find(error => error.path[0] === 'body' || error.path[0] === 'bodyRichContent');
    return field ? fieldText(field.code) : tx(issueText.sendError);
  };
}

/** Owned by the session-keyed Round host so closing or changing drawers keeps the draft and an unconfirmed send (SDK `useCommentSends`). */
export function useIssueComments(api: LifecycleApi) {
  const { toast } = usePlatform();
  const { tx } = useI18n();
  const action = api.useAction('validationIssueComment');
  const sends = useCommentSends<Result>({ errorText: useSendErrorText(), onPosted: () => toast(tx(issueText.commentPosted)) });
  return { ...sends, run: (id: string, doc: TipTapDoc) => action.run({ issueId: id, bodyRichContent: doc }) };
}

export type IssueComments = ReturnType<typeof useIssueComments>;

export function IssueComposer({ issueId, comments, refreshFocus }: {
  issueId: string; comments: IssueComments; refreshFocus: RefObject<HTMLElement | null>;
}) {
  const { tx } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const send = comments.state(issueId);
  const pending = comments.busy;
  let result: Result | undefined;
  if (send?.status === 'answered' || send?.status === 'unconfirmed') result = send.result;
  else if (send?.status === 'sending') result = send.previous?.result;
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

  // A write recreates the protected activity region while the drawer stays open. Record the intent before a send or a
  // replay leaves: it turns the editor read-only first, so by the time the region goes, focus has already left it.
  const { key, props } = comments.composer(issueId, doc => comments.run(issueId, doc), { beforeSend: () => rememberCommentFocus(root.current, refreshFocus) });
  return <div ref={root} className="grid gap-2">
    <RichCommentComposer key={key} {...props} surface="comment" label={tx(issueText.commentEditor)}
      placeholder={tx(issueText.commentPlaceholder)} limit={COMMENT_BODY_MAX} submitLabel={tx(issueText.postComment)} />
  </div>;
}
