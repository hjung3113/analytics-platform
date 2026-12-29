import type { Decided } from '../../../lib/query/use-read';
import { apiPath } from '../../../lib/api/path';
// useConfirmCluster — PATCH /voc-clusters/:id { status: 'confirmed' }.
// Invalidates the cluster detail and list queries on success.

import { apiClient } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import type { VocClusterDto } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

export function useConfirmCluster(): UseMutationResult<VocClusterDto, ApiError, Decided<string>> {
  const qc = useQueryClient();
  return useMutation<VocClusterDto, ApiError, Decided<string>>({
    mutationFn: async ({ value: clusterId }) => {
      const res = await apiClient<VocClusterDto>('PATCH', apiPath`/voc-clusters/${clusterId}`, {
        body: { status: 'confirmed' },
      });
      return res.data;
    },
    onSuccess: async (_data, { value: clusterId }) => {
      invalidateNavCounts(qc);
      await qc.invalidateQueries({ queryKey: ['voc-cluster', clusterId] });
      await qc.invalidateQueries({ queryKey: ['voc-clusters'] });
    },
  });
}
