import {
  type QueryClient,
  type UseMutationResult,
  notifyManager,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import type { ApiError } from '../../../lib/api/types';
import { captureApiSession } from '../../../lib/api/client';
import {
  type VocDetailResult,
  captureVocDetailWithdrawal,
  vocDetailQueryKey,
} from '../../../lib/cross-system/useVocDetail';

export interface VocConversationMutationArgs<
  TData extends { voc: VocDetailResult },
  TVars extends { vocId: string },
> {
  mutationFn: (vars: TVars) => Promise<TData>;
  afterSave?: (queryClient: QueryClient, vars: TVars) => void;
  onSuccess?: (data: TData, vars: TVars) => void;
  onError?: (err: ApiError, vars: TVars) => void;
}

/** The acknowledgement schedules fresh reads and can withdraw access immediately. */
export function useVocConversationMutation<
  TData extends { voc: VocDetailResult },
  TVars extends { vocId: string },
>({
  mutationFn,
  afterSave,
  onSuccess,
  onError,
}: VocConversationMutationArgs<TData, TVars>): UseMutationResult<TData, ApiError, TVars> {
  const queryClient = useQueryClient();

  return useMutation({
    onMutate: (variables: TVars) => ({
      current: captureApiSession(),
      withdraw: captureVocDetailWithdrawal(queryClient, variables.vocId),
    }),
    mutationFn,
    onSuccess: (data, variables, context) => {
      if (!context?.current()) return;
      notifyManager.batch(() => {
        const summaryOnly = data?.voc && !('title' in data.voc);
        if (summaryOnly) context.withdraw();
        afterSave?.(queryClient, variables);
        onSuccess?.(data, variables);
        void queryClient.invalidateQueries({
          queryKey: vocDetailQueryKey(variables.vocId),
          ...(summaryOnly ? { refetchType: 'none' } as const : {}),
        });
      });
    },
    ...(onError ? { onError } : {}),
  });
}
