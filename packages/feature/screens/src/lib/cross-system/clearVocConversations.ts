import type { ConversationPage, VocDetailEnvelope } from '@ap/feature-shared';
import type { QueryClient } from '@tanstack/react-query';
import { clearAnswer } from '../query/refused-read';
import { vocConversationPrefixKey } from './vocQueryKeys';

interface ConversationPagesData {
  pages: readonly ConversationPage[];
}

function pagesOf(data: unknown): readonly ConversationPage[] {
  if (typeof data !== 'object' || data === null || !('pages' in data)) return [];
  const pages = (data as ConversationPagesData).pages;
  return Array.isArray(pages) ? pages : [];
}

/**
 * Clears every cached conversation kind of one VOC record and ends any running or paused read.
 */
export function clearVocConversations(client: QueryClient, vocId: string): void {
  for (const query of client.getQueryCache().findAll({ queryKey: vocConversationPrefixKey(vocId) })) {
    clearAnswer(client, query);
  }
}

/**
 * Captures the conversation page objects cached for a VOC record before a detail request starts.
 */
export function snapshotVocConversationPages(
  client: QueryClient,
  vocId: string,
): ReadonlySet<ConversationPage> {
  const pages = new Set<ConversationPage>();
  for (const query of client.getQueryCache().findAll({ queryKey: vocConversationPrefixKey(vocId) })) {
    for (const page of pagesOf(query.state.data)) {
      pages.add(page);
    }
  }
  return pages;
}

/**
 * When a full detail answer omits an entry still held by a conversation page captured before that
 * detail read started, within the range the answer covers, resets every cached conversation kind of
 * the record and re-asks observed queries once.
 */
export function resetNarrowedVocConversations(
  client: QueryClient,
  vocId: string,
  answer: VocDetailEnvelope,
  pagesBeforeFetch: ReadonlySet<ConversationPage>,
): void {
  if (pagesBeforeFetch.size === 0) return;

  const inlineIds = new Set(answer.conversation_timeline.map((entry) => entry.id));
  const hasMore = answer.conversation_page.has_more;
  let oldestInlineTime = Infinity;
  if (hasMore) {
    for (const entry of answer.conversation_timeline) {
      const time = Date.parse(entry.created_at);
      if (Number.isFinite(time) && time < oldestInlineTime) {
        oldestInlineTime = time;
      }
    }
  }

  for (const query of client.getQueryCache().findAll({ queryKey: vocConversationPrefixKey(vocId) })) {
    for (const page of pagesOf(query.state.data)) {
      if (!pagesBeforeFetch.has(page)) continue;
      for (const entry of page.items) {
        if (inlineIds.has(entry.id)) continue;
        if (!hasMore) {
          void client.resetQueries({ queryKey: vocConversationPrefixKey(vocId) });
          return;
        }
        const entryTime = Date.parse(entry.created_at);
        if (Number.isFinite(entryTime) && entryTime > oldestInlineTime) {
          void client.resetQueries({ queryKey: vocConversationPrefixKey(vocId) });
          return;
        }
      }
    }
  }
}
