import { type InfiniteData, type Query, hashKey, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { isVocListAnswerAfterRemoval, useVocListRemovalRevision } from '../../../lib/cross-system/vocListRemoval';
import { isFinalAnswer } from '../../../lib/query/refused-read';
import { vocListPagesKey } from '../lib/voc-list-pages-cache';
import { type UseVocListParams, type VocListPage, fetchVocListPage } from './useVocList';
import { VOC_PAGE_SIZE } from './useVocListPages';
import { isVocListAnswerAfterRefusal, readVocList, useVocListRefusalEpoch } from './withdrawVocLists';

type ChainData = InfiniteData<VocListPage, string | undefined>;
type Chain = Query<ChainData, Error>;
/** The scope is the Managed System, tab and filters; the pin is part of the chain's key, not of the scope. */
export type UseTriagePagesParams = Pick<UseVocListParams, 'managedSystemId' | 'tab' | 'filters' | 'pinVocId' | 'enabled'> & {
  view: 'triage';
};

/** The cursor of the page after `page`; a page without paging metadata ends the list, as the first page's own read did. */
const nextCursor = (page: VocListPage) => (page.page?.has_more ? page.page?.cursor : undefined);

/**
 * Triage queue: one cursor chain per scope and pin. A re-read replays every loaded page in one read (or stops where the list ends), so
 * rows keep their keys and focus and scroll stay on a surviving row; a failed next page keeps the loaded pages with its own retry.
 * After a pin-only change the scope's last complete answer stays drawn until the new chain has answered to its depth, or the list ends;
 * a scope change starts again.
 */
export function useTriagePages({ managedSystemId, tab, filters, pinVocId, enabled }: UseTriagePagesParams) {
  const client = useQueryClient();
  useVocListRefusalEpoch(client, 'triage');
  useVocListRemovalRevision(client, 'triage');
  const scope = hashKey([managedSystemId, tab, filters]);
  const queryKey = [...vocListPagesKey('triage'), { managedSystemId, tab, filters, pinVocId }] as const;
  const list = useInfiniteQuery({
    queryKey,
    enabled: enabled !== false,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam, queryKey: activeKey }) =>
      readVocList({ client, family: 'triage', queryKey: activeKey, signal }, () =>
        fetchVocListPage(
          {
            view: 'triage', managedSystemId, tab, filters,
            pinVocId: pageParam === undefined ? pinVocId : undefined,
            limit: pageParam === undefined ? undefined : VOC_PAGE_SIZE,
            q: undefined, sort: undefined,
          },
          { signal, cursor: pageParam },
        )),
    getNextPageParam: nextCursor,
    staleTime: 30_000,
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
  });
  const chain = client.getQueryCache().get<ChainData>(hashKey(queryKey));
  // The scope's last complete answer, read from its query so that a withdrawn answer is withdrawn here too.
  const [held, setHeld] = useState<{ scope: string; chain: Chain } | null>(null);
  const kept = held !== null && held.scope === scope &&
    isVocListAnswerAfterRemoval(client, 'triage', held.chain) &&
    isVocListAnswerAfterRefusal(client, 'triage', held.chain)
    ? held.chain.state.data
    : undefined;
  const own = list.data;
  const carrying = kept !== undefined && own !== undefined && own.pages.length < kept.pages.length && list.hasNextPage;
  if (chain !== undefined && list.isSuccess && !carrying && held?.chain !== chain) setHeld({ scope, chain });

  // The new chain answers to the carried depth one page at a time.
  const { fetchNextPage } = list;
  useEffect(() => {
    if (carrying && !list.isFetching && !list.isFetchNextPageError) void fetchNextPage({ cancelRefetch: false });
  }, [carrying, list.isFetching, list.isFetchNextPageError, fetchNextPage]);

  // Drawn: the chain's own answer, or the kept one while a pin-only change waits for its first page, carries the depth, or failed without one.
  const pages = own === undefined || carrying ? (kept ?? own) : own;
  const last = pages?.pages.at(-1);
  // Preserve server order and prefer the first page's row over an overlapping pin.
  const seen = new Set<string>();
  const items = (pages?.pages ?? []).flatMap((page) => page.items).filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  return {
    ...list,
    // The last page's `page` says whether the chain has more.
    data: last === undefined ? undefined : { ...last, items },
    isPlaceholderData: pages !== undefined && pages !== own,
    hasMore: last !== undefined && nextCursor(last) !== undefined,
    // A row was taken out here and not by an answer: the items do not say what the server has confirmed.
    markedStale: client.getQueryCache().findAll({ queryKey: ['vocs', 'triage'], type: 'active' }).some((query) => query.state.isInvalidated),
    loadMore: () => {
      if (enabled !== false) void fetchNextPage({ cancelRefetch: false });
    },
  };
}
