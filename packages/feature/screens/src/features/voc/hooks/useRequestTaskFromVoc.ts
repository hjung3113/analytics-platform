import { apiPath } from '../../../lib/api/path';
import { apiClient } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { vocDetailQueryKey } from '../../../lib/cross-system/vocQueryKeys';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { invalidateRecovery } from '../../../lib/query/recovery';
import type { CreateTaskRequestFromVocRequest, TaskRequestDto } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

export interface UseRequestTaskFromVocArgs {
  vocId: string;
  idempotencyKey: string;
  onSuccess?: (data: TaskRequestDto) => void;
  onError?: (err: ApiError) => void;
}

export function useRequestTaskFromVoc(
  args: UseRequestTaskFromVocArgs,
): UseMutationResult<TaskRequestDto, ApiError, CreateTaskRequestFromVocRequest> {
  const { vocId, idempotencyKey, onSuccess, onError } = args;
  const queryClient = useQueryClient();

  return useMutation<TaskRequestDto, ApiError, CreateTaskRequestFromVocRequest>({
    mutationFn: async (body) => {
      const res = await apiClient<TaskRequestDto>('POST', apiPath`/vocs/${vocId}/request-task`, {
        body,
        idempotencyKey,
      });
      return res.data;
    },
    onSuccess: (data) => {
      void invalidateRecovery(queryClient);
      invalidateNavCounts(queryClient);
      void queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(vocId) });
      void queryClient.invalidateQueries({ queryKey: ['task-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['entity-links'] });
      onSuccess?.(data);
    },
    ...(onError ? { onError } : {}),
  });
}
