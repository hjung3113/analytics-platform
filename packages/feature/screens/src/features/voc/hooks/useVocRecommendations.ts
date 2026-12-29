import { apiPath } from '../../../lib/api/path';
// useVocRecommendations — GET /vocs/:id/recommendations (#168 step 6).
//
// The response is a discriminated union on `available` (see
// packages/feature/shared/src/vocs/recommendations.ts). The hook returns it verbatim;
// deciding what each state means for the user is the component's job.
//
// Query key: ['voc-recommendations', vocId] — dismiss/confirm invalidate it.

import type { VocRecommendationsResponse } from '@ap/feature-shared';
import { type ContentQueryResult, useContentQuery } from '../../../lib/query/use-read';

import { apiClient } from '../../../lib/api/client';
import { normalizeVocId } from '../../../lib/cross-system/vocQueryKeys';
import { isFinalAnswer, withdrawOnRefusal } from '../../../lib/query/refused-read';

export function vocRecommendationsQueryKey(vocId: string | null | undefined) {
  return ['voc-recommendations', typeof vocId === 'string' ? normalizeVocId(vocId) : vocId] as const;
}

export function useVocRecommendations(
  vocId: string | null | undefined,
): ContentQueryResult<VocRecommendationsResponse> {
  return useContentQuery({
    queryKey: vocRecommendationsQueryKey(vocId),
    queryFn: async ({ signal }) => {
      const res = await apiClient<VocRecommendationsResponse>(
        'GET',
        apiPath`/vocs/${vocId as string}/recommendations`,
        { signal },
      );
      return res.data;
    },
    enabled: Boolean(vocId),
    staleTime: 30_000,
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<VocRecommendationsResponse>(),
  });
}
