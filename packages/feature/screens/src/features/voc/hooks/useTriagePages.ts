import { useId, useState } from 'react';
import { isPermissionDenied } from '../../../lib/api/types';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import { useContentInfiniteQuery } from '../../../lib/query/use-read';
import { fetchVocListPage, useVocList, type UseVocListParams } from './useVocList';
import { readVocList, useVocListRefusalEpoch } from './withdrawVocLists';

/** Keep Triage's pin-only retention and permission gate, and append cursor pages on demand. */
export function useTriagePages(params: UseVocListParams) {
  const first = useVocList(params);
  const { managedSystemId, tab, filters } = params;
  const client = useQueryClient();
  const refusalEpoch = useVocListRefusalEpoch(client, 'triage');
  const scope = hashKey([managedSystemId, tab, filters]);
  const instance = useId();
  const [paging, setPaging] = useState<{ scope: string; requested: boolean; chain: number; refusalEpoch: number }>({
    scope, requested: false, chain: 0, refusalEpoch,
  });
  const cursor = first.data?.page?.cursor;
  // A context return or family refusal starts a new chain with paging returned to not requested.
  if (paging.scope !== scope || paging.refusalEpoch !== refusalEpoch) {
    setPaging({ scope, requested: false, chain: paging.chain + 1, refusalEpoch });
  }
  const pagingActive = paging.scope === scope && paging.refusalEpoch === refusalEpoch && paging.requested;
  const moreEnabled = pagingActive && params.enabled !== false && first.isSuccess && cursor !== undefined;
  const more = useContentInfiniteQuery({
    queryKey: ['vocs', 'triage', 'more', { managedSystemId, tab, filters, cursor }, instance, paging.chain],
    gcTime: 0,
    // Once requested, loaded pages remain active so mutation invalidations refresh them too.
    enabled: moreEnabled,
    initialPageParam: cursor,
    queryFn: ({ signal, pageParam, queryKey }) => readVocList({ client, family: 'triage', queryKey, signal }, () => fetchVocListPage({
      view: 'triage', managedSystemId, tab, filters, q: undefined, sort: undefined,
      limit: 50, pinVocId: undefined,
    }, { signal, cursor: pageParam })),
    getNextPageParam: (last) => last.page.has_more ? last.page.cursor : undefined,
    retry: false,
  });
  // Preserve server order and prefer the current first-page row over an overlapping pin.
  const seen = new Set<string>();
  const mergedItems = [
    ...(first.data?.items ?? []),
    ...(more.data?.pages.flatMap((page) => page.items) ?? []),
  ].filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  const hasMore = more.data === undefined ? first.data?.page?.has_more === true : more.hasNextPage;
  const moreError = more.isError || more.nextPageError != null || more.reread != null;
  return {
    ...first,
    data: first.data === undefined ? undefined : { ...first.data, items: mergedItems },
    error: isPermissionDenied(first.error) ? first.error : more.nextPageError ?? more.error ?? first.error,
    isSuccess: first.isSuccess && !moreError,
    isError: first.isError || moreError,
    confirmed: Boolean(first.confirmed) && (!moreEnabled || Boolean(more.confirmed)),
    isFetching: first.isFetching || more.isFetching,
    // A later page that waits for the network has not answered either.
    fetchStatus: first.fetchStatus === 'idle' ? more.fetchStatus : first.fetchStatus,
    // A row was taken out here and not by an answer: the items do not say what the server has confirmed.
    markedStale: client.getQueryCache().findAll({ queryKey: ['vocs', 'triage'], type: 'active' }).some((query) => query.state.isInvalidated),
    hasMore,
    morePending: more.isFetching,
    moreError,
    loadMore: () => {
      if (params.enabled !== false && first.isSuccess && !first.isFetching && hasMore && cursor && !more.isFetching) {
        setPaging({ scope, requested: true, chain: paging.chain, refusalEpoch });
        void more.fetchNextPage({ cancelRefetch: false });
      }
    },
  };
}
