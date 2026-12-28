// EntryList — the one list every VOC conversation draws: merge, order, paging control and its focus.
// ConversationEntries is that list with the entries of the conversation timelines.
//
// The order and the place of the control are one decision: the control and the failure line of a next page stand at
// the old end of the list, where the earlier entries appear. Change both here or neither.
// - `newest-first`: the old end is the bottom.
// - `answer-first`: a reader's detail with a staff answer. The list starts at the newest answer and runs from older to
//   newer, so the last message stands next to the reply field; the control above it shows the loaded earlier entries
//   first and then reads pages.
// - `oldest-first`: the staff detail. Runs from older to newer like `answer-first`, but shows every loaded entry.
// Focus follows the SDK AuditTimeline, which reads audit events and so cannot draw these entries.

import type { ConversationEntry } from '@ap/feature-shared';
import { Button, EmptyState, SkeletonBlocks } from '@ap/ui';
import * as React from 'react';
import { useFocusHandOver } from '../../../../components/useFocusHandOver';
import type { ActorDirectoryState } from '../../../../lib/cross-system/actorDirectoryState';
import type { useVocConversation } from '../../hooks/useVocConversation';
import { type ScrollAnchor, captureScrollAnchors, revealDeltaIfHidden, scrollerOf } from './conversationScroll';
import { type TimelineActor, TimelineEntry } from './TimelineEntry';

export type ReadingOrder = 'newest-first' | 'answer-first' | 'oldest-first';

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

interface EntryListState {
  order: ReadingOrder;
  /** `answer-first`: earlier entries wait behind the control until it is pressed. Null once it was. */
  startId: string | null;
}

interface Snapshot {
  /** The control that holds focus. */
  control: HTMLElement | undefined;
  /** Visible entries (top to bottom) or the last entry when the whole list is above the view. */
  anchors: ScrollAnchor[];
}

interface PendingRequest {
  id: number;
  kind: 'reveal' | 'fetch';
  settled: boolean;
  userScrolled: boolean;
  scroller: Element | null;
  scrollTarget: EventTarget | null;
  lastScrollTop: number;
  refElement: Element | null;
  refTop: number;
  onScroll: (() => void) | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

function topChromeSignature<E extends Entry>(props: EntryListProps<E>, state: EntryListState): string {
  const { merged, visible } = visibleNewestFirst(props, state.startId);
  const hasHidden = visible.length < merged.length;
  const { query, hasMore = false } = props;
  const showLoadMore = hasHidden || (query?.data ? query.hasNextPage === true : hasMore);
  const firstError = Boolean(query?.isError && !query.isFetchNextPageError);
  const nextError = Boolean(query?.isFetchNextPageError);
  return `${Number(firstError)}${Number(showLoadMore)}${Number(nextError)}`;
}

const BUSY_BUTTON_CLASS = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

// A class for getSnapshotBeforeUpdate: only there is it known, just before the control leaves the DOM, whether it
// still holds focus and which visible entry (or last entry when the list is above view) to hold in place.
export class EntryList<E extends Entry> extends React.Component<EntryListProps<E>, EntryListState, Snapshot> {
  private readonly root = React.createRef<HTMLDivElement>();
  private readonly list = React.createRef<HTMLElement>();
  private readonly loadMore = React.createRef<HTMLButtonElement>();
  private readonly retryNextPage = React.createRef<HTMLButtonElement>();
  private pendingRequest: PendingRequest | null = null;
  private requestSeq = 0;
  private programmaticScrollTop: number | null = null;

  // The start stays where it was when the list opened: a newer answer joins at the end and hides nothing.
  override state: EntryListState = {
    order: this.props.order ?? 'newest-first',
    startId: this.props.order === 'answer-first' ? (mergeEntries(this.props).find(isStaffAnswer)?.id ?? null) : null,
  };

  /** The old end is the top: earlier entries, the control and the next-page failure stand above the list. */
  private get runsOldToNew(): boolean {
    return this.state.order !== 'newest-first';
  }

  private oldestShown(): Element | null {
    const list = this.list.current;
    return (this.runsOldToNew ? list?.firstElementChild : list?.lastElementChild) ?? null;
  }

  override componentWillUnmount(): void {
    this.clearPendingRequest();
  }

  private clearPendingRequest(): void {
    const req = this.pendingRequest;
    if (!req) return;
    if (req.scrollTarget && req.onScroll) {
      req.scrollTarget.removeEventListener('scroll', req.onScroll);
    }
    if (req.cleanupTimer !== null) {
      clearTimeout(req.cleanupTimer);
    }
    this.pendingRequest = null;
  }

