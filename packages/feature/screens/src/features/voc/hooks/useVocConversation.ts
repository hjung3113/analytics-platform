import { apiPath } from '../../../lib/api/path';
import { apiRequest } from '../../../lib/api/client';
import { withdrawAnswers } from '../../../lib/query/refused-read';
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
  const client = useQueryClient();
  const queryKey = ['voc-conversation', vocId, kind] as const;

  return useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      withdrawAnswers(
        async () => {
          const cursor = pageParam as string;
          const query = new URLSearchParams();
          if (cursor) query.set('cursor', cursor);
          if (kind) query.set('kind', kind);
          const url = apiPath`/vocs/${vocId}/conversation` + (query.size ? '?' + query : '');
          const res = await apiRequest('GET', url, conversationPageSchema, { signal });
          return res.data;
        },
        () => client.getQueryCache().findAll({ queryKey, exact: true }),
      ),
    initialPageParam: '',
    getNextPageParam: (lastPage: ConversationPage) =>
      lastPage.page.has_more ? lastPage.page.cursor : undefined,
    enabled: Boolean(vocId),
    staleTime: 10_000,
  });
}
