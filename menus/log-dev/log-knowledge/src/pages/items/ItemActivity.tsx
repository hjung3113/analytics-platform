import { fileMessages, itemBadgeMessages, itemMessages } from '../../messages';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowRight, File, GitCommitHorizontal, History, MessageSquare } from 'lucide-react';
import type { ActionResult, Text } from '@ap/contracts';
import { ActivityStream, ActorName, attachmentReferenceError, FileAttachmentEntry, OutcomeView, RichCommentComposer, useCommentFieldErrorText, useCommentSends, useCursorWalk, type ActivityStreamEntry, type CursorWalkRead, type useFileAttachments } from '@ap/components';
import { useI18n, useMenuAction, useMenuQuery, usePlatform, type QueryState } from '@ap/kernel';
import { Button, RichContentRenderer, richContentPlainText, type TipTapDoc } from '@ap/ui';
import {
  ITEM_COMMENT_BODY_MAX, itemActivityEndpoint, itemComment,
  type ItemActivityEntry, type ItemActivityPage, type ItemActivityParams, type ItemCommentDoc, type ItemCommentResult, type ItemDetail,
} from '../../endpoints';
import { stateLabel } from './itemModel';

/**
 * The filters this screen offers. 첨부 is offered only while the Item has a file (the caller's `hasFiles`, #3808 f2), so it is never an
 * always-empty control; attachment entries always show under 전체.
 */
const CATEGORIES = ['all', 'comment', 'history', 'attachment'] as const;
const WITHOUT_FILES: readonly Category[] = ['all', 'comment', 'history'];
type Category = (typeof CATEGORIES)[number];
const CATEGORY_LABEL: Record<Category, Text> = { all: itemMessages.activityAll, comment: itemMessages.activityComment, history: itemMessages.activityHistory, attachment: itemMessages.activityAttachment };
const ICON = { comment: MessageSquare, assessment: History, revision: GitCommitHorizontal, attachment: File } as const;
/**
 * One activity read as the SDK walk reads it. The last answer stays while the read runs again (a re-read after a write keeps
 * the rows on screen); a new answer starts the walk again from the first page, so no row between two answers goes missing.
 */
function walkRead(query: QueryState<ItemActivityPage | null>): CursorWalkRead<ItemActivityPage> {
  const response = query.response;
  // A failed answer read again is loading, not still failed; a readable answer stays while it is read again.
  if (!response || (query.status === 'refreshing' && response.outcome !== 'ok')) return { status: 'loading', data: null, retry: query.refetch };
  if (response.outcome === 'forbidden') return { status: 'done', data: null, denied: true, response, retry: query.refetch };
  if (response.outcome === 'ok') return { status: 'done', data: response.data ?? null, retry: query.refetch };
  return { status: 'error', data: null, code: response.message, response, retry: query.refetch };
}

/** The first page (the newest rows) plus the older pages the reader asked for, oldest first (SDK `useCursorWalk`). */
function useActivityPages(params: ItemActivityParams) {
  const first = useMenuQuery(itemActivityEndpoint, params);
  const pages = useCursorWalk({
    binding: first.response, first: walkRead(first), newestFirst: true,
    useNext: cursor => walkRead(useMenuQuery(itemActivityEndpoint, cursor === undefined ? params : { ...params, cursor }, { enabled: cursor !== undefined })),
    select: page => ({ rows: page.rows, cursor: page.olderCursor }),
  });
  return { response: first.response, ...pages };
}

