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

import type { ConversationEntry, ConversationPage } from '@ap/feature-shared';
import { Button, EmptyState, SkeletonBlocks } from '@ap/ui';
import * as React from 'react';
import { useFocusHandOver } from '../../../../components/useFocusHandOver';
import type { ActorDirectoryState } from '../../../../lib/cross-system/actorDirectoryState';
import type { useVocConversation } from '../../hooks/useVocConversation';
import {
  type ScrollAnchor,
  captureScrollAnchors,
  revealDeltaIfHidden,
  scrollerOf,
  topInScrollView,
} from './conversationScroll';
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
  focusedEntry?: { element: Element; neighbors: Element[] };
  /** Visible entries (top to bottom) or the last entry when the whole list is above the view. */
  anchors: ScrollAnchor[];
}

interface ViewPosition {
  element: Element;
  scroller: Element | null;
  top: number;
}

type Press =
  | { kind: 'reveal' }
  | { kind: 'page'; lastPage: ConversationPage; errorUpdateCount: number };

type PendingPress = Press & { position: ViewPosition | null; moved: boolean };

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
  private pendingPress: PendingPress | null = null;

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

  private anchorsFor(props: EntryListProps<E>, state: EntryListState, scroller: Element | null): ScrollAnchor[] {
    const list = this.list.current;
    if (!list?.firstElementChild || !scroller) return [];
    const renderedIds = [...visibleNewestFirst(props, state.startId).visible].reverse().map((entry) => entry.id);
    return captureScrollAnchors(list, renderedIds, scroller);
  }

  private viewPosition(): ViewPosition | null {
    const source = this.list.current ?? this.root.current;
    if (!source) return null;
    const scroller = scrollerOf(source);
    const [anchor] = this.anchorsFor(this.props, this.state, scroller);
    // Below the viewport, the first row still moves with the view. An empty list uses the conversation root.
    const element = anchor?.element ?? this.list.current?.firstElementChild ?? source;
    return { element, scroller, top: topInScrollView(element, scroller) };
  }

  private pressArrived(previousState: EntryListState): boolean {
    const press = this.pendingPress;
    if (!press) return false;
    if (press.kind === 'reveal') {
      const revealed = previousState.startId !== null && this.state.startId === null;
      if (revealed) this.pendingPress = null;
      return revealed;
    }

    const { query } = this.props;
    const pages = query?.data?.pages ?? [];
    const index = pages.indexOf(press.lastPage);
    if (index === -1) {
      this.pendingPress = null;
      return false;
    }
    const arrived = index < pages.length - 1;
    // TanStack keeps the old error visible during a retry. Only a new next-page error ends this press.
    const failed = query?.isFetchNextPageError && query.errorUpdateCount !== press.errorUpdateCount;
    if (arrived || failed) this.pendingPress = null;
    return arrived;
  }

  override getSnapshotBeforeUpdate(previousProps: EntryListProps<E>, previousState: EntryListState): Snapshot {
    const control = [this.loadMore.current, this.retryNextPage.current].find(
      (button) => button !== null && button.ownerDocument.activeElement === button,
    );
    const list = this.list.current;
    const active = list?.ownerDocument.activeElement;
    const entries = active && list?.contains(active) ? Array.from(list.children) : [];
    const focusedIndex = active ? entries.findIndex((entry) => entry.contains(active)) : -1;
    const element = entries[focusedIndex];
    const focusedEntry = element && {
      element,
      neighbors: entries
        .map((entry, index) => ({ entry, distance: Math.abs(index - focusedIndex) }))
        .filter(({ distance }) => distance > 0)
        .sort((a, b) => a.distance - b.distance)
        .map(({ entry }) => entry),
    };
    const focus = { control: control ?? undefined, ...(focusedEntry && { focusedEntry }) };
    if (!this.runsOldToNew) {
      return { ...focus, anchors: [] };
    }
    const press = this.pendingPress;
    const position = press?.position;
    if (press && !press.moved && position) {
      press.moved = topInScrollView(position.element, position.scroller) !== position.top;
    }
    return {
      ...focus,
      anchors: this.anchorsFor(previousProps, previousState, list ? scrollerOf(list) : null),
    };
  }

  override componentDidUpdate(
    previousProps: EntryListProps<E>,
    previousState: EntryListState,
    { control, focusedEntry, anchors }: Snapshot,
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
        if (delta !== 0) scroller.scrollTop += delta;
      }
    }

    const press = this.pendingPress;
    const canReveal = this.pressArrived(previousState) && !press?.moved;
    const waiting = this.pendingPress;
    if (waiting && !waiting.moved) {
      // Measure after the list's changes and scroll correction so they never count as reader movement.
      const position = waiting.position;
      if (position?.element.isConnected) {
        position.top = topInScrollView(position.element, position.scroller);
      } else {
        waiting.position = this.viewPosition();
      }
    }

    if (focusedEntry && !focusedEntry.element.isConnected) {
      const doc = focusedEntry.element.ownerDocument;
      if (doc.activeElement !== doc.body) return;
      const target = focusedEntry.neighbors.find((entry) => entry.isConnected) ?? this.root.current;
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
      return;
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

    const oldestSurvivorIndex = currentVisible.map((entry) => shownBefore.has(entry.id)).lastIndexOf(true);
    const addedAbove =
      oldestSurvivorIndex !== -1 && oldestSurvivorIndex + 1 < currentVisible.length
        ? list?.children[currentVisible.length - 2 - oldestSurvivorIndex]
        : null;

    // A surviving control hands over only for its own arrival or reveal while the reader stayed put.
    // A removed control hands over to the nearest entry newly shown above, then to a surviving control or entry.
    if (!controlLeft && !(canReveal && addedAbove)) return;
    const target = addedAbove ?? this.loadMore.current ?? firstAddedElement ?? this.oldestShown() ?? this.root.current;
    if (!(target instanceof HTMLElement)) return;
    target.focus({ preventScroll: true });
    if (canReveal && target !== this.root.current) {
      const targetScroller = scroller ?? scrollerOf(target);
      const delta = targetScroller ? revealDeltaIfHidden(target, targetScroller) : 0;
      if (targetScroller && delta !== 0) targetScroller.scrollTop += delta;
    }
  }

  private readonly showEarlier = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { merged, visible } = visibleNewestFirst(this.props, this.state.startId);
    if (visible.length === merged.length) return this.fetchNextPage(event);
    event.currentTarget.focus({ preventScroll: true });
    this.pendingPress = { kind: 'reveal', position: this.viewPosition(), moved: false };
    this.setState({ startId: null });
  };

  private readonly fetchNextPage = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { query } = this.props;
    if (!query || query.isFetchingNextPage) return;
    // Some browsers do not focus a clicked button; without focus the entries it loads could not take it over.
    event.currentTarget.focus({ preventScroll: true });
    if (this.state.startId !== null) this.setState({ startId: null });
    const lastPage = query.data?.pages.at(-1);
    this.pendingPress =
      this.runsOldToNew && lastPage
        ? {
            kind: 'page',
            lastPage,
            errorUpdateCount: query.errorUpdateCount,
            position: this.viewPosition(),
            moved: false,
          }
        : null;
    void query.fetchNextPage();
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
          <LoadFailure listMovesFocus>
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
        <LoadFailure listMovesFocus>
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

const LEFT_TO_THE_LIST = () => null;

/** `listMovesFocus`: `EntryList` itself moves focus on from the next-page retry, so the notice must not move it first. */
function LoadFailure({
  listMovesFocus = false,
  children,
}: {
  listMovesFocus?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const ref = React.useRef<HTMLDivElement>(null);
  useFocusHandOver(ref, listMovesFocus ? LEFT_TO_THE_LIST : undefined);
  return (
    <div ref={ref} role="alert" className="flex items-center justify-center gap-2 py-2 text-sm text-text-muted">
      <span>대화를 불러오지 못했습니다.</span>
      {children}
    </div>
  );
}
