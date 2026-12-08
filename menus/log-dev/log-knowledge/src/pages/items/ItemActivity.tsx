import { itemBadgeMessages, itemMessages } from '../../messages';
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, GitCommitHorizontal, History, MessageSquare } from 'lucide-react';
import type { ActionResult, Text } from '@ap/contracts';
import { ActivityStream, RichCommentComposer, useCommentFieldErrorText, type ActivityStreamEntry } from '@ap/components';
import { useActorLabels, useI18n, useMenuAction, useMenuQuery, usePlatform } from '@ap/kernel';
import { Button, RichContentRenderer, type TipTapDoc } from '@ap/ui';
import {
  ITEM_COMMENT_BODY_MAX, itemActivityEndpoint, itemComment,
  type ItemActivityEntry, type ItemActivityPage, type ItemActivityParams, type ItemCommentDoc, type ItemCommentResult, type ItemDetail,
} from '../../endpoints';
import { stateLabel } from './itemModel';

/** The filters this screen offers. `attachment` is a server category, but files arrive in a later PR: no 첨부 filter until then. */
const CATEGORIES = ['all', 'comment', 'history'] as const;
type Category = (typeof CATEGORIES)[number];
const CATEGORY_LABEL: Record<Category, Text> = { all: itemMessages.activityAll, comment: itemMessages.activityComment, history: itemMessages.activityHistory };
const ICON = { comment: MessageSquare, assessment: History, revision: GitCommitHorizontal } as const;
/** The server's answer to a cursor it no longer accepts (expired, another instance): the walk starts again from the first page. */
const CURSOR_INVALID = 'cursor_invalid';

type Walk = { base: unknown; pages: readonly ItemActivityPage[]; request: string | null };

/**
 * The first page (the newest rows, oldest first) plus the older pages the reader asked for. Older pages hang off one first-page answer:
 * a new answer (another filter, the re-read after a write) starts the walk again, so no row between two answers goes missing.
 */
function useActivityPages(params: ItemActivityParams) {
  const first = useMenuQuery(itemActivityEndpoint, params);
  const [stored, setWalk] = useState<Walk>({ base: null, pages: [], request: null });
  const walk = stored.base === first.response ? stored : { base: first.response, pages: [], request: null };
  const older = useMenuQuery(itemActivityEndpoint, { ...params, ...(walk.request === null ? {} : { cursor: walk.request }) }, { enabled: walk.request !== null });
  const answer = walk.request === null || older.status !== 'done' ? null : older.response;
  const cursorInvalid = answer?.outcome === 'error' && answer.message === CURSOR_INVALID;
  const next = answer?.outcome === 'ok' && answer.data ? { ...walk, pages: [...walk.pages, answer.data], request: null } : walk;
  if (next !== stored) setWalk(next);
  const restartFirst = first.refetch;
  useEffect(() => {
    if (!cursorInvalid) return;
    setWalk({ base: null, pages: [], request: null });
    restartFirst();
  }, [cursorInvalid, restartFirst]);

  const response = first.response;
  const firstPage = response?.outcome === 'ok' ? response.data : null;
  const cursor = (next.pages.at(-1) ?? firstPage)?.olderCursor;
  const olderFailed = next.request !== null && answer !== null && answer.outcome !== 'ok' && !cursorInvalid;
  return {
    response,
    retry: first.refetch,
    rows: firstPage ? [...[...next.pages].reverse().flatMap(page => page.rows), ...firstPage.rows] : [],
    cursor,
    loading: next.request !== null && !olderFailed,
    failed: olderFailed,
    load: () => { if (cursor && next.request === null) setWalk({ ...next, request: cursor }); },
    retryOlder: older.refetch,
  };
}

function EntryContent({ entry }: { entry: ItemActivityEntry }) {
  const { lang, tx } = useI18n();
  switch (entry.kind) {
    case 'comment': return <RichContentRenderer doc={entry.bodyRichContent as TipTapDoc} mode="internal" surface="comment" />;
    case 'assessment': return <>
      <p className="flex flex-wrap items-center gap-1.5">
        <span className="text-text-muted line-through decoration-text-muted">{stateLabel(entry.axis, entry.from, lang)}</span>
        <ArrowRight className="size-3 text-text-muted" aria-label={tx(itemMessages.from)} />
        <span>{stateLabel(entry.axis, entry.to, lang)}</span>
      </p>
      <p className="whitespace-pre-wrap break-words">{entry.rationale}</p>
    </>;
    case 'revision': return <p className="t-mono">r{entry.revisionNo}</p>;
  }
}

function entryTitle(entry: ItemActivityEntry): Text {
  switch (entry.kind) {
    case 'comment': return itemMessages.commentEntry;
    case 'assessment': return itemMessages.assessmentEntry(itemBadgeMessages.axis[entry.axis]);
    case 'revision': return itemMessages.revisionEntry;
  }
}

/** Why a comment was refused, for everything but the body itself (`bodyFieldError`). */
function itemError(result: ActionResult<ItemCommentResult>): Text {
  if (result.outcome === 'forbidden') return itemMessages.commentDenied;
  switch (result.fieldErrors.find(error => error.path[0] === 'id')?.code) {
    case 'archived': return itemMessages.commentArchived;
    case 'not_found': return itemMessages.itemNotFound;
    default: return itemMessages.commentError;
  }
}

/** A refused comment body (`body` or `bodyRichContent`) is worded by the SDK (`useCommentFieldErrorText`); the other answers are this menu's. */
function useSendErrorText() {
  const { tx } = useI18n();
  const fieldText = useCommentFieldErrorText();
  return (result: ActionResult<ItemCommentResult>) => {
    const body = result.fieldErrors.find(error => error.path[0] === 'body' || error.path[0] === 'bodyRichContent');
    return body && result.outcome !== 'forbidden' ? fieldText(body.code) : tx(itemError(result));
  };
}