function EntryContent({ entry, onPreview }: { entry: ItemActivityEntry; onPreview: ReturnType<typeof useFileAttachments>['openFile'] }) {
  const { lang, tx } = useI18n();
  switch (entry.kind) {
    case 'comment': return <RichContentRenderer doc={entry.bodyRichContent as TipTapDoc} mode="internal" surface="comment" />;
    case 'assessment': return <>
      <p className="flex flex-wrap items-center gap-1.5">
        <span className="text-text-muted line-through decoration-text-muted">{stateLabel(entry.axis, entry.from, lang)}</span>
        <ArrowRight className="size-3 text-text-muted" aria-label={tx(itemMessages.from)} />
        <span>{stateLabel(entry.axis, entry.to, lang)}</span>
      </p>
      <p className="user-text">{entry.rationale}</p>
    </>;
    case 'revision': return <p className="t-mono">r{entry.revisionNo}</p>;
    case 'attachment': return <FileAttachmentEntry entry={entry} onPreview={onPreview} />;
  }
}

function entryTitle(entry: ItemActivityEntry): Text {
  switch (entry.kind) {
    case 'comment': return itemMessages.commentEntry;
    case 'assessment': return itemMessages.assessmentEntry(itemBadgeMessages.axis[entry.axis]);
    case 'revision': return itemMessages.revisionEntry;
    case 'attachment': return entry.action === 'deleted' ? fileMessages.historyDeleted : fileMessages.historyAttached;
  }
}

/** Why a comment was refused, for everything but the body itself (`bodyFieldError`). */
function itemError(result: ActionResult<ItemCommentResult>): Text {
  if (result.outcome === 'forbidden') return itemMessages.commentDenied;
  switch (result.fieldErrors.find(error => error.path[0] === 'id')?.code) {
    case 'archived': return itemMessages.commentArchived;
    case 'not_found': return itemMessages.itemNotFound;
    case undefined:
    default: return itemMessages.commentError;
  }
}

/** A refused comment body (`body` or `bodyRichContent`) is worded by the SDK (`useCommentFieldErrorText`); the other answers are this menu's. */
function useSendErrorText() {
  const { tx } = useI18n();
  const fieldText = useCommentFieldErrorText();
  return (result: ActionResult<ItemCommentResult>) => {
    const citation = attachmentReferenceError(result.fieldErrors);
    if (citation) return tx(citation);
    const body = result.fieldErrors.find(error => error.path[0] === 'body' || error.path[0] === 'bodyRichContent');
    return body && result.outcome !== 'forbidden' ? fieldText(body.code) : tx(itemError(result));
  };
}

/**
 * Comment composer of one Item. An unconfirmed send (`unknown`) locks the draft until the same request is sent again and
 * answered for certain, so the draft never goes out under a new key and a comment is never posted twice (SDK `useCommentSends`).
 */
export function useItemComments(itemId: string, onPosted: () => void) {
  const { tx } = useI18n();
  const { toast } = usePlatform();
  const comment = useMenuAction(itemComment);
  const sends = useCommentSends<ActionResult<ItemCommentResult>>({ errorText: useSendErrorText(), onPosted: () => { onPosted(); toast(tx(itemMessages.commentPosted)); } });
  // The kept draft of this Item, read through the binding; nothing is sent here.
  const { initialDraft } = sends.composer(itemId, () => Promise.reject(new Error('Reading the draft sends nothing'))).props;
  return {
    /** The Item holds comment text that was not sent for certain. The blank rule is the composer's own. */
    unsent: !!initialDraft && richContentPlainText(initialDraft) !== '',
    locked: sends.busy || sends.state(itemId)?.status === 'unconfirmed',
    composer: (references: ReturnType<typeof useFileAttachments>['references']) => sends.composer(itemId, doc => comment.run({
      id: itemId, bodyRichContent: doc as ItemCommentDoc, ...(references.length ? { references } : {}),
    })),
  };
}

export type ItemActivityFiles = Pick<ReturnType<typeof useFileAttachments>,
  'composer' | 'openFile' | 'readChip' | 'references' | 'submitBlockedReason'>;

