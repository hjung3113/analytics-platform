import { useState } from 'react';
import type { Decided } from '../../../lib/query/use-read';
import { apiPath } from '../../../lib/api/path';
// useDismissVocRecommendation — POST /vocs/:id/recommendations/:candidate_id/dismiss (#168 step 6).
//
// 204, empty body. On success the candidate is removed from the cached list
// immediately (so the row disappears without waiting for the refetch) and the
// recommendation query is invalidated so the server list becomes authoritative.

import type { VocRecommendationsResponse } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

import { apiClient, captureApiSession } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';

import { vocRecommendationsQueryKey } from './useVocRecommendations';

export function useDismissVocRecommendation(
  vocId: string,
): UseMutationResult<void, ApiError, Decided<string>> {
  const qc = useQueryClient();
  const [isCurrent] = useState(() => captureApiSession());
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- the response/value type is intentionally void here (the former Biome rule allowed void call-site type arguments)
  return useMutation<void, ApiError, Decided<string>>({
    mutationFn: async ({ value: candidateVocId }) => {
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- the response/value type is intentionally void here (the former Biome rule allowed void call-site type arguments)
      await apiClient<void>('POST', apiPath`/vocs/${vocId}/recommendations/${candidateVocId}/dismiss`);
    },
    onSuccess: async (_data, { value: candidateVocId }) => {
      if (!isCurrent()) return;
      qc.setQueryData<VocRecommendationsResponse>(vocRecommendationsQueryKey(vocId), (prev) => {
        if (!prev || !prev.available) return prev;
        const items = prev.items.filter((item) => item.voc_id !== candidateVocId);
        const removed = prev.items.length - items.length;
        return { ...prev, items, total: Math.max(0, prev.total - removed) };
      });
      await qc.invalidateQueries({ queryKey: vocRecommendationsQueryKey(vocId) });
    },
    onError: async (err) => {
      if (!isCurrent()) return;
      // 404 means the candidate stopped being visible between render and click —
      // the cached list is stale, so pull a fresh one. The component owns the copy.
      if (err.status === 404) {
        await qc.invalidateQueries({ queryKey: vocRecommendationsQueryKey(vocId) });
      }
    },
  });
}