  private scrollBy(scroller: Element, delta: number): void {
    if (delta === 0) return;
    scroller.scrollTop += delta;
    const nextScrollTop = scroller.scrollTop;
    this.programmaticScrollTop = nextScrollTop;
    if (this.pendingRequest && this.pendingRequest.scroller === scroller) {
      this.pendingRequest.lastScrollTop = nextScrollTop;
      if (this.pendingRequest.refElement?.isConnected) {
        this.pendingRequest.refTop = this.pendingRequest.refElement.getBoundingClientRect().top;
      }
    }
  }

  private startFetchRequest(query: NonNullable<EntryListProps<E>['query']>): void {
    this.clearPendingRequest();
    const id = ++this.requestSeq;
    const anchorSource = this.list.current ?? this.root.current;
    const scroller = anchorSource ? scrollerOf(anchorSource) : null;
    const refElement = this.list.current?.firstElementChild ?? null;
    const refTop = refElement ? refElement.getBoundingClientRect().top : 0;

    const request: PendingRequest = {
      id,
      kind: 'fetch',
      settled: false,
      userScrolled: false,
      scroller,
      scrollTarget: null,
      lastScrollTop: scroller?.scrollTop ?? 0,
      refElement,
      refTop,
      onScroll: null,
      cleanupTimer: null,
    };

    if (scroller) {
      const checkUserScroll = (): void => {
        if (this.pendingRequest?.id !== id || request.userScrolled) return;
        const currentScrollTop = scroller.scrollTop;
        if (this.programmaticScrollTop !== null && Math.abs(currentScrollTop - this.programmaticScrollTop) < 1) {
          this.programmaticScrollTop = null;
          request.lastScrollTop = currentScrollTop;
          if (request.refElement?.isConnected) {
            request.refTop = request.refElement.getBoundingClientRect().top;
          }
          return;
        }
        if (Math.abs(currentScrollTop - request.lastScrollTop) < 1) return;
        // Ignore layout shifts (e.g. browser scroll anchoring) that adjust scrollTop without moving the
        // reference entry's viewport position.
        if (request.refElement?.isConnected) {
          const rect = request.refElement.getBoundingClientRect();
          const top = rect.top;
          const height = (rect.bottom ?? top + (rect.height ?? 0)) - top;
          const hasLayout = height > 0 || top !== 0 || request.refTop !== 0;
          if (hasLayout && Math.abs(top - request.refTop) < 1) {
            request.lastScrollTop = currentScrollTop;
            return;
          }
        }
        request.userScrolled = true;
      };
      const scrollTarget: EventTarget =
        scroller === scroller.ownerDocument.scrollingElement ? scroller.ownerDocument : scroller;
      scrollTarget.addEventListener('scroll', checkUserScroll, { passive: true });
      request.scrollTarget = scrollTarget;
      request.onScroll = checkUserScroll;
    }

    this.pendingRequest = request;
    void Promise.resolve(query.fetchNextPage()).finally(() => {
      if (this.pendingRequest?.id !== id) return;
      request.settled = true;
      // Clear if no React commit follows (e.g. cancelled or no-op fetch) so the mark never leaks to a later read.
      request.cleanupTimer = setTimeout(() => {
        if (this.pendingRequest?.id === id) {
          this.clearPendingRequest();
        }
      }, 0);
    });
  }

  override getSnapshotBeforeUpdate(previousProps: EntryListProps<E>, previousState: EntryListState): Snapshot {
    const control = [this.loadMore.current, this.retryNextPage.current].find(
      (button) => button !== null && button.ownerDocument.activeElement === button,
    );
    if (!this.runsOldToNew) {
      return { control: control ?? undefined, anchors: [] };
    }
    if (this.pendingRequest && !this.pendingRequest.userScrolled && this.pendingRequest.onScroll) {
      this.pendingRequest.onScroll();
    }
    const list = this.list.current;
    if (!list || list.children.length === 0) {
      return { control: control ?? undefined, anchors: [] };
    }
    const scroller = scrollerOf(list);
    if (!scroller) {
      return { control: control ?? undefined, anchors: [] };
    }
    const previousVisible = visibleNewestFirst(previousProps, previousState.startId).visible;
    const renderedIds = [...previousVisible].reverse().map((entry) => entry.id);
    return {
      control: control ?? undefined,
      anchors: captureScrollAnchors(list, renderedIds, scroller),
    };
  }

