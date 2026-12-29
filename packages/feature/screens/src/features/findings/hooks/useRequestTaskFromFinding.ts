import { apiPath } from '../../../lib/api/path';
import { apiClient } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { invalidateRecovery } from '../../../lib/query/recovery';
import { useRefreshSavedReads } from '../../../lib/query/use-refresh-saved-reads';
import type { CreateTaskRequestFromFindingRequest, TaskRequestDto } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

export interface UseRequestTaskFromFindingArgs {
  findingId: string;
  idempotencyKey: string;
  onSuccess?: (data: TaskRequestDto) => void;
  onError?: (err: ApiError) => void;
}

export function useRequestTaskFromFinding(
  args: UseRequestTaskFromFindingArgs,
): UseMutationResult<TaskRequestDto, ApiError, CreateTaskRequestFromFindingRequest> {
  const { findingId, idempotencyKey, onSuccess, onError } = args;
  const queryClient = useQueryClient();
  const refreshSavedReads = useRefreshSavedReads();

  return useMutation<TaskRequestDto, ApiError, CreateTaskRequestFromFindingRequest>({
    mutationFn: async (body) => {
      const res = await apiClient<TaskRequestDto>('POST', apiPath`/findings/${findingId}/request-task`, {
        body,
        idempotencyKey,
      });
      return res.data;
    },
    onSuccess: async (data) => {
      void invalidateRecovery(queryClient);
      invalidateNavCounts(queryClient);
      await refreshSavedReads(
        { queryKey: ['finding', findingId] },
        { queryKey: ['findings'] },
        { queryKey: ['task-requests'] },
        { queryKey: ['entity-links'] },
      );
      onSuccess?.(data);
    },
    ...(onError ? { onError } : {}),
  });
}
