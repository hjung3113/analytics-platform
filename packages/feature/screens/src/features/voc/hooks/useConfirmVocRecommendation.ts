import type { Decided } from '../../../lib/query/use-read';
import { apiPath } from '../../../lib/api/path';
// useConfirmVocRecommendation — POST /vocs/:id/recommendations/:candidate_id/confirm (#168 step 6).
//
// 200 { voc_cluster_id, cluster_created }. Confirm creates or joins a Cluster,
// so it mutates state outside this panel: the cluster list, the confirmed
// cluster's detail, and the recommendation list all go stale.
//
// 422 validation.failed with fields[0] = { path: ['candidate_voc_id'],
// code: 'out_of_scope' } means the pair spans two Managed Systems.

import type { ConfirmVocRecommendationResponse } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { vocDetailQueryKey } from '../../../lib/cross-system/vocQueryKeys';
import { invalidateNavCounts } from '../../../lib/query/navCounts';

import { vocRecommendationsQueryKey } from './useVocRecommendations';

/** True when a 422 names candidate_voc_id as out of scope (cross-Managed-System pair). */
export function isCrossManagedSystemError(err: ApiError): boolean {
  if (err.status !== 422 || err.code !== 'validation.failed') return false;
  const fields = err.detail?.['fields'];
  if (!Array.isArray(fields)) return false;
  return fields.some((field) => {
    if (typeof field !== 'object' || field === null) return false;
    const { code, path } = field as { code?: unknown; path?: unknown };
    return code === 'out_of_scope' && Array.isArray(path) && path.includes('candidate_voc_id');
  });
}

export function useConfirmVocRecommendation(
  vocId: string,
): UseMutationResult<ConfirmVocRecommendationResponse, ApiError, Decided<string>> {
  const qc = useQueryClient();
  return useMutation<ConfirmVocRecommendationResponse, ApiError, Decided<string>>({
    mutationFn: async ({ value: candidateVocId }) => {
      const res = await apiClient<ConfirmVocRecommendationResponse>(
        'POST',
        apiPath`/vocs/${vocId}/recommendations/${candidateVocId}/confirm`,
      );
      return res.data;
    },
    onSuccess: async (data) => {
      invalidateNavCounts(qc);
      await qc.invalidateQueries({ queryKey: vocRecommendationsQueryKey(vocId) });
      await qc.invalidateQueries({ queryKey: ['voc-clusters'] });
      await qc.invalidateQueries({ queryKey: ['voc-cluster', data.voc_cluster_id] });
      await qc.invalidateQueries({ queryKey: vocDetailQueryKey(vocId) });
    },
    onError: async (err) => {
      if (err.status === 404) {
        await qc.invalidateQueries({ queryKey: vocRecommendationsQueryKey(vocId) });
      }
    },
  });
}
