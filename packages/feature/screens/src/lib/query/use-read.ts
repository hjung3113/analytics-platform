import {
  type DefaultError,
  type DefinedInitialDataInfiniteOptions,
  type DefinedInitialDataOptions,
  type DefinedUseInfiniteQueryResult,
  type DefinedUseQueryResult,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
  type UndefinedInitialDataInfiniteOptions,
  type UndefinedInitialDataOptions,
  useInfiniteQuery as useRawInfiniteQuery,
  useQuery as useRawQuery,
  type UseInfiniteQueryOptions,
  type UseInfiniteQueryResult,
  type UseQueryOptions,
  type UseQueryResult,
} from '@tanstack/react-query';

import { withdrawsRecord } from './refused-read';

/**
 * Check reads (`확인 읽기`): plain re-exports of TanStack Query's read hooks (#5016).
 * Every read keeps its raw meaning everywhere — permission checks, submit gates, effects,
 * candidate lists, and paging keep reading the raw result with zero wrapper drift.
 */
export {
  useInfiniteQuery as useCheckInfiniteQuery,
  useQueries as useCheckQueries,
  useQuery as useCheckQuery,
} from '@tanstack/react-query';

type ContentViewInput = {
  readonly data: unknown;
  readonly isError: boolean;
  readonly isRefetchError?: boolean;
  readonly isSuccess: boolean;
  readonly status: string;
  readonly error: unknown;
};

function isKeptContentFailure(raw: ContentViewInput): boolean {
  if (!raw.isError || raw.data === undefined) return false;
  // TanStack Query sets `isRefetchError` to `isError && hasData && !isFetchNextPageError && !isFetchPreviousPageError`.
  // When `data !== undefined && isError`, `isRefetchError === false` means a paging failure in either direction,
  // which always keeps the loaded pages on screen. A whole re-read failure keeps the data unless the server refused it.
  if (raw.isRefetchError === false) return true;
  return !withdrawsRecord(raw.error);
}

/**
 * Pure content-view projection of a TanStack Query read result (#5016).
 * Only code that draws screen content asks for `contentView(read)`; decisions keep reading the raw result.
 *
 * When a re-read fails and previous data is still present (not a server refusal, or a paging failure in
 * either direction), the view reports success (`isError: false`, `isRefetchError: false`, `isSuccess: true`,
 * `status: 'success'`, `error: null`). All other fields remain raw.
 *
 * Own property descriptors are copied without invoking getters and the projected fields are lazy, enumerable
 * getters, preserving TanStack Query's tracked-property optimization (no extra render on a successful refresh)
 * and object-spread compatibility.
 */
export function contentView<TResult extends ContentViewInput>(raw: TResult): TResult {
  const descriptors = Object.getOwnPropertyDescriptors(raw);
  return Object.defineProperties({}, {
    ...descriptors,
    isError: {
      enumerable: true,
      configurable: true,
      get() {
        return isKeptContentFailure(raw) ? false : raw.isError;
      },
    },
    isRefetchError: {
      enumerable: true,
      configurable: true,
      get() {
        return isKeptContentFailure(raw) ? false : raw.isRefetchError;
      },
    },
    isSuccess: {
      enumerable: true,
      configurable: true,
      get() {
        return isKeptContentFailure(raw) ? true : raw.isSuccess;
      },
    },
    status: {
      enumerable: true,
      configurable: true,
      get() {
        return isKeptContentFailure(raw) ? 'success' : raw.status;
      },
    },
    error: {
      enumerable: true,
      configurable: true,
      get() {
        return isKeptContentFailure(raw) ? null : raw.error;
      },
    },
  }) as TResult;
}

/**
 * Content read (`내용 읽기`): `contentView` applied to a query whose result is only drawn (#5016).
 * For reads that also feed a decision (permission, submit, effect, candidates, paging), call `useCheckQuery`
 * and pass the raw result to `contentView(...)` only in the drawing branch.
 */
export function useContentQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: DefinedInitialDataOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): DefinedUseQueryResult<TData, TError>;
export function useContentQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UndefinedInitialDataOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): UseQueryResult<TData, TError>;
export function useContentQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): UseQueryResult<TData, TError>;
export function useContentQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): UseQueryResult<TData, TError> {
  return contentView(useRawQuery(options, queryClient));
}

/**
 * Paged content read (`내용 읽기`): `contentView` applied to an infinite query whose result is only drawn (#5016).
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
): DefinedUseInfiniteQueryResult<TData, TError>;
export function useContentInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: UndefinedInitialDataInfiniteOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): UseInfiniteQueryResult<TData, TError>;
export function useContentInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: UseInfiniteQueryOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): UseInfiniteQueryResult<TData, TError>;
export function useContentInfiniteQuery<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: UseInfiniteQueryOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey, TPageParam>,
  queryClient?: QueryClient,
): UseInfiniteQueryResult<TData, TError> {
  return contentView(useRawInfiniteQuery(options, queryClient));
}
