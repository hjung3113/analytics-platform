import {
  type DefaultError,
  type InfiniteData,
  notifyManager,
  type QueryClient,
  type QueryKey,
  type RefetchOptions,
  type UseInfiniteQueryOptions,
  type UseInfiniteQueryResult,
  type UseQueryOptions,
  type UseQueryResult,
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { hasFetchedAnswer, ownsReadRetention, readProvenance } from './read-retention';

export type ReadResult<T, E = DefaultError> =
  Pick<UseQueryResult<T, E>, 'error' | 'isFetching' | 'isPending' | 'fetchStatus' | 'errorUpdateCount'> & {
    readonly shown: T | undefined;
    readonly confirmed: T | undefined;
    readonly failed: boolean;
    readonly rereadFailed: boolean;
    readonly refetch: (options?: RefetchOptions) => Promise<{ error: E | null }>;
  };

declare const sealed: unique symbol;

export interface Decided<T> {
  readonly [sealed]: true;
  readonly value: T;
}

/** A derived input is available only while all its source reads are confirmed. */
export function fromConfirmed<Reads extends Record<string, Pick<ReadResult<unknown>, 'confirmed'>>, T>(
  reads: Reads,
  pick: (answers: { [Key in keyof Reads]: Exclude<Reads[Key]['confirmed'], undefined> }) => T | undefined,
): Decided<T> | undefined {
  const answers = Object.fromEntries(Object.entries(reads).map(([key, read]) => [key, read.confirmed]));
  if (Object.values(answers).some((answer) => answer === undefined)) return undefined;
  const value = pick(answers as { [Key in keyof Reads]: Exclude<Reads[Key]['confirmed'], undefined> });
  return value === undefined ? undefined : { value } as Decided<T>;
}

export type PagedRead<T, E = DefaultError> = ReadResult<T, E> &
  Pick<UseInfiniteQueryResult<T, E>,
    'hasNextPage' | 'hasPreviousPage' | 'isFetchingNextPage' | 'isFetchingPreviousPage' |
    'isFetchNextPageError' | 'isFetchPreviousPageError'> & {
    readonly fetchNextPage: () => Promise<unknown>;
    readonly fetchPreviousPage: () => Promise<unknown>;
  };

/** Keep TanStack's property tracking as consumers read the narrower result. */
export function readResult<T, E>(read: UseQueryResult<T, E>, fetched = true): ReadResult<T, E> {
  return {
    get shown() { return read.data; },
    get confirmed() { return fetched && read.isSuccess && !read.isPlaceholderData ? read.data : undefined; },
    get failed() { return read.isError && read.data === undefined; },
    get rereadFailed() { return read.isRefetchError; },
    get error() { return read.error; },
    get isFetching() { return read.isFetching; },
    get isPending() { return read.isPending; },
    get fetchStatus() { return read.fetchStatus; },
    get errorUpdateCount() { return read.errorUpdateCount; },
    refetch: read.refetch,
  };
}

function useFetchedAnswers(hashes: readonly string[]): string {
  const client = useQueryClient();
  const snapshot = () => hashes.map((hash) => hasFetchedAnswer(client, hash) ? '1' : '0').join('');
  const subscribe = useCallback((changed: () => void) => {
    if (hashes.length === 0) return () => {};
    const notify = notifyManager.batchCalls(changed);
    return client.getQueryCache().subscribe((event) => {
      if ((event.type === 'updated' || event.type === 'removed') && hashes.includes(event.query.queryHash)) {
        notify();
      }
    });
  }, [client, hashes]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export type GoverningRead = { queryKey: QueryKey; data: object | undefined };

/** The order in which the full read behind a drawn answer started; 0 when unknown. */
export function readStart(client: QueryClient, { queryKey, data }: GoverningRead): number {
  const provenance = readProvenance(client);
  if (data === undefined || !provenance) return 0;
  const query = client.getQueryCache().get(client.defaultQueryOptions({ queryKey }).queryHash);
  return query ? provenance.starts.get(query)?.answers.get(data) ?? 0 : 0;
}

/** A drawn answer keeps its own query's full-read start across cache writes and page extensions. */
export function useReadStarts(active: boolean): (read: GoverningRead) => number {
  const client = useQueryClient();
  const provenance = readProvenance(client);
  const subscribe = useCallback((changed: () => void) => {
    if (!active || !provenance) return () => {};
    const notify = notifyManager.batchCalls(changed);
    provenance.subscribers.add(notify);
    return () => { provenance.subscribers.delete(notify); };
  }, [active, provenance]);
  const revision = useSyncExternalStore(subscribe, () => active ? provenance?.revision ?? 0 : 0, () => 0);
  return useCallback((read) => {
    // Keep downstream reconciliation current even when structural sharing keeps the answer object.
    void revision;
    return readStart(client, read);
  }, [client, revision]);
}

type ReadOptions<Key extends QueryKey> = {
  queryKey: Key;
  queryKeyHashFn?: (key: Key) => string;
  queryHash?: string;
};

export function useQueryReadResult<T, E, Key extends QueryKey>(
  read: UseQueryResult<T, E>,
  options: ReadOptions<Key>,
  withConfirmation = true,
): ReadResult<T, E> {
  const client = useQueryClient();
  const tracked = withConfirmation && ownsReadRetention(client);
  const hash = tracked ? client.defaultQueryOptions<unknown, DefaultError, unknown, unknown, Key>(options).queryHash : undefined;
  const hashes = useMemo(() => hash === undefined ? [] : [hash], [hash]);
  const fetched = useFetchedAnswers(hashes);
  return readResult(read, !tracked || fetched === '1');
}

export function useCheckQuery<TQuery, E = DefaultError, T = TQuery, Key extends QueryKey = QueryKey>(
  options: UseQueryOptions<TQuery, E, T, Key>,
): ReadResult<T, E> {
  return useQueryReadResult(useQuery(options), options);
}

function usePagedQueryReadResult<T, E, Key extends QueryKey>(
  read: UseInfiniteQueryResult<T, E>,
  options: ReadOptions<Key>,
): PagedRead<T, E> {
  return Object.defineProperties(useQueryReadResult(read, options), {
    hasNextPage: { get: () => read.hasNextPage },
    hasPreviousPage: { get: () => read.hasPreviousPage },
    isFetchingNextPage: { get: () => read.isFetchingNextPage },
    isFetchingPreviousPage: { get: () => read.isFetchingPreviousPage },
    isFetchNextPageError: { get: () => read.isFetchNextPageError },
    isFetchPreviousPageError: { get: () => read.isFetchPreviousPageError },
    fetchNextPage: { value: read.fetchNextPage },
    fetchPreviousPage: { value: read.fetchPreviousPage },
  }) as PagedRead<T, E>;
}

export function useCheckInfiniteQuery<
  Page, E = DefaultError, T = InfiniteData<Page>, Key extends QueryKey = QueryKey, Cursor = unknown,
>(
  options: UseInfiniteQueryOptions<Page, E, T, Page, Key, Cursor>,
): PagedRead<T, E> {
  return usePagedQueryReadResult(useInfiniteQuery(options), options);
}

export function useCheckQueries<T>(options: { queries: readonly UseQueryOptions<T>[] }): ReadResult<T>[] {
  const client = useQueryClient();
  const reads = useQueries(options);
  const tracked = ownsReadRetention(client);
  const fetched = useFetchedAnswers(tracked ? options.queries.map((query) => client.defaultQueryOptions(query).queryHash) : []);
  return reads.map((read, index) => readResult(read, !tracked || fetched[index] === '1'));
}
