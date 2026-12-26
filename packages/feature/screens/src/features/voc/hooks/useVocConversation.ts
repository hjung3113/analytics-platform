import { withdrawAnswers } from '../../../lib/query/refused-read';
import {
  clearVocConversationRefusal,
  conversationRefusedWith,
} from '../../../lib/cross-system/vocConversationRefusal';
import { apiPath } from '../../../lib/api/path';
import { apiRequest } from '../../../lib/api/client';
import { type ConversationPage, conversationPageSchema } from '@ap/feature-shared';
import { type UseInfiniteQueryResult, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';

export type { ConversationPage };

export interface UseVocConversationParams {
  vocId: string;
  kind?: 'public_update' | 'reporter_reply' | 'internal_comment';
}

export function useVocConversation(
  params: UseVocConversationParams,
): UseInfiniteQueryResult<{ pages: ConversationPage[] }> {
  const { vocId, kind } = params;
  const normalizedVocId = vocId.toLowerCase();
  const client = useQueryClient();
  const queryKey = ['voc-conversation', normalizedVocId, kind] as const;

  return useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      withdrawAnswers(async () => {
        const cursor = pageParam as string;
        const query = new URLSearchParams();
        if (cursor) query.set('cursor', cursor);
        if (kind) query.set('kind', kind);
        const url = apiPath`/vocs/${normalizedVocId}/conversation` + (query.size ? '?' + query : '');
        const res = await apiRequest('GET', url, conversationPageSchema, { signal });
        if (!signal.aborted) clearVocConversationRefusal(client, normalizedVocId);
        return res.data;
      }, (error) => (signal.aborted ? [] : conversationRefusedWith(client, normalizedVocId, queryKey, error))),
    initialPageParam: '',
    getNextPageParam: (lastPage: ConversationPage) =>
      lastPage.page.has_more ? lastPage.page.cursor : undefined,
    enabled: Boolean(vocId),
    staleTime: 10_000,
  });
}
