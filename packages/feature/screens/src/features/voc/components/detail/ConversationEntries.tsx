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

// The server's order is created_at, then id, both descending. It sorts by microseconds and answers in milliseconds, so
// this comparison knows it only for entries of different milliseconds. Ids compare by code unit, as uuids do there.
function compareNewestFirst(a: ConversationEntry, b: ConversationEntry): number {
  const byTime = Date.parse(b.created_at) - Date.parse(a.created_at);
  if (byTime !== 0) return byTime;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

// Both sources arrive in the server's order, each from its own moment, and either can be the fresher one. So each
// keeps its order, and the entries both hold tell where the others belong. Timestamps decide only between two entries
// that each source holds alone; if those share a millisecond with no common entry between them, nothing here can tell
// which is newer and the larger id goes first. An id in both keeps the page's copy.
function mergeEntries(pageEntries: ConversationEntry[], inline: ConversationEntry[]): ConversationEntry[] {
  const pageIds = new Set(pageEntries.map((entry) => entry.id));
  const inlineIds = new Set(inline.map((entry) => entry.id));
  const merged = new Map<string, ConversationEntry>();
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

const BUSY_BUTTON_CLASS = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

// A class for getSnapshotBeforeUpdate: only there is it known, just before the control leaves the DOM, whether it
// still holds focus.
export class ConversationEntries extends React.Component<ConversationEntriesProps, object, HTMLElement | null> {
  private readonly root = React.createRef<HTMLDivElement>();
  private readonly list = React.createRef<HTMLDivElement>();
  private readonly loadMore = React.createRef<HTMLButtonElement>();
  private readonly retryNextPage = React.createRef<HTMLButtonElement>();

  /** The control that holds focus. */
  override getSnapshotBeforeUpdate(): HTMLElement | null {
    const control = [this.loadMore.current, this.retryNextPage.current].find(
      (button) => button !== null && button.ownerDocument.activeElement === button,
    );
    return control ?? null;
  }

  override componentDidUpdate(previous: ConversationEntriesProps, _state: object, control: HTMLElement | null): void {
    if (control === null || control.isConnected) return;
    // A press asks for older entries, so ignore newly arrived entries above the first one already shown;
    // an older entry added between shown ones still stands after it, and an empty list takes the first added entry.
    const shownBefore = new Set(mergeEntries(previous.pageEntries, previous.inline).map((entry) => entry.id));
    const entries = mergeEntries(this.props.pageEntries, this.props.inline);
    const firstShown = entries.findIndex((entry) => shownBefore.has(entry.id));
    const firstAdded = entries.findIndex((entry, index) => index > firstShown && !shownBefore.has(entry.id));
    const list = this.list.current;
    const target = this.loadMore.current ?? list?.children[firstAdded] ?? list?.lastElementChild ?? this.root.current;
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
