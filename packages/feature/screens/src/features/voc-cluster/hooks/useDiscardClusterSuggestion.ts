import type { Decided } from '../../../lib/query/use-read';
import { apiPath } from '../../../lib/api/path';
import { apiRequest, captureApiSession } from '../../../lib/api/client';
import {
  type VocClusterSuggestionItem,
  discardVocClusterSuggestionResponseSchema,
} from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { evictDeniedClusterSuggestion } from './evictDeniedClusterSuggestion';

export function useDiscardClusterSuggestion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (intent: {
      target: Decided<Pick<VocClusterSuggestionItem, 'id' | 'revision' | 'embedding_version' | 'source_hashes'>>;
      actorContext?: string | undefined;
      idempotencyKey: string;
      onSaved?: (() => void) | undefined;
    }) =>
      (
        await apiRequest(
          'POST',
          apiPath`/voc-cluster-suggestions/${intent.target.value.id}/discard`,
          discardVocClusterSuggestionResponseSchema,
          {
            body: { expected_revision: intent.target.value.revision },
            idempotencyKey: intent.idempotencyKey,
          },
        )
      ).data,
    onMutate: () => captureApiSession(),
    onError: (error, intent, isCurrent) => { void evictDeniedClusterSuggestion(client, error, { actorContext: intent.actorContext, id: intent.target.value.id }, isCurrent); },
    onSuccess: (_result, intent, isCurrent) => {
      if (!isCurrent?.()) return;
      intent.onSaved?.();
      void client.invalidateQueries({ queryKey: ['voc-cluster-suggestions'] });
    },
  });
}
