import {
  hashKey,
  QueryClientContext,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { useCallback, useContext, useSyncExternalStore } from 'react';

class KnownValue<T> {
  protected readonly confirmed = true;
  readonly state = 'known';
  readonly value: T;

  constructor(value: T) {
    this.value = value;
  }
}

class UnknownValue {
  protected readonly confirmed = true;
  readonly state = 'unknown';
  readonly pending: boolean;

  constructor(pending: boolean) {
    this.pending = pending;
  }
}

/**
 * A query cache value confirmed by the real TanStack Query cache state.
 * Only {@link useConfirmedQueryValue} can construct this type because its
 * backing classes are unexported and hold a protected brand that object
 * spreads do not copy.
 */
export type ConfirmedQueryValue<T> = KnownValue<T> | UnknownValue;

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
 *
 * The value is for controls that re-render, not for an effect that runs once.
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
      return new KnownValue(value);
    }
  }

  const pending =
    state === undefined ||
    state.fetchStatus === 'fetching' ||
    state.status === 'pending';

  return new UnknownValue(pending);
}
