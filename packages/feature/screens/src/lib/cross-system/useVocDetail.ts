import { type QueryClient, type QueryFunctionContext, type UseQueryResult, useQuery, useQueryClient } from '@tanstack/react-query';
import { isFinalAnswer, withdrawOnRefusal } from '../query/refused-read';
import { clearVocConversations } from './clearVocConversations';
import { fetchVocDetail } from './fetchVocDetail';
import type { VocDetailResult } from './vocDetailSchema';
import { ALL_VOC_LIST_FAMILIES, OPERATOR_VOC_LIST_FAMILIES, removeVocFromLists } from './vocListRemoval';

import { normalizeVocId, vocDetailQueryKey } from './vocQueryKeys';

export type { VocDetailResult };
export {
  type VocConversationKind,
  normalizeVocId,
  vocConversationPrefixKey,
  vocConversationQueryKey,
  vocDetailQueryKey,
  vocPublicQueryKey,
} from './vocQueryKeys';

/**
 * The options of `['voc', id]`, for the hook and for a `fetchQuery` on the same key. A query keeps the options of whoever asked last, so a
 * reader with options of its own would change what a refusal does for the others.
 */
export function vocDetailQueryOptions(client: QueryClient, id: string) {
  const normalizedId = normalizeVocId(id);
  const queryKey = vocDetailQueryKey(normalizedId);
  return {
    queryKey,
    queryFn: async ({ signal }: QueryFunctionContext) => {
      // TODO(#21): ETag round-trip — cache last seen ETag per id in queryClient
      // metadata and pass ifNoneMatch; handle 304 by returning cached data.
      // Skipped for #20 per plan; contract is in place.
      const answer = await fetchVocDetail(normalizedId, signal);
      // A summary (no title) means that the record is outside the read scope of the operator lists.
      // Run list removal once the query's own promise settles (`setData(answer)` has already committed
      // and the retryer is resolved), so swapping a consumer panel to the summary view cannot trigger
      // a last-observer cancel-with-revert or a transient fallback to a sibling row.
      if (!signal.aborted && !('title' in answer)) {
        const query = client.getQueryCache().find({ queryKey, exact: true });
        if (query?.promise) {
          void query.promise.then(
            () => {
              removeVocFromLists(client, normalizedId, OPERATOR_VOC_LIST_FAMILIES);
              clearVocConversations(client, normalizedId);
            },
            () => undefined,
          );
        } else {
          removeVocFromLists(client, normalizedId, OPERATOR_VOC_LIST_FAMILIES);
          clearVocConversations(client, normalizedId);
        }
      }
      return answer;
    },
    staleTime: 30_000,
    // A refusal or a 401 is the answer; anything else, 408 and 429 included, is asked once more.
    retry: (failureCount: number, error: unknown) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<VocDetailResult>(() => {
      clearVocConversations(client, normalizedId);
      removeVocFromLists(client, normalizedId, ALL_VOC_LIST_FAMILIES);
      return [];
    }),
  };
}

export function useVocDetail(id: string | null | undefined): UseQueryResult<VocDetailResult> {
  const client = useQueryClient();
  return useQuery<VocDetailResult>({
    ...vocDetailQueryOptions(client, id ?? ''),
    queryKey: vocDetailQueryKey(id),
    enabled: Boolean(id),
  });
}
