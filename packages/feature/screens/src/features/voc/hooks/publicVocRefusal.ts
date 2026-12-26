import type { PublicVocListResponse } from '@ap/feature-shared';
import type { InfiniteData, Query, QueryClient, QueryKey } from '@tanstack/react-query';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';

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
 * Cached public VOC list queries covered by a refused list read.
 * A 403 drops every cached query in the public list family; any other final answer drops only the failing query itself.
 */
export function publicVocListsRefusedWith(client: QueryClient, queryKey: QueryKey, error: unknown): Query[] {
  if (isListForbidden(error)) return client.getQueryCache().findAll({ queryKey: PUBLIC_VOC_PAGES_KEY });
  const current = client.getQueryCache().find({ queryKey, exact: true });
  return current ? [current] : [];
}
