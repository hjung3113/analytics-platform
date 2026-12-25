// ConversationEntries — the one list both conversation timelines draw: merge, order, paging control and its focus.
//
// The order and the place of the control are one decision: newest first, so the control and the failure line of a
// next page stand after the oldest entry, where the loaded entries appear. Change both here or neither.
// Focus follows the SDK AuditTimeline, which reads audit events and so cannot draw these entries.

import type { ConversationEntry } from '@ap/feature-shared';
import { Button, EmptyState } from '@ap/ui';
import * as React from 'react';
import type { ActorDirectoryState } from '../../../../lib/cross-system/actorDirectoryState';
import type { useVocConversation } from '../../hooks/useVocConversation';
import { type TimelineActor, TimelineEntry } from './TimelineEntry';

export interface TimelineProps {
  vocId: string;
  inline: ConversationEntry[];
  hasMore: boolean;
  actorNamesById?: ReadonlyMap<string, string> | undefined;
  actorsById?: ReadonlyMap<string, TimelineActor> | undefined;
  actorDirectoryState?: ActorDirectoryState | undefined;
  meActor?: { id: string; display_name: string; email?: string | null | undefined } | null | undefined;
}

interface ConversationEntriesProps extends Omit<TimelineProps, 'vocId'> {
  query: ReturnType<typeof useVocConversation>;
  /** Entries of the loaded pages that belong to this timeline; `inline` comes filtered from the caller. */
  pageEntries: ConversationEntry[];
}

// The server's order: created_at, then id, both descending. Ids compare by code unit, as the database compares uuids.
function compareNewestFirst(a: ConversationEntry, b: ConversationEntry): number {
  const byTime = Date.parse(b.created_at) - Date.parse(a.created_at);
  if (byTime !== 0) return byTime;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

// Either source can be the fresher one (the detail after a post, the pages after a re-read), so position in the
// sources says nothing about order. An id in both keeps the page's copy.
function mergeEntries(pageEntries: ConversationEntry[], inline: ConversationEntry[]): ConversationEntry[] {
  const seenIds = new Set<string>();
  return [...pageEntries, ...inline]
    .filter((entry) => {
      if (seenIds.has(entry.id)) return false;
      seenIds.add(entry.id);
      return true;
    })
    .sort(compareNewestFirst);
}

interface FocusSnapshot {
  control: HTMLElement;
  oldestShown: Element | null;
}

const BUSY_BUTTON_CLASS = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

// A class for getSnapshotBeforeUpdate: only there is it known, just before the control leaves the DOM, whether it
// still holds focus and which entry was the oldest.
export class ConversationEntries extends React.Component<ConversationEntriesProps, object, FocusSnapshot | null> {
  private readonly root = React.createRef<HTMLDivElement>();
  private readonly list = React.createRef<HTMLDivElement>();
  private readonly loadMore = React.createRef<HTMLButtonElement>();
  private readonly retryNextPage = React.createRef<HTMLButtonElement>();

  override getSnapshotBeforeUpdate(): FocusSnapshot | null {
    const control = [this.loadMore.current, this.retryNextPage.current].find(
      (button) => button !== null && button.ownerDocument.activeElement === button,
    );
    return control ? { control, oldestShown: this.list.current?.lastElementChild ?? null } : null;
  }

  override componentDidUpdate(_props: ConversationEntriesProps, _state: object, snapshot: FocusSnapshot | null): void {
    if (snapshot === null || snapshot.control.isConnected) return;
    const { oldestShown } = snapshot;
    const list = this.list.current;
    const firstAdded = oldestShown ? oldestShown.nextElementSibling : list?.firstElementChild;
    const target = this.loadMore.current ?? firstAdded ?? list?.lastElementChild ?? this.root.current;
    if (target instanceof HTMLElement) target.focus();
  }

  private readonly fetchNextPage = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const { query } = this.props;
    if (query.isFetchingNextPage) return;
    // Some browsers do not focus a clicked button; without focus the entries it loads could not take it over.
    event.currentTarget.focus({ preventScroll: true });
    void query.fetchNextPage();
  };

  override render(): React.ReactElement {
    const { query, pageEntries, inline, hasMore, actorNamesById, actorsById, actorDirectoryState, meActor } = this.props;
    const entries = mergeEntries(pageEntries, inline);
    const showLoadMore = query.data ? query.hasNextPage === true : hasMore;
    // `disabled` would drop focus while the page loads.
    const busy = query.isFetchingNextPage || undefined;

    return (
      <div ref={this.root} tabIndex={-1} className="flex flex-col outline-hidden">
        {query.isError && !query.isFetchNextPageError && (
          <LoadFailure>
            <Button type="button" variant="ghost" size="sm" onClick={() => void query.refetch()}>
              다시 시도
            </Button>
          </LoadFailure>
        )}

        {entries.length === 0 ? (
          <EmptyState size="sm" title="아직 대화가 없습니다." />
        ) : (
          <div ref={this.list} className="flex flex-col">
            {entries.map((entry) => (
              <TimelineEntry
                key={entry.id}
                entry={entry}
                actorDisplayName={actorNamesById?.get(entry.actor_id)}
                actor={actorsById?.get(entry.actor_id)}
                actorDirectoryState={actorDirectoryState}
                meActor={meActor}
              />
            ))}
          </div>
        )}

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
              onClick={this.fetchNextPage}
            >
              {busy ? '불러오는 중…' : '이전 항목 더보기'}
            </Button>
          </div>
        )}

        {query.isFetchNextPageError && (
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
      </div>
    );
  }
}

function LoadFailure({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div role="alert" className="flex items-center justify-center gap-2 py-2 text-sm text-text-muted">
      <span>대화를 불러오지 못했습니다.</span>
      {children}
    </div>
  );
}
