// EntryList — the one list every VOC conversation draws: merge, order, paging control and its focus.
// ConversationEntries is that list with the entries of the conversation timelines.
//
// The order and the place of the control are one decision: the control and the failure line of a next page stand at
// the old end of the list, where the earlier entries appear. Change both here or neither.
// - `newest-first`: the old end is the bottom.
// - `answer-first`: a reader's detail with a staff answer. The list starts at the newest answer and runs from older to
//   newer, so the last message stands next to the reply field; the control above it shows the loaded earlier entries
//   first and then reads pages.
// Focus follows the SDK AuditTimeline, which reads audit events and so cannot draw these entries.

import type { ConversationEntry } from '@ap/feature-shared';
import { Button, EmptyState } from '@ap/ui';
import * as React from 'react';
import type { ActorDirectoryState } from '../../../../lib/cross-system/actorDirectoryState';
import type { useVocConversation } from '../../hooks/useVocConversation';
import { type TimelineActor, TimelineEntry } from './TimelineEntry';

export type ReadingOrder = 'newest-first' | 'answer-first';

type Entry = Pick<ConversationEntry, 'id' | 'kind' | 'created_at'> & {
  skip_public_update?: boolean | undefined;
};

// A status change that skipped the public update carries no answer text: it stays in the conversation as history,
// but does not count as a staff answer for reading order or start position.
const isStaffAnswer = (entry: Entry): boolean => entry.kind === 'public_update' && entry.skip_public_update !== true;

/** The order for a reader's detail that opens with these entries. */
export function readingOrderOf(entries: Entry[]): ReadingOrder {
  return entries.some(isStaffAnswer) ? 'answer-first' : 'newest-first';
}

export interface TimelineProps {
  vocId: string;
  inline: ConversationEntry[];
  hasMore: boolean;
  actorNamesById?: ReadonlyMap<string, string> | undefined;
  actorsById?: ReadonlyMap<string, TimelineActor> | undefined;
  actorDirectoryState?: ActorDirectoryState | undefined;
  meActor?: { id: string; display_name: string; email?: string | null | undefined } | null | undefined;
  /** Read once, when the list mounts. */
  order?: ReadingOrder;
}

interface EntryListProps<E extends Entry> {
  inline: E[];
  /** Entries of the loaded pages that belong to this list; `inline` comes filtered from the caller. */
  pageEntries?: E[];
  /** Absent when `inline` is all there is. */
  query?: ReturnType<typeof useVocConversation>;
  hasMore?: boolean;
  order?: ReadingOrder;
  /** Draws one element per entry, focusable by script. */
  renderEntry: (entry: E) => React.ReactElement;
  /** Set for entries that are list items. */
  listClassName?: string;
}

// The server's order is created_at, then id, both descending. It sorts by microseconds and answers in milliseconds, so
// this comparison knows it only for entries of different milliseconds. Ids compare by code unit, as uuids do there.
function compareNewestFirst(a: Entry, b: Entry): number {
  const byTime = Date.parse(b.created_at) - Date.parse(a.created_at);
  if (byTime !== 0) return byTime;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

// Both sources arrive in the server's order (newest first), each from its own moment, and either can be the fresher
// one. So each keeps its order, and the entries both hold tell where the others belong. Timestamps decide only between
// two entries that each source holds alone; if those share a millisecond with no common entry between them, nothing
// here can tell which is newer and the larger id goes first. An id in both keeps the page's copy.
function mergeEntries<E extends Entry>({
  pageEntries = [],
  inline,
}: Pick<EntryListProps<E>, 'pageEntries' | 'inline'>): E[] {
  const pageIds = new Set(pageEntries.map((entry) => entry.id));
  const inlineIds = new Set(inline.map((entry) => entry.id));
  const merged = new Map<string, E>();
  let next = 0;
  for (const entry of pageEntries) {
    for (let own = inline[next]; own && !pageIds.has(own.id); own = inline[++next]) {
      if (!inlineIds.has(entry.id) && compareNewestFirst(entry, own) < 0) break;
      merged.set(own.id, own);
    }
    if (inline[next]?.id === entry.id) next += 1;
    merged.set(entry.id, entry);
  }
  for (const own of inline.slice(next)) if (!pageIds.has(own.id)) merged.set(own.id, own);
  return [...merged.values()];
}

// Hide by position after `startId` in the merged order, not by timestamp, so same-millisecond entries keep their order.
function visibleNewestFirst<E extends Entry>(
  props: Pick<EntryListProps<E>, 'pageEntries' | 'inline'>,
  startId: string | null,
): { merged: E[]; visible: E[] } {
  const merged = mergeEntries(props);
  if (startId === null) return { merged, visible: merged };
  const startIndex = merged.findIndex((entry) => entry.id === startId);
  const visible = startIndex === -1 ? merged : merged.slice(0, startIndex + 1);
  return { merged, visible };
}

type FirstRetryRefetch = NonNullable<EntryListProps<Entry>['query']>['refetch'];

type FirstRetry =
  | { status: 'running'; refetch: FirstRetryRefetch }
  | { status: 'succeeded'; refetch: FirstRetryRefetch; dataUpdatedAt: number }
  | { status: 'failed'; refetch: FirstRetryRefetch };

interface EntryListState {
  order: ReadingOrder;
  /** `answer-first`: earlier entries wait behind the control until it is pressed. Null once it was. */
  startId: string | null;
  /** Lifecycle of a first-page retry started by the top retry button. */
  firstRetry: FirstRetry | null;
}

interface Snapshot {
  /** The control that holds focus. */
  control: HTMLElement | undefined;
  isFirstPageRetry: boolean;
  oldestShown: Element | null;
  oldestTop: number;
}

function scrollerOf(element: Element): Element | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return element.ownerDocument.scrollingElement;
}

