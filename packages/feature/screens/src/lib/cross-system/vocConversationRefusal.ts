import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import { type Query, type QueryClient, type QueryKey, skipToken, useQuery } from '@tanstack/react-query';
import { ApiError } from '../api/types';

export interface VocConversationRefusal {
  error: unknown;
  detailSucceeded: boolean;
}

type VocConversationRefusals = Record<string, VocConversationRefusal | undefined>;

// Own top-level key so no existing prefix removal (`['voc']`, `['voc-conversation']`, `['vocs']`) or `findAll` matches it.
const refusalKey = ['voc-conversation-refusal'] as const;

function normalizeVocId(vocId: string): string {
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
  return refusals?.[normalizeVocId(vocId)];
}

function getVocConversationRefusal(
  client: QueryClient,
  vocId: string,
): VocConversationRefusal | undefined {
  return client.getQueryData<VocConversationRefusals>(refusalKey)?.[normalizeVocId(vocId)];
}

function recordVocConversationRefusal(client: QueryClient, vocId: string, error: unknown): boolean {
  const id = normalizeVocId(vocId);
  const existing = getVocConversationRefusal(client, id);
  const hadRecord = existing !== undefined;
  client.setQueryData<VocConversationRefusals>(refusalKey, (states) => ({
    ...states,
    [id]: { error, detailSucceeded: existing?.detailSucceeded ?? false },
  }));
  return hadRecord;
}

export function clearVocConversationRefusal(client: QueryClient, vocId: string): void {
  const id = normalizeVocId(vocId);
  client.setQueryData<VocConversationRefusals>(refusalKey, (states) => {
    if (!states?.[id]) return states;
    return { ...states, [id]: undefined };
  });
}

/**
 * Records a conversation refusal for one VOC:
 * 1. Remembers whether a record already stood, then sets the record to this error.
 * 2. Resets every other conversation query of this VOC (ending its fetch silently and clearing its data),
 *    and returns the refusing query so `withdrawAnswers` drops its own answer.
 * 3. Empties `conversation_timeline` and `conversation_page` on `['voc', id]`, and — only when no record
 *    stood before — invalidates `['voc', id]` so an active detail cancels any running fetch and re-reads.
 */
export function conversationRefusedWith(
  client: QueryClient,
  vocId: string,
  refusingQueryKey: QueryKey,
  error: unknown,
): Query[] {
  if (!isConversationRefused(error)) return [];
  const id = normalizeVocId(vocId);
  const hadRecord = recordVocConversationRefusal(client, id, error);
  const cache = client.getQueryCache();
  const refusingQuery = cache.find({ queryKey: refusingQueryKey, exact: true });
  for (const query of cache.findAll({ queryKey: ['voc-conversation', id] })) {
    if (query !== refusingQuery) {
      query.reset();
    }
  }
  const detail = cache.find<Partial<VocDetailEnvelope>>({ queryKey: ['voc', id], exact: true });
  if (detail?.state.data?.conversation_timeline !== undefined) {
    detail.setState({
      data: { ...detail.state.data, conversation_timeline: [], conversation_page: { has_more: false } },
    });
  }
  if (!hadRecord) {
    void client.invalidateQueries({ queryKey: ['voc', id], exact: true });
  }
  return refusingQuery ? [refusingQuery] : [];
}

/**
 * Records that a detail read has succeeded since a standing refusal, and when the response carries
 * `conversation_timeline`, revalidates that VOC's conversation queries once the detail commits.
 * The refusal record stays until a conversation read itself succeeds.
 */
export function onVocDetailRead(
  client: QueryClient,
  vocId: string,
  data: VocDetailEnvelope | VocSummaryEnvelope,
): void {
  const id = normalizeVocId(vocId);
  const current = getVocConversationRefusal(client, id);
  if (!current) return;
  if (!current.detailSucceeded) {
    client.setQueryData<VocConversationRefusals>(refusalKey, (states) => {
      const existing = states?.[id];
      if (!existing || existing.detailSucceeded) return states;
      return { ...states, [id]: { ...existing, detailSucceeded: true } };
    });
  }
  if (!('conversation_timeline' in data)) return;
  const detail = client.getQueryCache().find({ queryKey: ['voc', id], exact: true });
  void detail?.promise?.then(
    async () => {
      // Allow a synchronously-chained refusing conversation query to finish unwinding to `fetchStatus: 'idle'`.
      await Promise.resolve();
      if (getVocConversationRefusal(client, id)) {
        void client.invalidateQueries({ queryKey: ['voc-conversation', id] });
      }
    },
    () => undefined,
  );
}