  override componentDidUpdate(
    previousProps: EntryListProps<E>,
    previousState: EntryListState,
    { control, anchors }: Snapshot,
  ): void {
    const { runsOldToNew } = this;
    const list = this.list.current;
    const controlLeft = control !== undefined && !control.isConnected;
    const previousVisible = visibleNewestFirst(previousProps, previousState.startId).visible;
    const currentVisible = visibleNewestFirst(this.props, this.state.startId).visible;

    // Hold the topmost visible entry (or the last entry when the whole list sits above the view) through
    // inserts or chrome changes above it. Measuring the remaining viewport shift (`rect.top - anchor.top`)
    // avoids double correction if the browser already applied native scroll anchoring, and pure appends
    // cause no programmed scroll.
    const anchor = runsOldToNew ? anchors.find((candidate) => candidate.element.isConnected) : undefined;
    const scroller = anchor ? scrollerOf(anchor.element) : null;
    if (runsOldToNew && anchor && scroller) {
      const previousEntries = [...previousVisible].reverse();
      const currentEntries = [...currentVisible].reverse();
      const prevIdx = previousEntries.findIndex((entry) => entry.id === anchor.id);
      const currIdx = currentEntries.findIndex((entry) => entry.id === anchor.id);
      const entriesChangedAbove =
        prevIdx === -1 ||
        currIdx === -1 ||
        currIdx !== prevIdx ||
        previousEntries.slice(0, prevIdx).some((entry, index) => currentEntries[index]?.id !== entry.id);
      const chromeChangedAbove =
        controlLeft || topChromeSignature(previousProps, previousState) !== topChromeSignature(this.props, this.state);
      if (entriesChangedAbove || chromeChangedAbove) {
        const delta = anchor.element.getBoundingClientRect().top - anchor.top;
        this.scrollBy(scroller, delta);
      }
    }

    // Consume the user-initiated request mark when its update commits (including failed or cancelled requests)
    // so it never authorizes a later automatic read.
    let userInitiated = false;
    let userScrolled = false;
    const pending = this.pendingRequest;
    if (pending) {
      if (pending.kind === 'reveal') {
        userInitiated = true;
        userScrolled = pending.userScrolled;
        this.clearPendingRequest();
      } else {
        const isFetchingNext = Boolean(this.props.query?.isFetchingNextPage);
        const wasFetchingNext = Boolean(previousProps.query?.isFetchingNextPage);
        const isFetching = Boolean(this.props.query?.isFetching);
        const wasFetching = Boolean(previousProps.query?.isFetching);
        const finished = !isFetchingNext && (pending.settled || wasFetchingNext || (wasFetching && !isFetching));
        if (finished) {
          userInitiated = !this.props.query?.isFetchNextPageError;
          userScrolled = pending.userScrolled;
          this.clearPendingRequest();
        }
      }
    }

    if (control === undefined) return;

    // Ignore newly arrived entries above the first earlier visible entry still present; an older entry added between
    // shown ones still stands after it, and when no earlier entry remains the first newly arrived entry takes focus.
    const shownBefore = new Set(previousVisible.map((entry) => entry.id));
    const firstShown = currentVisible.findIndex((entry) => shownBefore.has(entry.id));
    const firstAddedIndex = currentVisible.findIndex(
      (entry, index) => index > firstShown && !shownBefore.has(entry.id),
    );
    const firstAddedElement =
      firstAddedIndex === -1
        ? null
        : (list?.children[runsOldToNew ? currentVisible.length - 1 - firstAddedIndex : firstAddedIndex] ?? null);

    if (!runsOldToNew) {
      if (!controlLeft) return;
      const target = this.loadMore.current ?? firstAddedElement ?? list?.lastElementChild ?? this.root.current;
      if (target instanceof HTMLElement) target.focus();
      return;
    }

    const previousOldest = previousVisible[previousVisible.length - 1];
    const previousOldestIndex = previousOldest
      ? currentVisible.findIndex((entry) => entry.id === previousOldest.id)
      : -1;
    const addedAbove =
      previousOldestIndex !== -1 && previousOldestIndex + 1 < currentVisible.length
        ? (list?.children[currentVisible.length - 1 - (previousOldestIndex + 1)] ?? null)
        : null;

    // Only a user-initiated paging request moves focus off a surviving control. If the person scrolled away while
    // waiting, their scroll wins: keep focus on a surviving control without scrolling, or hand focus to the
    // successor (nearest added entry when the control left) without scrolling.
    if (userInitiated && !userScrolled && addedAbove instanceof HTMLElement) {
      addedAbove.focus({ preventScroll: true });
      const targetScroller = scroller ?? scrollerOf(addedAbove);
      if (targetScroller) this.scrollBy(targetScroller, revealDeltaIfHidden(addedAbove, targetScroller));
      return;
    }

    if (!controlLeft) return;
    const target =
      this.loadMore.current ??
      (addedAbove instanceof HTMLElement ? addedAbove : null) ??
      firstAddedElement ??
      this.oldestShown() ??
      this.root.current;
    if (target instanceof HTMLElement) {
      target.focus({ preventScroll: true });
      if (userInitiated && !userScrolled && target !== this.root.current) {
        const targetScroller = scroller ?? scrollerOf(target);
        if (targetScroller) this.scrollBy(targetScroller, revealDeltaIfHidden(target, targetScroller));
      }
    }
  }

