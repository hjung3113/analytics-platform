import { apiPath } from '../api/path';
import { apiClient } from '../api/client';
import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import { type UseQueryResult, useQuery, useQueryClient } from '@tanstack/react-query';
import { isFinalAnswer, withdrawOnRefusal } from '../query/refused-read';
import {
  nextVocDetailReadSeq,
  onVocDetailRead,
  useVocReadState,
  vocDetailKeyForGeneration,
} from './vocReadState';

export type VocDetailResult = VocDetailEnvelope | VocSummaryEnvelope;

export function useVocDetail(id: string | null | undefined): UseQueryResult<VocDetailResult> {
  const client = useQueryClient();
  const normalizedId = id ? id.toLowerCase() : id;
  const { generation } = useVocReadState(normalizedId ?? '');
  return useQuery<VocDetailResult>({
    queryKey: vocDetailKeyForGeneration(normalizedId ?? '', generation),
    queryFn: async ({ signal }) => {
      // TODO(#21): ETag round-trip — cache last seen ETag per id in queryClient
      // metadata and pass ifNoneMatch; handle 304 by returning cached data.
      // Skipped for #20 per plan; contract is in place.
      const readSeq = nextVocDetailReadSeq();
      const res = await apiClient<VocDetailResult>('GET', apiPath`/vocs/${normalizedId as string}`, { signal });
      if (!signal.aborted) {
        onVocDetailRead(client, normalizedId as string, generation, readSeq, res.data);
      }
      return res.data;
    },
    enabled: Boolean(normalizedId),
    staleTime: 30_000,
    // A refusal or a 401 is the answer; anything else, 408 and 429 included, is asked once more.
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<VocDetailResult>(),
  });
}
