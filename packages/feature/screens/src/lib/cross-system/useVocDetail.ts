import { apiPath, withRequestedId } from '../api/path';
import { apiRequest } from '../api/client';
import { type UseQueryResult, useQuery } from '@tanstack/react-query';
import { isFinalAnswer, withdrawOnRefusal } from '../query/refused-read';
import { type VocDetailResult, vocDetailResultSchema } from './vocDetailSchema';

export type { VocDetailResult };

export interface UseVocDetailOptions {
  onRefusal?: (error: unknown) => void;
}

export function useVocDetail(
  id: string | null | undefined,
  options?: UseVocDetailOptions,
): UseQueryResult<VocDetailResult> {
  return useQuery<VocDetailResult>({
    queryKey: ['voc', id] as const,
    queryFn: async ({ signal }) => {
      // TODO(#21): ETag round-trip — cache last seen ETag per id in queryClient
      // metadata and pass ifNoneMatch; handle 304 by returning cached data.
      // Skipped for #20 per plan; contract is in place.
      const res = await apiRequest(
        'GET',
        apiPath`/vocs/${id as string}`,
        withRequestedId(vocDetailResultSchema, id as string),
        { signal },
      );
      return res.data;
    },
    enabled: Boolean(id),
    staleTime: 30_000,
    // A refusal or a 401 is the answer; anything else, 408 and 429 included, is asked once more.
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<VocDetailResult>((error) => {
      options?.onRefusal?.(error);
      return [];
    }),
  });
}
