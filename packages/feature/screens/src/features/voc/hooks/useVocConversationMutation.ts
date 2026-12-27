import {
  type QueryClient,
  type UseMutationResult,
  notifyManager,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import type { ApiError } from '../../../lib/api/types';
import {
  type VocDetailCommandSnapshot,
  type VocDetailResult,
  applyVocDetailCommandAnswer,
  snapshotVocDetailForCommand,
} from '../../../lib/cross-system/useVocDetail';
import { isVocRecordDeciding } from './withdrawVocRecord';

export interface VocConversationMutationArgs<
  TData extends { voc: VocDetailResult },
  TVars extends { vocId: string },
> {
  mutationFn: (vars: TVars) => Promise<TData>;
  afterApply?: (queryClient: QueryClient, data: TData, vars: TVars, applied: boolean) => void;
  onSuccess?: (data: TData, vars: TVars) => void;
  onError?: (err: ApiError, vars: TVars) => void;
}

/**
 * Shared mutation wrapper for VOC conversation commands (Public Update, Internal Comment,
 * Reporter Reply). Captures the cached detail at send time and applies the command's validated
 * `voc` answer to `['voc', id]` before any follow-up re-read only when the detail is unchanged
 * since the send and, for a full answer, no conversation check is running, batched with caller
 * settlement so drafts settle before a summary replaces the panel and unmounted composers still
 * update the cache.
 */
export function useVocConversationMutation<
  TData extends { voc: VocDetailResult },
  TVars extends { vocId: string },
>({
  mutationFn,
  afterApply,
  onSuccess,
  onError,
}: VocConversationMutationArgs<TData, TVars>): UseMutationResult<TData, ApiError, TVars> {
  const queryClient = useQueryClient();

  return useMutation<TData, ApiError, TVars, unknown>({
    onMutate: (variables) => snapshotVocDetailForCommand(queryClient, variables.vocId),
    mutationFn,
    onSuccess: (data, variables, context) => {
      notifyManager.batch(() => {
        const voc = data?.voc;
        const blockedByRefusal =
          voc !== undefined && 'title' in voc && isVocRecordDeciding(queryClient, variables.vocId);
        const applied =
          voc !== undefined &&
          !blockedByRefusal &&
          applyVocDetailCommandAnswer(
            queryClient,
            variables.vocId,
            voc,
            context as VocDetailCommandSnapshot | undefined,
          );
        afterApply?.(queryClient, data, variables, applied);
        onSuccess?.(data, variables);
      });
    },
    ...(onError ? { onError } : {}),
  });
}
