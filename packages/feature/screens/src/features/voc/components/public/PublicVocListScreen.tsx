// PublicVocListScreen — every VOC the actor may read, for the platform 소통 › VOC page (ADR-0110, prototype ② B).
//
// One query family, `GET /vocs/public`; the server decides which VOCs are in reach, so the screen never filters for
// permission. The host owns the URL: this screen takes the query and reports changes. Rows carry the public list
// fields only (display id, title, system, reporter-facing status, update time, own-VOC marker).

import { ListLoadMore } from '../../../../components/ListLoadMore';
import { ListStateMessage } from '../../../../components/ListStateMessage';
import { LIST_SEARCH_PLACEHOLDER } from '../../../../lib/copy/list-search';
import { SCOPE_SELECTOR_COPY } from '../../../../lib/copy/managed-system-scope';
import { VOC_LIST_LOAD_ERROR_LABELS, VOC_SEARCH_EMPTY_LABEL } from '../../../../lib/copy/voc';
import { fetchManagedSystems } from '../../../../lib/api/registry-reads';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { useCommittedSearchDraft } from '../../../../lib/useCommittedSearchDraft';
import { ReporterStatusBadge } from '../../../../ui/index';
import {
  Button, EmptyState, ListToolbar, SearchInput, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  RowSelectionBar, ToggleGroup, ToggleGroupItem, cn,
  isFocusUnclaimed,
} from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useContentInfiniteQuery, useContentQuery } from '../../../../lib/query/use-read';
import * as React from 'react';
import { isFinalAnswer, withdrawAnswers } from '../../../../lib/query/refused-read';
import { PUBLIC_VOC_PAGES_KEY, publicVocListsRefusedWith } from '../../hooks/publicVocRefusal';
import { fetchPublicVocPage } from './public-voc-api';
import { PUBLIC_VOC_QUERY_MAX, type PublicVocQuery } from './public-voc-query';

const ALL_SYSTEMS = '__all__';
const SKELETON_KEYS = ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7'];

/** Where focus goes when the screen mounts: a toolbar control, or the list region itself. */
export type PublicVocInitialFocus = 'q' | 'mine' | 'system' | 'list';

