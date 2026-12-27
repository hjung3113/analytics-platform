/**
 * VocInboxTable — the VOC inbox list (#4765): one table whose column names stand once above the rows.
 *
 * Ordinary status is a dot and a word, ordinary facts are text on the lower line, and only what needs attention
 * («다시 처리 중», «담당자 없음») keeps a filled badge. The platform mounts no other view of `VocList`; `VocRow` draws those.
 *
 * One markup serves every list width (container queries). `Middle` groups the cells that change place: it has no box while
 * severity and status are columns, and becomes the lower line when the list is narrow.
 *
 * Accessibility: a real table, so each cell is announced with its column. A focused row is read as one name, so the row
 * names itself from the column names and cells together; that tells the assignee from the reporter without repeating
 * the column names inside the cells.
 */
import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { VOC_INBOX_COPY, managedSystemText } from '../../../../lib/copy/voc';
import { shortId } from '../../../../lib/identity';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { useFocusHandOver } from '../../../../components/useFocusHandOver';
import { ReporterStatusBadge, SEVERITY_LABELS, SeverityBadge, UnassignedBadge } from '../../../../ui/index';
import type { VocListItem } from '@ap/feature-shared';
import { type AvatarUser, RowSelectionBar, Skeleton, cn, personFallbackLabel } from '@ap/ui';
import { Paperclip } from 'lucide-react';
import * as React from 'react';

import { FACT, FACT_LINE_CLIP, FACT_LINE_PULL, Fact } from '../FactLine';

const { columns: COLUMN_LABELS } = VOC_INBOX_COPY;
type Column = keyof typeof COLUMN_LABELS;

const ROW_GRID =
  'grid w-full grid-cols-[minmax(0,1fr)_8.75rem] items-center gap-x-3 px-5 @2xl/voc-inbox:grid-cols-[minmax(0,1fr)_4.5rem_6.75rem_8.75rem]';
/** Where each cell stands. From `@4xl` the columns centre on both lines; below it the lower line runs under them. */
const PLACE = {
  title: 'col-start-1 row-start-1 min-w-0',
  severity: '@2xl/voc-inbox:col-start-2 @2xl/voc-inbox:row-start-1 @4xl/voc-inbox:row-span-2',
  status: '@2xl/voc-inbox:col-start-3 @2xl/voc-inbox:row-start-1 @4xl/voc-inbox:row-span-2',
  facts: '@2xl/voc-inbox:col-span-full @2xl/voc-inbox:row-start-2 @4xl/voc-inbox:col-span-1 @4xl/voc-inbox:col-start-1',
  owner: 'col-start-2 row-start-1 min-w-0 @2xl/voc-inbox:col-start-4 @4xl/voc-inbox:row-span-2',
} satisfies Record<Column, string>;
/** In a narrow list severity and status are facts of the lower line; as columns they shed the fact's dot and padding. */
const FACT_OR_COLUMN = cn(FACT, '@2xl/voc-inbox:block @2xl/voc-inbox:pl-0 @2xl/voc-inbox:before:hidden');

/**
 * A cell a narrow list has no place for. It is hidden from sight only: without the cell every later cell of the row
 * would stand under the wrong column name.
 */
const COLUMN_ONLY = 'sr-only @2xl/voc-inbox:not-sr-only';

/** A block box: as inline boxes the mark and the word would hang on the text baseline, above the other columns. */
const BADGE_BOX = 'flex w-fit';

const ColumnIds = React.createContext('');
const useColumnId = () => {
  const prefix = React.useContext(ColumnIds);
  return (column: Column) => `${prefix}-${column}`;
};

export function VocInboxTable({ children, busy = false }: { children: React.ReactNode; busy?: boolean }): React.ReactElement {
  const prefix = React.useId();
  const header = (column: Column, className?: string) => (
    <span role="columnheader" id={`${prefix}-${column}`} className={className}>
      {COLUMN_LABELS[column]}
    </span>
  );
  return (
    <ColumnIds.Provider value={prefix}>
      <div role="table" aria-label={VOC_INBOX_COPY.list} className="@container/voc-inbox bg-surface-card">
        <div role="rowgroup">
          <div role="row" className={cn(ROW_GRID, 'relative border-b border-border-subtle bg-surface-sunken py-2 text-xs font-semibold text-text-secondary')}>
            {header('title', PLACE.title)}
            {header('severity', cn(COLUMN_ONLY, PLACE.severity))}
            {header('status', cn(COLUMN_ONLY, PLACE.status))}
            {header('facts', 'sr-only')}
            {header('owner', PLACE.owner)}
          </div>
        </div>
        <div role="rowgroup" aria-label={busy ? VOC_INBOX_COPY.loading : VOC_INBOX_COPY.list}>
          {children}
        </div>
      </div>
    </ColumnIds.Provider>
  );
}

