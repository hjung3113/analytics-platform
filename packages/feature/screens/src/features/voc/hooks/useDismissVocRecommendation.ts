import { apiPath } from '../../../lib/api/path';
// useDismissVocRecommendation — POST /vocs/:id/recommendations/:candidate_id/dismiss (#168 step 6).
//
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { refreshSaveRead, useSaveFrame } from '../../../lib/query/useSaveFrame';
import { apiClient } from '../../../lib/api/client';
import type { ApiError } from '../../../lib/api/types';

import { vocRecommendationsQueryKey } from './useVocRecommendations';

export function useDismissVocRecommendation(vocId: string) {
  const qc = useQueryClient();
  const key = vocRecommendationsQueryKey(vocId);
  const frame = useSaveFrame<'hide'>(vocId);
  const mutation = useMutation({
    onMutate: (id: string) => frame.begin(id, 'hide', [key]),
    mutationFn: async (candidateVocId: string) => {
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- the response/value type is intentionally void here (the former Biome rule allowed void call-site type arguments)
      await apiClient<void>('POST', apiPath`/vocs/${vocId}/recommendations/${candidateVocId}/dismiss`);
    },
    onSuccess: (_data, _id, command) => {
      command?.saved();
      refreshSaveRead(qc, key);
    },
    onError: (err: ApiError, _id, command) => {
      command?.failed();
      // 404 means the candidate stopped being visible between render and click —
      // the cached list is stale, so pull a fresh one. The component owns the copy.
      if (err.status === 404) {
        void qc.invalidateQueries({ queryKey: key });
      }
    },
  });
  return { ...mutation, hidden: frame.commands.map(({ id }) => id), unconfirmed: frame.unconfirmed };
}
