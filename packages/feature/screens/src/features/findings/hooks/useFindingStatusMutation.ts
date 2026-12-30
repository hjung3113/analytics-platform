import { progressNotesQueryKey } from '../../cross-system/progress-notes/useProgressNotes';
import { apiPath } from '../../../lib/api/path';
import { apiRequest, captureApiSession } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { invalidateRecovery } from '../../../lib/query/recovery';
import { type PatchFindingResponse, type PatchFindingRequest, patchFindingResponseSchema } from '@ap/feature-shared';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';

export interface UseFindingStatusMutationArgs {
  findingId: string;
  idempotencyKey: string;
  onSuccess?: (data: PatchFindingResponse) => void;
  onError?: (err: ApiError) => void;
}

type FindingStatusWrite = PatchFindingRequest & { writeKey?: string };

export function useFindingStatusMutation(
  args: UseFindingStatusMutationArgs,
): UseMutationResult<PatchFindingResponse, ApiError, FindingStatusWrite> {
  const { findingId, idempotencyKey, onSuccess, onError } = args;
  const queryClient = useQueryClient();
  const isSessionCurrent = captureApiSession();

  return useMutation<PatchFindingResponse, ApiError, FindingStatusWrite>({
    mutationFn: async ({ writeKey, ...body }) => {
      const res = await apiRequest('PATCH', apiPath`/findings/${findingId}`, patchFindingResponseSchema, {
        body,
        idempotencyKey: writeKey ?? idempotencyKey,
        isSessionCurrent,
      });
      return res.data;
    },
    onSuccess: (data) => {
      if (!isSessionCurrent()) return;
      void invalidateRecovery(queryClient);
      invalidateNavCounts(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['finding', findingId] });
      void queryClient.invalidateQueries({ queryKey: ['findings'] });
      void queryClient.invalidateQueries({ queryKey: progressNotesQueryKey({ kind: 'finding', id: findingId }) });
      onSuccess?.(data);
    },
    onError: (error) => {
      if (isSessionCurrent()) onError?.(error);
    },
  });
}
