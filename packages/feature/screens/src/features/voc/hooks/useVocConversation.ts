import { type ConversationPage, conversationPageSchema } from '@ap/feature-shared';
import { type UseInfiniteQueryResult, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../../lib/api/client';
import { apiPath } from '../../../lib/api/path';
import {
  type VocConversationKind,
  normalizeVocId,
  vocConversationQueryKey,
} from '../../../lib/cross-system/vocQueryKeys';
import { isFinalAnswer, withdrawsRecord } from '../../../lib/query/refused-read';
import { markVocConversationAccepted, withdrawVocRecord } from './withdrawVocRecord';

export type { ConversationPage };

export interface UseVocConversationParams {
  vocId: string;
  kind?: VocConversationKind;
}

export function useVocConversation(
  params: UseVocConversationParams,
): UseInfiniteQueryResult<{ pages: ConversationPage[] }> {
  const { vocId, kind } = params;
  const client = useQueryClient();
  const normalizedId = normalizeVocId(vocId);

  return useInfiniteQuery({
    queryKey: vocConversationQueryKey(normalizedId, kind),
    queryFn: async ({ pageParam, signal }) => {
      const cursor = pageParam as string;
      const query = new URLSearchParams();
      if (cursor) query.set('cursor', cursor);
      if (kind) query.set('kind', kind);
      const url = apiPath`/vocs/${normalizedId}/conversation` + (query.size ? '?' + query : '');
      try {
        const res = await apiRequest('GET', url, conversationPageSchema, { signal });
        if (!signal.aborted) markVocConversationAccepted(client, normalizedId);
        return res.data;
      } catch (error) {
        if (withdrawsRecord(error) && !signal.aborted) {
          withdrawVocRecord(client, normalizedId, error);
        }
        throw error;
      }
    },
    initialPageParam: '',
    getNextPageParam: (lastPage: ConversationPage) =>
      lastPage.page.has_more ? lastPage.page.cursor : undefined,
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
    enabled: Boolean(vocId),
    staleTime: 10_000,
  });
}
