import type { Query, QueryKey, QueryOptions } from '@tanstack/react-query';

import { ApiError } from '../api/types';
import { UnauthenticatedError } from '../api/unauthenticated';

/**
 * The server answered that this reader may not have the record: it is gone, refused, or the session is over. A timeout (408), a limiter
 * (429), a 5xx, a malformed answer and a network error may pass. Same line as `isLostRead` of `@ap/contracts`, which cannot be used here:
 * it reads the outcome of an adapter envelope, and these reads throw an `ApiError` with an HTTP status.
 */
export function isRefusal(error: unknown): boolean {
  if (error instanceof UnauthenticatedError) return true;
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

/** Takes the answer out of a cached query and leaves the query to its observers. A success without data is no state, so it becomes pending. */
export function dropAnswer(query: Pick<Query, 'state' | 'setState'>): void {
  query.setState({ data: undefined, ...(query.state.status === 'success' ? { status: 'pending' as const } : {}) });
}

/** A name of its own: query-core does not export its type for this option, and declarations need one. */
export interface RefusalBehavior<TData> {
  onFetch: NonNullable<QueryOptions<TData, Error, TData, QueryKey>['behavior']>['onFetch'];
}

/**
 * Query option `behavior`: a refused read takes the cached answer with it, for every observer and every later mount (#4757). TanStack Query
 * keeps `data` when a re-read fails, so without this a transient failure after the refusal would show the withdrawn answer again. With it,
 * `isError` with `data` means a transient failure, and `isError` without `data` means there is nothing to show.
 * Pair it with a `retry` that does not ask again after a refusal. It is an option, not a wrapper of `queryFn`, because a `queryFn` is not
 * given its query or client in this version of TanStack Query.
 * `refuses`: the failures that withdraw this read, when they are fewer than every refusal.
 */
export function withdrawOnRefusal<TData>(refuses: (error: unknown) => boolean = isRefusal): RefusalBehavior<TData> {
  return {
    onFetch: (context, query) => {
      const read = context.fetchFn;
      context.fetchFn = async () => {
        try {
          return await read();
        } catch (error) {
          if (refuses(error)) dropAnswer(query);
          throw error;
        }
      };
    },
  };
}
