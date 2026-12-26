import type { VocDetailEnvelope } from '@ap/feature-shared';
import type { Query, QueryClient } from '@tanstack/react-query';
import { ApiError } from '../../../lib/api/types';
import { resetNavCounts } from '../../../lib/query/navCounts';
import { dropAnswer } from '../../../lib/query/refused-read';

const DETAIL_PREFIXES = [
  ['voc'],
  ['voc-conversation'],
  ['voc-public'],
  ['voc-public-update-candidates'],
  ['voc-recommendations'],
] as const;

export function evictDeniedVocRead(client: QueryClient, deniedListKeyHash: string): void {
  const lists = { queryKey: ['vocs'] };
  for (const query of client.getQueryCache().findAll(lists)) {
    // The observer can retain the previous query for search placeholders after removal.
    dropAnswer(query);
  }
  // Keep the active 403 and its observer in place so settlement cannot start another read.
  client.removeQueries({ ...lists, predicate: (query) => query.queryHash !== deniedListKeyHash });
  for (const queryKey of DETAIL_PREFIXES) client.removeQueries({ queryKey });
  resetNavCounts(client);
}

/** The answer is about the record, so another read gets the same one. A refused cursor (400) or a passing failure is not. */
export function isConversationRefused(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

/**
 * The cached conversation answers that a refused read of one VOC takes with it (`withdrawAnswers`): those of every kind, as the server
 * decides on the VOC before it looks at the kind. The entries that came with the detail go too; the rest of the detail has its own read.
 */
export function conversationRefusedWith(client: QueryClient, vocId: string, error: unknown): Query[] {
  if (!isConversationRefused(error)) return [];
  const cache = client.getQueryCache();
  // `setState` leaves the age of the detail and a pending re-read of it as they are.
  const detail = cache.find<Partial<VocDetailEnvelope>>({ queryKey: ['voc', vocId], exact: true });
  if (detail?.state.data?.conversation_timeline !== undefined) {
    detail.setState({ data: { ...detail.state.data, conversation_timeline: [], conversation_page: { has_more: false } } });
  }
  return cache.findAll({ queryKey: ['voc-conversation', vocId] });
}
