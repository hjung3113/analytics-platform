import type { PublicVocListResponse } from '@ap/feature-shared';
import type { InfiniteData, Query, QueryClient, QueryKey } from '@tanstack/react-query';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import { dropAnswer } from '../../../lib/query/refused-read';

export const PUBLIC_VOC_PAGES_KEY = ['vocs', 'public', 'pages'] as const;

type PublicVocPagesData = InfiniteData<PublicVocListResponse, string | undefined>;

function stripVocFromQuery(query: Query, vocId: string): void {
  const data = query.state.data as PublicVocPagesData | undefined;
  if (!data?.pages) return;
  let changed = false;
  const pages = data.pages.map((page) => {
    const items = page.items.filter((item) => item.id !== vocId);
    if (items.length === page.items.length) return page;
    changed = true;
    return { ...page, items };
  });
  if (changed) query.setState({ data: { ...data, pages } });
}

/**
 * Removes one VOC's row from every cached page of every public VOC list query while preserving sibling rows, page cursors,
 * and query metadata (age, invalidation, error, status, fetch state).
 * If a list read is already under way, reapplies the removal when that read's promise settles (before React's batched
 * notification renders) so `infiniteQueryBehavior`'s stale `oldPages` snapshot or a cancel-with-revert cannot restore the
 * row, while any read started afterwards keeps the server's newest answer.
 * `evictDeniedVocRead` cannot be used here because it drops and removes all `['vocs']` lists, detail queries, and nav counts.
 */
export function removePublicVocFromPages(client: QueryClient, vocId: string): void {
  const cache = client.getQueryCache();
  for (const query of cache.findAll({ queryKey: PUBLIC_VOC_PAGES_KEY })) {
    stripVocFromQuery(query, vocId);
    const inflight = query.state.fetchStatus !== 'idle' ? query.promise : undefined;
    if (!inflight) continue;
    const reapply = () => {
      if (query.promise === inflight && cache.get(query.queryHash) === query) {
        stripVocFromQuery(query, vocId);
      }
    };
    void inflight.then(reapply, reapply);
  }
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
