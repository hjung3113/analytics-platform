import { surveyStatusLabel } from '../SurveyStatusBadge';
import { CreateSurveyDialog } from '../create/CreateSurveyDialog';
import { SurveyList } from './SurveyList';
import { useSurveys } from '../../hooks/useSurveys';
import {
  useSurveyManageAnySystemGate,
  useSurveyManageGate,
} from '../../routes/SurveyPermissionGate';
import { SURVEY_REPORT_FILTER_COPY as FILTER_COPY } from '../../../../lib/copy/surveys';
import { ListNotice } from '../../../../lib/query/ReadContent';
import { listView } from '../../../../lib/query/list-view';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { useAnalyticsAreaFilterLabel } from '../../../../lib/useAnalyticsAreaFilterLabel';
import type { ListSurveysQuery } from '@ap/feature-shared';
import { ListShell } from '@ap/ui';
import * as React from 'react';

const FILTER_KEYS = ['filter.analytics_area', 'status', 'follow_up'] as const;
export type SurveyListFilterKey = (typeof FILTER_KEYS)[number];

export interface SurveyListContext {
  managedSystem?: string;
  analyticsArea?: string;
  status?: 'open';
  followUp?: 'needed';
}

export function surveyListContextFromSearch(search: {
  managedSystem?: string | undefined;
  'filter.analytics_area'?: string | undefined;
  status?: 'open' | undefined;
  follow_up?: 'needed' | undefined;
}): SurveyListContext {
  return {
    ...(search.managedSystem === undefined ? {} : { managedSystem: search.managedSystem }),
    ...(search['filter.analytics_area'] === undefined
      ? {}
      : { analyticsArea: search['filter.analytics_area'] }),
    ...(search.status === undefined ? {} : { status: search.status }),
    ...(search.follow_up === undefined ? {} : { followUp: search.follow_up }),
  };
}

export function surveyListQueryArgs(context: SurveyListContext): {
  managedSystemId: string | undefined;
  filters: Omit<ListSurveysQuery, 'managed_system_id'>;
} {
  return {
    managedSystemId:
      context.managedSystem !== undefined && context.managedSystem !== 'all'
        ? context.managedSystem
        : undefined,
    filters: {
      ...(context.analyticsArea === undefined ? {} : { analytics_area_id: context.analyticsArea }),
      ...(context.status === undefined ? {} : { status: context.status }),
      ...(context.followUp === undefined ? {} : { follow_up: context.followUp }),
    },
  };
}

export function surveyListContextSearch(context: SurveyListContext): {
  managedSystem?: string;
  'filter.analytics_area'?: string;
  status?: 'open';
  follow_up?: 'needed';
} {
  return {
    ...(context.managedSystem === undefined ? {} : { managedSystem: context.managedSystem }),
    ...(context.analyticsArea === undefined
      ? {}
      : { 'filter.analytics_area': context.analyticsArea }),
    ...(context.status === undefined ? {} : { status: context.status }),
    ...(context.followUp === undefined ? {} : { follow_up: context.followUp }),
  };
}

export function SurveyListScreen({
  context,
  selectedId,
  setSurveyRow,
  onSelect,
  onClose,
  onRemoveFilters,
  onCreated,
  managedSystemNamesById,
  actorNamesById,
  renderDetail,
}: {
  context: SurveyListContext;
  selectedId: string | null;
  setSurveyRow?: ((id: string, row: HTMLElement | null) => void) | undefined;
  onSelect: (id: string) => void;
  onClose: () => void;
  onRemoveFilters: (keys: readonly SurveyListFilterKey[]) => void;
  onCreated: (surveyId: string) => void;
  managedSystemNamesById: ReadonlyMap<string, string> | undefined;
  actorNamesById: ReadonlyMap<string, string> | undefined;
  renderDetail: (close: () => void) => React.ReactNode;
}) {
  const { managedSystemId, filters } = surveyListQueryArgs(context);
  const query = useSurveys(managedSystemId, filters);
  const view = listView({ reads: [query], rows: query.data?.length ?? 0 });
  const listRegionRef = React.useRef<HTMLDivElement>(null);
  const areaLabel = useAnalyticsAreaFilterLabel(context.analyticsArea, managedSystemId);
  const scopeGate = useSurveyManageAnySystemGate();
  const gate = useSurveyManageGate();
  const [createOpen, setCreateOpen] = React.useState(false);
  const { hostOwnsTitle } = useHostSeam();
  const labels = {
    'filter.analytics_area': areaLabel,
    status: FILTER_COPY.status(surveyStatusLabel('open')),
    follow_up: FILTER_COPY.followUp,
  };
  const activeKeys = FILTER_KEYS.filter((key) => {
    if (key === 'filter.analytics_area') return context.analyticsArea !== undefined;
    if (key === 'status') return context.status !== undefined;
    return context.followUp !== undefined;
  });
  const detailPanel = renderDetail(onClose);
  const activeFilters = activeKeys.map((key) => ({
    key,
    label: labels[key],
    onRemove: () => onRemoveFilters([key]),
  }));

  return (
    <>
      <ListShell
        {...(hostOwnsTitle ? {} : { toolbar: { title: '설문' } })}
        notice={<ListNotice view={view} detailRef={listRegionRef} />}
        list={
          <div ref={listRegionRef} tabIndex={-1}>
          <SurveyList
            surveys={query.data ?? []}
            urlFilters={activeFilters}
            onClearUrlFilters={() => onRemoveFilters(FILTER_KEYS)}
            // #706: the skeleton stays up until there is an answer, so tabs never render unknown counts as 0.
            isLoading={view.body === 'waiting'}
            error={view.body === 'failed' ? query.error : null}
            selectedId={selectedId}
            setSurveyRow={setSurveyRow}
            onSelect={onSelect}
            canCreate={scopeGate.canManage}
            {...(gate.permissionState !== undefined
              ? { permissionState: gate.permissionState }
              : {})}
            managedSystemNamesById={managedSystemNamesById}
            actorNamesById={actorNamesById}
            requestManagedSystemId={managedSystemId}
            onCreate={() => setCreateOpen(true)}
            onRetry={view.retry}
          />
          </div>
        }
        {...(detailPanel != null ? { detailPanel } : {})}
      />
      {createOpen && (
        <CreateSurveyDialog
          canManage={scopeGate.canManage}
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          onCreated={onCreated}
        />
      )}
    </>
  );
}
