/**
 * VOC inbox columns, copy and cells. Ordinary status is a dot and a word, and only what needs attention
 * («다시 처리 중», «담당자 없음») keeps a filled badge.
 */
import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { VOC_INBOX_COPY, managedSystemText } from '../../../../lib/copy/voc';
import { shortId } from '../../../../lib/identity';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { useFocusHandOver } from '../../../../components/useFocusHandOver';
import { ReporterStatusBadge, SEVERITY_LABELS, SeverityBadge, UnassignedBadge } from '../../../../ui/index';
import type { VocListItem } from '@ap/feature-shared';
import {
  type AvatarUser, Fact, ListTable, ListTableCell, type ListTableColumn, ListTableLoadingRow,
  ListTableLowerLine, ListTableRow, Skeleton, cn, personFallbackLabel,
} from '@ap/ui';
import { Paperclip } from 'lucide-react';
import * as React from 'react';

const { columns: COLUMN_LABELS } = VOC_INBOX_COPY;
type Column = keyof typeof COLUMN_LABELS;

const GRID =
  'grid-cols-[minmax(0,1fr)_8.75rem] @2xl/list-table:grid-cols-[minmax(0,1fr)_4.5rem_6.75rem_8.75rem]';
/** From @4xl the columns centre on both lines; below it the lower line runs under them. */
const COLUMNS = [
  { id: 'title', placement: 'col-start-1 row-start-1 min-w-0' },
  { id: 'severity', placement: '@2xl/list-table:col-start-2 @2xl/list-table:row-start-1 @4xl/list-table:row-span-2', columnAt: '2xl' },
  { id: 'status', placement: '@2xl/list-table:col-start-3 @2xl/list-table:row-start-1 @4xl/list-table:row-span-2', columnAt: '2xl' },
  { id: 'facts', placement: '@2xl/list-table:col-span-full @2xl/list-table:row-start-2 @4xl/list-table:col-span-1 @4xl/list-table:col-start-1', columnAt: 'never' },
  { id: 'owner', placement: 'col-start-2 row-start-1 min-w-0 @2xl/list-table:col-start-4 @4xl/list-table:row-span-2' },
] satisfies readonly (Omit<ListTableColumn, 'label'> & { id: Column })[];
const columns = COLUMNS.map((column) => ({ ...column, label: COLUMN_LABELS[column.id] }));

/** A block box: inline boxes would align the mark and word above the other columns. */
const BADGE_BOX = 'flex w-fit';

export function VocInboxTable({ children, busy = false }: { children: React.ReactNode; busy?: boolean }): React.ReactElement {
  return (
    <ListTable label={VOC_INBOX_COPY.list} busyLabel={busy ? VOC_INBOX_COPY.loading : undefined} columns={columns} openColumn="title" gridClassName={GRID}>
      {children}
    </ListTable>
  );
}

export interface VocInboxRowProps {
  voc: VocListItem;
  selected: boolean;
  onSelect: () => void;
  managedSystem: { name: string; archived: boolean } | null;
  areaName: string | null;
  owner: AvatarUser | null;
  ownerTeamName: string | null;
  reporter: AvatarUser | null;
  actorsPending: boolean;
  /** `neutral` in the unassigned tab, where every row lacks an owner. */
  unassignedBadgeTone?: 'danger' | 'neutral';
}