export interface PublicVocListScreenProps {
  query: PublicVocQuery;
  initialFocus?: PublicVocInitialFocus | undefined;
  onInitialFocusClaimed?: (() => void) | undefined;
  onQueryChange: (patch: Partial<PublicVocQuery>) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/**
 * One quiet item of a row: it wraps as a whole, never breaks inside, and is cut only when it alone is wider than the line.
 * Its separator stands in the gap before it (same 15 px), so the line's `overflow-x-clip` hides the one that starts a line.
 */
function RowMeta({ title, className, children }: {
  title?: string; className?: string; children: React.ReactNode;
}): React.ReactElement {
  return (
    <span className="relative flex min-w-0 max-w-full">
      <span aria-hidden="true" className="row-meta absolute right-full w-3.75 text-center">·</span>
      <span title={title} className={cn('row-meta truncate', className)}>{children}</span>
    </span>
  );
}

export function PublicVocListScreen({
  query, onQueryChange, initialFocus, onInitialFocusClaimed, selectedId, onSelect,
}: PublicVocListScreenProps): React.ReactElement {
  const { q, mine, systemId } = query;
  const client = useQueryClient();
  const queryKey = [...PUBLIC_VOC_PAGES_KEY, { q, mine, systemId }] as const;
  // The cursor never enters the URL or the key; any key change restarts at page one.
  const list = useContentInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      withdrawAnswers(
        () => fetchPublicVocPage({ q, mine, systemId }, { signal, cursor: pageParam }),
        (error) => publicVocListsRefusedWith(client, queryKey, error, signal),
      ),
    getNextPageParam: (last) => (last.page.has_more ? last.page.cursor : undefined),
    staleTime: 30_000,
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
  });
  const systems = useContentQuery({
    queryKey: ['managed-systems', { includeArchived: false }],
    queryFn: ({ signal }) => fetchManagedSystems({ includeArchived: false, signal }),
  });
  const items = React.useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const error = list.isFetchNextPageError && items.length > 0 ? null : (list.nextPageError ?? list.error);
  const retryNextPageOnly = items.length === 0 && list.hasNextPage && list.isFetchNextPageError;

  const writeSearch = React.useCallback((draft: string): boolean | undefined => {
    if (draft.length > PUBLIC_VOC_QUERY_MAX) return false;
    onQueryChange({ q: draft });
    return undefined;
  }, [onQueryChange]);
  const { draft, setDraft, commit } = useCommittedSearchDraft({ committed: q, write: writeSearch });

  const sectionRef = React.useRef<HTMLElement>(null);
  const listBodyRef = React.useRef<HTMLDivElement>(null);
  const loadMoreButtonRef = React.useRef<HTMLButtonElement>(null);
  const focusInListBody = React.useRef(false);
  const loadMoreFocusRef = React.useRef<{ key: string; pageCount: number; scrollTop: number } | null>(null);
  const claimedFocus = React.useRef(initialFocus);
  const queryKeyId = JSON.stringify([q, mine, systemId]);
  React.useEffect(() => {
    const section = sectionRef.current;
    const claimed = claimedFocus.current;
    if (section === null || claimed === undefined) return;
    const target = claimed === 'list' ? section
      : section.querySelector<HTMLElement>(`[data-public-voc-control="${claimed}"] input, [data-public-voc-control="${claimed}"] button`);
    claimedFocus.current = undefined;
    target?.focus();
    onInitialFocusClaimed?.();
  }, [onInitialFocusClaimed]);
  React.useLayoutEffect(() => {
    if (!focusInListBody.current) return;
    if (listBodyRef.current?.contains(document.activeElement)) return;
    focusInListBody.current = false;
    if (isFocusUnclaimed()) {
      sectionRef.current?.focus();
    }
  });

  const systemItems = systems.data?.items ?? [];
  const knownSystem = systemId === null || systemItems.some((system) => system.id === systemId);
  const filtered = q !== '' || mine || systemId !== null;
  // A query that is still pending (including paused offline) is never an empty result.
  const loading = list.isPending && list.fetchStatus !== 'paused';
  const offline = list.isPending && list.fetchStatus === 'paused';
  const showEmptyError = (error !== null || offline) && items.length === 0;
  const showLoadMore = list.hasNextPage && !showEmptyError;

  React.useLayoutEffect(() => {
    if (loadMoreFocusRef.current === null) return;
    if (loadMoreFocusRef.current.key !== queryKeyId || document.activeElement !== sectionRef.current) {
      loadMoreFocusRef.current = null;
      return;
    }
    if (list.fetchStatus !== 'idle') return;
    const pending = loadMoreFocusRef.current;
    loadMoreFocusRef.current = null;
    if (list.isFetchNextPageError && showLoadMore) {
      loadMoreButtonRef.current?.focus({ preventScroll: true });
      return;
    }
    // Only a page added since the press counts: a re-read that took the request's place can bring rows new on an earlier page.
    const pages = list.data?.pages ?? [];
    if (pages.length <= pending.pageCount) return;
    const firstNewIndex = pages.slice(0, pending.pageCount).reduce((count, page) => count + page.items.length, 0);
    const row = listBodyRef.current?.querySelectorAll<HTMLButtonElement>('[data-list-row]')[firstNewIndex];
    if ((listBodyRef.current?.scrollTop ?? 0) !== pending.scrollTop) {
      row?.focus({ preventScroll: true });
    } else {
      row?.focus();
    }
  }, [list.fetchStatus, list.isFetchNextPageError, showLoadMore, list.data, queryKeyId]);

  let body: React.ReactNode;
  if (loading && items.length === 0) {
    body = <div aria-busy="true">{SKELETON_KEYS.map((key) => <div key={key} className="h-18 border-b border-border-subtle" />)}</div>;
  } else if (showEmptyError) {
    body = (
      <div role="alert">
        <EmptyState title={VOC_LIST_LOAD_ERROR_LABELS.title} body={offline ? '연결을 확인한 뒤 다시 시도해 주세요.' : VOC_LIST_LOAD_ERROR_LABELS.body}
          action={
            <Button type="button" disabled={list.isFetching} onClick={() => {
              sectionRef.current?.focus();
              void (retryNextPageOnly ? list.fetchNextPage() : list.refetch());
            }}>{VOC_LIST_LOAD_ERROR_LABELS.retry}</Button>
          } />
      </div>
    );
  } else if (items.length === 0) {
    // Pages and cursor are kept: do not claim the list is empty while offering «더 불러오기».
    body = list.hasNextPage ? null
      : q !== '' ? <ListStateMessage variant="empty" title={VOC_SEARCH_EMPTY_LABEL} />
      : filtered ? <ListStateMessage variant="filtered" title="조건에 맞는 VOC가 없습니다" />
      : <ListStateMessage variant="empty" title="볼 수 있는 VOC가 없습니다" />;
  } else {
    body = (
      <ul>
        {items.map((voc) => (
          <li key={voc.id}>
            <button type="button" aria-current={selectedId === voc.id ? 'true' : undefined} data-list-row="" data-selected={selectedId === voc.id ? '' : undefined} onClick={() => { onSelect(voc.id); }}
              className={cn('group/public-voc-row relative flex w-full flex-col gap-1 border-b border-border-subtle px-4 py-3 text-left focus-visible:-outline-offset-2',
                selectedId === voc.id ? 'bg-surface-row-selected' : 'hover:bg-surface-row-hover')}>
              {selectedId === voc.id && <RowSelectionBar data-testid="public-voc-row-selected-bar" />}
              <span title={voc.title} className="line-clamp-2 w-full min-w-0 wrap-anywhere text-sm font-medium text-text-primary">{voc.title}</span>
              <span className="flex w-full min-w-0 items-start gap-2">
                {/* The widest badge, «담당자 배정됨», measures 95 px in this 96 px place, so the text beside it starts at one x in every row. */}
                <span className="flex w-24 shrink-0"><ReporterStatusBadge status={voc.reporter_facing_status} className="whitespace-nowrap" /></span>
                {/* pt-1 is the badge's own top padding: the first line sits level with the status label. */}
                <span className="flex min-w-0 flex-1 flex-wrap gap-x-3.75 gap-y-0.5 overflow-x-clip pt-1 text-xs">
                  <RowMeta title={voc.display_id} className="font-mono">{voc.display_id}</RowMeta>
                  <RowMeta title={voc.managed_system.name}>{voc.managed_system.name}</RowMeta>
                  {voc.mine && <RowMeta>내가 등록</RowMeta>}
                  <RowMeta><FeatureTimestamp at={voc.updated_at} notation="list" /></RowMeta>
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section ref={sectionRef} aria-label="VOC 목록" tabIndex={-1} className="flex h-full min-h-0 flex-col focus-visible:-outline-offset-2">
      {/* At 36rem of toolbar content width, the filter pair leaves room for search beside it. */}
      <ListToolbar
        className="@container [&>[data-list-toolbar-actions]]:w-full [&>[data-list-toolbar-actions]]:py-0"
        action={
          <div className="flex w-full flex-wrap items-center gap-x-2">
            <div className="flex min-h-toolbar shrink-0 items-center gap-2" data-public-voc-filters>
              <div className="contents" data-public-voc-control="mine">
                <ToggleGroup type="single" appearance="filter" size="sm" aria-label="범위" value={mine ? 'mine' : 'all'}
                  onValueChange={(value) => { if (value !== '') onQueryChange({ mine: value === 'mine' }); }}>
                  <ToggleGroupItem value="all" appearance="selected-filter">전체</ToggleGroupItem>
                  <ToggleGroupItem value="mine" appearance="selected-filter">내가 등록한</ToggleGroupItem>
                </ToggleGroup>
              </div>
              <div className="contents" data-public-voc-control="system">
                <Select value={systemId ?? ALL_SYSTEMS} onValueChange={(value) => { onQueryChange({ systemId: value === ALL_SYSTEMS ? null : value }); }}>
                  <SelectTrigger className="w-28 shrink-0 [&>svg]:shrink-0" aria-label="시스템" disabled={systems.isError} aria-busy={systems.isPending || undefined}><span className="min-w-0 flex-1 truncate text-left"><SelectValue /></span></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_SYSTEMS}>{SCOPE_SELECTOR_COPY.allLabel}</SelectItem>
                    {!knownSystem && systemId !== null && <SelectItem value={systemId}>선택한 시스템</SelectItem>}
                    {systemItems.map((system) => <SelectItem key={system.id} value={system.id}>{system.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex min-h-toolbar w-full min-w-0 items-center @xl:w-auto @xl:flex-1" data-public-voc-control="q">
              <SearchInput size="default" className="w-full" placeholder={LIST_SEARCH_PLACEHOLDER} value={draft} onValueChange={setDraft} onCommit={commit} />
            </div>
            {systems.isError && (
              <span role="alert" className="flex min-h-toolbar w-full flex-wrap items-center gap-1 text-xs text-text-danger">
                시스템 목록을 불러오지 못했습니다
                <Button type="button" size="sm" variant="secondary" onClick={() => { void systems.refetch(); }}>다시 시도</Button>
              </span>
            )}
          </div>
        }
      />
      <div
        ref={listBodyRef}
        data-testid="public-voc-list-scroll"
        className="min-h-0 flex-1 overflow-y-auto"
        onFocus={() => { focusInListBody.current = true; }}
        onBlur={(event) => {
          if (!listBodyRef.current?.contains(event.relatedTarget)) focusInListBody.current = false;
        }}
      >
        {body}
        <ListLoadMore
          buttonRef={loadMoreButtonRef}
          hasMore={showLoadMore}
          loadingMore={list.isFetchingNextPage}
          failed={list.isFetchNextPageError}
          onLoadMore={() => {
            if (loadMoreButtonRef.current !== null && document.activeElement === loadMoreButtonRef.current) {
              loadMoreFocusRef.current = {
                key: queryKeyId,
                pageCount: list.data?.pages.length ?? 0,
                scrollTop: listBodyRef.current?.scrollTop ?? 0,
              };
              sectionRef.current?.focus({ preventScroll: true });
            }
            void list.fetchNextPage();
          }}
        />
      </div>
    </section>
  );
}
