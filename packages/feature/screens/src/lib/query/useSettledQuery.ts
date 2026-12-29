import {
  type DefaultError,
  type FetchStatus,
  type QueryClient,
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
  hashKey,
  useQuery,
} from '@tanstack/react-query';
import { useState } from 'react';

/**
 * The outcome of a query that has finished at least one read for the current enabled key.
 *
 * - `waiting`: disabled, or the first read for this mount/key has not ended yet (including
 *   while fetching or paused offline over warm or invalidated cache data).
 * - `settled`: a read for this mount/key ended with data. Holds that answer across a later
 *   background refresh (such as tab return) so controls keep their identity and focus until
 *   the refresh ends, then updates to the fresh outcome.
 * - `failed`: a read for this mount/key ended with an error (initial or refetch error).
 */
export type SettledQueryOutcome<TData, TError = DefaultError> =
  | { readonly status: 'waiting' }
  | { readonly status: 'settled'; readonly data: TData }
  | { readonly status: 'failed'; readonly error: TError };

const WAITING: SettledQueryOutcome<never, never> = { status: 'waiting' };

export type SettledQueryOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
> = Omit<UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>, 'enabled'> & {
  enabled?: boolean;
};

/**
 * Runs `useQuery` and reports its outcome only after the read has ended (`fetchStatus === 'idle'`;
 * a paused read has not ended). Once a read has ended for the current enabled key, a subsequent
 * background refresh keeps the last ended outcome until that refresh ends; removing or resetting
 * the cache entry (`status === 'pending'`) returns to `waiting`.
 */
export function useSettledQuery<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: SettledQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  queryClient?: QueryClient,
): {
  outcome: SettledQueryOutcome<TData, TError>;
  fetchStatus: FetchStatus;
  refetch: UseQueryResult<TData, TError>['refetch'];
} {
  const query = useQuery(options, queryClient);
  const enabled = options.enabled !== false;
  const scope = enabled ? hashKey(options.queryKey) : null;

  const [last, setLast] = useState<{
    scope: string | null;
    outcome: SettledQueryOutcome<TData, TError>;
  }>({ scope, outcome: WAITING });

  const prior: SettledQueryOutcome<TData, TError> =
    last.scope === scope ? last.outcome : WAITING;

  let outcome = prior;
  if (scope === null || query.status === 'pending') {
    outcome = WAITING;
  } else if (query.fetchStatus === 'idle') {
    if (query.error !== null) {
      if (prior.status !== 'failed' || !Object.is(prior.error, query.error)) {
        outcome = { status: 'failed', error: query.error };
      }
    } else if (query.status === 'success') {
      if (prior.status !== 'settled' || !Object.is(prior.data, query.data)) {
        outcome = { status: 'settled', data: query.data };
      }
    }
  }

  if (last.scope !== scope || last.outcome !== outcome) {
    setLast({ scope, outcome });
  }

  return { outcome, fetchStatus: query.fetchStatus, refetch: query.refetch };
}
