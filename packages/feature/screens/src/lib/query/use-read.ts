import {
  type DefaultError,
  type DefinedInitialDataInfiniteOptions,
  type DefinedInitialDataOptions,
  type DefinedUseInfiniteQueryResult,
  type DefinedUseQueryResult,
  type InfiniteData,
  type QueriesOptions,
  type QueriesResults,
  type QueryClient,
  type QueryKey,
  type UndefinedInitialDataInfiniteOptions,
  type UndefinedInitialDataOptions,
  useInfiniteQuery as useRawInfiniteQuery,
  useQueries as useRawQueries,
  useQuery as useRawQuery,
  type UseInfiniteQueryOptions,
  type UseInfiniteQueryResult,
  type UseQueryOptions,
  type UseQueryResult,
} from '@tanstack/react-query';

import { withdrawsRecord } from './refused-read';

/**
 * Failure state of a whole re-read whose previous answer stays on screen.
 * Present only on content reads (`useContent*`), never on check reads (`useCheck*`).
 */
export interface ReadRereadFailure<TError = DefaultError> {
  /** Number of failed attempts so far. */
  count: number;
  /** Whether a retry fetch is currently running. */
  retrying: boolean;
  /** Re-runs this query. */
  onRetry: () => void;
  /** The underlying error of the failed re-read. */
  error: TError;
}

/** Additional fields exposed by content reads (`useContentQuery`, `useContentInfiniteQuery`, `useContentQueries`).
 * Optional at the type level so existing test mocks returning plain `UseQueryResult` stay assignable; always defined at runtime. */
export interface ContentReadFields<TError = DefaultError> {
  /** Non-null when the last whole re-read failed and the previous answer is kept; otherwise null. */
  readonly reread?: ReadRereadFailure<NoInfer<TError>> | null | undefined;
  /** The error of a failed "load more" (next page) fetch; otherwise null. */
  readonly nextPageError?: NoInfer<TError> | null | undefined;
  /** True only when the last read succeeded, is not fetching, and is not placeholder data. */
  readonly confirmed?: boolean | undefined;
}

/** Additional fields exposed by check reads (`useCheckQuery`, `useCheckInfiniteQuery`, `useCheckQueries`). */
export interface CheckReadFields<TError = DefaultError> {
  /** The error of a failed "load more" (next page) fetch; otherwise null. */
  readonly nextPageError?: NoInfer<TError> | null | undefined;
  /** True only when the last read succeeded, is not fetching, and is not placeholder data. */
  readonly confirmed?: boolean | undefined;
}

export type ContentQueryResult<TData = unknown, TError = DefaultError> = UseQueryResult<TData, TError> &
  ContentReadFields<TError>;

export type DefinedContentQueryResult<TData = unknown, TError = DefaultError> = DefinedUseQueryResult<TData, TError> &
  ContentReadFields<TError>;

export type ContentInfiniteQueryResult<TData = unknown, TError = DefaultError> = UseInfiniteQueryResult<TData, TError> &
  ContentReadFields<TError>;

export type DefinedContentInfiniteQueryResult<TData = unknown, TError = DefaultError> =
  DefinedUseInfiniteQueryResult<TData, TError> & ContentReadFields<TError>;

export type CheckQueryResult<TData = unknown, TError = DefaultError> = UseQueryResult<TData, TError> &
  CheckReadFields<TError>;

export type DefinedCheckQueryResult<TData = unknown, TError = DefaultError> = DefinedUseQueryResult<TData, TError> &
  CheckReadFields<TError>;

export type CheckInfiniteQueryResult<TData = unknown, TError = DefaultError> = UseInfiniteQueryResult<TData, TError> &
  CheckReadFields<TError>;

export type DefinedCheckInfiniteQueryResult<TData = unknown, TError = DefaultError> =
  DefinedUseInfiniteQueryResult<TData, TError> & CheckReadFields<TError>;

type QueryErrorOf<TResult> = TResult extends { error: infer TError } ? Exclude<TError, null> : DefaultError;

type ContentQueryResultItem<TItem> = TItem & ContentReadFields<QueryErrorOf<TItem>>;
type CheckQueryResultItem<TItem> = TItem & CheckReadFields<QueryErrorOf<TItem>>;

type MapContentResults<T> = T extends readonly [infer Head, ...infer Tail]
  ? [ContentQueryResultItem<Head>, ...MapContentResults<Tail>]
  : T extends ReadonlyArray<infer Item>
    ? Array<ContentQueryResultItem<Item>>
    : T;

