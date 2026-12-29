import type { Query, QueryClient, QueryKey, QueryOptions } from '@tanstack/react-query';

import { UnauthenticatedError } from '../api/unauthenticated';

/** Both the feature API and the bridge's system reads carry their HTTP status on the error. */
function httpStatus(error: unknown): number | undefined {
  return error instanceof Error && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;
}

/** A 401, in either form the reads throw it. */
function isUnauthenticated(error: unknown): boolean {
  return error instanceof UnauthenticatedError || httpStatus(error) === 401;
}

/**
 * For `retry`: asking again would get the same answer, a 401 included. A timeout (408), a limiter (429), a 5xx, a malformed answer and a
 * network error may pass. Whether the record leaves the screen is another question: `withdrawsRecord`.
 */
export function isFinalAnswer(error: unknown): boolean {
  if (isUnauthenticated(error)) return true;
  const status = httpStatus(error);
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * For the cache and the screen: the server answered that this reader may not have the record, because it is gone or refused. A 401 is about
 * the session, not about the record: it only starts the host's session check, and the host clears the cache if the session is over (CPBR-24).
 * Until then the content and any typed text stay. `isLostRead` of `@ap/contracts` cannot be used here: it reads the outcome of an adapter
 * envelope, and these reads throw an `ApiError` with an HTTP status.
 */
export function withdrawsRecord(error: unknown): boolean {
  return isFinalAnswer(error) && !isUnauthenticated(error);
}

/** Retire a refused response at the cache, for all readers of the key and future mounts. */
export function retireRefusedAnswers(client: QueryClient): void {
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    const { action, query } = event;
    if ((action.type !== 'error' && action.type !== 'failed') || !withdrawsRecord(action.error)) return;
    const status = httpStatus(action.error);
    if (query.state.fetchMeta?.fetchMore && status !== 403 && status !== 404) return;
    if (action.type === 'failed') settleRefused(query, action.error);
    else dropAnswer(query);
  });
}

type CachedAnswer = Pick<Query, 'state' | 'setState'>;

/** Takes the answer out of a cached query and leaves the query to its observers. A success without data is no state, so it becomes pending. */
export function dropAnswer(query: CachedAnswer): void {
  query.setState({ data: undefined, fetchMeta: null, ...(query.state.status === 'success' ? { status: 'pending' as const } : {}) });
}

/**
 * Clears a cached answer and ends any running or paused read on that query.
 * Observed queries are reset in place; unobserved queries are dropped, destroyed and removed from the cache.
 */
export function clearAnswer(client: QueryClient, query: Query): void {
  if (query.getObserversCount() > 0) {
    query.reset();
    return;
  }
  dropAnswer(query);
  query.destroy();
  client.getQueryCache().remove(query);
}

/**
 * Ends the read of a query and writes the refusal as its outcome, in one step. Until a read has settled, TanStack Query can put back the
 * state from before it (an observer that leaves cancels with `revert`), and that state holds the withdrawn answer. A silent cancel settles
 * the read, so nothing is left to put back, whoever leaves, returns or asks next.
 */
export function settleRefused(query: Query, error: unknown): void {
  const refusal = error instanceof Error ? error : new Error(String(error));
  void query.cancel({ silent: true });
  query.setState({
    data: undefined,
    status: 'error',
    error: refusal,
    errorUpdatedAt: Date.now(),
    errorUpdateCount: query.state.errorUpdateCount + 1,
    fetchStatus: 'idle',
    fetchMeta: null,
    fetchFailureCount: 0,
    fetchFailureReason: null,
  });
}

/**
 * Runs one read and, when it is refused, drops the answers `refused` names. Queries take it as `withdrawOnRefusal`; only a page read of an
 * infinite query calls it in its `queryFn`, because TanStack Query puts its own `behavior` on those.
 * When `signal` is aborted, the read was already cancelled and its late refusal has no effect.
 */
export async function withdrawAnswers<T>(
  read: () => T | Promise<T>,
  refused: (error: unknown) => Iterable<CachedAnswer>,
  signal?: AbortSignal | (() => AbortSignal | undefined),
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (withdrawsRecord(error)) {
      const readSignal = typeof signal === 'function' ? signal() : signal;
      if (!readSignal?.aborted) {
        for (const query of refused(error)) dropAnswer(query);
      }
    }
    throw error;
  }
}

/** A name of its own: query-core does not export its type for this option, and declarations need one. */
export interface RefusalBehavior<TData> {
  onFetch: NonNullable<QueryOptions<TData, Error, TData, QueryKey>['behavior']>['onFetch'];
}

/**
 * A refusal can also cover other keys. Name those keys here. The feature query
 * client retires the answer of the read itself.
 * `TData` is always written out. Left to inference, the result depended on the order in which files are checked, so an omitted one is `never`
 * and does not compile where the option is given to a query (a bare `const` still does).
 */
export function withdrawOnRefusal<TData = never>(alsoRefused: (error: unknown) => Iterable<CachedAnswer>): RefusalBehavior<NoInfer<TData>> {
  return {
    onFetch: (context) => {
      const read = context.fetchFn;
      // Read `context.signal` lazily inside the refusal branch only: reading it eagerly in `onFetch`
      // marks TanStack Query's `#abortSignalConsumed` before `queryFn` runs (including while paused offline)
      // and changes unmount cancellation in `Query.removeObserver`.
      context.fetchFn = () => withdrawAnswers(read, alsoRefused, () => context.signal);
    },
  };
}
