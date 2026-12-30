import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import { PUBLIC_VOC_PAGES_KEY, removeVocFromLists, stripVocFromCachedLists } from '../../../lib/cross-system/vocListRemoval';
import { dropAnswer, settleRefused } from '../../../lib/query/refused-read';

export { PUBLIC_VOC_PAGES_KEY, removeVocFromLists };

/**
 * Removes one VOC's row from every cached page of every public VOC list query while preserving sibling rows, page cursors,
 * and query metadata (public-detail refusal retains its own freshness and in-flight load-more policy).
 */
export function removePublicVocFromPages(client: QueryClient, vocId: string): void {
  stripVocFromCachedLists(client, vocId, [PUBLIC_VOC_PAGES_KEY]);
}

/**
 * A public list 403 also covers every other cached query in the public list family. Observerless queries are removed
 *   from the cache (destroying/cancelling any in-flight read so a late 200 settles on a detached query nobody holds).
 *   Observed queries are silently cancelled so an older in-flight read cannot overwrite them, and take the same 403 error
 *   in an idle state. The feature query client settles the failed query, including its paging policy.
 */
export function publicVocListsRefusedWith(
  client: QueryClient,
  queryKey: QueryKey,
  error: unknown,
  signal?: AbortSignal,
): void {
  if (signal?.aborted || !isListForbidden(error)) return;
  const cache = client.getQueryCache();
  const current = cache.find({ queryKey, exact: true });

  for (const query of cache.findAll({ queryKey: PUBLIC_VOC_PAGES_KEY })) {
    if (query === current) continue;
    if (query.getObserversCount() === 0) {
      dropAnswer(query);
      cache.remove(query);
    } else {
      settleRefused(query, error);
    }
  }
}