function Middle({ children }: { children: React.ReactNode }) {
  return (
    <div className={cn('col-span-full row-start-2 text-xs @2xl/voc-inbox:contents', FACT_LINE_CLIP)}>
      <div className={cn(FACT_LINE_PULL, '@2xl/voc-inbox:contents')}>{children}</div>
    </div>
  );
}

const ROW_BOX = 'relative min-h-row-default content-center gap-y-0.5 border-b border-border-row py-2.5';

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
  const rowRef = React.useRef<HTMLDivElement>(null);
  useFocusHandOver(rowRef);
  const columnId = useColumnId();
  const rowId = React.useId();
  const cell = (column: Column) => ({ role: 'cell', id: `${rowId}-${column}` });
  const unassigned = voc.owner_user_id === null && voc.owner_team_id === null;
  // The badge already says «담당자 없음», and an empty cell has nothing to name.
  const namedOwner = voc.owner_team_id != null || voc.owner_user_id != null;
  const name = [
    `${rowId}-title`,
    ...(voc.severity != null ? [columnId('severity'), `${rowId}-severity`] : []),
    columnId('status'),
    `${rowId}-status`,
    ...(namedOwner ? [columnId('owner')] : []),
    ...(namedOwner || unassigned ? [`${rowId}-owner`] : []),
    `${rowId}-facts`,
  ].join(' ');

  return (
    <div
      ref={rowRef}
      role="row"
      aria-labelledby={name}
      aria-selected={selected}
      data-list-row=""
      data-selected={selected ? '' : undefined}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        onSelect();
      }}
      className={cn(
        ROW_GRID,
        ROW_BOX,
        // The list's scroll box cuts off anything drawn outside the row.
        'cursor-pointer text-left focus-visible:-outline-offset-2',
        // Hover only on unselected rows so the selected surface stays under the pointer (#2485)
        selected ? 'bg-surface-row-selected' : 'hover:bg-surface-row-hover',
      )}
    >
      <div {...cell('title')} className={PLACE.title}>
        {selected && <RowSelectionBar data-testid="voc-row-left-bar" />}
        <span className="line-clamp-2 user-text text-sm font-medium text-text-primary" title={voc.title}>
          {voc.title}
        </span>
      </div>
      <Middle>
        <div {...cell('severity')} className={cn(voc.severity != null ? FACT_OR_COLUMN : COLUMN_ONLY, PLACE.severity)}>
          {voc.severity != null && (
            <SeverityBadge severity={voc.severity} appearance="plain" ariaLabel={SEVERITY_LABELS[voc.severity]} className={BADGE_BOX} />
          )}
        </div>{' '}
        <div {...cell('status')} className={cn(FACT_OR_COLUMN, 'before:top-1/2', PLACE.status)}>
          <ReporterStatusBadge
            status={voc.reporter_facing_status}
            appearance="list"
            // On the narrow lower line a filled badge stands between facts, so it keeps its padding inside.
            className={cn(BADGE_BOX, '@max-2xl/voc-inbox:m-0')}
          />
        </div>{' '}
        <div {...cell('facts')} className={cn('row-meta inline text-xs @2xl/voc-inbox:block @2xl/voc-inbox:overflow-x-clip', PLACE.facts)}>
          <div className="inline @2xl/voc-inbox:-ml-3 @2xl/voc-inbox:block">
            <Fact className="font-mono">{voc.display_id}</Fact>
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
          </div>
        </div>
      </Middle>
      <div {...cell('owner')} className={cn('text-xs', PLACE.owner)}>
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
      </div>
    </div>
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
    <div role="row" aria-busy="true" className={cn(ROW_GRID, ROW_BOX)}>
      <div role="cell" className={cn(PLACE.title, 'flex h-5 items-center')}>
        <Skeleton className="h-3.5 w-2/3" shape="rounded" />
      </div>
      <div role="cell" className={cn(COLUMN_ONLY, PLACE.severity)}>
        <Skeleton className="h-3 w-12" shape="rounded" />
      </div>
      <div role="cell" className={cn(COLUMN_ONLY, PLACE.status)}>
        <Skeleton className="h-3 w-16" shape="rounded" />
      </div>
      <div role="cell" className={cn('col-span-full row-start-2 flex h-4 items-center', PLACE.facts)}>
        <Skeleton className="h-2.5 w-1/3" shape="rounded" />
      </div>
      <div role="cell" className={PLACE.owner}>
        <Skeleton className="h-3 w-20" shape="rounded" />
      </div>
    </div>
  );
}
