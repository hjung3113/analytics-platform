import { apiPath } from '../../../lib/api/path';
import { apiClient, captureApiSession } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { invalidateRecovery } from '../../../lib/query/recovery';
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
  const isSessionCurrent = captureApiSession();

  return useMutation<TaskRequestDto, ApiError, CreateTaskRequestFromFindingRequest>({
    mutationFn: async (body) => {
      const res = await apiClient<TaskRequestDto>('POST', apiPath`/findings/${findingId}/request-task`, {
        body,
        idempotencyKey,
        isSessionCurrent,
      });
      return res.data;
    },
    onSuccess: (data) => {
      if (!isSessionCurrent()) return;
      onSuccess?.(data);
      void invalidateRecovery(queryClient);
      invalidateNavCounts(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['finding', findingId] });
      void queryClient.invalidateQueries({ queryKey: ['findings'] });
      void queryClient.invalidateQueries({ queryKey: ['task-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['entity-links'] });
    },
    onError: error => { if (isSessionCurrent()) onError?.(error); },
  });
}
