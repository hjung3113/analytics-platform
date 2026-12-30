// useCreateVocCluster — POST /voc-clusters.
// Invalidates the cluster list on success.

import { apiRequest, captureApiSession } from '../../../lib/api/client';
import { ApiParseError, type ApiError } from '../../../lib/api/types';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { refreshSaveRead } from '../../../lib/query/use-save-frame';
import { nextReadOrder } from '../../../lib/query/read-retention';
import { vocClusterDtoSchema, type CreateVocClusterRequest, type VocClusterDto } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

type CreateContext = { ownsSession: () => boolean; acknowledged?: number };

export function useCreateVocCluster(): UseMutationResult<
  VocClusterDto,
  ApiError,
  CreateVocClusterRequest,
  CreateContext
> {
  const qc = useQueryClient();
  return useMutation<VocClusterDto, ApiError, CreateVocClusterRequest, CreateContext>({
    mutationFn: async (body) => {
      const res = await apiRequest('POST', '/voc-clusters', vocClusterDtoSchema, { body });
      if (res.status === 304) throw new ApiParseError(res.status, 'POST /voc-clusters', [], res.requestId);
      return res.data;
    },
    onMutate: () => ({ ownsSession: captureApiSession() }),
    onSuccess: (_cluster, _body, context) => {
      if (!context?.ownsSession()) return;
      // The mutation observer hands this acknowledgement to the screen after this callback.
      context.acknowledged = nextReadOrder();
      invalidateNavCounts(qc);
      refreshSaveRead(qc, ['voc-clusters']);
    },
  });
}