type Retry = () => Promise<ActionResult<ItemCommentResult>>;

/** Retry answers that still leave the first send unconfirmed: the same request may not have reached the server (an `error` or a rejected retry). */
const STILL_UNCONFIRMED: readonly string[] = ['unknown', 'error'];

/**
 * Comment composer of one Item. An unconfirmed send (`unknown`) locks the draft until the same request is sent again and answered for
 * certain, so the draft never goes out under a new key and a comment is never posted twice (as log-models `IssueComposer`); a definite
 * answer to the first send is announced by the SDK composer's own alert.
 */
function ItemComposer({ itemId }: { itemId: string }) {
  const { tx } = useI18n();
  const { toast } = usePlatform();
  const comment = useMenuAction(itemComment);
  const [uncertain, setUncertain] = useState<{ retry: Retry } | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const sendError = useSendErrorText();
  // A confirmed retry clears the kept draft by remounting the composer.
  const [generation, setGeneration] = useState(0);
  const posted = () => toast(tx(itemMessages.commentPosted));
  let lockReason: Text | undefined;
  if (comment.pending) lockReason = itemMessages.commentSending;
  if (uncertain) lockReason = itemMessages.commentUnknown;

  async function submit(doc: TipTapDoc): Promise<'ok' | { error: string }> {
    setRetryError(null);
    const result = await comment.run({ id: itemId, bodyRichContent: doc as ItemCommentDoc });
    if (result.outcome === 'ok') { posted(); return 'ok'; }
    if (result.outcome === 'unknown' && result.retry) { setUncertain({ retry: result.retry }); return { error: tx(itemMessages.commentUnknown) }; }
    return { error: sendError(result) };
  }
  async function retry(pending: { retry: Retry }) {
    // A rejected retry (released screen, changed session generation) is no answer: the first send stays unconfirmed.
    const result = await pending.retry().catch(() => null);
    if (result?.outcome === 'ok') { setUncertain(null); setGeneration(n => n + 1); posted(); return; }
    // Still unconfirmed: the lock reason keeps saying so and the retry stays offered.
    if (result === null || STILL_UNCONFIRMED.includes(result.outcome)) return;
    setUncertain(null);
    setRetryError(sendError(result));
  }

  return <div className="grid gap-2">
    <RichCommentComposer key={generation} surface="comment" label={tx(itemMessages.commentEditor)} placeholder={tx(itemMessages.commentPlaceholder)}
      limit={ITEM_COMMENT_BODY_MAX} submitLabel={tx(itemMessages.postComment)} onSubmit={submit}
      disabled={lockReason !== undefined} disabledReason={lockReason && tx(lockReason)} />
    {retryError && <p role="status" className="t-caption">{retryError}</p>}
    {uncertain && <Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={comment.pending} onClick={() => { void retry(uncertain); }}>
      {tx(itemMessages.commentRetry)}
    </Button>}
  </div>;
}

/**
 * One activity stream of the Item (#3808): comments, assessment changes and Revision publishes, oldest first, older pages on request.
 * Every reader may comment; an archived Item and a caller without the comment right get the reason instead of the composer.
 */
export function ItemActivity({ item }: { item: ItemDetail['item'] }) {
  const { tx } = useI18n();
  const { can } = usePlatform();
  const [category, setCategory] = useState<Category>('all');
  const pages = useActivityPages({ itemId: item.id, ...(category === 'all' ? {} : { categories: [category] }) });
  const { response } = pages;
  const denied = response?.outcome === 'forbidden';
  const hidden = response?.outcome === 'ok' && response.data === null;
  const readable = response?.outcome === 'ok' && response.data !== null;
  let status: 'loading' | 'error' | 'ready' = 'loading';
  if (denied || hidden || readable) status = 'ready';
  else if (response) status = 'error';
  let emptyText: Text = itemMessages.activityEmpty;
  if (denied) emptyText = itemMessages.activityDenied;
  if (hidden) emptyText = itemMessages.activityHidden;

  let composer: ReactNode = null;
  if (item.publicationState === 'archived') composer = <p className="t-caption">{tx(itemMessages.commentArchived)}</p>;
  else if (!can(itemComment.permission)) composer = <p className="t-caption">{tx(itemMessages.commentNoRight)}</p>;
  else composer = <ItemComposer key={item.id} itemId={item.id} />;

  // The screen's one people lookup (`PeopleNamesScope` in `ItemDetail`): one person reads the same in the header, revisions and here.
  const label = useActorLabels(pages.rows.map(entry => entry.actorId));
  const entries: ActivityStreamEntry[] = pages.rows.map(entry => {
    const Icon = ICON[entry.kind];
    return {
      id: entry.id, at: entry.at, icon: <Icon aria-hidden />, title: tx(entryTitle(entry)),
      actor: <span title={entry.actorId}>{label(entry.actorId)}</span>, content: <EntryContent entry={entry} />,
    };
  });
  return <ActivityStream entries={entries} categories={CATEGORIES.map(id => ({ id, label: tx(CATEGORY_LABEL[id]) }))}
    category={category} onCategoryChange={id => { const next = CATEGORIES.find(candidate => candidate === id); if (next) setCategory(next); }}
    hasOlder={pages.cursor !== undefined} loadingOlder={pages.loading} olderError={pages.failed ? tx(itemMessages.activityOlderError) : undefined}
    onLoadOlder={pages.failed ? pages.retryOlder : pages.load}
    status={status} onRetry={pages.retry} emptyText={tx(emptyText)} composer={denied || hidden ? null : composer} />;
}
