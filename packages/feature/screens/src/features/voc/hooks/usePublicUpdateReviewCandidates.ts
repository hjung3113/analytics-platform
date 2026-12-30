import { type Decided, useQueryReadResult } from '../../../lib/query/use-read';
import { apiPath } from '../../../lib/api/path';
import { apiClient } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import type {
  ListPublicUpdateReviewCandidatesResponse,
  ResolvePublicUpdateReviewCandidateRequest,
  ResolvePublicUpdateReviewCandidateResponse,
} from '@ap/feature-shared';
import { resolvePublicUpdateReviewCandidateResponseSchema } from '@ap/feature-shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { normalizeVocId, vocDetailQueryKey } from '../../../lib/cross-system/vocQueryKeys';
import { isFinalAnswer } from '../../../lib/query/refused-read';

export const publicUpdateReviewCandidatesKey = (vocId: string) => ['voc-public-update-candidates', normalizeVocId(vocId)] as const;

export function usePublicUpdateReviewCandidates(vocId: string, enabled: boolean) {
  const normalizedId = normalizeVocId(vocId);
  const queryKey = publicUpdateReviewCandidatesKey(normalizedId);
  const query = useQuery<ListPublicUpdateReviewCandidatesResponse>({
    queryKey,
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
  });
  const read = useQueryReadResult(query, { queryKey });
  return Object.create(query, { confirmed: { get: () => read.confirmed } }) as typeof query & { confirmed: ListPublicUpdateReviewCandidatesResponse | undefined };
}

export function useResolvePublicUpdateReviewCandidate(vocId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    ResolvePublicUpdateReviewCandidateResponse,
    ApiError,
    { target: Decided<string>; body: ResolvePublicUpdateReviewCandidateRequest extends infer Request
      ? Request extends { candidate_id: string } ? Omit<Request, 'candidate_id'> : never
      : never }
  >({
    mutationFn: async ({ target, body }) => {
      const response = await apiClient<unknown>(
        'POST',
        apiPath`/vocs/${vocId}/apply-public-update-candidate`,
        {
          body: { ...body, candidate_id: target.value },
        },
      );
      return resolvePublicUpdateReviewCandidateResponseSchema.parse(response.data);
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: publicUpdateReviewCandidatesKey(vocId) }),
        queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(vocId) }),
      ]);
    },
  });
}
