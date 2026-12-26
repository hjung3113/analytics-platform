import { useId, useState } from 'react';
import { isPermissionDenied } from '../../../lib/api/types';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import {
  clearVocListRefusal,
  nextVocReadSeq,
  recordVocListRefusal,
  useVocListReadState,
  vocTriageMoreKeyForGeneration,
} from '../../../lib/cross-system/vocReadState';
import { withdrawAnswers } from '../../../lib/query/refused-read';
import { hashKey, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { fetchVocListPage, useVocList, type UseVocListParams } from './useVocList';

/** Keep Triage's pin-only retention and permission gate, and append cursor pages on demand. */
export function useTriagePages(params: UseVocListParams) {
  const first = useVocList(params);
  const { managedSystemId, tab, filters } = params;
  const client = useQueryClient();
  const { generation, refusal } = useVocListReadState('triage');
  const scope = hashKey([managedSystemId, tab, filters]);
  const instance = useId();
  const [paging, setPaging] = useState<{ scope: string; requested: boolean; chain: number; cursor: string | undefined }>({
    scope, requested: false, chain: 0, cursor: undefined,
  });
  // A refusal of a later page drops the first page as well. The cursor stays, so that the refused read, and with it the denial, stays too.
  const lastCursor = paging.scope === scope ? paging.cursor : undefined;
  const cursor = first.data === undefined ? lastCursor : first.data.page?.cursor;
  // A context return starts a new chain, including when the old tail was complete.
  if (paging.scope !== scope) setPaging({ scope, requested: false, chain: paging.chain + 1, cursor });
  else if (paging.cursor !== cursor) setPaging({ ...paging, cursor });
  const moreKey = vocTriageMoreKeyForGeneration(generation, { managedSystemId, tab, filters, cursor }, instance, paging.chain);
  const more = useInfiniteQuery({
    queryKey: moreKey,
    gcTime: 0,
    // Once requested, loaded pages remain active so mutation invalidations refresh them too.
    enabled: paging.scope === scope && paging.requested && params.enabled !== false && first.isSuccess && cursor !== undefined,
    initialPageParam: cursor,
    queryFn: async ({ signal, pageParam }) => {
      const readSeq = nextVocReadSeq();
      const data = await withdrawAnswers(
        () => fetchVocListPage({
          view: 'triage', managedSystemId, tab, filters, q: undefined, sort: undefined,
          limit: 50, pinVocId: undefined,
        }, { signal, cursor: pageParam }),
        (error) => {
          if (signal.aborted) return [];
          if (isListForbidden(error)) return recordVocListRefusal(client, 'triage', generation, error);
          const own = client.getQueryCache().find({ queryKey: moreKey, exact: true });
          return own ? [own] : [];
        },
      );
      if (!signal.aborted) {
        const standing = clearVocListRefusal(client, 'triage', generation, readSeq);
        if (standing) throw standing.error;
      }
      return data;
    },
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
  const standingMoreError = paging.requested && !first.isSuccess ? refusal?.error ?? null : null;
  const hasMore = more.data === undefined ? first.data?.page?.has_more === true : more.hasNextPage;
  return {
    ...first,
    data: first.data === undefined ? undefined : { ...first.data, items: mergedItems },
    error: isPermissionDenied(first.error) ? first.error : more.error ?? standingMoreError ?? first.error,
    isSuccess: first.isSuccess && !more.isError,
    isError: first.isError || more.isError || standingMoreError !== null,
    isFetching: first.isFetching || more.isFetching,
    hasMore,
    morePending: more.isFetching,
    moreError: more.isError,
    loadMore: () => {
      if (params.enabled !== false && first.isSuccess && !first.isFetching && hasMore && cursor && !more.isFetching) {
        setPaging({ scope, requested: true, chain: paging.chain, cursor });
        void more.fetchNextPage({ cancelRefetch: false });
      }
    },
  };
}
