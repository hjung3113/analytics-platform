import { type Query, type QueryClient, type QueryKey, notifyManager } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import { clearAnswer, dropAnswer, withdrawsRecord } from '../../../lib/query/refused-read';

export type VocListFamilyName = 'triage' | 'inbox';
export type VocListFamily = readonly ['vocs', VocListFamilyName];

const refusalEpochs = new WeakMap<QueryClient, Map<VocListFamilyName, number>>();
const refusalListeners = new WeakMap<QueryClient, Map<VocListFamilyName, Set<() => void>>>();

function getVocListRefusalEpoch(client: QueryClient, family: VocListFamilyName): number {
  return refusalEpochs.get(client)?.get(family) ?? 0;
}

function subscribeVocListRefusal(
  client: QueryClient,
  family: VocListFamilyName,
  listener: () => void,
): () => void {
  let byFamily = refusalListeners.get(client);
  if (!byFamily) {
    byFamily = new Map();
    refusalListeners.set(client, byFamily);
  }
  let listeners = byFamily.get(family);
  if (!listeners) {
    listeners = new Set();
    byFamily.set(family, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyVocListRefusal(client: QueryClient, family: VocListFamilyName): void {
  let byFamily = refusalEpochs.get(client);
  if (!byFamily) {
    byFamily = new Map();
    refusalEpochs.set(client, byFamily);
  }
  byFamily.set(family, (byFamily.get(family) ?? 0) + 1);
  const listeners = refusalListeners.get(client)?.get(family);
  if (listeners) {
    for (const listener of listeners) listener();
  }
}

/**
 * Notifies mounted list hooks in the same operator family when a 403 clears cached answers,
 * so retained pages, placeholder data and later-page requests reset immediately.
 */
export function useVocListRefusalEpoch(client: QueryClient, family: VocListFamilyName | null): number {
  return useSyncExternalStore(
    useCallback(
      (onStoreChange) => (family ? subscribeVocListRefusal(client, family, onStoreChange) : () => undefined),
      [client, family],
    ),
    () => (family ? getVocListRefusalEpoch(client, family) : 0),
    () => 0,
  );
}

/**
 * Clears sibling operator VOC lists in the same family on a 403 refusal without passing the error
 * to another query. A 403 is about the reader, so it covers every tab, filter, pin and page; it can also be about one
 * Managed System only, and then the lists of the others are read again, which is on the safe side. Unobserved and disabled queries are cleared only; observed and enabled queries
 * with data or an active read are cleared and asked once for their own selection; queries already
 * in error without data are skipped; later triage pages (`['vocs', 'triage', 'more']`) are cleared
 * and never asked by this rule.
 */
function withdrawVocLists(
  client: QueryClient,
  family: VocListFamily,
  refusedQuery?: Query,
): void {
  const queries = client.getQueryCache().findAll({ queryKey: family });
  const toClearOnly: Query[] = [];
  const toClearAndAsk: Query[] = [];

  for (const query of queries) {
    if (query === refusedQuery) continue;
    const isTriageMore = family[1] === 'triage' && query.queryKey[2] === 'more';
    if (isTriageMore || query.getObserversCount() === 0 || query.isDisabled()) {
      toClearOnly.push(query);
      continue;
    }
    if (query.state.status === 'error' && query.state.data === undefined && query.state.fetchStatus === 'idle') {
      continue;
    }
    if (query.state.data !== undefined || query.state.fetchStatus !== 'idle') {
      toClearAndAsk.push(query);
    }
  }

  notifyManager.batch(() => {
    for (const query of toClearOnly) clearAnswer(client, query);
    for (const query of toClearAndAsk) {
      clearAnswer(client, query);
      void query.fetch().catch(() => undefined);
    }
    notifyVocListRefusal(client, family[1]);
  });
}

/**
 * Runs one page read of an operator VOC list. A final answer drops this query's own answer, and a 403 also covers its
 * `family` (`null` for `my`, which stands alone). A read that was cancelled has no effect.
 * `retained` is a query the caller still draws from although the cache may have forgotten it.
 */
export async function readVocList<T>(
  { client, family, queryKey, signal, retained }: {
    client: QueryClient;
    family: VocListFamilyName | null;
    queryKey: QueryKey;
    signal: AbortSignal;
    retained?: (() => Query | undefined) | undefined;
  },
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (signal.aborted) throw error;
    const cache = client.getQueryCache();
    const refused = cache.find({ queryKey, exact: true });
    if (refused && withdrawsRecord(error)) dropAnswer(refused);
    if (family !== null && isListForbidden(error)) {
      const kept = retained?.();
      if (kept && kept !== refused && cache.get(kept.queryHash) !== kept) clearAnswer(client, kept);
      withdrawVocLists(client, ['vocs', family], refused);
    }
    throw error;
  }
}
