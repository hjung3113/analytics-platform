import { progressNotesQueryKey } from '../../cross-system/progress-notes/useProgressNotes';
import { apiPath } from '../../../lib/api/path';
import { apiRequest, captureApiSession } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { invalidateRecovery } from '../../../lib/query/recovery';
import { useRefreshSavedReads } from '../../../lib/query/use-refresh-saved-reads';
import { type PatchFindingResponse, type PatchFindingRequest, patchFindingResponseSchema } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

export interface UseFindingStatusMutationArgs {
  findingId: string;
  idempotencyKey: string;
  onSuccess?: (data: PatchFindingResponse) => void;
  onError?: (err: ApiError) => void;
}

export function useFindingStatusMutation(
  args: UseFindingStatusMutationArgs,
): UseMutationResult<PatchFindingResponse, ApiError, PatchFindingRequest> {
  const { findingId, idempotencyKey, onSuccess, onError } = args;
  const queryClient = useQueryClient();
  const refreshSavedReads = useRefreshSavedReads();
  const isSessionCurrent = captureApiSession();

  return useMutation<PatchFindingResponse, ApiError, PatchFindingRequest>({
    mutationFn: async (body) => {
      const res = await apiRequest('PATCH', apiPath`/findings/${findingId}`, patchFindingResponseSchema, {
        body,
        idempotencyKey,
        isSessionCurrent,
      });
      return res.data;
    },
    onSuccess: async (data) => {
      if (!isSessionCurrent()) return;
      void invalidateRecovery(queryClient);
      invalidateNavCounts(queryClient);
      await refreshSavedReads(
        { queryKey: ['finding', findingId] },
        { queryKey: ['findings'] },
        { queryKey: progressNotesQueryKey({ kind: 'finding', id: findingId }) },
      );
      if (isSessionCurrent()) onSuccess?.(data);
    },
    onError: (error) => {
      if (isSessionCurrent()) onError?.(error);
    },
  });
}
