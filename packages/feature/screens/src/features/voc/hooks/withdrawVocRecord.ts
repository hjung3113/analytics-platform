import type { VocDetailEnvelope } from '@ap/feature-shared';
import { type Query, type QueryClient, notifyManager } from '@tanstack/react-query';
import { clearVocConversations } from '../../../lib/cross-system/clearVocConversations';
import {
  normalizeVocId,
  vocConversationPrefixKey,
  vocDetailQueryKey,
} from '../../../lib/cross-system/vocQueryKeys';
import { ALL_VOC_LIST_FAMILIES, removeVocFromLists } from '../../../lib/cross-system/vocListRemoval';
import { clearAnswer, dropAnswer, settleRefused } from '../../../lib/query/refused-read';

/**
 * Maximum time from a conversation refusal that the stripped detail body may stay visible while the
 * deciding detail re-read runs. This is a judgement, not a measurement (reversible; leaves room for
 * one quick failure, its 1 s retry delay, and a normal answer).
 */
export const VOC_REFUSAL_DECISION_LIMIT_MS = 5_000;

const deciding = new WeakSet<Query>();
const reasked = new WeakMap<Query, Promise<unknown>>();
const removedWhileDeciding = new WeakMap<QueryClient, Set<string>>();

function markRemovedWhileDeciding(client: QueryClient, vocId: string): void {
  let ids = removedWhileDeciding.get(client);
  if (!ids) {
    ids = new Set();
    removedWhileDeciding.set(client, ids);
  }
  ids.add(normalizeVocId(vocId));
}

function clearRemovedWhileDeciding(client: QueryClient, vocId: string): void {
  const ids = removedWhileDeciding.get(client);
  if (!ids) return;
  ids.delete(normalizeVocId(vocId));
  if (ids.size === 0) removedWhileDeciding.delete(client);
}

function findVocDetailQuery(client: QueryClient, vocId: string): Query | undefined {
  return client.getQueryCache().find({ queryKey: vocDetailQueryKey(vocId), exact: true });
}

function findVocConversationQueries(client: QueryClient, vocId: string): Query[] {
  return client.getQueryCache().findAll({ queryKey: vocConversationPrefixKey(vocId) });
}

function hasFullVocDetail(data: unknown): data is VocDetailEnvelope {
  return typeof data === 'object' && data !== null && 'title' in data;
}

/**
 * Whether this VOC's detail is currently deciding after a conversation refusal.
 * Conversation hooks read this in `enabled` so no conversation read starts during the interval.
 */
export function isVocRecordDeciding(client: QueryClient, vocId: string): boolean {
  const normalizedId = normalizeVocId(vocId);
  const detailQuery = findVocDetailQuery(client, normalizedId);
  if (detailQuery !== undefined) {
    clearRemovedWhileDeciding(client, normalizedId);
    return deciding.has(detailQuery);
  }
  return removedWhileDeciding.get(client)?.has(normalizedId) ?? false;
}

function stripDetailConversation(query: Query): void {
  const data = query.state.data;
  if (!hasFullVocDetail(data)) return;
  query.setState({
    data: {
      ...data,
      conversation_timeline: [],
      conversation_page: { ...data.conversation_page, has_more: false },
    },
    status: 'success',
    error: null,
  });
}

function askObservedConversations(client: QueryClient, vocId: string): void {
  for (const query of findVocConversationQueries(client, vocId)) {
    reasked.delete(query);
    if (query.getObserversCount() > 0) {
      void query.fetch().catch(() => undefined);
      if (query.state.fetchStatus === 'fetching' && query.promise !== undefined) {
        reasked.set(query, query.promise);
      }
    }
  }
}

function followDetailDecision(client: QueryClient, detailQuery: Query, vocId: string): void {
  deciding.add(detailQuery);
  let active = true;
  let expired = false;
  let reasking = false;

  const end = (clearConversations = true): void => {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    unsubscribe();
    if (clearConversations) {
      clearVocConversations(client, vocId);
    }
    deciding.delete(detailQuery);
  };

  const ask = (): void => {
    void client.invalidateQueries({ queryKey: detailQuery.queryKey, exact: true });
  };

  const timer = setTimeout(() => {
    if (!active) return;
    expired = true;
    dropAnswer(detailQuery);
  }, VOC_REFUSAL_DECISION_LIMIT_MS);

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (!active || event.query !== detailQuery) return;
    if (event.type === 'removed') {
      markRemovedWhileDeciding(client, vocId);
      end();
      dropAnswer(detailQuery);
      return;
    }
    if (event.type === 'observerRemoved') {
      if (detailQuery.getObserversCount() === 0) {
        end();
        clearAnswer(client, detailQuery);
      }
      return;
    }
    if (
      event.type !== 'updated' ||
      detailQuery.getObserversCount() === 0 ||
      detailQuery.state.fetchStatus !== 'idle'
    ) {
      return;
    }
    const actionType = event.action.type;
    if (actionType !== 'success' && actionType !== 'error' && actionType !== 'setState') return;
    if (actionType === 'success') {
      if (hasFullVocDetail(detailQuery.state.data)) {
        end(false);
        askObservedConversations(client, vocId);
      } else {
        end();
      }
      return;
    }
    if (detailQuery.state.status === 'error') {
      end();
      dropAnswer(detailQuery);
      return;
    }
    if (reasking) return;
    reasking = true;
    try {
      if (expired && detailQuery.state.data !== undefined) {
        dropAnswer(detailQuery);
      }
      ask();
    } finally {
      reasking = false;
    }
  });

  ask();
}

/**
 * Handles a non-aborted conversation refusal (403/404) for one VOC record.
 *
 * - Clears every conversation kind of the record at once and holds new conversation reads until the
 *   deciding detail settles.
 * - Strips inline conversation entries from the kept detail, ends any older detail read, and asks
 *   the detail once under the 5 s decision limit.
 * - On a refusal of the marked re-ask promise itself, settles the detail as unavailable and removes
 *   the row from VOC lists.
 */
export function withdrawVocRecord(
  client: QueryClient,
  vocId: string,
  refusing: Query | undefined,
  error: unknown,
): void {
  const normalizedId = normalizeVocId(vocId);
  notifyManager.batch(() => {
    const repeated =
      refusing !== undefined &&
      refusing.promise !== undefined &&
      reasked.get(refusing) === refusing.promise;

    for (const query of findVocConversationQueries(client, normalizedId)) {
      reasked.delete(query);
    }
    clearVocConversations(client, normalizedId);

    const detailQuery = findVocDetailQuery(client, normalizedId);
    if (!detailQuery || deciding.has(detailQuery)) return;

    if (repeated) {
      if (detailQuery.getObserversCount() > 0) {
        settleRefused(detailQuery, error);
      } else {
        clearAnswer(client, detailQuery);
      }
      removeVocFromLists(client, normalizedId, ALL_VOC_LIST_FAMILIES);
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

    followDetailDecision(client, detailQuery, normalizedId);
  });
}
