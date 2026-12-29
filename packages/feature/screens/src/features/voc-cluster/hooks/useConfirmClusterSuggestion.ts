import { apiPath } from '../../../lib/api/path';
import { apiRequest } from '../../../lib/api/client';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { invalidateRecovery } from '../../../lib/query/recovery';
import {
  type ConfirmVocClusterSuggestionRequest,
  confirmVocClusterSuggestionResponseSchema,
} from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { evictDeniedClusterSuggestion } from './evictDeniedClusterSuggestion';

export function useConfirmClusterSuggestion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (intent: {
      id: string;
      actorContext?: string | undefined;
      body: ConfirmVocClusterSuggestionRequest;
      idempotencyKey: string;
      onSaved?: (() => void) | undefined;
    }) =>
      (
        await apiRequest(
          'POST',
          apiPath`/voc-cluster-suggestions/${intent.id}/confirm`,
          confirmVocClusterSuggestionResponseSchema,
          {
            body: intent.body,
            idempotencyKey: intent.idempotencyKey,
          },
        )
      ).data,
    onError: (error, intent) => { void evictDeniedClusterSuggestion(client, error, intent); },
    onSuccess: (_result, intent) => {
      intent.onSaved?.();
      invalidateNavCounts(client);
      void Promise.all([
        client.invalidateQueries({ queryKey: ['voc-clusters'] }),
        invalidateRecovery(client),
        client.invalidateQueries({ queryKey: ['voc-cluster-suggestions'] }),
      ]);
    },
  });
}