type MapCheckResults<T> = T extends readonly [infer Head, ...infer Tail]
  ? [CheckQueryResultItem<Head>, ...MapCheckResults<Tail>]
  : T extends ReadonlyArray<infer Item>
    ? Array<CheckQueryResultItem<Item>>
    : T;

export type ContentQueriesResults<T extends Array<unknown>> = MapContentResults<QueriesResults<T>>;

export type CheckQueriesResults<T extends Array<unknown>> = MapCheckResults<QueriesResults<T>>;

type RawReadLike<TError = DefaultError> = {
  readonly data: unknown;
  readonly isError: boolean;
  readonly isSuccess: boolean;
  readonly isFetching: boolean;
  readonly isPlaceholderData: boolean;
  readonly error: TError | null;
  readonly errorUpdateCount: number;
  readonly isFetchNextPageError?: boolean;
  readonly isFetchPreviousPageError?: boolean;
  readonly refetch: () => Promise<unknown>;
};

function isKeptRereadFailure<TError>(raw: RawReadLike<TError>): boolean {
  if (raw.data === undefined || !raw.isError) return false;
  if (raw.isFetchNextPageError === true || raw.isFetchPreviousPageError === true) return false;
  return !withdrawsRecord(raw.error);
}

/**
 * Copies every own property descriptor from `raw` onto a fresh object without invoking any getter
 * (preserving TanStack Query's tracked-property optimization) and attaches lazy, enumerable getters
 * for the extra read fields so object spread copies both raw and extra fields.
 */
function attachContentFields<TError, TResult extends RawReadLike<TError>>(raw: TResult): TResult & ContentReadFields<TError> {
  const descriptors = Object.getOwnPropertyDescriptors(raw);
  let cachedReread: ReadRereadFailure<TError> | null | undefined;
  return Object.defineProperties({}, {
    ...descriptors,
    reread: {
      enumerable: true,
      configurable: true,
      get(): ReadRereadFailure<TError> | null {
        if (cachedReread === undefined) {
          cachedReread = isKeptRereadFailure(raw)
            ? {
                count: raw.errorUpdateCount,
                retrying: raw.isFetching,
                onRetry: () => {
                  void raw.refetch();
                },
                error: raw.error as TError,
              }
            : null;
        }
        return cachedReread;
      },
    },
    nextPageError: {
      enumerable: true,
      configurable: true,
      get(): TError | null {
        return raw.isFetchNextPageError === true ? raw.error : null;
      },
    },
    confirmed: {
      enumerable: true,
      configurable: true,
      get(): boolean {
        return raw.isSuccess && !raw.isFetching && !raw.isPlaceholderData;
      },
    },
  }) as TResult & ContentReadFields<TError>;
}

function attachCheckFields<TError, TResult extends RawReadLike<TError>>(raw: TResult): TResult & CheckReadFields<TError> {
  const descriptors = Object.getOwnPropertyDescriptors(raw);
  return Object.defineProperties({}, {
    ...descriptors,
    nextPageError: {
      enumerable: true,
      configurable: true,
      get(): TError | null {
        return raw.isFetchNextPageError === true ? raw.error : null;
      },
    },
    confirmed: {
      enumerable: true,
      configurable: true,
      get(): boolean {
        return raw.isSuccess && !raw.isFetching && !raw.isPlaceholderData;
      },
    },
  }) as TResult & CheckReadFields<TError>;
}

/**
 * Reads `query.confirmed`, falling back to raw `isSuccess && !isFetching && !isPlaceholderData`
 * only when a test mocks a hook result without the `confirmed` field.
 */
export function isConfirmedRead(query: {
  confirmed?: boolean | undefined;
  isSuccess?: boolean | undefined;
  isFetching?: boolean | undefined;
  isPlaceholderData?: boolean | undefined;
}): boolean {
  return query.confirmed ?? (query.isSuccess === true && !query.isFetching && !query.isPlaceholderData);
}

/**
 * Reads raw `isSuccess` without subscribing to `isFetching` or `isPlaceholderData`.
 * Preserves exact PR 1 warm-cache timing and render tracking for effects whose base
 * predicate was raw `isSuccess`; PR 2 decides each site's transition when switching semantics.
 */
export function hasReadSucceeded(query: { isSuccess?: boolean | undefined }): boolean {
  return query.isSuccess === true;
}

/**
 * Content read (`내용 읽기`): reads screen content (records, lists, pickers, counts inside a page).
 * Exposes `reread`, `nextPageError`, and `confirmed`.
 * In PR 1, `isError` / `isSuccess` keep their raw TanStack Query meaning; PR 2 switches them so a
 * failed re-read never closes loaded content.
 */
