import { apiPath } from '../../../lib/api/path';
import { apiClient } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { vocPrefix } from '../../../lib/cross-system/vocReadState';
import type {
  ListPublicUpdateReviewCandidatesResponse,
  ResolvePublicUpdateReviewCandidateRequest,
  ResolvePublicUpdateReviewCandidateResponse,
} from '@ap/feature-shared';
import { resolvePublicUpdateReviewCandidateResponseSchema } from '@ap/feature-shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export function usePublicUpdateReviewCandidates(vocId: string, enabled: boolean) {
  return useQuery<ListPublicUpdateReviewCandidatesResponse, ApiError>({
    queryKey: ['voc-public-update-candidates', vocId],
    queryFn: async () => {
      const response = await apiClient<ListPublicUpdateReviewCandidatesResponse>(
        'GET',
        apiPath`/vocs/${vocId}/public-update-candidates`,
      );
      return response.data;
    },
    enabled,
    staleTime: 15_000,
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
        queryClient.invalidateQueries({ queryKey: ['voc-public-update-candidates', vocId] }),
        queryClient.invalidateQueries({ queryKey: vocPrefix(vocId) }),
      ]);
    },
  });
}
