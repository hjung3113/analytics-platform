import { apiPath } from '../../../lib/api/path';
import { apiClient } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import type {
  ListPublicUpdateReviewCandidatesResponse,
  ResolvePublicUpdateReviewCandidateRequest,
  ResolvePublicUpdateReviewCandidateResponse,
} from '@ap/feature-shared';
import { resolvePublicUpdateReviewCandidateResponseSchema } from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useContentQuery } from '../../../lib/query/use-read';
import { normalizeVocId, vocDetailQueryKey } from '../../../lib/cross-system/vocQueryKeys';
import { isFinalAnswer, withdrawOnRefusal } from '../../../lib/query/refused-read';

export function usePublicUpdateReviewCandidates(vocId: string, enabled: boolean) {
  const normalizedId = normalizeVocId(vocId);
  return useContentQuery<ListPublicUpdateReviewCandidatesResponse>({
    queryKey: ['voc-public-update-candidates', normalizedId],
    queryFn: async ({ signal }) => {
      const response = await apiClient<ListPublicUpdateReviewCandidatesResponse>(
        'GET',
        apiPath`/vocs/${normalizedId}/public-update-candidates`,
        { signal },
      );
      return response.data;
    },
    enabled,
    staleTime: 15_000,
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<ListPublicUpdateReviewCandidatesResponse>(),
  });
}

export function useResolvePublicUpdateReviewCandidate(vocId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    ResolvePublicUpdateReviewCandidateResponse,
    ApiError,
    ResolvePublicUpdateReviewCandidateRequest
  >({
    mutationFn: async (body) => {
      const response = await apiClient<unknown>(
        'POST',
        apiPath`/vocs/${vocId}/apply-public-update-candidate`,
        {
          body,
        },
      );
      return resolvePublicUpdateReviewCandidateResponseSchema.parse(response.data);
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['voc-public-update-candidates', normalizeVocId(vocId)] }),
        queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(vocId) }),
      ]);
    },
  });
}
