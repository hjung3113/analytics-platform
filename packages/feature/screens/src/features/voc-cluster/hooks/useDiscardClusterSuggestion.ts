import { apiPath } from '../../../lib/api/path';
import { apiRequest } from '../../../lib/api/client';
import {
  type DiscardVocClusterSuggestionRequest,
  discardVocClusterSuggestionResponseSchema,
} from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { evictDeniedClusterSuggestion } from './evictDeniedClusterSuggestion';

export function useDiscardClusterSuggestion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (intent: {
      id: string;
      actorContext?: string | undefined;
      body: DiscardVocClusterSuggestionRequest;
      idempotencyKey: string;
      onSaved?: (() => void) | undefined;
    }) =>
      (
        await apiRequest(
          'POST',
          apiPath`/voc-cluster-suggestions/${intent.id}/discard`,
          discardVocClusterSuggestionResponseSchema,
          {
            body: intent.body,
            idempotencyKey: intent.idempotencyKey,
          },
        )
      ).data,
    onError: (error, intent) => { void evictDeniedClusterSuggestion(client, error, intent); },
    onSuccess: (_result, intent) => {
      intent.onSaved?.();
      void client.invalidateQueries({ queryKey: ['voc-cluster-suggestions'] });
    },
  });
}