const STICKY_NOTICE_SELECTOR = '[data-voc-reread-notice]';
// Minimum visible slice (px) for a focused entry's focus ring and text to stay recognisable (WCAG 2.4.11).
const MIN_USABLE_VISIBLE_PX = 24;

function stickyOffsetOf(target: HTMLElement, scroller: Element): number {
  const page = target.closest('[data-platform-page]');
  // A scroll pane inside `[data-platform-page]` sits below the page head, so the page's offset does not cover it.
  if (page && !scroller.contains(page)) return 0;
  for (let node: HTMLElement | null = target; node; node = node.parentElement) {
    const raw = getComputedStyle(node).getPropertyValue('--page-sticky-offset').trim();
    if (raw) {
      const parsed = Number.parseFloat(raw);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    if (node === scroller) break;
  }
  return 0;
}

// Same `nearest` semantics as `@ap/components` `visibleArea.ts` (`nearestRevealDelta`): least movement to show `rect`
// within `band`, aligning a taller-than-band entry at the nearer edge.
function nearestRevealDelta(rect: { top: number; bottom: number }, band: { top: number; bottom: number }): number {
  if (band.top >= band.bottom) return 0;
  const above = rect.top - band.top;
  const below = rect.bottom - band.bottom;
  if (above < 0 && below < 0) return Math.max(above, below);
  if (below > 0 && above > 0) return Math.min(above, below);
  return 0;
}

// If no usable part of `target` is inside `scroller`'s visible band (below the page's sticky offset and any sticky
// re-read notice overlapping the visible top), scroll the least amount that shows it.
function revealIfHidden(target: HTMLElement, scroller: Element): void {
  const isDocScroller = scroller === target.ownerDocument.scrollingElement;
  const scrollerHeight = isDocScroller
    ? target.ownerDocument.defaultView?.innerHeight || scroller.clientHeight
    : scroller.clientHeight;
  if (scrollerHeight <= 0) return;
  const clientTop = !isDocScroller && scroller instanceof HTMLElement ? scroller.clientTop : 0;
  const scrollerTop = isDocScroller ? 0 : scroller.getBoundingClientRect().top + clientTop;
  const viewBottom = scrollerTop + scrollerHeight;
  let viewTop = scrollerTop + stickyOffsetOf(target, scroller);
  for (const notice of scroller.querySelectorAll(STICKY_NOTICE_SELECTOR)) {
    if (notice.contains(target)) continue;
    const noticeRect = notice.getBoundingClientRect();
    const noticeTop = noticeRect.top;
    const noticeBottom = noticeRect.bottom ?? noticeTop + (noticeRect.height ?? 0);
    if (noticeTop <= viewTop + 1 && noticeBottom > viewTop) viewTop = noticeBottom;
  }
  const viewHeight = viewBottom - viewTop;
  if (viewHeight <= 0) return;
  const rect = target.getBoundingClientRect();
  const top = rect.top;
  const bottom = rect.bottom ?? top + (rect.height ?? 0);
  const height = bottom - top;
  if (height <= 0) {
    if (bottom > viewTop && top < viewBottom) return;
  } else {
    const visible = Math.min(bottom, viewBottom) - Math.max(top, viewTop);
    if (visible >= Math.min(MIN_USABLE_VISIBLE_PX, height, viewHeight)) return;
  }
  const delta = nearestRevealDelta({ top, bottom }, { top: viewTop, bottom: viewBottom });
  if (delta !== 0) scroller.scrollTop += delta;
}

const BUSY_BUTTON_CLASS = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

// A class for getSnapshotBeforeUpdate: only there is it known, just before the control leaves the DOM, whether it
// still holds focus, which entry was the oldest and where it stood.
export class EntryList<E extends Entry> extends React.Component<EntryListProps<E>, EntryListState, Snapshot> {
  private readonly root = React.createRef<HTMLDivElement>();
  private readonly list = React.createRef<HTMLElement>();
  private readonly loadMore = React.createRef<HTMLButtonElement>();
  private readonly retryNextPage = React.createRef<HTMLButtonElement>();
  private readonly retryFirstPage = React.createRef<HTMLButtonElement>();

  private mounted = false;
  private firstRetryId = 0;
  private firstRetryRunning = false;
  private firstRetryShownBefore = new Set<string>();

  // The start stays where it was when the list opened: a newer answer joins at the end and hides nothing.
  override state: EntryListState = {
    order: this.props.order ?? 'newest-first',
    startId: this.props.order === 'answer-first' ? (mergeEntries(this.props).find(isStaffAnswer)?.id ?? null) : null,
    firstRetry: null,
  };

  override componentDidMount(): void {
    this.mounted = true;
  }

  override componentWillUnmount(): void {
    this.mounted = false;
    this.firstRetryId += 1;
    this.firstRetryRunning = false;
  }

  private isFirstRetryActive(): boolean {
    const { firstRetry } = this.state;
    return firstRetry !== null && this.props.query?.refetch === firstRetry.refetch;
  }

  private isFirstRetryArrived(): boolean {
    const { firstRetry } = this.state;
    const { query } = this.props;
    return (
      firstRetry !== null &&
      firstRetry.status === 'succeeded' &&
      query !== undefined &&
      query.refetch === firstRetry.refetch &&
      query.isSuccess &&
      query.dataUpdatedAt >= firstRetry.dataUpdatedAt
    );
  }

  private get answerFirst(): boolean {
    return this.state.order === 'answer-first';
  }

  private oldestShown(): Element | null {
    const list = this.list.current;
    return (this.answerFirst ? list?.firstElementChild : list?.lastElementChild) ?? null;
  }

  override getSnapshotBeforeUpdate(): Snapshot {
    const pagingControl = [this.loadMore.current, this.retryNextPage.current].find(
      (button) => button !== null && button.ownerDocument.activeElement === button,
    );
    const retryFirst = this.retryFirstPage.current;
    const retryFirstActive =
      pagingControl === undefined &&
      this.isFirstRetryArrived() &&
      retryFirst !== null &&
      retryFirst.ownerDocument.activeElement === retryFirst;
    const oldestShown = this.oldestShown();
    return {
      control: pagingControl ?? (retryFirstActive ? retryFirst : undefined),
      isFirstPageRetry: retryFirstActive,
      oldestShown,
      oldestTop: this.answerFirst ? (oldestShown?.getBoundingClientRect().top ?? 0) : 0,
    };
  }

  override componentDidUpdate(
    previousProps: EntryListProps<E>,
    previousState: EntryListState,
    { control, isFirstPageRetry, oldestShown, oldestTop }: Snapshot,
  ): void {
    const { firstRetry } = this.state;
    if (firstRetry !== null) {
      if (!this.isFirstRetryActive()) {
        this.firstRetryId += 1;
        this.firstRetryRunning = false;
        this.setState({ firstRetry: null });
      } else if (this.isFirstRetryArrived() || (firstRetry.status === 'failed' && !this.props.query?.isPending)) {
        this.setState({ firstRetry: null });
      } else if (firstRetry.status === 'running' && !this.props.query?.isSuccess) {
        this.firstRetryShownBefore = new Set(
          visibleNewestFirst(this.props, this.state.startId).visible.map((entry) => entry.id),
        );
      }
    }

    const { answerFirst } = this;
    const list = this.list.current;
    const addedAbove = answerFirst && oldestShown ? oldestShown.previousElementSibling : null;
    const controlLeft = control !== undefined && !control.isConnected;

    // Entries added above must not push down what the reader looks at. Browsers do not hold it at offset 0.
    const scroller = answerFirst && oldestShown?.isConnected ? scrollerOf(oldestShown) : null;
    if (scroller && oldestShown && (addedAbove || controlLeft)) {
      scroller.scrollTop += oldestShown.getBoundingClientRect().top - oldestTop;
    }

    if (control === undefined) return;

    // Ignore newly arrived entries above the first earlier visible entry still present; an older entry added between
    // shown ones still stands after it, and when no earlier entry remains the first newly arrived entry takes focus.
    const shownBefore = isFirstPageRetry
      ? this.firstRetryShownBefore
      : new Set(visibleNewestFirst(previousProps, previousState.startId).visible.map((entry) => entry.id));
    const currentVisible = visibleNewestFirst(this.props, this.state.startId).visible;
    const firstShown = currentVisible.findIndex((entry) => shownBefore.has(entry.id));
    const firstAddedIndex = currentVisible.findIndex(
      (entry, index) => index > firstShown && !shownBefore.has(entry.id),
    );
    const firstAddedElement =
      firstAddedIndex === -1
        ? null
        : (list?.children[answerFirst ? currentVisible.length - 1 - firstAddedIndex : firstAddedIndex] ?? null);
    const nextControl = isFirstPageRetry ? null : this.loadMore.current;

    const focusAndReveal = (target: HTMLElement, knownScroller?: Element | null): void => {
      target.focus({ preventScroll: true });
      const targetScroller = knownScroller ?? scrollerOf(target);
      if (targetScroller && target !== this.root.current) revealIfHidden(target, targetScroller);
    };

    if (!answerFirst) {
      if (!controlLeft) return;
      const target = nextControl ?? firstAddedElement ?? list?.lastElementChild ?? this.root.current;
      if (target instanceof HTMLElement) {
        if (isFirstPageRetry) focusAndReveal(target);
        else target.focus();
      }
      return;
    }

    // In `answer-first`, earlier entries appearing above push the control out of view, so move focus to the nearest
    // added entry even while the control remains.
    if (addedAbove instanceof HTMLElement) {
      focusAndReveal(addedAbove, scroller);
      return;
    }

    if (!controlLeft) return;
    const target = nextControl ?? firstAddedElement ?? this.oldestShown() ?? this.root.current;
    if (target instanceof HTMLElement) focusAndReveal(target, scroller);
  }

  private readonly showEarlier = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { merged, visible } = visibleNewestFirst(this.props, this.state.startId);
    if (visible.length === merged.length) return this.fetchNextPage(event);
    event.currentTarget.focus({ preventScroll: true });
    this.setState({ startId: null });
  };

  private readonly fetchNextPage = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { query } = this.props;
    if (!query || query.isFetchingNextPage) return;
    // Some browsers do not focus a clicked button; without focus the entries it loads could not take it over.
    event.currentTarget.focus({ preventScroll: true });
    this.setState({ startId: null });
    void query.fetchNextPage();
  };

  private readonly refetchFirstPage = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { query } = this.props;
    if (!query || this.firstRetryRunning || (this.isFirstRetryActive() && this.state.firstRetry?.status !== 'failed')) {
      return;
    }
    event.currentTarget.focus({ preventScroll: true });
    const attempt = ++this.firstRetryId;
    const { refetch } = query;
    this.firstRetryRunning = true;
    this.firstRetryShownBefore = new Set(
      visibleNewestFirst(this.props, this.state.startId).visible.map((entry) => entry.id),
    );
    this.setState({ firstRetry: { status: 'running', refetch } });
    void refetch({ throwOnError: true }).then(
      (result) => {
        if (!this.mounted || this.firstRetryId !== attempt || this.props.query?.refetch !== refetch) return;
        this.firstRetryRunning = false;
        this.setState({
          firstRetry: result.isSuccess
            ? { status: 'succeeded', refetch, dataUpdatedAt: result.dataUpdatedAt }
            : { status: 'failed', refetch },
        });
      },
      () => {
        if (!this.mounted || this.firstRetryId !== attempt || this.props.query?.refetch !== refetch) return;
        this.firstRetryRunning = false;
        this.setState({ firstRetry: { status: 'failed', refetch } });
      },
    );
  };

  private renderControl(hasHidden: boolean): React.ReactElement {
    const { query, hasMore = false } = this.props;
    const showLoadMore = hasHidden || (query?.data ? query.hasNextPage === true : hasMore);
    // `disabled` would drop focus while the page loads.
    const busy = query?.isFetchingNextPage || undefined;
    return (
      <>
        {showLoadMore && (
          <div className="flex justify-center py-2">
            <Button
              ref={this.loadMore}
              type="button"
              variant="ghost"
              size="sm"
              className={BUSY_BUTTON_CLASS}
              aria-disabled={busy}
              aria-busy={busy}
              onClick={this.showEarlier}
            >
              {busy ? '불러오는 중…' : '이전 항목 더보기'}
            </Button>
          </div>
        )}

        {query?.isFetchNextPageError && (
          <LoadFailure>
            <Button
              ref={this.retryNextPage}
              type="button"
              variant="ghost"
              size="sm"
              className={BUSY_BUTTON_CLASS}
              aria-disabled={busy}
              onClick={this.fetchNextPage}
            >
              다시 시도
            </Button>
          </LoadFailure>
        )}
      </>
    );
  }

  private renderList(entries: E[]): React.ReactElement {
    const { renderEntry, listClassName } = this.props;
    const items = entries.map((entry) => <React.Fragment key={entry.id}>{renderEntry(entry)}</React.Fragment>);
    return listClassName === undefined ? (
      <div ref={this.list as React.RefObject<HTMLDivElement | null>} className="flex flex-col">
        {items}
      </div>
    ) : (
      <ul ref={this.list as React.RefObject<HTMLUListElement | null>} className={listClassName}>
        {items}
      </ul>
    );
  }

  override render(): React.ReactElement {
    const { query } = this.props;
    const { answerFirst } = this;
    const { merged, visible } = visibleNewestFirst(this.props, this.state.startId);
    const entries = answerFirst ? [...visible].reverse() : visible;
    const control = this.renderControl(visible.length < merged.length);

    const { firstRetry } = this.state;
    const firstRetryActive = this.isFirstRetryActive();
    const firstRetryArrived = this.isFirstRetryArrived();
    const firstRetryBusy = firstRetryActive && !firstRetryArrived && firstRetry?.status !== 'failed';
    const firstRetryHolding = firstRetryBusy || (firstRetryActive && firstRetry?.status === 'failed' && Boolean(query?.isPending));
    const showFirstReadFailure =
      query !== undefined &&
      !query.isFetchNextPageError &&
      !firstRetryArrived &&
      (query.isError || firstRetryHolding);
    const retryingFirstPage = firstRetryBusy || undefined;

    return (
      <div ref={this.root} tabIndex={-1} className="flex flex-col outline-hidden">
        {showFirstReadFailure && (
          <LoadFailure>
            <Button
              ref={this.retryFirstPage}
              type="button"
              variant="ghost"
              size="sm"
              className={BUSY_BUTTON_CLASS}
              aria-disabled={retryingFirstPage}
              onClick={this.refetchFirstPage}
            >
              다시 시도
            </Button>
          </LoadFailure>
        )}

        {answerFirst && control}
        {entries.length === 0 ? <EmptyState size="sm" title="아직 대화가 없습니다." /> : this.renderList(entries)}
        {!answerFirst && control}
      </div>
    );
  }
}

export function ConversationEntries({
  actorNamesById,
  actorsById,
  actorDirectoryState,
  meActor,
  ...list
}: Omit<TimelineProps, 'vocId'> &
  Required<Pick<EntryListProps<ConversationEntry>, 'query' | 'pageEntries'>>): React.ReactElement {
  return (
    <EntryList
      {...list}
      renderEntry={(entry) => (
        <TimelineEntry
          entry={entry}
          actorDisplayName={actorNamesById?.get(entry.actor_id)}
          actor={actorsById?.get(entry.actor_id)}
          actorDirectoryState={actorDirectoryState}
          meActor={meActor}
        />
      )}
    />
  );
}

function LoadFailure({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div role="alert" className="flex items-center justify-center gap-2 py-2 text-sm text-text-muted">
      <span>대화를 불러오지 못했습니다.</span>
      {children}
    </div>
  );
}
