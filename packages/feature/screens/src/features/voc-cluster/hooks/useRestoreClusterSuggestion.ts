import { apiPath } from '../../../lib/api/path';
import { apiRequest, captureApiSession } from '../../../lib/api/client';
import {
  type RestoreVocClusterSuggestionRequest,
  restoreVocClusterSuggestionResponseSchema,
} from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { evictDeniedClusterSuggestion } from './evictDeniedClusterSuggestion';

export function useRestoreClusterSuggestion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (intent: {
      id: string;
      actorContext?: string | undefined;
      body: RestoreVocClusterSuggestionRequest;
      idempotencyKey: string;
      onSaved?: (() => void) | undefined;
    }) =>
      (
        await apiRequest(
          'POST',
          apiPath`/voc-cluster-suggestions/${intent.id}/restore`,
          restoreVocClusterSuggestionResponseSchema,
          {
            body: intent.body,
            idempotencyKey: intent.idempotencyKey,
          },
        )
      ).data,
    onMutate: () => captureApiSession(),
    onError: (error, intent, isCurrent) => { void evictDeniedClusterSuggestion(client, error, intent, isCurrent); },
    onSuccess: (_result, intent, isCurrent) => {
      if (!isCurrent?.()) return;
      intent.onSaved?.();
      void client.invalidateQueries({ queryKey: ['voc-cluster-suggestions'] });
    },
  });
}
