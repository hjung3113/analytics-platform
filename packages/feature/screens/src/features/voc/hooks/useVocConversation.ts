import { type ConversationPage, conversationPageSchema } from '@ap/feature-shared';
import { type UseInfiniteQueryResult, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { apiRequest } from '../../../lib/api/client';
import { apiPath } from '../../../lib/api/path';
import {
  type VocConversationKind,
  normalizeVocId,
  vocConversationQueryKey,
} from '../../../lib/cross-system/vocQueryKeys';
import { withdrawsRecord } from '../../../lib/query/refused-read';
import { isVocRecordDeciding, isVocRecordReadable, withdrawVocRecord } from './withdrawVocRecord';

export type { ConversationPage };

export interface UseVocConversationParams {
  vocId: string;
  kind?: VocConversationKind;
}

export type UseVocConversationResult = UseInfiniteQueryResult<{ pages: ConversationPage[] }> & {
  isReadable?: () => boolean;
};

export function useVocConversation(params: UseVocConversationParams): UseVocConversationResult {
  const { vocId, kind } = params;
  const client = useQueryClient();
  const normalizedId = normalizeVocId(vocId);
  const queryKey = vocConversationQueryKey(normalizedId, kind);

  const query = useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const cursor = pageParam as string;
      const query = new URLSearchParams();
      if (cursor) query.set('cursor', cursor);
      if (kind) query.set('kind', kind);
      const url = apiPath`/vocs/${normalizedId}/conversation` + (query.size ? '?' + query : '');
      try {
        const res = await apiRequest('GET', url, conversationPageSchema, { signal });
        return res.data;
      } catch (error) {
        if (withdrawsRecord(error) && !signal.aborted) {
          const refusing = client.getQueryCache().find({ queryKey, exact: true });
          withdrawVocRecord(client, normalizedId, refusing, error);
        }
        throw error;
      }
    },
    initialPageParam: '',
    getNextPageParam: (lastPage: ConversationPage) =>
      lastPage.page.has_more ? lastPage.page.cursor : undefined,
    enabled: () => Boolean(vocId) && !isVocRecordDeciding(client, normalizedId),
    staleTime: 10_000,
  });

  return useMemo(
    () =>
      new Proxy(query as UseVocConversationResult, {
        get(target, prop, receiver) {
          if (prop === 'isReadable') {
            return () => isVocRecordReadable(client, normalizedId);
          }
          if (prop === 'fetchNextPage') {
            return (...args: Parameters<typeof target.fetchNextPage>) =>
              isVocRecordDeciding(client, normalizedId) ? Promise.resolve(target) : target.fetchNextPage(...args);
          }
          if (prop === 'refetch') {
            return (...args: Parameters<typeof target.refetch>) =>
              isVocRecordDeciding(client, normalizedId) ? Promise.resolve(target) : target.refetch(...args);
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
    [client, normalizedId, query],
  );
}
