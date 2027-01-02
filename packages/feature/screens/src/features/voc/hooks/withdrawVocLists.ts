import { type Query, type QueryClient, type QueryKey, notifyManager } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import { markVocListAnswer } from '../../../lib/cross-system/vocListRemoval';
import { clearAnswer, settleRefused } from '../../../lib/query/refused-read';

export type VocListFamilyName = 'triage' | 'inbox';
export type VocListFamily = readonly ['vocs', VocListFamilyName];

/** How many refusals each family has seen. It counts and does not use the clock, which can be set back. */
const refusalEpochs = new WeakMap<QueryClient, Map<VocListFamilyName, number>>();
/** The epoch in which a list got its rows. A refusal empties every cached list, so an older epoch means a list the cache had already let go. */
const answeredIn = new WeakMap<object, number>();
const refusalListeners = new WeakMap<QueryClient, Map<VocListFamilyName, Set<() => void>>>();

function getVocListRefusalEpoch(client: QueryClient, family: VocListFamilyName): number {
  return refusalEpochs.get(client)?.get(family) ?? 0;
}

/** Whether `query`, which may have left the cache, got its rows after the last refusal of its family. */
export function isVocListAnswerAfterRefusal(client: QueryClient, family: VocListFamilyName | null, query: object): boolean {
  return family === null || (answeredIn.get(query) ?? 0) === getVocListRefusalEpoch(client, family);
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
 * Clears the other lists of an operator family after a 403, without passing the error on: each list has an answer of its own.
 * A 403 is about the reader, so it covers every tab, filter, pin and page. It can also be about one Managed System only; then the lists of
 * the others are read again, which is on the safe side.
 * A visible, enabled list with rows or a running read is asked once more. A hidden or disabled list is only cleared. A list already in error
 * without rows is left alone, so that two visible lists cannot keep asking each other. The triage chain itself, refused while it was
 * extending, still held its first page: like any visible list with rows it is cleared and asked once more, from page one.
 */
function withdrawVocLists(
  client: QueryClient,
  family: VocListFamily,
  refusedQuery?: Query,
  refusedWhileExtending = false,
): void {
  const queries = client.getQueryCache().findAll({ queryKey: family });
  const toClearOnly: Query[] = [];
  const toClearAndAsk: Query[] = [];

  for (const query of queries) {
    if (query === refusedQuery) {
      if (
        family[1] === 'triage' &&
        refusedWhileExtending &&
        query.getObserversCount() > 0 &&
        !query.isDisabled()
      ) {
        toClearAndAsk.push(query);
      }
      continue;
    }
    if (query.getObserversCount() === 0 || query.isDisabled()) {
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
    for (const query of toClearAndAsk) clearAnswer(client, query);
    for (const query of toClearAndAsk) {
      if (query.isActive()) void query.fetch().catch(() => undefined);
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
      if (family !== null) answeredIn.set(query, getVocListRefusalEpoch(client, family));
    }
    return answer;
  } catch (error) {
    if (signal.aborted || !isListForbidden(error)) throw error;
    const refused = issuing();
    // Read before settling, which ends the read and with it this mark.
    const refusedWhileExtending = refused?.state.fetchMeta?.fetchMore !== undefined;
    if (refused) {
      // This refusal answered the invalidation. A later invalidation may ask the selected VOC again.
      if (refused.queryKey[2] === 'selected') refused.setState({ isInvalidated: false });
      settleRefused(refused, error);
    }
    if (family !== null) withdrawVocLists(client, ['vocs', family], refused, refusedWhileExtending);
    throw error;
  }
}
