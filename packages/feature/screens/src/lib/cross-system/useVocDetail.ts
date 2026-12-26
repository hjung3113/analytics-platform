import { type QueryClient, type QueryFunctionContext, type UseQueryResult, useQuery, useQueryClient } from '@tanstack/react-query';
import { isFinalAnswer, withdrawOnRefusal } from '../query/refused-read';
import { fetchVocDetail } from './fetchVocDetail';
import type { VocDetailResult } from './vocDetailSchema';
import { ALL_VOC_LIST_FAMILIES, OPERATOR_VOC_LIST_FAMILIES, PUBLIC_VOC_PAGES_KEY, removeVocFromLists } from './vocListRemoval';

export type { VocDetailResult };

/**
 * The options of `['voc', id]`, for the hook and for a `fetchQuery` on the same key. A query keeps the options of whoever asked last, so a
 * reader with options of its own would change what a refusal does for the others.
 */
export function vocDetailQueryOptions(client: QueryClient, id: string) {
  return {
    queryKey: ['voc', id] as const,
    queryFn: async ({ signal }: QueryFunctionContext) => {
      // TODO(#21): ETag round-trip — cache last seen ETag per id in queryClient
      // metadata and pass ifNoneMatch; handle 304 by returning cached data.
      // Skipped for #20 per plan; contract is in place.
      const answer = await fetchVocDetail(id, signal);
      // A summary (no title) means that the record is outside the read scope of the operator lists.
      if (!signal.aborted && !('title' in answer)) removeVocFromLists(client, id, OPERATOR_VOC_LIST_FAMILIES);
      return answer;
    },
    staleTime: 30_000,
    // A refusal or a 401 is the answer; anything else, 408 and 429 included, is asked once more.
    retry: (failureCount: number, error: unknown) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<VocDetailResult>(() => {
      removeVocFromLists(client, id, ALL_VOC_LIST_FAMILIES);
      // The public list has a read rule of its own, so its next mount asks again instead of trusting the removal.
      void client.invalidateQueries({ queryKey: PUBLIC_VOC_PAGES_KEY, refetchType: 'none' });
      return [];
    }),
  };
}

export function useVocDetail(id: string | null | undefined): UseQueryResult<VocDetailResult> {
  const client = useQueryClient();
  return useQuery<VocDetailResult>({
    ...vocDetailQueryOptions(client, id ?? ''),
    queryKey: ['voc', id] as const,
    enabled: Boolean(id),
  });
}
