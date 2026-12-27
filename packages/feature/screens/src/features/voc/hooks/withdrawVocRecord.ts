import type { VocDetailEnvelope } from '@ap/feature-shared';
import { type Query, type QueryClient, isCancelledError, notifyManager } from '@tanstack/react-query';
import { normalizeVocId, vocDetailQueryKey } from '../../../lib/cross-system/vocQueryKeys';
import { ALL_VOC_LIST_FAMILIES, removeVocFromLists } from '../../../lib/cross-system/vocListRemoval';
import { clearAnswer, dropAnswer, settleRefused } from '../../../lib/query/refused-read';

/**
 * Maximum time from a conversation refusal that the stripped detail body may stay visible while the
 * deciding detail re-read runs. This is a judgement, not a measurement (reversible; leaves room for
 * one quick failure, its 1 s retry delay, and a normal answer).
 */
export const VOC_REFUSAL_DECISION_LIMIT_MS = 5_000;

type DetailRefusalState = 'none' | 'deciding' | 'asked';

interface DetailRefusalEntry {
  state: DetailRefusalState;
  stopFollowing?: (() => void) | undefined;
}

const detailRefusalStates = new WeakMap<Query, DetailRefusalEntry>();

function getEntry(query: Query): DetailRefusalEntry {
  let entry = detailRefusalStates.get(query);
  if (!entry) {
    entry = { state: 'none' };
    detailRefusalStates.set(query, entry);
  }
  return entry;
}

function findVocDetailQuery(client: QueryClient, vocId: string): Query | undefined {
  const normalizedId = normalizeVocId(vocId);
  const exact = client.getQueryCache().find({ queryKey: vocDetailQueryKey(normalizedId), exact: true });
  if (exact) return exact;
  return client
    .getQueryCache()
    .findAll({ queryKey: ['voc'] })
    .find(
      (query) =>
        query.queryKey.length === 2 &&
        typeof query.queryKey[1] === 'string' &&
        normalizeVocId(query.queryKey[1]) === normalizedId,
    );
}

function findVocConversationQueries(client: QueryClient, vocId: string): Query[] {
  const normalizedId = normalizeVocId(vocId);
  return client
    .getQueryCache()
    .findAll({ queryKey: ['voc-conversation'] })
    .filter(
      (query) => typeof query.queryKey[1] === 'string' && normalizeVocId(query.queryKey[1]) === normalizedId,
    );
}

function clearVocConversations(client: QueryClient, vocId: string): void {
  for (const query of findVocConversationQueries(client, vocId)) {
    clearAnswer(client, query);
  }
}

function stripDetailConversation(query: Query): void {
  const data = query.state.data;
  if (typeof data !== 'object' || data === null || !('title' in data)) return;
  const envelope = data as VocDetailEnvelope;
  query.setState({
    data: {
      ...envelope,
      conversation_timeline: [],
      conversation_page: { ...envelope.conversation_page, has_more: false },
    },
    status: 'success',
    error: null,
  });
}

function askObservedConversations(client: QueryClient, vocId: string): void {
  for (const query of findVocConversationQueries(client, vocId)) {
    if (query.getObserversCount() > 0) {
      void client.refetchQueries({ queryKey: query.queryKey, exact: true, type: 'active' });
    }
  }
}

/**
 * Resets the per-detail `asked` state back to `none` once a conversation page for this VOC is
 * accepted by the server.
 */
export function markVocConversationAccepted(client: QueryClient, vocId: string): void {
  const detailQuery = findVocDetailQuery(client, vocId);
  if (!detailQuery) return;
  const entry = detailRefusalStates.get(detailQuery);
  if (entry?.state === 'asked') {
    entry.state = 'none';
  }
}

