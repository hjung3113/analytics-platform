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

function cachedLists(client: QueryClient, families: ReadonlyArray<QueryKey>): Query[] {
  return [...new Set(families.flatMap((queryKey) => client.getQueryCache().findAll({ queryKey })))];
}

/**
 * Takes the row out now, and once more when a read that is already running ends, because that answer may be older than the removal. The read
 * itself goes on: a first page or a «더 불러오기» press that somebody waits for still arrives. `afterRead` runs in the same microtask as the
 * second removal, before a list is drawn. A failed or cancelled read can bring back the rows from before it, so it is handled the same way.
 * A read that began after the removal is left alone.
 */
function stripNowAndAfterRead(client: QueryClient, query: Query, normalizedId: string, afterRead?: () => void): void {
  stripVocFromQuery(query, normalizedId);
  const running = query.state.fetchStatus !== 'idle' ? query.promise : undefined;
  if (running === undefined) return;
  const again = () => {
    if (client.getQueryCache().get(query.queryHash) !== query) return;
    stripVocFromQuery(query, normalizedId);
    afterRead?.();
  };
  void running.then(() => {
    if (query.promise === running) again();
  }, again);
}

/**
 * Removes one VOC's row from the cached lists in `families` without asking the server again.
 * Used by the public-detail refusal path, which already enforces the public access rule directly.
 */
export function stripVocFromCachedLists(client: QueryClient, vocId: string, families: ReadonlyArray<QueryKey>): void {
  for (const query of cachedLists(client, families)) stripNowAndAfterRead(client, query, vocId.toLowerCase());
}

/**
 * Removes one VOC's row from the cached lists in `families` and marks them stale. It does not read them again: they ask the server on their
 * next focus or mount, as any stale list does, so the freed place is filled then. Only the menu counts are asked now.
 */
export function removeVocFromLists(
  client: QueryClient,
  vocId: string,
  families: ReadonlyArray<QueryKey> = ALL_VOC_LIST_FAMILIES,
): void {
  const normalizedId = vocId.toLowerCase();
  const lists = cachedLists(client, families);
  const affected = lists.filter((query) => hasVocInQuery(query, normalizedId) || query.state.fetchStatus !== 'idle');

  notifyManager.batch(() => {
    for (const query of affected) {
      // An answer to the running read makes the list fresh again, so it is marked once more after it.
      stripNowAndAfterRead(client, query, normalizedId, () => {
        if (query.state.data !== undefined) query.invalidate();
      });
      if (query.state.data !== undefined) query.invalidate();
    }

    // Every cached list has lost the row by now. A list the cache has let go cannot be reached, whether or not another list holds the row,
    // so its older mark is what keeps a retained page from drawing the row again.
    for (const family of ['inbox', 'triage', 'my'] as const) {
      if (!families.some((key) => key[1] === family)) continue;
      notifyVocListRemoval(client, family, () => {
        for (const query of client.getQueryCache().findAll({ queryKey: ['vocs', family] })) markVocListAnswer(client, query);
      });
    }
    if (affected.some((query) => !isPublicQuery(query))) invalidateNavCounts(client);
  });
}
