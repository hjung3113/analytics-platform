import type { ConversationPage } from '@ap/feature-shared';
import {
  type QueryClient,
  type QueryFunctionContext,
  type UseQueryResult,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { ApiError } from '../api/types';
import { isFinalAnswer, settleRefused, withdrawOnRefusal, withdrawsRecord } from '../query/refused-read';
import {
  clearVocConversations,
  resetNarrowedVocConversations,
  snapshotVocConversationPages,
} from './clearVocConversations';
import { fetchVocDetail } from './fetchVocDetail';
import type { VocDetailResult } from './vocDetailSchema';
import { ALL_VOC_LIST_FAMILIES, OPERATOR_VOC_LIST_FAMILIES, removeVocFromLists } from './vocListRemoval';

import { normalizeVocId, vocDetailQueryKey } from './vocQueryKeys';

export type { VocDetailResult };

export class VocDetailWithdrawnByWrite extends ApiError {
  constructor() {
    super(403, { code: 'permission.denied', message: 'VOC read access changed' });
  }
}
export {
  type VocConversationKind,
  normalizeVocId,
  vocConversationPrefixKey,
  vocConversationQueryKey,
  vocDetailQueryKey,
  vocPublicQueryKey,
} from './vocQueryKeys';

/**
 * Runs post-commit list and conversation reconciliation for a validated VOC detail answer.
 * Runs only after a detail read commits.
 */
export function reconcileVocDetailAnswer(
  client: QueryClient,
  vocId: string,
  answer: VocDetailResult,
  pagesBefore: ReadonlySet<ConversationPage>,
): void {
  const normalizedId = normalizeVocId(vocId);
  if ('title' in answer) {
    resetNarrowedVocConversations(client, normalizedId, answer, pagesBefore);
    return;
  }
  removeVocFromLists(client, normalizedId, OPERATOR_VOC_LIST_FAMILIES);
  clearVocConversations(client, normalizedId);
}

/** A summary acknowledgement withdraws full values from the command's own read generation. */
export function captureVocDetailWithdrawal(client: QueryClient, vocId: string): () => boolean {
  const id = normalizeVocId(vocId);
  const read = client.getQueryCache().find({ queryKey: vocDetailQueryKey(id), exact: true });
  const stateAtSend = read?.state;
  return () => {
    const current = client.getQueryCache().find({ queryKey: vocDetailQueryKey(id), exact: true });
    const state = current?.state;
    if (
      current !== read ||
      state?.dataUpdateCount !== stateAtSend?.dataUpdateCount ||
      state?.data !== stateAtSend?.data ||
      (state?.error !== stateAtSend?.error && withdrawsRecord(state?.error))
    ) return false;
    if (current) {
      settleRefused(current, new VocDetailWithdrawnByWrite());
    }
    removeVocFromLists(client, id, OPERATOR_VOC_LIST_FAMILIES);
    clearVocConversations(client, id);
    return true;
  };
}

/**
 * The options of `['voc', id]`, for the hook and for a `fetchQuery` on the same key. A query keeps the options of whoever asked last, so a
 * reader with options of its own would change what a refusal does for the others.
 */
export function vocDetailQueryOptions(client: QueryClient, id: string) {
  const normalizedId = normalizeVocId(id);
  const queryKey = vocDetailQueryKey(normalizedId);
  return {
    queryKey,
    queryFn: async ({ signal }: QueryFunctionContext) => {
      // TODO(#21): ETag round-trip — cache last seen ETag per id in queryClient
      // metadata and pass ifNoneMatch; handle 304 by returning cached data.
      // Skipped for #20 per plan; contract is in place.
      const pagesBeforeFetch = snapshotVocConversationPages(client, normalizedId);
      const answer = await fetchVocDetail(normalizedId, signal);
      // Run post-commit cache reconciliation once the query's own promise settles (`setData(answer)`
      // has already committed and the retryer is resolved), so swapping a consumer panel to the
      // summary view cannot trigger a last-observer cancel-with-revert or a transient fallback to a
      // sibling row, and a narrower full answer resets conversations after the new detail commits.
      if (!signal.aborted) {
        const afterCommit = () => reconcileVocDetailAnswer(client, normalizedId, answer, pagesBeforeFetch);
        const query = client.getQueryCache().find({ queryKey, exact: true });
        if (query?.promise) {
          void query.promise.then(afterCommit, () => undefined);
        } else {
          afterCommit();
        }
      }
      return answer;
    },
    staleTime: 30_000,
    // A refusal or a 401 is the answer; anything else, 408 and 429 included, is asked once more.
    retry: (failureCount: number, error: unknown) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<VocDetailResult>(() => {
      clearVocConversations(client, normalizedId);
      removeVocFromLists(client, normalizedId, ALL_VOC_LIST_FAMILIES);
      return [];
    }),
  };
}

export function useVocDetail(id: string | null | undefined): UseQueryResult<VocDetailResult> {
  const client = useQueryClient();
  return useQuery<VocDetailResult>({
    ...vocDetailQueryOptions(client, id ?? ''),
    queryKey: vocDetailQueryKey(id),
    enabled: Boolean(id),
  });
}
