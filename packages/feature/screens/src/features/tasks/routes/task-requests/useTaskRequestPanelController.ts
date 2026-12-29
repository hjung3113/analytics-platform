import { useFindingDetail } from '../../../findings/hooks/useFindingDetail';
import type { TaskRequestDto } from '@ap/feature-shared';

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
  const convertedTaskLink = useTaskRequestConvertedTaskLink(item.id, item.status === 'converted');
  const taskForOutcome = convertedTaskLink.data ?? null;

  return { sourceFindingQuery, conversion, link, taskForOutcome };
}
