import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import { PUBLIC_VOC_PAGES_KEY, removeVocFromLists, stripVocFromCachedLists } from '../../../lib/cross-system/vocListRemoval';
import { dropAnswer } from '../../../lib/query/refused-read';

export { PUBLIC_VOC_PAGES_KEY, removeVocFromLists };

/**
 * Removes one VOC's row from every cached page of every public VOC list query while preserving sibling rows, page cursors,
 * and query metadata (public-detail refusal retains its own freshness and in-flight load-more policy).
 */
export function removePublicVocFromPages(client: QueryClient, vocId: string): void {
  stripVocFromCachedLists(client, vocId, [PUBLIC_VOC_PAGES_KEY]);
}

/**
 * Handles a refused read of a public VOC list query and returns the failing query for `withdrawAnswers` to drop.
 * - If this read was already aborted (cancelled by an earlier 403), it is stale and must not affect newer reads.
 * - On 403: every other cached query in the public list family is covered. Observerless queries are dropped and removed
 *   from the cache (destroying/cancelling any in-flight read so a late 200 settles on a detached query nobody holds).
 *   Observed queries are silently cancelled so an older in-flight read cannot overwrite them, and take the same 403 error
 *   in an idle state (never left `pending`/`idle` without retry). The failing query itself settles on rethrow.
 * - On any other final answer (e.g. 400/422 cursor error): only the failing query is dropped.
 */
export function publicVocListsRefusedWith(
  client: QueryClient,
  queryKey: QueryKey,
  error: unknown,
  signal?: AbortSignal,
): Query[] {
  if (signal?.aborted) return [];
  const cache = client.getQueryCache();
  const current = cache.find({ queryKey, exact: true });
  if (!isListForbidden(error)) return current ? [current] : [];

  const errorUpdatedAt = Date.now();
  for (const query of cache.findAll({ queryKey: PUBLIC_VOC_PAGES_KEY })) {
    if (query === current) continue;
    if (query.getObserversCount() === 0) {
      dropAnswer(query);
      cache.remove(query);
    } else {
      void query.cancel({ silent: true });
      query.setState({
        data: undefined,
        status: 'error',
        error,
        errorUpdatedAt,
        fetchStatus: 'idle',
        fetchFailureCount: 0,
        fetchFailureReason: null,
      });
    }
  }
  return current ? [current] : [];
}
