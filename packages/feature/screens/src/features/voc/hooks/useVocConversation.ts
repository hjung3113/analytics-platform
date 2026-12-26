import { withdrawAnswers } from '../../../lib/query/refused-read';
import {
  clearVocConversationRefusal,
  nextVocReadSeq,
  recordVocConversationRefusal,
  useVocReadState,
  vocConversationKeyForGeneration,
} from '../../../lib/cross-system/vocReadState';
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
  const { generation } = useVocReadState(normalizedVocId);
  const queryKey = vocConversationKeyForGeneration(normalizedVocId, generation, kind);

  return useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const readSeq = nextVocReadSeq();
      const data = await withdrawAnswers(async () => {
        const cursor = pageParam as string;
        const query = new URLSearchParams();
        if (cursor) query.set('cursor', cursor);
        if (kind) query.set('kind', kind);
        const url = apiPath`/vocs/${normalizedVocId}/conversation` + (query.size ? '?' + query : '');
        const res = await apiRequest('GET', url, conversationPageSchema, { signal });
        return res.data;
      }, (error) => (signal.aborted ? [] : recordVocConversationRefusal(client, normalizedVocId, generation, error)));
      if (!signal.aborted) {
        const standing = clearVocConversationRefusal(client, normalizedVocId, generation, readSeq);
        if (standing) throw standing.error;
      }
      return data;
    },
    initialPageParam: '',
    getNextPageParam: (lastPage: ConversationPage) =>
      lastPage.page.has_more ? lastPage.page.cursor : undefined,
    enabled: Boolean(vocId),
    staleTime: 10_000,
  });
}
