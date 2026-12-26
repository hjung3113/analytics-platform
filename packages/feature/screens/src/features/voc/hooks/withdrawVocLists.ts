import { type Query, type QueryClient, type QueryKey, notifyManager } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import { clearAnswer, dropAnswer } from '../../../lib/query/refused-read';

export type VocListFamilyName = 'triage' | 'inbox';
export type VocListFamily = readonly ['vocs', VocListFamilyName];

type RefusalState = { epoch: number; at: number };
const refusals = new WeakMap<QueryClient, Map<VocListFamilyName, RefusalState>>();
const refusalListeners = new WeakMap<QueryClient, Map<VocListFamilyName, Set<() => void>>>();

function getVocListRefusalEpoch(client: QueryClient, family: VocListFamilyName): number {
  return refusals.get(client)?.get(family)?.epoch ?? 0;
}

export function isVocListAnswerAfterRefusal(
  client: QueryClient,
  family: VocListFamilyName | null,
  dataUpdatedAt: number,
): boolean {
  const refusedAt = family ? (refusals.get(client)?.get(family)?.at ?? 0) : 0;
  return refusedAt === 0 || dataUpdatedAt > refusedAt;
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
  let byFamily = refusals.get(client);
  if (!byFamily) {
    byFamily = new Map();
    refusals.set(client, byFamily);
  }
  const prev = byFamily.get(family);
  byFamily.set(family, { epoch: (prev?.epoch ?? 0) + 1, at: Math.max(prev?.at ?? 0, Date.now()) });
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
 * Clears the other lists of an operator family after a 403, without passing the error on: each list has an answer of its own.
 * A 403 is about the reader, so it covers every tab, filter, pin and page. It can also be about one Managed System only; then the lists of
 * the others are read again, which is on the safe side.
 * A visible, enabled list with rows or a running read is asked once more. A hidden or disabled list is only cleared, and so are the later
 * triage pages. A list already in error without rows is left alone, so that two visible lists cannot keep asking each other.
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
 * Runs one page read of an operator VOC list. On a non-aborted 403 it drops this query's own answer
 * and withdraws its `family` (`null` for `my`, which stands alone). Other errors are left untouched.
 */
export async function readVocList<T>(
  { client, family, queryKey, signal }: {
    client: QueryClient;
    family: VocListFamilyName | null;
    queryKey: QueryKey;
    signal: AbortSignal;
  },
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (signal.aborted || !isListForbidden(error)) throw error;
    const refused = client.getQueryCache().find({ queryKey, exact: true });
    if (refused) dropAnswer(refused);
    if (family !== null) withdrawVocLists(client, ['vocs', family], refused);
    throw error;
  }
}