  private readonly showEarlier = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { merged, visible } = visibleNewestFirst(this.props, this.state.startId);
    if (visible.length === merged.length) return this.fetchNextPage(event);
    event.currentTarget.focus({ preventScroll: true });
    this.clearPendingRequest();
    this.pendingRequest = {
      id: ++this.requestSeq,
      kind: 'reveal',
      settled: true,
      userScrolled: false,
      scroller: null,
      scrollTarget: null,
      lastScrollTop: 0,
      refElement: null,
      refTop: 0,
      onScroll: null,
      cleanupTimer: null,
    };
    this.setState({ startId: null });
  };

  private readonly fetchNextPage = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { query } = this.props;
    if (!query || query.isFetchingNextPage) return;
    // Some browsers do not focus a clicked button; without focus the entries it loads could not take it over.
    event.currentTarget.focus({ preventScroll: true });
    if (this.state.startId !== null) this.setState({ startId: null });
    if (this.runsOldToNew) {
      this.startFetchRequest(query);
    } else {
      void query.fetchNextPage();
    }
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
    return (
      <EntryListBody listRef={this.list} listClassName={listClassName}>
        {items}
      </EntryListBody>
    );
  }

  override render(): React.ReactElement {
    const { query, hasMore = false } = this.props;
    const { runsOldToNew } = this;
    const { merged, visible } = visibleNewestFirst(this.props, this.state.startId);
    const entries = runsOldToNew ? [...visible].reverse() : visible;
    const hasHidden = visible.length < merged.length;
    const hasMorePages = query?.data ? query.hasNextPage === true : hasMore;
    const showLoadMore = hasHidden || hasMorePages;
    const busy = query?.isFetchingNextPage || undefined;

    let body: React.ReactElement;
    if (entries.length > 0) {
      // D1, D2, D3
      const control = this.renderControl(hasHidden);
      body = (
        <>
          {query?.isError && !query.isFetchNextPageError && (
            <LoadFailure>
              <Button type="button" variant="ghost" size="sm" onClick={() => void query.refetch()}>
                다시 시도
              </Button>
            </LoadFailure>
          )}
          {runsOldToNew && control}
          {this.renderList(entries)}
          {!runsOldToNew && control}
        </>
      );
    } else if (query?.isPending) {
      // D4: loading only — no paging control, no empty text, status outside busy region
      body = (
        <>
          <span role="status" className="sr-only">
            대화 불러오는 중
          </span>
          <div aria-busy="true" className="flex flex-col gap-3 py-3">
            <SkeletonBlocks
              blocks={[
                { kind: 'line', width: 'third' },
                { kind: 'body', size: 'compact', width: 'full' },
                { kind: 'line', width: 'half' },
                { kind: 'body', size: 'compact', width: 'full' },
              ]}
            />
          </div>
        </>
      );
    } else if (query?.isError) {
      // D5: failure line only — retry is fetchNextPage for a next-page error, else refetch
      body = query.isFetchNextPageError ? (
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
      ) : (
        <LoadFailure>
          <Button type="button" variant="ghost" size="sm" onClick={() => void query.refetch()}>
            다시 시도
          </Button>
        </LoadFailure>
      );
    } else if (query && showLoadMore) {
      // D6: no visible entries, success, more pages -> paging control only
      body = this.renderControl(false);
    } else {
      // D7: no entries, success and no more pages, or no query
      body = <EmptyState size="sm" title="아직 대화가 없습니다." />;
    }

    return (
      <div ref={this.root} tabIndex={-1} className="flex flex-col outline-hidden">
        {body}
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

function EntryListBody({
  listRef,
  listClassName,
  children,
}: {
  listRef: React.RefObject<HTMLElement | null>;
  listClassName?: string | undefined;
  children: React.ReactNode;
}): React.ReactElement {
  useFocusHandOver(listRef);
  return listClassName === undefined ? (
    <div ref={listRef as React.RefObject<HTMLDivElement | null>} className="flex flex-col">
      {children}
    </div>
  ) : (
    <ul ref={listRef as React.RefObject<HTMLUListElement | null>} className={listClassName}>
      {children}
    </ul>
  );
}

function LoadFailure({ children }: { children: React.ReactNode }): React.ReactElement {
  const ref = React.useRef<HTMLDivElement>(null);
  useFocusHandOver(ref);
  return (
    <div ref={ref} role="alert" className="flex items-center justify-center gap-2 py-2 text-sm text-text-muted">
      <span>대화를 불러오지 못했습니다.</span>
      {children}
    </div>
  );
}
