import { personFallbackLabel } from '@ap/ui';
import { ListStateMessage } from '../../../../components/ListStateMessage';
import { RequestAccessButton } from '../../../admin/public';
import type { FrontendPermissionState } from '../../../../lib/api/permission-reads';
import { SURVEY_STATUS_LABELS, SURVEY_TYPE_LABELS } from '../../../../lib/copy/enum-labels';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { SURVEY_PARTICIPATION_COPY } from '../../../../lib/copy/survey-participation';
import { SURVEY_LIST_COPY } from '../../../../lib/copy/surveys';
import { HostLink, useHostPrimaryActionTarget, useHostSeam } from '../../../../lib/host/host-seam';
import { HostPrimaryAction } from '../../../../lib/host/HostPrimaryAction';
import {
  ActiveFilterBar,
  type ActiveFilterBarProps,
  Button,
  Input,
  ListToolbar,
  type ListToolbarTab,
  SkeletonRows,
  UserChip,
} from '@ap/ui';
import { Grid2X2, List, Plus } from 'lucide-react';
import * as React from 'react';
import type { Survey, SurveyStatus } from '../../types';
import { SurveyManagedSystemPill } from '../SurveyManagedSystemPill';
import { SurveyStatusBadge, surveyStatusLabel } from '../SurveyStatusBadge';
import { SurveyTable, SurveyTableLoadingRow, SurveyTableRow } from './SurveyTable';
const tabs: Array<{ label: string; value: SurveyStatus | 'all' }> = [
  { label: GLOSSARY.all, value: 'all' },
  { label: SURVEY_STATUS_LABELS.open, value: 'open' },
  { label: SURVEY_STATUS_LABELS.draft, value: 'draft' },
  { label: SURVEY_STATUS_LABELS.closed, value: 'closed' },
];
const SURVEY_LIST_PANEL_ID = 'survey-list-panel';

export interface SurveyListProps {
  surveys: Survey[];
  urlFilters?: ActiveFilterBarProps['items'];
  onClearUrlFilters?: () => void;
  isLoading: boolean;
  error: Error | null;
  selectedId?: string | null;
  setSurveyRow?: ((id: string, row: HTMLElement | null) => void) | undefined;
  onSelect: (id: string) => void;
  canCreate?: boolean;
  permissionState?: FrontendPermissionState;
  onCreate?: () => void;
  onRetry?: () => void;
  managedSystemNamesById?: ReadonlyMap<string, string> | undefined;
  actorNamesById?: ReadonlyMap<string, string> | undefined;
  /** The system selected in the list Context; `survey.manage` is granted per system, so the in-place request needs it. */
  requestManagedSystemId?: string | undefined;
  /** Places the toolbar and the rows, which share their filters. Without it they stand in one box. */
  children?: (parts: { head?: React.ReactNode; body: React.ReactNode }) => React.ReactNode;
}

