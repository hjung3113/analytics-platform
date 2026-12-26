import { apiPath } from '../api/path';
import { apiClient } from '../api/client';
import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import { type UseQueryResult, useQuery } from '@tanstack/react-query';
import { isFinalAnswer, withdrawOnRefusal } from '../query/refused-read';

export type VocDetailResult = VocDetailEnvelope | VocSummaryEnvelope;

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
      const res = await apiClient<VocDetailResult>('GET', apiPath`/vocs/${id as string}`, { signal });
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
