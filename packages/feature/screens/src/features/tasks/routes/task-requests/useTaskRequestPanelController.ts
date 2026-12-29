import { fromConfirmed } from '../../../../lib/query/use-read';
import { useFindingDetail } from '../../../findings/hooks/useFindingDetail';
import type { TaskDto, TaskRequestDto } from '@ap/feature-shared';

import { useTaskRequestConversion } from './useTaskRequestConversion';
import { useTaskRequestConvertedTaskLink } from './useTaskRequestConvertedTaskLink';
import { useTaskRequestLink } from './useTaskRequestLink';

export function useTaskRequestPanelController({
  item,
  currentRole,
  readReady,
  confirmedItem,
  approvalHandoff,
}: {
  item: TaskRequestDto;
  currentRole: string | null;
  readReady: boolean;
  confirmedItem: TaskRequestDto;
  approvalHandoff: boolean;
}) {
  const sourceFindingQuery = useFindingDetail(
    item.source_type === 'finding' ? item.source_id : null,
  );
  const sourceAnalyticsAreaId = item.source_type !== 'finding' ? null
    : sourceFindingQuery.shown?.id === item.source_id ? sourceFindingQuery.shown.analytics_area_id : undefined;
  const conversion = useTaskRequestConversion({
    item,
    currentRole,
    readReady,
    confirmedItem,
    approvalHandoff,
    sourceFindingRead: sourceFindingQuery,
    defaultAnalyticsAreaId: sourceAnalyticsAreaId,
    confirmedDefaultArea: item.source_type === 'finding'
      ? fromConfirmed({ finding: sourceFindingQuery }, ({ finding }) =>
          finding.id === item.source_id ? finding.analytics_area_id : undefined)
      : fromConfirmed({}, () => null),
  });
  const link = useTaskRequestLink({ item, currentRole, readReady, confirmedItem });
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
