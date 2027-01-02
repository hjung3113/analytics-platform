import { type QueryClient, type QueryKey, notifyManager } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { isListForbidden } from '../../../lib/cross-system/useListDenial';
import { markVocListAnswer } from '../../../lib/cross-system/vocListRemoval';
import { clearAnswer, settleRefused } from '../../../lib/query/refused-read';

export type VocListFamilyName = 'triage' | 'inbox';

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
 * Runs one page read of an operator VOC list. A non-aborted 403 settles the query at once, and the cache listener withdraws what was known
 * before. The mounted hooks of the `family` (`null` for `my`, which stands alone) hear of it, because they keep rows of their own. The
 * triage chain, refused while it was extending, still held its first page, so like any visible list with rows it is asked once more.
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
    notifyManager.batch(() => {
      if (refused) settleRefused(refused, error);
      if (family === 'triage' && refused?.isActive() && refusedWhileExtending) {
        clearAnswer(client, refused);
        void refused.fetch().catch(() => undefined);
      }
      if (family !== null) notifyVocListRefusal(client, family);
    });
    throw error;
  }
}
