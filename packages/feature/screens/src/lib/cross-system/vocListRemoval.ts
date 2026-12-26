import { type Query, type QueryClient, type QueryKey, notifyManager } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { invalidateNavCounts } from '../query/navCounts';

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

type VocListRevisionFamily = 'inbox' | 'triage' | 'my';
type RevisionEntry = { revision: number; listeners: Set<() => void> };
/** The revision in which a list got its rows. A count and not a time, because the clock can be set back. */
const answeredIn = new WeakMap<object, number>();
const removalRevisions = new WeakMap<QueryClient, Map<VocListRevisionFamily, RevisionEntry>>();

function getRevisionEntry(client: QueryClient, family: VocListRevisionFamily): RevisionEntry {
  let byFamily = removalRevisions.get(client);
  if (!byFamily) {
    byFamily = new Map();
    removalRevisions.set(client, byFamily);
  }
  let entry = byFamily.get(family);
  if (!entry) {
    entry = { revision: 0, listeners: new Set() };
    byFamily.set(family, entry);
  }
  return entry;
}

function notifyVocListRemoval(client: QueryClient, family: VocListRevisionFamily, markCached: () => void): void {
  const entry = getRevisionEntry(client, family);
  entry.revision += 1;
  markCached();
  for (const listener of entry.listeners) listener();
}

/** Marks a list whose rows are free of every row removed so far: the server has just answered it, or the row was taken out of it. */
export function markVocListAnswer(client: QueryClient, query: Query): void {
  const family = revisionFamilyOf(query);
  if (family !== null) answeredIn.set(query, getRevisionEntry(client, family).revision);
}

/** Whether `query` may still lend its rows. A list the cache had let go keeps an old mark, because a removal could not reach it. */
export function isVocListAnswerAfterRemoval(client: QueryClient, family: VocListRevisionFamily, query: object): boolean {
  return (answeredIn.get(query) ?? 0) === (removalRevisions.get(client)?.get(family)?.revision ?? 0);
}

/**
 * Subscribes a mounted VOC list hook to single-row removals in its family without marking a
 * family-wide 403 refusal, so placeholder and retained pages drop the removed row immediately.
 */
export function useVocListRemovalRevision(
  client: QueryClient,
  family: VocListRevisionFamily,
): number {
  return useSyncExternalStore(
    useCallback(
      (onStoreChange) => {
        const entry = getRevisionEntry(client, family);
        entry.listeners.add(onStoreChange);
        return () => {
          entry.listeners.delete(onStoreChange);
        };
      },
      [client, family],
    ),
    () => removalRevisions.get(client)?.get(family)?.revision ?? 0,
    () => 0,
  );
}

function isPublicQuery(query: Query): boolean {
  return (
    query.queryKey[0] === 'vocs' &&
    query.queryKey[1] === 'public' &&
    query.queryKey[2] === 'pages'
  );
}

function revisionFamilyOf(query: Query): VocListRevisionFamily | null {
  if (query.queryKey[0] !== 'vocs') return null;
  const view = query.queryKey[1];
  return view === 'inbox' || view === 'triage' || view === 'my' ? view : null;
}

function stripFromItems<T extends { id: string }>(items: ReadonlyArray<T>, normalizedId: string): T[] | null {
  const next = items.filter((item) => item.id.toLowerCase() !== normalizedId);
  return next.length === items.length ? null : next;
}

function hasVocInQuery(query: Query, normalizedId: string): boolean {
  const data = query.state.data;
  if (typeof data !== 'object' || data === null) return false;
  if ('pages' in data && Array.isArray((data as { pages?: unknown }).pages)) {
    const pages = (data as { pages: ReadonlyArray<Record<string, unknown>> }).pages;
    return pages.some(
      (page) =>
        typeof page === 'object' &&
        page !== null &&
        Array.isArray(page.items) &&
        (page.items as ReadonlyArray<{ id: string }>).some((item) => item.id.toLowerCase() === normalizedId),
    );
  }
  if ('items' in data && Array.isArray((data as { items?: unknown }).items)) {
    return (data as { items: ReadonlyArray<{ id: string }> }).items.some(
      (item) => item.id.toLowerCase() === normalizedId,
    );
  }
  return false;
}

function stripVocFromQuery(query: Query, normalizedId: string): boolean {
  const data = query.state.data;
  if (typeof data !== 'object' || data === null) return false;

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
    return changed;
  }

  if ('items' in data && Array.isArray((data as { items?: unknown }).items)) {
    const plain = data as Record<string, unknown> & { items: ReadonlyArray<{ id: string }> };
    const items = stripFromItems(plain.items, normalizedId);
    if (items !== null) {
      query.setState({ data: { ...plain, items } });
      return true;
    }
  }
  return false;
}

/**
 * Removes one VOC's row from cached queries in `families` without cancelling or invalidating them.
 * If a read is already under way, reapplies the removal when that read settles so a stale snapshot
 * cannot restore the row while preserving in-flight load-more and freshness metadata.
 * Used by the public-detail refusal path, which already enforces the public access rule directly.
 */
export function stripVocFromCachedLists(
  client: QueryClient,
  vocId: string,
  families: ReadonlyArray<QueryKey>,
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

/**
 * Removes one VOC's row from every cached list query in `families` (both paged `pages[].items` and plain `{ items }` shapes),
 * ends any running read of those lists without reverting the stripped state, and asks each visible non-public list once more
 * inside a single `notifyManager.batch`. Hidden lists and public lists are marked stale without fetching now so their next mount
 * asks the server. Does nothing when no list in `families` holds the row or has a running read.
 */
export function removeVocFromLists(
  client: QueryClient,
  vocId: string,
  families: ReadonlyArray<QueryKey> = ALL_VOC_LIST_FAMILIES,
): void {
  const normalizedId = vocId.toLowerCase();
  const cache = client.getQueryCache();
  const seen = new Set<Query>();
  const affected: Query[] = [];

  for (const queryKey of families) {
    for (const query of cache.findAll({ queryKey })) {
      if (seen.has(query)) continue;
      seen.add(query);
      if (hasVocInQuery(query, normalizedId) || query.state.fetchStatus !== 'idle') {
        affected.push(query);
      }
    }
  }

  if (affected.length === 0) return;

  const affectedFamilies = new Set<VocListRevisionFamily>();
  let hasNonPublicAffected = false;

  notifyManager.batch(() => {
    for (const query of affected) {
      stripVocFromQuery(query, normalizedId);
      if (query.state.fetchStatus !== 'idle') {
        // Silent cancel aborts the in-flight read without reverting to `#revertState`, so the
        // stripped row stays gone and the stale read cannot clear `isInvalidated` on settlement.
        void query.cancel({ silent: true });
        query.setState({ fetchStatus: 'idle' });
      }
      query.invalidate();

      const publicList = isPublicQuery(query);
      if (!publicList) {
        hasNonPublicAffected = true;
        const family = revisionFamilyOf(query);
        if (family !== null) affectedFamilies.add(family);
        if (query.getObserversCount() > 0 && !query.isDisabled()) {
          void query.fetch().catch(() => undefined);
        }
      }
    }

    // Every cached list has lost the row by now; only the ones out of reach keep an older mark.
    for (const family of affectedFamilies) {
      notifyVocListRemoval(client, family, () => {
        for (const query of cache.findAll({ queryKey: ['vocs', family] })) markVocListAnswer(client, query);
      });
    }
    if (hasNonPublicAffected) {
      invalidateNavCounts(client);
    }
  });
}
