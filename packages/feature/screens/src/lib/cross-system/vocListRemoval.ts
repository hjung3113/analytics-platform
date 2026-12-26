import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';

export const PUBLIC_VOC_PAGES_KEY = ['vocs', 'public', 'pages'] as const;

export const OPERATOR_VOC_LIST_FAMILIES: readonly QueryKey[] = [
  ['vocs', 'inbox'],
  ['vocs', 'triage'],
];

export const ALL_VOC_LIST_FAMILIES: readonly QueryKey[] = [
  ...OPERATOR_VOC_LIST_FAMILIES,
  ['vocs', 'my'],
  PUBLIC_VOC_PAGES_KEY,
];

function stripFromItems<T extends { id: string }>(items: ReadonlyArray<T>, normalizedId: string): T[] | null {
  const next = items.filter((item) => item.id.toLowerCase() !== normalizedId);
  return next.length === items.length ? null : next;
}

function stripVocFromQuery(query: Query, normalizedId: string): void {
  const data = query.state.data;
  if (typeof data !== 'object' || data === null) return;

  if ('pages' in data && Array.isArray((data as { pages?: unknown }).pages)) {
    const paged = data as Record<string, unknown> & { pages: ReadonlyArray<Record<string, unknown>> };
    let changed = false;
    const pages = paged.pages.map((page) => {
      if (typeof page !== 'object' || page === null || !Array.isArray(page.items)) return page;
      const items = stripFromItems(page.items as ReadonlyArray<{ id: string }>, normalizedId);
      if (items === null) return page;
      changed = true;
      return { ...page, items };
    });
    if (changed) query.setState({ data: { ...paged, pages } });
    return;
  }

  if ('items' in data && Array.isArray((data as { items?: unknown }).items)) {
    const plain = data as Record<string, unknown> & { items: ReadonlyArray<{ id: string }> };
    const items = stripFromItems(plain.items, normalizedId);
    if (items !== null) query.setState({ data: { ...plain, items } });
  }
}

/**
 * Removes one VOC's row from every cached list query in `families` (both paged `pages[].items` and plain `{ items }` shapes)
 * while preserving sibling rows, order, page cursors, and query metadata (age, invalidation, error, status, fetch state).
 * If a list read is already under way, reapplies the removal when that read settles so a stale in-flight snapshot or a
 * cancel-with-revert cannot restore the row, while any read started afterwards keeps the server's newest answer.
 */
export function removeVocFromLists(
  client: QueryClient,
  vocId: string,
  families: ReadonlyArray<QueryKey> = ALL_VOC_LIST_FAMILIES,
): void {
  const normalizedId = vocId.toLowerCase();
  const cache = client.getQueryCache();
  const seen = new Set<Query>();
  for (const queryKey of families) {
    for (const query of cache.findAll({ queryKey })) {
      if (seen.has(query)) continue;
      seen.add(query);
      stripVocFromQuery(query, normalizedId);
      const inflight = query.state.fetchStatus !== 'idle' ? query.promise : undefined;
      if (!inflight) continue;
      const reapply = () => {
        if (query.promise === inflight && cache.get(query.queryHash) === query) {
          stripVocFromQuery(query, normalizedId);
        }
      };
      void inflight.then(reapply, reapply);
    }
  }
}