function ItemComposer({ files, comments }: { files: ItemActivityFiles; comments: ReturnType<typeof useItemComments> }) {
  const { tx } = useI18n();
  const { key, props } = comments.composer(files.references);
  return <RichCommentComposer key={key} {...props} surface="comment" label={tx(itemMessages.commentEditor)} placeholder={tx(itemMessages.commentPlaceholder)}
    references={files.composer(comments.locked)} submitBlockedReason={files.submitBlockedReason}
    limit={ITEM_COMMENT_BODY_MAX} submitLabel={tx(itemMessages.postComment)} />;
}

export type ItemActivityAttachments = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ItemActivityFiles | null;
};

/**
 * One activity stream of the Item (#3808): comments, assessment changes, Revision publishes and attached files, oldest first, older
 * pages on request. Every reader may comment; an archived Item and a caller without the comment right get the reason instead of the composer.
 */
export function ItemActivity({ item, hasFiles, attachments, comments }: {
  item: ItemDetail['item']; hasFiles: boolean;
  attachments: ItemActivityAttachments; comments: ReturnType<typeof useItemComments>;
}) {
  const { tx } = useI18n();
  const { can } = usePlatform();
  const files = useSyncExternalStore(attachments.subscribe, attachments.getSnapshot, () => null);
  const offered = hasFiles ? CATEGORIES : WITHOUT_FILES;
  const [picked, setCategory] = useState<Category>('all');
  // A pick the Item no longer offers (its last file left) reads as 전체.
  const category = offered.includes(picked) ? picked : 'all';
  const pages = useActivityPages({ itemId: item.id, ...(category === 'all' ? {} : { categories: [category] }) });
  if (!files) return null;
  const { response } = pages;
  const outcome = response && response.outcome !== 'ok' ? response : null;
  const denied = response?.outcome === 'forbidden' || pages.blocked === 'denied';
  const hidden = (response?.outcome === 'ok' && response.data === null) || pages.blocked === 'hidden';
  const status = response ? 'ready' : 'loading';
  let emptyText: Text = itemMessages.activityEmpty;
  if (denied) emptyText = itemMessages.activityDenied;
  if (hidden) emptyText = itemMessages.activityHidden;

  let composer: ReactNode = null;
  if (item.publicationState === 'archived') composer = <p className="t-caption">{tx(itemMessages.commentArchived)}</p>;
  else if (!can(itemComment.permission)) composer = <p className="t-caption">{tx(itemMessages.commentNoRight)}</p>;
  else composer = <ItemComposer key={item.id} files={files} comments={comments} />;

  if (denied || hidden) composer = null;
  const failure = pages.failureResponse;
  // Keep the existing paging control for older transports without recovery on transient failures.
  const olderFailure = failure?.outcome === 'forbidden' || failure?.outcome === 'too_large' || failure?.recovery ? failure : undefined;

  // Each actor's first name is the tab stop to the id; repeats point at it (one stop per person).
  const entries: ActivityStreamEntry[] = pages.rows.map(entry => {
    const Icon = ICON[entry.kind];
    return {
      id: entry.id, at: entry.at, icon: <Icon aria-hidden />, title: tx(entryTitle(entry)),
      actor: <ActorName id={entry.actorId} />, content: <EntryContent entry={entry} onPreview={files.openFile} />,
      references: entry.kind === 'comment' ? entry.references?.map(files.readChip) : undefined,
    };
  });
  return <ActivityStream entries={entries} categories={offered.map(id => ({ id, label: tx(CATEGORY_LABEL[id]) }))}
    category={category} onCategoryChange={id => { const next = offered.find(candidate => candidate === id); if (next) setCategory(next); }}
    hasOlder={pages.cursor !== undefined} loadingOlder={pages.loading} olderFailure={olderFailure} olderError={pages.error ? tx(itemMessages.activityOlderError) : undefined}
    onLoadOlder={pages.error ? pages.retry : pages.load}
    status={status} firstFailure={outcome} onRetry={pages.restart} emptyText={tx(emptyText)} composer={composer} />;
}
