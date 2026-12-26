import { apiPath } from '../api/path';
import { apiClient } from '../api/client';
import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import { type QueryClient, type QueryFunctionContext, type UseQueryResult, useQuery, useQueryClient } from '@tanstack/react-query';
import { isFinalAnswer, withdrawOnRefusal } from '../query/refused-read';
import { ALL_VOC_LIST_FAMILIES, OPERATOR_VOC_LIST_FAMILIES, PUBLIC_VOC_PAGES_KEY, removeVocFromLists } from './vocListRemoval';

export type VocDetailResult = VocDetailEnvelope | VocSummaryEnvelope;

/** A summary envelope carries `id` and `permission_decisions`, without `title`. */
function isVocSummaryEnvelope(data: unknown): data is VocSummaryEnvelope {
  return (
    typeof data === 'object' &&
    data !== null &&
    !('title' in data) &&
    typeof (data as { id?: unknown }).id === 'string' &&
    typeof (data as { permission_decisions?: unknown }).permission_decisions === 'object' &&
    (data as { permission_decisions?: unknown }).permission_decisions !== null
  );
}

/**
 * Shared options factory for `['voc', id]`. Every reader of the detail key (the hook and non-hook `fetchQuery`
 * callers such as triage compensation) uses this so refusal withdrawal and list row removal never depend on which
 * observer asked last.
 */
export function vocDetailQueryOptions(client: QueryClient, id: string) {
  return {
    queryKey: ['voc', id] as const,
    queryFn: async ({ signal }: QueryFunctionContext) => {
      // TODO(#21): ETag round-trip — cache last seen ETag per id in queryClient
      // metadata and pass ifNoneMatch; handle 304 by returning cached data.
      // Skipped for #20 per plan; contract is in place.
      const res = await apiClient<VocDetailResult>('GET', apiPath`/vocs/${id}`, { signal });
      if (!signal.aborted && isVocSummaryEnvelope(res.data)) {
        removeVocFromLists(client, id, OPERATOR_VOC_LIST_FAMILIES);
      }
      return res.data;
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

export function useVocDetail(
  id: string | null | undefined,
): UseQueryResult<VocDetailResult> {
  const client = useQueryClient();
  return useQuery<VocDetailResult>({
    ...vocDetailQueryOptions(client, id ?? ''),
    queryKey: ['voc', id] as const,
    enabled: Boolean(id),
  });
}
