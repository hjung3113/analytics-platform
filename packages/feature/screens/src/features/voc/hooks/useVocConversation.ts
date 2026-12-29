import { type ConversationPage, conversationPageSchema } from '@ap/feature-shared';
import { useQueryClient } from '@tanstack/react-query';
import { type ContentInfiniteQueryResult, useContentInfiniteQuery } from '../../../lib/query/use-read';
import { useMemo } from 'react';
import { apiRequest } from '../../../lib/api/client';
import { apiPath } from '../../../lib/api/path';
import {
  type VocConversationKind,
  normalizeVocId,
  vocConversationQueryKey,
} from '../../../lib/cross-system/vocQueryKeys';
import { withdrawsRecord } from '../../../lib/query/refused-read';
import { isVocRecordDeciding, withdrawVocRecord } from './withdrawVocRecord';

export type { ConversationPage };

export interface UseVocConversationParams {
  vocId: string;
  kind?: VocConversationKind;
}

export function useVocConversation(
  params: UseVocConversationParams,
): ContentInfiniteQueryResult<{ pages: ConversationPage[] }> {
  const { vocId, kind } = params;
  const client = useQueryClient();
  const normalizedId = normalizeVocId(vocId);
  const queryKey = vocConversationQueryKey(normalizedId, kind);

  const query = useContentInfiniteQuery({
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
    // Each read gives its pages a new identity, also when the content is the same: `resetNarrowedVocConversations` tells by it which
    // pages were read before the detail was asked.
    structuralSharing: false,
  });

  return useMemo(
    () =>
      new Proxy(query, {
        get(target, prop, receiver) {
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
