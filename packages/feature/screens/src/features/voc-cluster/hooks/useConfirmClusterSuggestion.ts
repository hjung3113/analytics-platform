import type { Decided } from '../../../lib/query/use-read';
import { apiPath } from '../../../lib/api/path';
import { apiRequest, captureApiSession } from '../../../lib/api/client';
import { invalidateNavCounts } from '../../../lib/query/navCounts';
import { invalidateRecovery } from '../../../lib/query/recovery';
import {
  type VocClusterSuggestionItem,
  confirmVocClusterSuggestionResponseSchema,
} from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { evictDeniedClusterSuggestion } from './evictDeniedClusterSuggestion';

export function useConfirmClusterSuggestion() {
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
          apiPath`/voc-cluster-suggestions/${intent.target.value.id}/confirm`,
          confirmVocClusterSuggestionResponseSchema,
          {
            body: {
              expected_revision: intent.target.value.revision,
              embedding_version: intent.target.value.embedding_version,
              source_hashes: intent.target.value.source_hashes,
            },
            idempotencyKey: intent.idempotencyKey,
          },
        )
      ).data,
    onMutate: () => captureApiSession(),
    onError: (error, intent, isCurrent) => { void evictDeniedClusterSuggestion(client, error, { actorContext: intent.actorContext, id: intent.target.value.id }, isCurrent); },
    onSuccess: (_result, intent, isCurrent) => {
      if (!isCurrent?.()) return;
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
