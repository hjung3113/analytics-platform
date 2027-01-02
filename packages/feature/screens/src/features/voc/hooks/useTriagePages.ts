import { CancelledError, hashKey, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useVocListRemovalRevision } from '../../../lib/cross-system/vocListRemoval';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import { isFinalAnswer } from '../../../lib/query/refused-read';
import { useCheckQuery } from '../../../lib/query/use-read';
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

  const read = (signal: AbortSignal, key: readonly unknown[], cursor?: string, pin?: string) =>
    readVocList({ client, family: 'triage', queryKey: key, signal }, () => fetchVocListPage(
      {
        view: 'triage', ...scope, q: undefined, sort: undefined, pinVocId: pin,
        limit: pin !== undefined ? 1 : cursor !== undefined ? VOC_PAGE_SIZE : undefined,
      },
      { signal, cursor },
    ));
  const list = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam, queryKey: key }) => {
      const query = client.getQueryCache().find({ queryKey: key, exact: true });
      // A replay calls this again after each page. Any enabled reader can keep the chain going.
      if ((pageParam !== undefined || query?.state.data !== undefined) && !query?.isActive()) {
        throw new CancelledError({ revert: true });
      }
      return read(signal, key, pageParam);
    },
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
  const pinKey = ['vocs', 'triage', 'selected', scope, pinVocId] as const;
  const missing = pinVocId !== undefined && !ids.has(pinVocId);
  const pinMissing = enabled && missing && last !== undefined;
  const base = client.getQueryCache().find({ queryKey, exact: true });
  const generation = base?.state.dataUpdateCount;
  const pin = useCheckQuery<VocListPage, Error, VocListPage, typeof pinKey>({
    queryKey: pinKey,
    // Invalidation evaluates enabled before React can commit the base chain's new state.
    enabled: pinMissing && !waiting && list.fetchStatus === 'idle' && !list.isRefetchError &&
      (query => base?.state.fetchStatus === 'idle' && base.state.dataUpdateCount === generation &&
        !base.state.isInvalidated && (!isListForbidden(query.state.error) || query.state.isInvalidated)),
    queryFn: ({ signal, queryKey: key }) => {
      if (!client.getQueryCache().find({ queryKey: key, exact: true })?.isActive()) {
        throw new CancelledError({ revert: true });
      }
      return read(signal, key, undefined, key[4]);
    },
    retry: canRetry,
    staleTime: (query) => query.state.data?.items.some((item) => item.id === pinVocId) ? STALE_TIME : 0,
  });
  const selected = pinMissing ? pin.shown?.items.find((item) => item.id === pinVocId) : undefined;
  if (selected) items.unshift(selected);
  // A selected read can remain refused while the withdrawn base chain restarts.
  const pinError = missing ? pin.error : null;
  const listError = list.isFetchNextPageError && !extensionFailed ? null : list.error;
  const error = listError ?? pinError;
  const pinReading = pinMissing && pin.fetchStatus !== 'idle';
  const refetch = () => {
    if (!pinError || !pinMissing || listError) return list.refetch();
    if (isListForbidden(pinError)) return client.resetQueries({ queryKey: pinKey, exact: true });
    return pin.refetch();
  };

  return {
    ...list,
    data: last === undefined ? undefined : { ...last, items },
    error,
    isError: error !== null,
    isSuccess: last !== undefined && error === null && (!pinMissing || pin.confirmed !== undefined),
    isFetching: list.isFetching || pinReading,
    hasMore: last !== undefined && nextCursor(last) !== undefined,
    pageError: loaded > 0 && (extensionFailed || list.isRefetchError || pinError !== null),
    isFetchingNextPage: waiting && list.isFetching,
    // A removal updated the rows locally. Only a read can confirm them.
    markedStale: client.getQueryCache().findAll({ queryKey: ['vocs', 'triage'], type: 'active' }).some((query) => query.state.isInvalidated),
    loadMore: () => {
      if (!enabled || list.fetchStatus !== 'idle' || depth > loaded || last === undefined || nextCursor(last) === undefined) return;
      setVisit({ key: visitKey, depth: depth + 1 });
      // An earlier visit left a shared extension error. This press owns a fresh attempt.
      if (depth === loaded && list.isFetchNextPageError) void fetchNextPage({ cancelRefetch: false });
    },
    retryPage: () => {
      if (!enabled) return;
      if (extensionFailed) void fetchNextPage({ cancelRefetch: false });
      else void refetch();
    },
    refetch,
  };
}
