import {
  type DefaultError,
  type InfiniteData,
  type QueryKey,
  type RefetchOptions,
  type UseInfiniteQueryOptions,
  type UseInfiniteQueryResult,
  type UseQueryOptions,
  type UseQueryResult,
  useInfiniteQuery,
  useQueries,
  useQuery,
} from '@tanstack/react-query';

export type ReadResult<T, E = DefaultError> =
  Pick<UseQueryResult<T, E>, 'error' | 'isFetching' | 'isPending' | 'fetchStatus' | 'errorUpdateCount'> & {
    readonly shown: T | undefined;
    readonly confirmed: T | undefined;
    readonly failed: boolean;
    readonly rereadFailed: boolean;
    readonly refetch: (options?: RefetchOptions) => Promise<{ error: E | null }>;
  };

export type PagedRead<T, E = DefaultError> = ReadResult<T, E> &
  Pick<UseInfiniteQueryResult<T, E>,
    'hasNextPage' | 'hasPreviousPage' | 'isFetchingNextPage' | 'isFetchingPreviousPage' |
    'isFetchNextPageError' | 'isFetchPreviousPageError'> & {
    readonly fetchNextPage: () => Promise<unknown>;
    readonly fetchPreviousPage: () => Promise<unknown>;
  };

/** Keep TanStack's property tracking as consumers read the narrower result. */
export function readResult<T, E>(read: UseQueryResult<T, E>): ReadResult<T, E> {
  return {
    get shown() { return read.data; },
    get confirmed() { return read.isSuccess && !read.isPlaceholderData ? read.data : undefined; },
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

export function useCheckQuery<TQuery, E = DefaultError, T = TQuery, Key extends QueryKey = QueryKey>(
  options: UseQueryOptions<TQuery, E, T, Key>,
): ReadResult<T, E> {
  return readResult(useQuery(options));
}

export function useCheckInfiniteQuery<
  Page, E = DefaultError, T = InfiniteData<Page>, Key extends QueryKey = QueryKey, Cursor = unknown,
>(
  options: UseInfiniteQueryOptions<Page, E, T, Page, Key, Cursor>,
): PagedRead<T, E> {
  const read = useInfiniteQuery(options);
  return Object.defineProperties(readResult(read), {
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

export function useCheckQueries<T>(options: { queries: readonly UseQueryOptions<T>[] }): ReadResult<T>[] {
  return useQueries(options).map(readResult);
}
