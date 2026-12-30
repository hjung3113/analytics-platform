import type { FindingDto } from '@ap/feature-shared';
import {
  cn, Fact, ListTable, ListTableCell, type ListTableColumn, ListTableLoadingRow,
  ListTableLowerLine, ListTableRow, personFallbackLabel, Skeleton,
} from '@ap/ui';
import type { ReactNode } from 'react';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { FINDING_CONFIDENCE_LABELS, FINDING_SEVERITY_LABELS } from '../../../lib/copy/enum-labels';
import { FINDING_RESPONSIBILITY_COPY as OWNER_COPY } from '../../../lib/copy/finding-responsibility';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { SeverityBadge } from '../../../ui/badges/SeverityBadge';
import { UnassignedBadge } from '../../../ui/badges/UnassignedBadge';
import { isFindingFinished } from '../finding-status';
import { FindingStatusBadge } from './FindingStatusBadge';

const GRID = 'grid-cols-[minmax(0,1fr)_8.75rem] @2xl/list-table:grid-cols-[minmax(0,1fr)_4.5rem_6.75rem_8.75rem]';
const SEVERITY = '심각도';
const COLUMNS = [
  { id: 'title', label: '제목', placement: 'col-start-1 row-start-1 min-w-0' },
  { id: 'severity', label: SEVERITY, placement: '@2xl/list-table:col-start-2 @2xl/list-table:row-start-1 @4xl/list-table:row-span-2', columnAt: '2xl' },
  { id: 'status', label: '상태', placement: '@2xl/list-table:col-start-3 @2xl/list-table:row-start-1 @4xl/list-table:row-span-2', columnAt: '2xl' },
  { id: 'facts', label: '등록 정보', placement: '@2xl/list-table:col-span-full @2xl/list-table:row-start-2 @4xl/list-table:col-span-1 @4xl/list-table:col-start-1', columnAt: 'never' },
  { id: 'owner', label: GLOSSARY.owner, placement: 'col-start-2 row-start-1 min-w-0 @2xl/list-table:col-start-4 @4xl/list-table:row-span-2' },
] satisfies readonly ListTableColumn[];
const ROW_NAME = [{ column: 'title' }, { column: 'severity' }, { column: 'status' }, { column: 'owner' }, { column: 'facts' }];
const UNASSIGNED_ROW_NAME = ROW_NAME.map((part) => part.column === 'owner' ? { ...part, includeLabel: false } : part);

export function FindingListTable({ children, busy = false }: { children: ReactNode; busy?: boolean }) {
  return (
    <ListTable
      label={GLOSSARY.findingList}
      busyLabel={busy ? 'Finding 목록을 불러오는 중' : undefined}
      columns={COLUMNS}
      openColumn="title"
      gridClassName={GRID}
      data-testid={busy ? 'finding-list-skeleton' : 'finding-list'}
    >
      {children}
    </ListTable>
  );
}

function FindingListCells({ title, severity, status, facts, owner }: {
  title: ReactNode;
  severity: ReactNode;
  status: ReactNode;
  facts: ReactNode;
  owner: ReactNode;
}) {
  return (
    <>
      <ListTableCell column="title">{title}</ListTableCell>
      <ListTableLowerLine until="2xl">
        <ListTableCell column="severity" layout="fact">{severity}</ListTableCell>{' '}
        <ListTableCell column="status" layout="fact" className="before:top-1/2">{status}</ListTableCell>{' '}
        <ListTableCell column="facts" layout="facts">{facts}</ListTableCell>
      </ListTableLowerLine>
      <ListTableCell column="owner" textSize="small">{owner}</ListTableCell>
    </>
  );
}

function OwnerText({ children, className }: { children: string; className: string }) {
  return <span className={cn('block truncate', className)} title={children}>{children}</span>;
}

function FindingListOwner({ finding, actorsById, actorsPending, teamNamesById }: {
  finding: FindingDto;
  actorsById: ReadonlyMap<string, string>;
  actorsPending: boolean;
  teamNamesById: ReadonlyMap<string, string>;
}) {
  const { owner_actor_id: actorId, owner_team_id: teamId } = finding;
  if (actorId) {
    const displayName = actorsById.get(actorId);
    const label = personFallbackLabel({ id: actorId, displayName, pending: actorsPending });
    return <OwnerText className={displayName ? 'text-text-primary' : 'row-meta'}>{label}</OwnerText>;
  }
  if (teamId) {
    return <OwnerText className="text-text-secondary">{`${OWNER_COPY.team} · ${teamNamesById.get(teamId) ?? teamId.slice(0, 8)}`}</OwnerText>;
  }
  if (isFindingFinished(finding.status)) return <OwnerText className="text-text-secondary">담당자 없음</OwnerText>;
  return <span className="-my-0.5 -ml-2 flex"><UnassignedBadge /></span>;
}

export function FindingListRow({ finding, selected, actorsById, actorsPending, teamNamesById, onSelect }: {
  finding: FindingDto;
  selected: boolean;
  actorsById: ReadonlyMap<string, string>;
  actorsPending: boolean;
  teamNamesById: ReadonlyMap<string, string>;
  onSelect: () => void;
}) {
  const confidence = finding.confidence === null ? '없음' : FINDING_CONFIDENCE_LABELS[finding.confidence];
  const unassigned = finding.owner_actor_id === null && finding.owner_team_id === null;
  return (
    <ListTableRow
      data-testid={`finding-row-${finding.display_id}`}
      name={unassigned ? UNASSIGNED_ROW_NAME : ROW_NAME}
      selected={selected}
      onSelect={onSelect}
    >
      <FindingListCells
        title={<span className="line-clamp-2 user-text text-sm font-medium text-text-primary" title={finding.title}>{finding.title}</span>}
        severity={<>
          <span aria-hidden="true" className="text-text-secondary @2xl/list-table:hidden">{SEVERITY} </span>
          <SeverityBadge
            severity={finding.severity}
            appearance="plain"
            ariaLabel={FINDING_SEVERITY_LABELS[finding.severity]}
            className="align-middle @2xl/list-table:flex @2xl/list-table:w-fit"
          />
        </>}
        status={<FindingStatusBadge status={finding.status} appearance="list" />}
        facts={<>
          <Fact font="mono">{finding.display_id}</Fact>
          <Fact>{`신뢰도 ${confidence}`}</Fact>
          <Fact>{`근거 ${finding.evidence_count}개`}</Fact>
          <Fact><FeatureTimestamp at={finding.created_at} notation="list" /></Fact>
        </>}
        owner={<FindingListOwner finding={finding} actorsById={actorsById} actorsPending={actorsPending} teamNamesById={teamNamesById} />}
      />
    </ListTableRow>
  );
}

export function FindingListLoadingRow() {
  return (
    <ListTableLoadingRow>
      <FindingListCells
        title={<Skeleton className="h-3.5 w-2/3" shape="rounded" />}
        severity={<Skeleton className="h-3 w-10" shape="rounded" />}
        status={<Skeleton className="h-3 w-16" shape="rounded" />}
        facts={<Skeleton className="inline-block h-2.5 w-32 max-w-full align-middle @2xl/list-table:ml-3" shape="rounded" />}
        owner={<Skeleton className="h-3 w-20" shape="rounded" />}
      />
    </ListTableLoadingRow>
  );
}
