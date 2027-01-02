import type { QueryKey, QueryOptions } from '@tanstack/react-query';

import { dropAnswer, withdrawsRecord, type CachedAnswer } from './read-retention';

export { clearAnswer, dropAnswer, hasFetchedAnswer, isFinalAnswer, ownsReadRetention, retireRefusedAnswers, settleRefused, withdrawsRecord } from './read-retention';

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
