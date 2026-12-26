import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import { type Query, type QueryClient, skipToken, useQuery } from '@tanstack/react-query';
import { ApiError } from '../api/types';

export interface VocConversationRefusal {
  error: unknown;
  order: number;
}

type VocConversationRefusals = Record<string, VocConversationRefusal | undefined>;

let readOrder = 0;

export function startVocConversationRead(): number {
  return ++readOrder;
}

// Own top-level key so no existing prefix removal (`['voc']`, `['voc-conversation']`, `['vocs']`) or `findAll` matches it.
const refusalKey = ['voc-conversation-refusal'] as const;

function refusalStateKey(vocId: string): string {
  return vocId.toLowerCase();
}

/** A 403 or 404 refuses this VOC's conversation; other 4xx statuses (such as 400) and transient failures do not. */
function isConversationRefused(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

export function useVocConversationRefusal(vocId: string): VocConversationRefusal | undefined {
  // This cache belongs to the feature session. Keep the refusal across tab switches,
  // remounts and ordinary detail/conversation cache expiry.
  const refusals = useQuery<VocConversationRefusals>({ queryKey: refusalKey, queryFn: skipToken, gcTime: Infinity }).data;
  return refusals?.[refusalStateKey(vocId)];
}

function getVocConversationRefusal(
  client: QueryClient,
  vocId: string,
): VocConversationRefusal | undefined {
  return client.getQueryData<VocConversationRefusals>(refusalKey)?.[refusalStateKey(vocId)];
}

function recordVocConversationRefusal(client: QueryClient, vocId: string, error: unknown): void {
  const order = startVocConversationRead();
  const key = refusalStateKey(vocId);
  client.setQueryData<VocConversationRefusals>(refusalKey, (states) => ({
    ...states,
    [key]: { error, order },
  }));
}

export function clearVocConversationRefusal(
  client: QueryClient,
  vocId: string,
  readStartedAt: number,
): void {
  const key = refusalStateKey(vocId);
  client.setQueryData<VocConversationRefusals>(refusalKey, (states) => {
    const existing = states?.[key];
    if (!existing || readStartedAt <= existing.order) return states;
    return { ...states, [key]: undefined };
  });
}

/**
 * Records a conversation refusal for one VOC and names the cached conversation queries that `withdrawAnswers` drops with it.
 * Also clears the inline timeline on `['voc', vocId]` without touching the rest of the detail.
 */
export function conversationRefusedWith(client: QueryClient, vocId: string, error: unknown): Query[] {
  if (!isConversationRefused(error)) return [];
  recordVocConversationRefusal(client, vocId, error);
  const cache = client.getQueryCache();
  // `setState` leaves the age of the detail and a pending re-read of it as they are.
  const detail = cache.find<Partial<VocDetailEnvelope>>({ queryKey: ['voc', vocId], exact: true });
  if (detail?.state.data?.conversation_timeline !== undefined) {
    detail.setState({
      data: { ...detail.state.data, conversation_timeline: [], conversation_page: { has_more: false } },
    });
  }
  return cache.findAll({ queryKey: ['voc-conversation', vocId] });
}

/**
 * Reconciles a detail response with an active conversation refusal:
 * - A summary answer without `conversation_timeline` clears nothing.
 * - A detail read started at or before the refusal strips its timeline before storage, preserving all other fields.
 * - A detail read started after the refusal clears the record and revalidates that VOC's conversation queries.
 */
export function settleVocDetailConversation<T extends VocDetailEnvelope | VocSummaryEnvelope>(
  client: QueryClient,
  vocId: string,
  data: T,
  readStartedAt: number,
): T {
  if (!('conversation_timeline' in data)) return data;
  const refusal = getVocConversationRefusal(client, vocId);
  if (!refusal) return data;
  if (readStartedAt <= refusal.order) {
    return { ...data, conversation_timeline: [], conversation_page: { has_more: false } };
  }
  clearVocConversationRefusal(client, vocId, readStartedAt);
  void client.invalidateQueries({ queryKey: ['voc-conversation', vocId] });
  return data;
}