function followDetailDecision(
  client: QueryClient,
  detailQuery: Query,
  vocId: string,
  entry: DetailRefusalEntry,
  startDataUpdateCount: number,
): void {
  let active = true;

  const stop = (): void => {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    unsubscribe();
    if (entry.stopFollowing === stop) entry.stopFollowing = undefined;
  };

  const timer = setTimeout(() => {
    if (!active) return;
    dropAnswer(detailQuery);
  }, VOC_REFUSAL_DECISION_LIMIT_MS);

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (!active || event.query !== detailQuery) return;
    if (event.type === 'removed') {
      stop();
      entry.state = 'none';
      dropAnswer(detailQuery);
      return;
    }
    if (event.type === 'observerRemoved' && detailQuery.getObserversCount() === 0) {
      stop();
      entry.state = 'none';
      clearAnswer(client, detailQuery);
    }
  });

  entry.stopFollowing = stop;

  const finish = (outcome: 'settled' | 'cancelled' | 'error'): void => {
    if (!active) return;
    if (client.getQueryCache().get(detailQuery.queryHash) !== detailQuery) {
      stop();
      entry.state = 'none';
      dropAnswer(detailQuery);
      return;
    }
    if (detailQuery.getObserversCount() === 0) {
      stop();
      entry.state = 'none';
      clearAnswer(client, detailQuery);
      return;
    }
    if (outcome === 'cancelled') {
      stop();
      entry.state = 'none';
      dropAnswer(detailQuery);
      void client.invalidateQueries({ queryKey: detailQuery.queryKey, exact: true });
      return;
    }
    if (outcome === 'error') {
      stop();
      entry.state = 'none';
      dropAnswer(detailQuery);
      return;
    }

    const { status, data, dataUpdateCount } = detailQuery.state;
    if (status === 'success' && data !== undefined && dataUpdateCount > startDataUpdateCount) {
      if (typeof data === 'object' && data !== null && 'title' in data) {
        stop();
        entry.state = 'asked';
        askObservedConversations(client, vocId);
        return;
      }
      // Summary envelope: conversations stay cleared; vocDetailQueryOptions removes operator list rows.
      stop();
      entry.state = 'none';
      return;
    }

    stop();
    entry.state = 'none';
    dropAnswer(detailQuery);
  };

  const follow = (promise: Promise<unknown> | undefined): void => {
    if (!active) return;
    if (promise === undefined) {
      finish('settled');
      return;
    }
    void promise.then(
      () => {
        if (!active) return;
        if (detailQuery.promise !== undefined && detailQuery.promise !== promise) {
          follow(detailQuery.promise);
          return;
        }
        finish('settled');
      },
      (err: unknown) => {
        if (!active) return;
        if (detailQuery.promise !== undefined && detailQuery.promise !== promise) {
          follow(detailQuery.promise);
          return;
        }
        if (isCancelledError(err)) {
          if (detailQuery.state.fetchStatus !== 'idle' && detailQuery.promise !== undefined) {
            follow(detailQuery.promise);
            return;
          }
          finish('cancelled');
          return;
        }
        finish('error');
      },
    );
  };

  follow(detailQuery.promise);
}

/**
 * Handles a non-aborted conversation refusal (403/404) for one VOC record.
 *
 * - Clears every conversation kind of the record at once.
 * - Strips inline conversation entries from the kept detail, ends any older detail read, and asks
 *   the detail once under the 5 s decision limit.
 * - Owns every end of that deciding detail read (full answer, summary, 403/404, transient failure,
 *   5 s limit, cancellation, removal, close, 401).
 * - On a repeated conversation refusal after a readable detail answered (`asked`), settles the
 *   detail itself with the refusal error and removes the row from VOC lists.
 */
export function withdrawVocRecord(client: QueryClient, vocId: string, error: unknown): void {
  notifyManager.batch(() => {
    clearVocConversations(client, vocId);

    const detailQuery = findVocDetailQuery(client, vocId);
    if (!detailQuery) return;

    const entry = getEntry(detailQuery);

    if (entry.state === 'deciding') {
      return;
    }

    if (entry.state === 'asked') {
      entry.state = 'none';
      if (detailQuery.getObserversCount() > 0) {
        settleRefused(detailQuery, error);
      } else {
        clearAnswer(client, detailQuery);
      }
      removeVocFromLists(client, vocId, ALL_VOC_LIST_FAMILIES);
      return;
    }

    if (detailQuery.getObserversCount() === 0) {
      clearAnswer(client, detailQuery);
      return;
    }

    if (detailQuery.state.data !== undefined) {
      stripDetailConversation(detailQuery);
    } else {
      detailQuery.reset();
    }

    const startDataUpdateCount = detailQuery.state.dataUpdateCount;
    entry.state = 'deciding';
    void client.invalidateQueries({ queryKey: detailQuery.queryKey, exact: true });
    followDetailDecision(client, detailQuery, vocId, entry, startDataUpdateCount);
  });
}
