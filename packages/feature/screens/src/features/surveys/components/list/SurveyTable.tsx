import {
  cn, Fact, ListTable, ListTableCell, type ListTableColumn, ListTableLoadingRow,
  ListTableLowerLine, ListTableRow, personFallbackLabel, Skeleton,
} from '@ap/ui';
import type { ReactNode, Ref } from 'react';
import { SURVEY_TYPE_LABELS } from '../../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import type { Survey } from '../../types';
import { surveyManagedSystemLabel } from '../SurveyManagedSystemPill';
import { SurveyStatusBadge } from '../SurveyStatusBadge';

const GRID = 'grid-cols-[minmax(0,1fr)_8.75rem] @2xl/list-table:grid-cols-[minmax(0,1fr)_6.75rem_8.75rem]';
// Keep the same two-line layout when detail opens. Only a narrow list moves status to the facts line.
const COLUMNS = [
  { id: 'title', label: '제목', placement: 'col-start-1 row-start-1 min-w-0' },
  { id: 'status', label: '상태', placement: '@2xl/list-table:col-start-2 @2xl/list-table:row-start-1 @4xl/list-table:row-span-2', columnAt: '2xl' },
  { id: 'facts', label: '설문 정보', placement: '@2xl/list-table:col-span-full @2xl/list-table:row-start-2 @4xl/list-table:col-span-1 @4xl/list-table:col-start-1', columnAt: 'never' },
  { id: 'owner', label: GLOSSARY.owner, placement: 'col-start-2 row-start-1 min-w-0 @2xl/list-table:col-start-3 @4xl/list-table:row-span-2' },
] satisfies readonly ListTableColumn[];
const ROW_NAME = [{ column: 'title' }, { column: 'status' }, { column: 'owner' }, { column: 'facts' }];

export function SurveyTable({ children, busy = false }: { children: ReactNode; busy?: boolean }) {
  return (
    <ListTable
      label="설문 목록"
      busyLabel={busy ? '설문 목록을 불러오는 중' : undefined}
      columns={COLUMNS}
      openColumn="title"
      gridClassName={GRID}
      data-testid={busy ? 'survey-list-skeleton' : 'survey-list-rows'}
    >
      {children}
    </ListTable>
  );
}

function SurveyTableCells({ title, status, facts, owner }: {
  title: ReactNode;
  status: ReactNode;
  facts: ReactNode;
  owner: ReactNode;
}) {
  return (
    <>
      <ListTableCell column="title">{title}</ListTableCell>
      <ListTableLowerLine until="2xl">
        <ListTableCell column="status" layout="fact" className="before:top-1/2">{status}</ListTableCell>{' '}
        <ListTableCell column="facts" layout="facts">{facts}</ListTableCell>
      </ListTableLowerLine>
      <ListTableCell column="owner" textSize="small">{owner}</ListTableCell>
    </>
  );
}

export function SurveyTableRow({ survey, selected, rowRef, onSelect, managedSystemNamesById, actorNamesById }: {
  survey: Survey;
  selected: boolean;
  rowRef?: Ref<HTMLElement> | undefined;
  onSelect: () => void;
  managedSystemNamesById: ReadonlyMap<string, string> | undefined;
  actorNamesById: ReadonlyMap<string, string> | undefined;
}) {
  const actorId = survey.operator_actor_id;
  const name = actorId === null ? '' : personFallbackLabel({
    id: actorId,
    displayName: actorNamesById?.get(actorId),
    unavailableText: '',
  });
  const owner = actorId === null ? '담당자 미지정' : name || personFallbackLabel({ pending: actorNamesById === undefined });
  const ownerClass = actorId === null ? 'text-text-secondary' : name ? 'text-text-primary' : 'row-meta';
  const system = surveyManagedSystemLabel(
    managedSystemNamesById?.get(survey.primary_managed_system_id),
    managedSystemNamesById !== undefined,
  );

  return (
    <ListTableRow ref={rowRef} data-testid={`survey-row-${survey.id}`} name={ROW_NAME} selected={selected} onSelect={onSelect}>
      <SurveyTableCells
        title={<span className="line-clamp-2 user-text text-sm font-medium text-text-primary" title={survey.title}>{survey.title}</span>}
        status={<SurveyStatusBadge status={survey.status} appearance="list" />}
        facts={<>
          <Fact font="mono">{survey.display_id}</Fact>
          <Fact>{SURVEY_TYPE_LABELS[survey.type]}</Fact>
          <Fact>{system}</Fact>
        </>}
        owner={<span className={cn('block truncate', ownerClass)} title={owner}>{owner}</span>}
      />
    </ListTableRow>
  );
}

export function SurveyTableLoadingRow() {
  return (
    <ListTableLoadingRow>
      <SurveyTableCells
        title={<Skeleton className="h-3.5 w-2/3" shape="rounded" />}
        status={<Skeleton className="h-3 w-16" shape="rounded" />}
        facts={<Skeleton className="inline-block h-2.5 w-32 max-w-full align-middle @2xl/list-table:ml-3" shape="rounded" />}
        owner={<Skeleton className="h-3 w-20" shape="rounded" />}
      />
    </ListTableLoadingRow>
  );
}
