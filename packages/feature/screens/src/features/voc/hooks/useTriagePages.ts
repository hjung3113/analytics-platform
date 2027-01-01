import { type InfiniteData, hashKey, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useVocListRemovalRevision } from '../../../lib/cross-system/vocListRemoval';
import { isFinalAnswer } from '../../../lib/query/refused-read';
import { vocListPagesKey } from '../lib/voc-list-pages-cache';
import { type UseVocListParams, type VocListPage, fetchVocListPage } from './vocListTransport';
import { VOC_PAGE_SIZE } from './useVocListPages';
import { readVocList, useVocListRefusalEpoch } from './withdrawVocLists';

type ChainData = InfiniteData<VocListPage, string | undefined>;
/** The scope is the Managed System, tab and filters; the pin is sent on read and never keys the chain. */
export type UseTriagePagesParams = Pick<UseVocListParams, 'managedSystemId' | 'tab' | 'filters' | 'pinVocId' | 'enabled'> & {
  view: 'triage';
};

/** The cursor of the page after `page`; a page without paging metadata ends the list, as the first page's own read did. */
const nextCursor = (page: VocListPage) => (page.page?.has_more ? page.page?.cursor : undefined);

/**
 * Triage queue: one cursor chain per scope (Managed System, tab, filters). The reader's `depth`
 * is the only local state: More increments it, a scope change (including returning to an earlier
 * scope) and a refusal reset it to 1, and re-reads or pin changes keep it. The pin is read when
 * sent and never splits the cache; selecting a loaded row sends nothing.
 */
export function useTriagePages({ managedSystemId, tab, filters, pinVocId, enabled }: UseTriagePagesParams) {
  const client = useQueryClient();
  const refusalEpoch = useVocListRefusalEpoch(client, 'triage');
  useVocListRemovalRevision(client, 'triage');
  const queryKey = [...vocListPagesKey('triage'), { managedSystemId, tab, filters }] as const;
  const scope = hashKey(queryKey);
  const [visit, setVisit] = useState({ scope, refusalEpoch, depth: 1 });
  const depth = visit.scope === scope && visit.refusalEpoch === refusalEpoch ? visit.depth : 1;
  if (visit.scope !== scope || visit.refusalEpoch !== refusalEpoch) {
    setVisit({ scope, refusalEpoch, depth: 1 });
  }
  const pinRef = useRef(pinVocId);
  const askedPinRef = useRef<{ scope: string; pin: string } | null>(null);
  const queryKeyRef = useRef(queryKey);
  useLayoutEffect(() => {
    pinRef.current = pinVocId;
    queryKeyRef.current = queryKey;
    if (askedPinRef.current?.scope !== scope) askedPinRef.current = null;
  });
  // Returning to a cached scope resets its visit to page one so an invalidated replay stays at depth 1.
  useLayoutEffect(() => {
    const cached = client.getQueryCache().find<ChainData>({ queryKey: queryKeyRef.current, exact: true });
    if (cached?.state.data && cached.state.data.pages.length > 1) {
      const wasInvalidated = cached.state.isInvalidated;
      cached.setData(
        { pages: cached.state.data.pages.slice(0, 1), pageParams: cached.state.data.pageParams.slice(0, 1) },
        { updatedAt: cached.state.dataUpdatedAt, manual: true },
      );
      if (wasInvalidated) cached.setState({ isInvalidated: true });
    }
  }, [client, scope]);

  const list = useInfiniteQuery({
    queryKey,
    enabled: enabled !== false,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam, queryKey: activeKey }) =>
      readVocList({ client, family: 'triage', queryKey: activeKey, signal }, () =>
        fetchVocListPage(
          {
            view: 'triage', managedSystemId, tab, filters,
            pinVocId: pageParam === undefined ? (() => {
              if (pinRef.current !== undefined) askedPinRef.current = { scope, pin: pinRef.current };
              return pinRef.current;
            })() : undefined,
            limit: pageParam === undefined ? undefined : VOC_PAGE_SIZE,
            q: undefined, sort: undefined,
          },
          { signal, cursor: pageParam },
        )),
    getNextPageParam: nextCursor,
    staleTime: 30_000,
    retry: (failureCount, error) => {
      if (isFinalAnswer(error)) return false;
      const active = client.getQueryCache().get(scope);
      // A next-page fetch (manual or automatic) makes one attempt on 503 (C9).
      if (active?.state.fetchMeta?.fetchMore !== undefined) return false;
      return failureCount < 1;
    },
  });

  const allPages = list.data?.pages ?? [];
  const visiblePages = allPages.slice(0, depth);
  const last = visiblePages.at(-1);
  // Preserve server order and draw a server-hoisted pin in its natural place when a loaded page has it.
  const rawPages = visiblePages.map((page) => page.items);
  const laterIds = new Set(rawPages.slice(1).flatMap((pageItems) => pageItems.map((item) => item.id)));
  const hoistedPin = pinVocId !== undefined && rawPages[0]?.[0]?.id === pinVocId && laterIds.has(pinVocId)
    ? pinVocId
    : undefined;
  const seen = new Set<string>();
  const items = rawPages.flatMap((pageItems, pageIdx) =>
    pageItems.filter((item) => {
      if (pageIdx === 0 && hoistedPin !== undefined && item.id === hoistedPin) return false;
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    }),
  );

  const loadedPages = allPages.length;
  const needsMore = enabled !== false && loadedPages > 0 && loadedPages < depth && list.hasNextPage;
  const { fetchNextPage, refetch } = list;
  // Single place that continues reading to `depth` while enabled (including after a cancelled/replaced read).
  useEffect(() => {
    if (needsMore && !list.isFetching && !list.isError) {
      void fetchNextPage({ cancelRefetch: false });
    }
  }, [needsMore, list.isFetching, list.isError, fetchNextPage]);

  // Deep link: only a selected id missing from the loaded rows asks the chain again (once per scope+pin).
  const pinMissing =
    pinVocId !== undefined &&
    enabled !== false &&
    list.isSuccess &&
    !list.isFetching &&
    loadedPages >= Math.min(depth, list.hasNextPage ? depth : loadedPages) &&
    !items.some((item) => item.id === pinVocId);
  useEffect(() => {
    if (!pinMissing || pinVocId === undefined) return;
    if (askedPinRef.current?.scope === scope && askedPinRef.current.pin === pinVocId) return;
    askedPinRef.current = { scope, pin: pinVocId };
    void refetch({ cancelRefetch: false });
  }, [pinMissing, pinVocId, scope, refetch]);

  const hasMore = last !== undefined && nextCursor(last) !== undefined;
  const pageError = list.isError && loadedPages > 0 && (loadedPages < depth || list.isRefetchError || list.isFetchNextPageError);
  const readingMore = list.isFetchingNextPage || (list.isFetching && loadedPages > 0 && loadedPages < depth && list.hasNextPage);
  return {
    ...list,
    // The last visible page's `page` says whether the chain has more.
    data: last === undefined ? undefined : { ...last, items },
    hasMore,
    pageError,
    isFetchingNextPage: readingMore,
    // A row was taken out here and not by an answer: the items do not say what the server has confirmed.
    markedStale: client.getQueryCache().findAll({ queryKey: ['vocs', 'triage'], type: 'active' }).some((query) => query.state.isInvalidated),
    loadMore: () => {
      if (enabled === false) return;
      setVisit({ scope, refusalEpoch, depth: depth + 1 });
    },
    retryPage: () => {
      if (enabled === false) return;
      if (list.isFetchNextPageError) void fetchNextPage({ cancelRefetch: false });
      else void refetch();
    },
  };
}
