import { fetchTaskRequestEntityLinks } from '../../../../lib/api/entity-links';
import { ApiParseError } from '../../../../lib/api/types';
import { isFinalAnswer, withdrawOnRefusal } from '../../../../lib/query/refused-read';
import type { EntityLinkTargetSummary, ListEntityLinksResponse } from '@ap/feature-shared';
import { useQueryClient } from '@tanstack/react-query';
import { useContentQuery } from '../../../../lib/query/use-read';

export type ConvertedTaskSummary = Extract<EntityLinkTargetSummary, { type: 'task' }>;

// The resulting Task of a converted request comes from its canonical
// (task_request, task, converted_to) entity link, authorized per row (#653).
export function useTaskRequestConvertedTaskLink(taskRequestId: string, enabled: boolean) {
  const client = useQueryClient();
  const queryKey = ['entity-links', 'task-request', taskRequestId, 'converted_to'] as const;
  return useContentQuery({
    queryKey,
    queryFn: ({ signal }) => fetchTaskRequestEntityLinks(taskRequestId, { signal }),
    select: (response) => convertedTaskSummaryFromEntityLinks(taskRequestId, response),
    enabled,
    staleTime: 30_000,
    // A refusal is an answer too. `dataUpdatedAt` records it in the query, so a caller that asks whether the server has answered needs
    // no render between a first refusal and a later passing failure.
    behavior: withdrawOnRefusal<ListEntityLinksResponse>(() => {
      client.getQueryCache().find({ queryKey, exact: true })?.setState({ dataUpdatedAt: Date.now() });
      return [];
    }),
    retry: (failureCount, error) =>
      !isFinalAnswer(error) && !(error instanceof ApiParseError) && failureCount < 1,
  });
}

export function convertedTaskSummaryFromEntityLinks(
  taskRequestId: string,
  response: ListEntityLinksResponse,
): ConvertedTaskSummary | null {
  const link = response.items.find(
    (item) =>
      item.visibility_state === 'allowed' &&
      item.status === 'active' &&
      item.source_type === 'task_request' &&
      item.source_id === taskRequestId &&
      item.target_type === 'task' &&
      item.relation_type === 'converted_to',
  );
  if (
    link?.visibility_state !== 'allowed' ||
    link.target_summary?.type !== 'task' ||
    link.target_summary.id !== link.target_id
  ) {
    return null;
  }
  return link.target_summary;
}