export function SurveyList({
  surveys,
  urlFilters = [],
  onClearUrlFilters,
  isLoading,
  error,
  selectedId,
  setSurveyRow,
  onSelect,
  canCreate = false,
  permissionState,
  onCreate,
  onRetry,
  managedSystemNamesById,
  actorNamesById,
  requestManagedSystemId,
  children = ({ head, body }) => <div data-testid="survey-list">{head}{body}</div>,
}: SurveyListProps) {
  const { canLink } = useHostSeam();
  const hostTarget = useHostPrimaryActionTarget();
  const canRequestManage = permissionState === 'request_access';
  const [status, setStatus] = React.useState<SurveyStatus | 'all'>('all');
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const [search, setSearch] = React.useState('');
  const [viewMode, setViewMode] = React.useState<'list' | 'card'>('list');
  const visible = surveys.filter(
    (survey) =>
      (status === 'all' || survey.status === status) &&
      `${survey.display_id} ${survey.title}`.toLowerCase().includes(search.toLowerCase()),
  );
  if (isLoading)
    return children({ body: viewMode === 'list' ? (
      <SurveyTable busy>
        <SurveyTableLoadingRow />
        <SurveyTableLoadingRow />
      </SurveyTable>
    ) : (
      <div className="space-y-2 p-4" data-testid="survey-list-skeleton">
        <SkeletonRows count={2} size="regular" />
      </div>
    ) });
  if (error)
    return children({ body: (
      <div data-testid="survey-list-error">
        <ListStateMessage
          variant="error"
          title="설문 목록을 불러오지 못했습니다"
          body="잠시 후 다시 시도하세요."
          {...(onRetry !== undefined ? { action: { label: '다시 시도', onClick: onRetry } } : {})}
        />
      </div>
    ) });
  const activeConditions = [
    ...urlFilters.map((filter) => filter.label),
    ...(status !== 'all' ? [`상태: ${surveyStatusLabel(status)}`] : []),
    ...(search.length > 0 ? [`검색어: ${search}`] : []),
  ];
  const hasUrlFilters = urlFilters.length > 0;
  const isFilteredEmpty =
    visible.length === 0 && activeConditions.length > 0 && (hasUrlFilters || surveys.length > 0);
  // #1167 C-3: standalone keeps one opener — the empty state owns it on a truly empty list, the toolbar otherwise. With a host head target (#1291 U2) the head action stays always, beside the empty state's own call to action.
  const emptyList = visible.length === 0 && !isFilteredEmpty;
  const toolbarTabs: ListToolbarTab[] = tabs.map((tab) => ({
    value: tab.value,
    label: tab.label,
    id: `survey-tab-${tab.value}`,
    controlsId: SURVEY_LIST_PANEL_ID,
    badgeCount:
      tab.value === 'all'
        ? surveys.length
        : surveys.filter((survey) => survey.status === tab.value).length,
  }));
  return children({ head: (
    <>
      <ListToolbar
        tabs={toolbarTabs}
        activeTab={status}
        onTabChange={(next) => setStatus(next as SurveyStatus | 'all')}
        tabsAriaLabel="설문 상태"
        action={
          <div className="flex items-center gap-2">
            <Input
              ref={searchInputRef}
              aria-label="설문 검색"
              inputSize="toolbar"
              className="max-w-xs"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="설문 검색…"
            />
            <div className="flex rounded border border-border-subtle p-0.5">
              <button
                type="button"
                aria-label="목록 보기"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
                className={`rounded p-1 ${viewMode === 'list' ? 'bg-surface-card' : ''}`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="카드 보기"
                aria-pressed={viewMode === 'card'}
                onClick={() => setViewMode('card')}
                className={`rounded p-1 ${viewMode === 'card' ? 'bg-surface-card' : ''}`}
              >
                <Grid2X2 className="h-3.5 w-3.5" />
              </button>
            </div>
            {canCreate && onCreate && !(emptyList && hostTarget === null) && (
              <HostPrimaryAction>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={onCreate}
                  data-testid="survey-create-button"
                >
                  <Plus className="h-4 w-4" />
                  설문 생성
                </Button>
              </HostPrimaryAction>
            )}
          </div>
        }
      />
      {hasUrlFilters && onClearUrlFilters && (
        <ActiveFilterBar
          items={urlFilters}
          onClearAll={() => {
            setStatus('all');
            setSearch('');
            onClearUrlFilters();
          }}
          className="mx-5 my-2"
        />
      )}
    </>
  ), body: (
      <div id={SURVEY_LIST_PANEL_ID} role="tabpanel" aria-labelledby={`survey-tab-${status}`}>
        {visible.length === 0 ? (
          isFilteredEmpty ? (
            <ListStateMessage
              variant="filtered"
              title="현재 조건에 맞는 설문이 없습니다"
              body={activeConditions.join(' · ')}
              {...(hasUrlFilters
                ? {}
                : {
                    action: {
                      label: '필터 초기화',
                      focusTarget: searchInputRef,
                      onClick: () => {
                        setStatus('all');
                        setSearch('');
                      },
                    },
                  })}
            />
          ) : (
            <ListStateMessage
              variant="empty"
              title={canCreate ? '생성된 설문이 없습니다.' : SURVEY_LIST_COPY.emptyUnmanagedTitle}
              body={
                canCreate
                  ? '설문을 만들어 응답을 수집하세요.'
                  : SURVEY_LIST_COPY.emptyUnmanagedBody
              }
              actionContent={
                canCreate ? (
                  onCreate && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={onCreate}
                      data-testid="survey-empty-create-button"
                    >
                      <Plus className="h-4 w-4" />
                      설문 생성
                    </Button>
                  )
                ) : (
                  <div className="flex flex-col items-center gap-2">
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {canRequestManage && requestManagedSystemId !== undefined && (
                        <RequestAccessButton
                          capability="survey.manage"
                          managedSystemId={requestManagedSystemId}
                          returnRouteIntent="/surveys"
                        />
                      )}
                      {canLink('/surveys/participate') && (
                        <Button asChild variant="secondary" size="md">
                          <HostLink to="/surveys/participate">
                            {SURVEY_PARTICIPATION_COPY.participate}
                          </HostLink>
                        </Button>
                      )}
                    </div>
                    {canRequestManage && requestManagedSystemId === undefined && (
                      <p data-testid="survey-empty-select-system">
                        {PERMISSION_BLOCKED_REASONS.surveyManageSelectSystem}
                      </p>
                    )}
                    {!canRequestManage && (
                      <p data-testid="survey-empty-contact-admin">담당 관리자에게 문의하세요.</p>
                    )}
                  </div>
                )
              }
            />
          )
        ) : viewMode === 'list' ? (
          <SurveyTable>
            {visible.map((survey) => (
              <SurveyTableRow
                key={survey.id}
                survey={survey}
                selected={selectedId === survey.id}
                rowRef={setSurveyRow && ((row) => setSurveyRow(survey.id, row))}
                onSelect={() => onSelect(survey.id)}
                managedSystemNamesById={managedSystemNamesById}
                actorNamesById={actorNamesById}
              />
            ))}
          </SurveyTable>
        ) : (
          <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2" data-testid="survey-list-cards">
            {visible.map((survey) => {
              const operatorLookupPending =
                survey.operator_actor_id !== null && actorNamesById === undefined;
              const operatorName = survey.operator_actor_id
                ? personFallbackLabel({
                    id: survey.operator_actor_id,
                    displayName: actorNamesById?.get(survey.operator_actor_id),
                    unavailableText: '',
                  })
                : null;
              return (
                <button
                  key={survey.id}
                  type="button"
                  onClick={() => onSelect(survey.id)}
                  className={`flex w-full items-center gap-3 rounded border border-border-subtle px-4 py-3 text-left hover:bg-surface-card ${selectedId === survey.id ? 'bg-surface-detail' : ''}`}
                  ref={setSurveyRow && ((row) => setSurveyRow(survey.id, row))}
                  data-testid={`survey-row-${survey.id}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-text-primary">
                      {survey.title}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
                      <span>{survey.display_id}</span>
                      <span aria-hidden="true">·</span>
                      <SurveyStatusBadge status={survey.status} />
                      <span aria-hidden="true">·</span>
                      <span>{SURVEY_TYPE_LABELS[survey.type]}</span>
                      <span aria-hidden="true">·</span>
                      <SurveyManagedSystemPill
                        name={managedSystemNamesById?.get(survey.primary_managed_system_id)}
                        resolved={managedSystemNamesById !== undefined}
                      />
                    </span>
                  </span>
                  <span
                    className={`flex max-w-40 shrink-0 items-center gap-2 truncate text-xs ${operatorLookupPending ? 'text-text-muted' : 'text-text-secondary'}`}
                  >
                    {operatorName === null ? (
                      <span>담당자 미지정</span>
                    ) : (
                      <UserChip user={operatorName ? { display_name: operatorName } : null} pending={operatorLookupPending} size="sm" />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
  ) });
}
