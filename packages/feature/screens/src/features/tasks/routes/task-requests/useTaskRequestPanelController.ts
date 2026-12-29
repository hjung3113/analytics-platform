import { useFindingDetail } from '../../../findings/hooks/useFindingDetail';
import type { TaskDto, TaskRequestDto } from '@ap/feature-shared';

import { useTaskRequestConversion } from './useTaskRequestConversion';
import { useTaskRequestConvertedTaskLink } from './useTaskRequestConvertedTaskLink';
import { useTaskRequestLink } from './useTaskRequestLink';

export function useTaskRequestPanelController({
  item,
  currentRole,
}: {
  item: TaskRequestDto;
  currentRole: string | null;
}) {
  const sourceFindingQuery = useFindingDetail(
    item.source_type === 'finding' ? item.source_id : null,
  );
  const sourceAnalyticsAreaId =
    sourceFindingQuery.data?.id === item.source_id
      ? sourceFindingQuery.data.analytics_area_id
      : null;
  const conversion = useTaskRequestConversion({
    item,
    currentRole,
    defaultAnalyticsAreaId: sourceAnalyticsAreaId,
    defaultAnalyticsAreaResolved:
      item.source_type !== 'finding' ||
      (sourceFindingQuery.isSuccess && sourceFindingQuery.data?.id === item.source_id) ||
      sourceFindingQuery.isError,
  });
  const link = useTaskRequestLink({ item, currentRole });
  const resultingTask: TaskDto | null =
    conversion.result?.source_task_request_id === item.id
      ? conversion.result
      : link.resultTaskRequestId === item.id
        ? link.result
        : null;
  const convertedTaskLink = useTaskRequestConvertedTaskLink(item.id, item.status === 'converted');
  // The conversion or link result is a hand-over until the canonical read has answered for this request: a value, null or
  // a refusal retires it, and a later passing failure does not bring it back. A first read that only failed in passing is
  // no answer, so the hand-over stays.
  const answered = convertedTaskLink.dataUpdatedAt > 0;
  const taskForOutcome = answered ? (convertedTaskLink.data ?? null) : resultingTask;

  return { sourceFindingQuery, conversion, link, resultingTask, taskForOutcome };
}
