import { type Query, type QueryClient, type QueryKey, notifyManager } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import { markVocListAnswer } from '../../../lib/cross-system/vocListRemoval';
import { clearAnswer, settleRefused } from '../../../lib/query/refused-read';

export type VocListFamilyName = 'triage' | 'inbox';
export type VocListFamily = readonly ['vocs', VocListFamilyName];

interface ListEpochs {
  mixed: number;
  fallback: number;
  systems: ReadonlyMap<string, number>;
}

const refusalEpochs = new WeakMap<QueryClient, Map<VocListFamilyName, ListEpochs>>();
const answeredIn = new WeakMap<object, number>();
const refusalListeners = new WeakMap<QueryClient, Map<VocListFamilyName, Set<() => void>>>();

function normalizedSystem(system: unknown): string | undefined {
  return typeof system === 'string' && system !== '' && system !== 'all' ? system.toLowerCase() : undefined;
}

export function vocListSystem(key: QueryKey): string | undefined {
  const [, , scope, filters] = key;
  if (scope === 'pages' || scope === 'more') {
    return typeof filters === 'object' && filters !== null && 'managedSystemId' in filters
      ? normalizedSystem(filters.managedSystemId) : undefined;
  }
  return normalizedSystem(scope);
}

function getVocListRefusalEpoch(client: QueryClient, family: VocListFamilyName, system: string | undefined): number {
  const epochs = refusalEpochs.get(client)?.get(family);
  if (!epochs) return 0;
  return system === undefined ? epochs.mixed : epochs.systems.get(system) ?? epochs.fallback;
}

/** Returns whether the query holds an answer from the current list epoch. */
export function isVocListAnswerAfterRefusal(
  client: QueryClient,
  family: VocListFamilyName | null,
  query: Pick<Query, 'queryKey'>,
): boolean {
  return family === null || (answeredIn.get(query) ?? 0) === getVocListRefusalEpoch(client, family, vocListSystem(query.queryKey));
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

export function notifyVocListChange(
  client: QueryClient,
  family: VocListFamilyName,
  systems: ReadonlySet<string>,
  matches: (system: string | undefined) => boolean,
): void {
  let byFamily = refusalEpochs.get(client);
  if (!byFamily) {
    byFamily = new Map();
    refusalEpochs.set(client, byFamily);
  }
  const previous = byFamily.get(family);
  const mixed = (previous?.mixed ?? 0) + 1;
  const fallback = matches(undefined) ? mixed : previous?.fallback ?? 0;
  const specific = new Map<string, number>();
  for (const system of new Set([...(previous?.systems.keys() ?? []), ...systems])) {
    const epoch = matches(system) ? mixed : previous?.systems.get(system) ?? previous?.fallback ?? 0;
    if (epoch !== fallback) specific.set(system, epoch);
  }
  byFamily.set(family, { mixed, fallback, systems: specific });
  for (const listener of refusalListeners.get(client)?.get(family) ?? []) listener();
}

export function notifyVocListRefusal(client: QueryClient, family: VocListFamilyName): void {
  notifyVocListChange(client, family, new Set(), () => true);
}

/** Returns the current epoch for a list context. */
export function useVocListRefusalEpoch(
  client: QueryClient,
  family: VocListFamilyName | null,
  managedSystemId: string | undefined,
): number {
  return useSyncExternalStore(
    useCallback(
      (onStoreChange) => (family ? subscribeVocListRefusal(client, family, onStoreChange) : () => undefined),
      [client, family],
    ),
    () => (family ? getVocListRefusalEpoch(client, family, normalizedSystem(managedSystemId)) : 0),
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
  const issuing = () => client.getQueryCache().find({ queryKey, exact: true });
  try {
    const answer = await read();
    const query = issuing();
    if (!signal.aborted && query) {
      markVocListAnswer(client, query);
      if (family !== null) answeredIn.set(query, getVocListRefusalEpoch(client, family, vocListSystem(queryKey)));
    }
    return answer;
  } catch (error) {
    if (signal.aborted || !isListForbidden(error)) throw error;
    const refused = issuing();
    if (refused) settleRefused(refused, error);
    if (family !== null) withdrawVocLists(client, ['vocs', family], refused);
    throw error;
  }
}
