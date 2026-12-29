import {
  hashKey,
  QueryClientContext,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { useCallback, useContext, useSyncExternalStore } from 'react';

const CONFIRMED_QUERY_VALUE_BRAND: unique symbol = Symbol('confirmed-query-value');

/**
 * A query cache value confirmed by the real TanStack Query cache state.
 * Only {@link useConfirmedQueryValue} can construct this type because its
 * unique-symbol brand is not exported.
 */
export type ConfirmedQueryValue<T> =
  | {
      readonly [CONFIRMED_QUERY_VALUE_BRAND]: true;
      readonly state: 'known';
      readonly value: T;
    }
  | {
      readonly [CONFIRMED_QUERY_VALUE_BRAND]: true;
      readonly state: 'unknown';
      readonly pending: boolean;
    };

/**
 * Subscribes directly to the real QueryCache entry for `queryKey` (including
 * invalidation-only transitions such as `invalidateQueries({ refetchType: 'none' })`
 * and offline paused refreshes).
 *
 * Returns `state: 'known'` ONLY when the cache entry's last finished read
 * succeeded (`status === 'success'`), no fetch is active or paused
 * (`fetchStatus === 'idle'`), nothing invalidated it (`!isInvalidated`),
 * `error === null`, and the selected value is defined. Every other cache state
 * is `state: 'unknown'`.
 */
export function useConfirmedQueryValue<TData, TValue = TData>(
  queryKey: QueryKey,
  select?: (data: TData) => TValue | undefined,
  queryClient?: QueryClient,
): ConfirmedQueryValue<TValue> {
  const contextClient = useContext(QueryClientContext);
  const client = queryClient ?? contextClient;
  const queryHash = hashKey(queryKey);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!client) return () => {};
      return client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === queryHash) onStoreChange();
      });
    },
    [client, queryHash],
  );

  const getSnapshot = () => client?.getQueryCache().get<TData>(queryHash)?.state;

  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (
    state !== undefined &&
    state.status === 'success' &&
    state.fetchStatus === 'idle' &&
    !state.isInvalidated &&
    state.error === null &&
    state.data !== undefined
  ) {
    const value = select ? select(state.data) : (state.data as unknown as TValue);
    if (value !== undefined) {
      return {
        [CONFIRMED_QUERY_VALUE_BRAND]: true,
        state: 'known',
        value,
      };
    }
  }

  const pending =
    state === undefined ||
    state.fetchStatus === 'fetching' ||
    state.status === 'pending';

  return {
    [CONFIRMED_QUERY_VALUE_BRAND]: true,
    state: 'unknown',
    pending,
  };
}
