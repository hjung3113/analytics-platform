import { apiPath } from '../api/path';
import { apiClient } from '../api/client';
import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import { type UseQueryResult, useQuery, useQueryClient } from '@tanstack/react-query';
import { isFinalAnswer, withdrawOnRefusal } from '../query/refused-read';
import { onVocDetailRead, useVocConversationRefusal } from './vocConversationRefusal';

export type VocDetailResult = VocDetailEnvelope | VocSummaryEnvelope;

export function useVocDetail(id: string | null | undefined): UseQueryResult<VocDetailResult> {
  const client = useQueryClient();
  const normalizedId = id ? id.toLowerCase() : id;
  const refusal = useVocConversationRefusal(normalizedId ?? '');
  const query = useQuery<VocDetailResult>({
    queryKey: ['voc', normalizedId] as const,
    queryFn: async ({ signal }) => {
      // TODO(#21): ETag round-trip — cache last seen ETag per id in queryClient
      // metadata and pass ifNoneMatch; handle 304 by returning cached data.
      // Skipped for #20 per plan; contract is in place.
      const res = await apiClient<VocDetailResult>('GET', apiPath`/vocs/${normalizedId as string}`, { signal });
      if (!signal.aborted) {
        onVocDetailRead(client, normalizedId as string, res.data);
      }
      return res.data;
    },
    enabled: Boolean(normalizedId),
    staleTime: 30_000,
    // A refusal or a 401 is the answer; anything else, 408 and 429 included, is asked once more.
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<VocDetailResult>(),
  });

  // While a conversation refusal stands and no detail read has succeeded since, a failed or paused detail
  // read cannot show the cached detail from before the refusal.
  const withhold =
    Boolean(normalizedId) &&
    refusal !== undefined &&
    !refusal.detailSucceeded &&
    (query.isError || query.fetchStatus === 'paused');

  if (!withhold) return query;
  return {
    ...query,
    data: undefined,
    status: 'error',
    isError: true,
    isSuccess: false,
    isPending: false,
    isLoading: false,
  } as UseQueryResult<VocDetailResult>;
}
