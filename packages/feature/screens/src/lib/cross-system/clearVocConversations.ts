import type { QueryClient } from '@tanstack/react-query';
import { clearAnswer } from '../query/refused-read';
import { vocConversationPrefixKey } from './vocQueryKeys';

/**
 * Clears every cached conversation kind of one VOC record and ends any running or paused read.
 */
export function clearVocConversations(client: QueryClient, vocId: string): void {
  for (const query of client.getQueryCache().findAll({ queryKey: vocConversationPrefixKey(vocId) })) {
    clearAnswer(client, query);
  }
}
