/**
 * VOC inbox columns, copy and cells. Ordinary status is a dot and a word, and only what needs attention
 * («다시 처리 중», «담당자 없음») keeps a filled badge.
 */
import { VOC_INBOX_COPY, managedSystemText } from '../../../../lib/copy/voc';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { useFocusHandOver } from '../../../../components/useFocusHandOver';
import { UnassignedBadge } from '../../../../ui/index';
import type { VocListItem } from '@ap/feature-shared';
import {
  type AvatarUser, Fact, ListTable, ListTableCell, type ListTableColumn, ListTableLoadingRow,
  ListTableLowerLine, ListTableRow, Skeleton, cn, personFallbackLabel,
} from '@ap/ui';
import { Paperclip } from 'lucide-react';
import * as React from 'react';
import { VocSeverityCell, VocSkeletonCells, VocStatusCell, VocTitleCell, vocOwnerText } from './vocListCells';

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
  const ownerText = vocOwnerText(voc, { user: owner?.display_name, team: ownerTeamName, pending: actorsPending });
  const unassigned = voc.owner_user_id === null && voc.owner_team_id === null;
  // The badge already says «담당자 없음», and an empty cell has nothing to name.
  const namedOwner = ownerText !== null;
  const name = [
    { column: 'title', includeLabel: false },
    ...(voc.severity != null ? [{ column: 'severity' }] : []),
    { column: 'status' },
    ...(namedOwner || unassigned ? [{ column: 'owner', includeLabel: namedOwner }] : []),
    { column: 'facts', includeLabel: false },
  ];

  return (
    <ListTableRow ref={rowRef} name={name} selected={selected} onSelect={onSelect} selectionBarTestId="voc-row-left-bar">
      <VocTitleCell title={voc.title} />
      <ListTableLowerLine until="2xl">
        <VocSeverityCell severity={voc.severity} />{' '}
        {/* On the narrow lower line a filled badge stands between facts, so it keeps its padding inside. */}
        <VocStatusCell status={voc.reporter_facing_status} badgeClassName="@max-2xl/list-table:m-0" />{' '}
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
        ) : ownerText !== null ? (
          <OwnerText
            className={
              voc.owner_team_id != null
                ? 'text-text-secondary'
                : personFallbackLabel({ displayName: owner?.display_name, unavailableText: '' }) ? 'text-text-primary' : 'row-meta'
            }
          >
            {ownerText}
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
      <VocSkeletonCells />
      <ListTableCell column="owner">
        <Skeleton className="h-3 w-20" shape="rounded" />
      </ListTableCell>
    </ListTableLoadingRow>
  );
}