export function VocInboxRow({
  voc,
  selected,
  onSelect,
  managedSystem,
  areaName,
  owner,
  ownerTeamName,
  reporter,
  actorsPending,
  unassignedBadgeTone = 'danger',
}: VocInboxRowProps): React.ReactElement {
  const rowRef = React.useRef<HTMLElement>(null);
  useFocusHandOver(rowRef);
  // An edit can save a title of spaces only. The number then names the row's open button.
  const title = voc.title.trim() === '' ? voc.display_id : voc.title;
  const unassigned = voc.owner_user_id === null && voc.owner_team_id === null;
  // The badge already says «담당자 없음», and an empty cell has nothing to name.
  const namedOwner = voc.owner_team_id != null || voc.owner_user_id != null;
  const name = [
    { column: 'title', includeLabel: false },
    ...(voc.severity != null ? [{ column: 'severity' }] : []),
    { column: 'status' },
    ...(namedOwner || unassigned ? [{ column: 'owner', includeLabel: namedOwner }] : []),
    { column: 'facts', includeLabel: false },
  ];

  return (
    <ListTableRow ref={rowRef} name={name} selected={selected} onSelect={onSelect} selectionBarTestId="voc-row-left-bar">
      <ListTableCell column="title">
        <span className="line-clamp-2 user-text text-sm font-medium text-text-primary" title={title}>
          {title}
        </span>
      </ListTableCell>
      <ListTableLowerLine until="2xl">
        <ListTableCell column="severity" layout={voc.severity != null ? 'fact' : 'column'}>
          {voc.severity != null && (
            <SeverityBadge severity={voc.severity} appearance="plain" ariaLabel={SEVERITY_LABELS[voc.severity]} className={BADGE_BOX} />
          )}
        </ListTableCell>{' '}
        <ListTableCell column="status" layout="fact" className="before:top-1/2">
          <ReporterStatusBadge
            status={voc.reporter_facing_status}
            appearance="list"
            // On the narrow lower line a filled badge stands between facts, so it keeps its padding inside.
            className={cn(BADGE_BOX, '@max-2xl/list-table:m-0')}
          />
        </ListTableCell>{' '}
        <ListTableCell column="facts" layout="facts">
          <Fact font="mono">{voc.display_id}</Fact>
          {managedSystem !== null && <Fact>{managedSystemText(managedSystem)}</Fact>}
          {areaName !== null && areaName !== '' && <Fact>{areaName}</Fact>}
          <Fact>
            <FeatureTimestamp at={voc.created_at} notation="list" />
          </Fact>
          <Fact>{VOC_INBOX_COPY.reporter(personFallbackLabel({ displayName: reporter?.display_name, pending: actorsPending }))}</Fact>
          {voc.attachment_count > 0 && (
            <Fact>
              <Paperclip className="mr-1 inline size-3 align-[-0.125em]" aria-hidden="true" />
              <span className="sr-only">{VOC_INBOX_COPY.attachments(voc.attachment_count)}</span>
              <span aria-hidden="true">{voc.attachment_count}</span>
            </Fact>
          )}
        </ListTableCell>
      </ListTableLowerLine>
      <ListTableCell column="owner" textSize="small">
        {unassigned ? (
          <span className="-my-0.5 -ml-2 flex">
            <UnassignedBadge tone={unassignedBadgeTone} />
          </span>
        ) : voc.owner_team_id != null ? (
          <OwnerText className="text-text-secondary">
            {`${RESPONSIBILITY_COPY.teamMark} · ${ownerTeamName ?? `팀 ${shortId(voc.owner_team_id)}`}`}
          </OwnerText>
        ) : voc.owner_user_id != null ? (
          <OwnerText className={personFallbackLabel({ displayName: owner?.display_name, unavailableText: '' }) ? 'text-text-primary' : 'row-meta'}>
            {personFallbackLabel({ displayName: owner?.display_name, pending: actorsPending })}
          </OwnerText>
        ) : null}
      </ListTableCell>
    </ListTableRow>
  );
}

function OwnerText({ children, className }: { children: string; className: string }) {
  return (
    <span className={cn('block truncate', className)} title={children}>
      {children}
    </span>
  );
}

/** A loading row: the same grid and line heights as a row whose title takes one line. */
export function VocInboxRowSkeleton(): React.ReactElement {
  return (
    <ListTableLoadingRow>
      <ListTableCell column="title" className="flex h-5 items-center">
        <Skeleton className="h-3.5 w-2/3" shape="rounded" />
      </ListTableCell>
      <ListTableCell column="severity">
        <Skeleton className="h-3 w-12" shape="rounded" />
      </ListTableCell>
      <ListTableCell column="status">
        <Skeleton className="h-3 w-16" shape="rounded" />
      </ListTableCell>
      <ListTableCell column="facts" className="col-span-full row-start-2 flex h-4 items-center">
        <Skeleton className="h-2.5 w-1/3" shape="rounded" />
      </ListTableCell>
      <ListTableCell column="owner">
        <Skeleton className="h-3 w-20" shape="rounded" />
      </ListTableCell>
    </ListTableLoadingRow>
  );
}