export function useContentQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: DefinedInitialDataOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): DefinedContentQueryResult<TData, TError>;
export function useContentQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UndefinedInitialDataOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): ContentQueryResult<TData, TError>;
export function useContentQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): ContentQueryResult<TData, TError>;
export function useContentQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): ContentQueryResult<TData, TError> {
  return attachContentFields<TError, UseQueryResult<TData, TError>>(useRawQuery(options, queryClient));
}

/**
 * Paged content read (`내용 읽기`): infinite-query counterpart to `useContentQuery`.
 */
export function useContentInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: DefinedInitialDataInfiniteOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): DefinedContentInfiniteQueryResult<TData, TError>;
export function useContentInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: UndefinedInitialDataInfiniteOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): ContentInfiniteQueryResult<TData, TError>;
export function useContentInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: UseInfiniteQueryOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): ContentInfiniteQueryResult<TData, TError>;
export function useContentInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: UseInfiniteQueryOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): ContentInfiniteQueryResult<TData, TError> {
  return attachContentFields<TError, UseInfiniteQueryResult<TData, TError>>(useRawInfiniteQuery(options, queryClient));
}

/**
 * Multi-query content read (`내용 읽기`): `useQueries` counterpart to `useContentQuery`.
 */
export function useContentQueries<
  T extends Array<unknown>,
  TCombinedResult = ContentQueriesResults<T>,
>(
  {
    queries,
    combine,
    ...options
  }: {
    queries: readonly [...QueriesOptions<T>];
    combine?: (result: ContentQueriesResults<T>) => TCombinedResult;
  },
  queryClient?: QueryClient,
): TCombinedResult {
  const result = useRawQueries<T, TCombinedResult>(
    {
      ...options,
      queries,
      ...(combine
        ? {
            combine: (results) =>
              combine(results.map((item) => attachContentFields(item)) as unknown as ContentQueriesResults<T>),
          }
        : {}),
    },
    queryClient,
  );
  return (
    combine ? result : (result as unknown as RawReadLike[]).map((item) => attachContentFields(item))
  ) as TCombinedResult;
}

/**
 * Check read (`확인 읽기`): permission checks, submit eligibility, candidate authorization, and
 * header/sidebar counts that must stay closed or blank on failure.
 * Keeps raw TanStack Query error/success semantics permanently.
 */
export function useCheckQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: DefinedInitialDataOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): DefinedCheckQueryResult<TData, TError>;
export function useCheckQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UndefinedInitialDataOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): CheckQueryResult<TData, TError>;
export function useCheckQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): CheckQueryResult<TData, TError>;
export function useCheckQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): CheckQueryResult<TData, TError> {
  return attachCheckFields<TError, UseQueryResult<TData, TError>>(useRawQuery(options, queryClient));
}

/**
 * Paged check read (`확인 읽기`): infinite-query counterpart to `useCheckQuery`.
 */
export function useCheckInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: DefinedInitialDataInfiniteOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): DefinedCheckInfiniteQueryResult<TData, TError>;
export function useCheckInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: UndefinedInitialDataInfiniteOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): CheckInfiniteQueryResult<TData, TError>;
export function useCheckInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: UseInfiniteQueryOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): CheckInfiniteQueryResult<TData, TError>;
export function useCheckInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: UseInfiniteQueryOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): CheckInfiniteQueryResult<TData, TError> {
  return attachCheckFields<TError, UseInfiniteQueryResult<TData, TError>>(useRawInfiniteQuery(options, queryClient));
}

/**
 * Multi-query check read (`확인 읽기`): `useQueries` counterpart to `useCheckQuery`.
 */
export function useCheckQueries<
  T extends Array<unknown>,
  TCombinedResult = CheckQueriesResults<T>,
>(
  {
    queries,
    combine,
    ...options
  }: {
    queries: readonly [...QueriesOptions<T>];
    combine?: (result: CheckQueriesResults<T>) => TCombinedResult;
  },
  queryClient?: QueryClient,
): TCombinedResult {
  const result = useRawQueries<T, TCombinedResult>(
    {
      ...options,
      queries,
      ...(combine
        ? {
            combine: (results) =>
              combine(results.map((item) => attachCheckFields(item)) as unknown as CheckQueriesResults<T>),
          }
        : {}),
    },
    queryClient,
  );
  return (
    combine ? result : (result as unknown as RawReadLike[]).map((item) => attachCheckFields(item))
  ) as TCombinedResult;
}
