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

type Entry = Pick<ConversationEntry, 'id' | 'kind' | 'created_at'>;

const isStaffAnswer = (entry: Entry): boolean => entry.kind === 'public_update';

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

// The server's order: created_at, then id, both descending. Ids compare by code unit, as the database compares uuids.
function compareNewestFirst(a: Entry, b: Entry): number {
  const byTime = Date.parse(b.created_at) - Date.parse(a.created_at);
  if (byTime !== 0) return byTime;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

// Either source can be the fresher one (the detail after a post, the pages after a re-read), so position in the
// sources says nothing about order. An id in both keeps the page's copy.
function mergeEntries<E extends Entry>({ pageEntries = [], inline }: EntryListProps<E>): E[] {
  const seenIds = new Set<string>();
  return [...pageEntries, ...inline]
    .filter((entry) => {
      if (seenIds.has(entry.id)) return false;
      seenIds.add(entry.id);
      return true;
    })
    .sort(compareNewestFirst);
}

interface EntryListState {
  order: ReadingOrder;
  /** `answer-first`: earlier entries wait behind the control until it is pressed. Null once it was. */
  start: Entry | null;
}

interface Snapshot {
  /** The control that holds focus. */
  control: HTMLElement | undefined;
  oldestShown: Element | null;
  oldestTop: number;
}

function scrollerOf(element: Element): Element | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return element.ownerDocument.scrollingElement;
}

const BUSY_BUTTON_CLASS = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

// A class for getSnapshotBeforeUpdate: only there is it known, just before the control leaves the DOM, whether it
// still holds focus, which entry was the oldest and where it stood.
export class EntryList<E extends Entry> extends React.Component<EntryListProps<E>, EntryListState, Snapshot> {
  private readonly root = React.createRef<HTMLDivElement>();
  private readonly list = React.createRef<HTMLElement>();
  private readonly loadMore = React.createRef<HTMLButtonElement>();
  private readonly retryNextPage = React.createRef<HTMLButtonElement>();

  // The start stays where it was when the list opened: a newer answer joins at the end and hides nothing.
  override state: EntryListState = {
    order: this.props.order ?? 'newest-first',
    start: this.props.order === 'answer-first' ? (mergeEntries(this.props).find(isStaffAnswer) ?? null) : null,
  };

  private get answerFirst(): boolean {
    return this.state.order === 'answer-first';
  }

  private oldestShown(): Element | null {
    const list = this.list.current;
    return (this.answerFirst ? list?.firstElementChild : list?.lastElementChild) ?? null;
  }

  override getSnapshotBeforeUpdate(): Snapshot {
    const control = [this.loadMore.current, this.retryNextPage.current].find(
      (button) => button !== null && button.ownerDocument.activeElement === button,
    );
    const oldestShown = this.oldestShown();
    return {
      control: control ?? undefined,
      oldestShown,
      oldestTop: this.answerFirst ? (oldestShown?.getBoundingClientRect().top ?? 0) : 0,
    };
  }

  override componentDidUpdate(
    _props: EntryListProps<E>,
    _state: EntryListState,
    { control, oldestShown, oldestTop }: Snapshot,
  ): void {
    const { answerFirst } = this;
    // Of the entries this update added at the old end, the one nearest to those already shown.
    const nearestAdded = oldestShown
      ? answerFirst
        ? oldestShown.previousElementSibling
        : oldestShown.nextElementSibling
      : this.list.current?.firstElementChild;
    const controlLeft = control !== undefined && !control.isConnected;

    // Entries added above must not push down what the reader looks at. Browsers do not hold it at offset 0.
    if (answerFirst && oldestShown?.isConnected && (nearestAdded || controlLeft)) {
      const scroller = scrollerOf(oldestShown);
      if (scroller) scroller.scrollTop += oldestShown.getBoundingClientRect().top - oldestTop;
    }

    if (!controlLeft) return;
    const target = this.loadMore.current ?? nearestAdded ?? this.oldestShown() ?? this.root.current;
    if (target instanceof HTMLElement) target.focus({ preventScroll: answerFirst });
  }

  private readonly showEarlier = (event: React.MouseEvent<HTMLButtonElement>): void => {
    if (!mergeEntries(this.props).some((entry) => this.isHidden(entry))) return this.fetchNextPage(event);
    event.currentTarget.focus({ preventScroll: true });
    this.setState({ start: null });
  };

  private readonly fetchNextPage = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { query } = this.props;
    if (!query || query.isFetchingNextPage) return;
    // Some browsers do not focus a clicked button; without focus the entries it loads could not take it over.
    event.currentTarget.focus({ preventScroll: true });
    this.setState({ start: null });
    void query.fetchNextPage();
  };

  private isHidden(entry: E): boolean {
    const { start } = this.state;
    return start !== null && compareNewestFirst(entry, start) > 0;
  }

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
    const merged = mergeEntries(this.props);
    const entries = merged.filter((entry) => !this.isHidden(entry));
    if (answerFirst) entries.reverse();
    const control = this.renderControl(entries.length < merged.length);

    return (
      <div ref={this.root} tabIndex={-1} className="flex flex-col outline-hidden">
        {query?.isError && !query.isFetchNextPageError && (
          <LoadFailure>
            <Button type="button" variant="ghost" size="sm" onClick={() => void query.refetch()}>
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
