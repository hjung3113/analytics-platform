import type { ConversationPage } from '@ap/feature-shared';
import {
  type Query,
  type QueryClient,
  type QueryFunctionContext,
  type UseQueryResult,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { isFinalAnswer, withdrawOnRefusal } from '../query/refused-read';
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
export {
  type VocConversationKind,
  normalizeVocId,
  vocConversationPrefixKey,
  vocConversationQueryKey,
  vocDetailQueryKey,
  vocPublicQueryKey,
} from './vocQueryKeys';

export interface VocDetailCommandSnapshot {
  query: Query<VocDetailResult> | undefined;
  statusAtSend: Query<VocDetailResult>['state']['status'] | undefined;
  dataAtSend: VocDetailResult | undefined;
  dataUpdateCountAtSend: number;
  errorUpdateCountAtSend: number;
  pagesBefore: ReadonlySet<ConversationPage>;
}

/**
 * Runs post-commit list and conversation reconciliation for a validated VOC detail answer.
 * Shared by both detail reads and conversation commands so they follow the same rules.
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

/** Captures the cached detail query and conversation pages at the moment a VOC command starts. */
export function snapshotVocDetailForCommand(client: QueryClient, vocId: string): VocDetailCommandSnapshot {
  const normalizedId = normalizeVocId(vocId);
  const query = client.getQueryCache().find<VocDetailResult>({
    queryKey: vocDetailQueryKey(normalizedId),
    exact: true,
  });
  return {
    query,
    statusAtSend: query?.state.status,
    dataAtSend: query?.state.data,
    dataUpdateCountAtSend: query?.state.dataUpdateCount ?? 0,
    errorUpdateCountAtSend: query?.state.errorUpdateCount ?? 0,
    pagesBefore: snapshotVocConversationPages(client, normalizedId),
  };
}

/**
 * Applies a command's validated `voc` answer to an existing `['voc', id]` query, using the same
 * post-commit list and conversation reconciliation as a detail read.
 */
export function applyVocDetailCommandAnswer(
  client: QueryClient,
  vocId: string,
  answer: VocDetailResult,
  snapshot: VocDetailCommandSnapshot | undefined,
): boolean {
  const normalizedId = normalizeVocId(vocId);
  const query = client.getQueryCache().find<VocDetailResult>({
    queryKey: vocDetailQueryKey(normalizedId),
    exact: true,
  });
  if (!query || !snapshot || query !== snapshot.query) return false;
  const currentData = query.state.data;
  if (currentData !== snapshot.dataAtSend || query.state.dataUpdateCount !== snapshot.dataUpdateCountAtSend) {
    return false;
  }
  if (currentData === undefined) {
    if ('title' in answer) return false;
    if (
      snapshot.statusAtSend !== 'pending' ||
      query.state.errorUpdateCount !== snapshot.errorUpdateCountAtSend
    ) {
      return false;
    }
  }

  void query.cancel({ silent: true });
  query.setData(answer);
  reconcileVocDetailAnswer(client, normalizedId, answer, snapshot.pagesBefore);
  return true;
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

export function useVocDetail(
  id: string | null | undefined,
  { enabled = true }: { enabled?: boolean } = {},
): UseQueryResult<VocDetailResult> {
  const client = useQueryClient();
  return useQuery<VocDetailResult>({
    ...vocDetailQueryOptions(client, id ?? ''),
    queryKey: vocDetailQueryKey(id),
    enabled: enabled && Boolean(id),
  });
}
