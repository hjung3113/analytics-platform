import { CancelledError, hashKey, type QueryKey, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useVocListRemovalRevision } from '../../../lib/cross-system/vocListRemoval';
import { hasFetchedAnswer } from '../../../lib/query/read-retention';
import { isFinalAnswer } from '../../../lib/query/refused-read';
import { useCheckQuery, useReadStarts } from '../../../lib/query/use-read';
import { useReadOutcome } from '../../../lib/query/useReadOutcome';
import { vocListPagesKey } from '../lib/voc-list-pages-cache';
import { type UseVocListParams, type VocListPage, fetchVocListPage } from './vocListTransport';
import { VOC_PAGE_SIZE } from './useVocListPages';
import { readVocList, useVocListRefusalEpoch } from './withdrawVocLists';

export type UseTriagePagesParams = Pick<UseVocListParams, 'managedSystemId' | 'tab' | 'filters' | 'pinVocId' | 'enabled'> & {
  view: 'triage';
};

const nextCursor = (page: VocListPage) => (page.page?.has_more ? page.page.cursor : undefined);
const canRetry = (count: number, error: Error) => count < 1 && !(error instanceof CancelledError) && !isFinalAnswer(error);
const STALE_TIME = 30_000;

export function useTriagePages({ managedSystemId, tab, filters, pinVocId, enabled = true }: UseTriagePagesParams) {
  const client = useQueryClient();
  const refusalEpoch = useVocListRefusalEpoch(client, 'triage');
  useVocListRemovalRevision(client, 'triage');
  const scope = { managedSystemId, tab, filters };
  const queryKey = [...vocListPagesKey('triage'), scope] as const;
  const visitKey = hashKey([scope, refusalEpoch]);
  const [visit, setVisit] = useState({ key: visitKey, depth: 1 });
  const depth = visit.key === visitKey ? visit.depth : 1;
  if (visit.key !== visitKey) setVisit({ key: visitKey, depth });

  const read = (key: QueryKey, signal: AbortSignal, pinVocId?: string, cursor?: string) => {
    if (!client.getQueryCache().find({ queryKey: key, exact: true })?.isActive()) {
      throw new CancelledError({ revert: true });
    }
    const limit = pinVocId !== undefined ? 1 : cursor === undefined ? undefined : VOC_PAGE_SIZE;
    return readVocList({ client, family: 'triage', queryKey: key, signal },
      () => fetchVocListPage({ ...scope, view: 'triage', q: undefined, sort: undefined, pinVocId, limit }, { signal, cursor }));
  };
  const list = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam, queryKey: key }) => read(key, signal, undefined, pageParam),
    getNextPageParam: nextCursor,
    staleTime: STALE_TIME,
    retry: (count, error) => canRetry(count, error) &&
      client.getQueryCache().find({ queryKey, exact: true })?.state.fetchMeta?.fetchMore === undefined,
  });

  const pages = list.data?.pages ?? [];
  const loaded = pages.length;
  const tail = pages.at(-1);
  const cursor = tail && nextCursor(tail);
  const { fetchNextPage } = list;
  const waiting = loaded < depth && cursor !== undefined;
  const extensionFailed = waiting && list.isFetchNextPageError;
  useEffect(() => {
    if (enabled && loaded < depth && cursor !== undefined && list.fetchStatus === 'idle' && !list.isError) {
      void fetchNextPage({ cancelRefetch: false });
    }
  }, [enabled, loaded, depth, cursor, list.fetchStatus, list.isError, fetchNextPage]);

  const visiblePages = pages.slice(0, depth);
  const last = visiblePages.at(-1);
  const ids = new Set<string>();
  const items = visiblePages.flatMap((page) => page.items.filter((item) => {
    if (ids.has(item.id)) return false;
    ids.add(item.id);
    return true;
  }));
  const markedStale = client.getQueryState(queryKey)?.isInvalidated === true;
  // Leaving this key lets TanStack abort when its last reader has moved on.
  const id = enabled && last && pinVocId !== undefined && !ids.has(pinVocId) ? pinVocId : undefined;
  const baseReadStart = useReadStarts(id !== undefined)({ queryKey, data: list.data });
  const pin = useCheckQuery({
    queryKey: ['vocs', 'triage', 'selected', scope, id] as const,
    // An invalidation keeps the last server answer. A local removal edits it and cannot start a new selection read.
    enabled: id !== undefined && (!markedStale || baseReadStart > 0),
    queryFn: ({ signal, queryKey: key }) => read(key, signal, id),
    retry: canRetry,
    staleTime: (query) => query.state.error === null && query.state.data?.items.some((item) => item.id === id) ? STALE_TIME : 0,
  });
  const outcome = useReadOutcome(
    { data: pin.error === null ? pin.confirmed : undefined, isError: pin.error !== null, error: pin.error },
    hashKey([scope, id]),
  );
  const selected = id !== undefined && outcome === 'answered' ? pin.shown?.items.find((item) => item.id === id) : undefined;
  if (selected) items.unshift(selected);
  const error = list.isFetchNextPageError && !extensionFailed ? null : list.error;

  const hasMore = last !== undefined && nextCursor(last) !== undefined;

  return {
    ...list,
    // The chain as far as this visit reads it.
    hasMore,
    hasNextPage: hasMore,
    isFetchingNextPage: waiting && list.isFetching,
    pageError: extensionFailed,
    isFetchNextPageError: extensionFailed,
    // A queue emptied by a removal on this screen is no answer while it is read again.
    isPlaceholderData: (list.isFetching || error !== null) && !hasFetchedAnswer(client, hashKey(queryKey)),
    data: last === undefined ? undefined : { ...last, items },
    selectionRead: id === undefined ? undefined : { outcome, busy: pin.fetchStatus !== 'idle', refetch: pin.refetch },
    error,
    isError: error !== null,
    isSuccess: last !== undefined && error === null,
    // A removal updated the rows locally. Only a read can confirm them.
    markedStale,
    loadMore: () => {
      if (!enabled || list.fetchStatus !== 'idle' || depth > loaded || last === undefined || nextCursor(last) === undefined) return;
      setVisit({ key: visitKey, depth: depth + 1 });
      // An earlier visit left a shared extension error. This press owns a fresh attempt.
      if (depth === loaded && list.isFetchNextPageError) void fetchNextPage({ cancelRefetch: false });
    },
    retryPage: () => {
      if (enabled) void fetchNextPage({ cancelRefetch: false });
    },
  };
}
