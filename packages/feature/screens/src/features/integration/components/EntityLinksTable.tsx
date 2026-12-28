/**
 * Entity link columns and cells: one line per link, one kind of value per column. Only a status that needs attention
 * and a restricted end are filled.
 */
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { ENTITY_LINK_RELATION_LABELS } from '../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { managedSystemText } from '../../../lib/copy/voc';
import { shortId } from '../../../lib/identity';
import { EntityIconBadge, type EntityIconType } from '../../../ui/index';
import type { EntityLinkDto } from '@ap/feature-shared';
import {
  ListTable, ListTableCell, type ListTableColumn, ListTableLoadingRow, ListTableLowerLine, ListTableRow, Skeleton, Tooltip,
  TooltipContent, TooltipProvider, TooltipTrigger, cn, personFallbackLabel, useIsTruncated,
} from '@ap/ui';
import { ArrowRight, Lock } from 'lucide-react';
import * as React from 'react';
import { LinkStatusBadge } from './LinkStatusBadge';

type AllowedEntityLinkDto = Extract<EntityLinkDto, { visibility_state: 'allowed' }>;

export interface ManagedSystemPresentation {
  name: string;
  archived: boolean;
}

export interface ActorPresentation {
  display_name: string;
  email?: string | undefined;
}

const LIST_LABEL = '연결 관계 목록';

/** Below @2xl the two ends and the relation stand under each other; from @4xl every fact has its own column.
 * The least widths there add up to what an @4xl list has, so no column is pushed out. An end keeps room for one line; the
 * relation wraps, and the system and the creator are cut, before it would. */
const GRID = cn(
  'grid-cols-[minmax(0,1fr)_5rem]',
  '@2xl/list-table:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_5rem]',
  '@4xl/list-table:grid-cols-[9rem_minmax(7rem,9.5rem)_9rem_minmax(4.5rem,5rem)_minmax(4.25rem,1fr)_minmax(4rem,8.75rem)_minmax(6.75rem,7rem)_minmax(3.75rem,4rem)]',
);
const COLUMNS = [
  { id: 'source', label: '출발', placement: 'col-start-1 row-start-1 min-w-0' },
  { id: 'relation', label: '관계', placement: 'col-start-1 row-start-2 min-w-0 @2xl/list-table:col-start-2 @2xl/list-table:row-start-1', columnAt: '2xl' },
  { id: 'target', label: '도착', placement: 'col-start-1 row-start-3 min-w-0 @2xl/list-table:col-start-3 @2xl/list-table:row-start-1', columnAt: '2xl' },
  { id: 'status', label: '상태', placement: 'col-start-2 row-start-1 @2xl/list-table:col-start-4' },
  { id: 'system', label: GLOSSARY.managedSystem, placement: 'min-w-0 @4xl/list-table:col-start-5 @4xl/list-table:row-start-1', columnAt: '4xl' },
  { id: 'creator', label: '생성자', placement: 'min-w-0 @4xl/list-table:col-start-6 @4xl/list-table:row-start-1', columnAt: '4xl' },
  { id: 'updated', label: '업데이트', placement: '@4xl/list-table:col-start-7 @4xl/list-table:row-start-1', columnAt: '4xl' },
  { id: 'id', label: 'ID', placement: '@4xl/list-table:col-start-8 @4xl/list-table:row-start-1', columnAt: '4xl' },
] satisfies readonly ListTableColumn[];

/** A `fact` cell that is a line of its own while its heading is hidden: a `column` cell would be hidden with the heading.
 * The margin takes back the room the fact keeps for its dot. */
const STACKED = 'block -ml-3 before:hidden @2xl/list-table:ml-0';

const LOWER_LINE = 'row-start-4 @2xl/list-table:row-start-2';

export function EntityLinksTable({ children, busy = false }: { children: React.ReactNode; busy?: boolean }) {
  return (
    <ListTable
      label={LIST_LABEL}
      busyLabel={busy ? '연결 관계를 불러오는 중…' : undefined}
      columns={COLUMNS}
      gridClassName={GRID}
      rowSize="one-line"
    >
      {children}
    </ListTable>
  );
}

interface EntityLinksTableRowProps {
  link: EntityLinkDto;
  managedSystem: ManagedSystemPresentation | undefined;
  actor: ActorPresentation | undefined;
  actorsPending: boolean;
}

export const EntityLinksTableRow = React.forwardRef<HTMLDivElement, EntityLinksTableRowProps>(function EntityLinksTableRow(
  { link, managedSystem, actor, actorsPending }, ref,
) {
  const creatorName = personFallbackLabel({
    id: link.created_by, displayName: actor?.display_name, email: actor?.email, unavailableText: '',
  });
  const creator = creatorName || personFallbackLabel({ pending: actorsPending });
  // The text of an unknown system already starts with the column's word.
  const name = COLUMNS.map(({ id }) => ({ column: id, includeLabel: id !== 'system' || managedSystem !== undefined }));

  return (
    <div className={link.visibility_state === 'hidden' ? 'bg-surface-blocked/60' : undefined}>
      <ListTableRow ref={ref} name={name}>
        <ListTableCell column="source" textSize="small">
          {link.visibility_state === 'allowed'
            ? <LinkEnd type={link.source_type} id={link.source_id} summary={link.source_summary} />
            : <RestrictedMark />}
        </ListTableCell>
        <ListTableCell column="relation" layout="fact" textSize="small" className={STACKED}>
          <span className="flex items-center gap-1.5 text-text-secondary">
            <ArrowRight className="size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0">{ENTITY_LINK_RELATION_LABELS[link.relation_type]}</span>
            <ArrowRight className="size-3 shrink-0 @2xl/list-table:ml-auto" aria-hidden="true" />
          </span>
        </ListTableCell>
        <ListTableCell column="target" layout="fact" textSize="small" className={STACKED}>
          {link.visibility_state === 'allowed'
            ? <LinkEnd type={link.target_type} id={link.target_id} summary={link.target_summary} />
            : <span className="text-text-secondary">접근할 수 없는 항목</span>}
        </ListTableCell>
        <ListTableCell column="status">
          {/* A flex box: an inline badge would sit above the middle of the row. */}
          <div className="flex">
            <LinkStatusBadge status={link.status} />
          </div>
        </ListTableCell>
        {/* Colours the facts and their dots; the grid sees through it. */}
        <div className="contents row-meta">
          <ListTableLowerLine until="4xl" className={LOWER_LINE}>
            <ListTableCell column="system" layout="fact" textSize="small">
              <CutText text={managedSystem !== undefined
                ? managedSystemText(managedSystem)
                : `${GLOSSARY.managedSystem} ${shortId(link.managed_system_id)}`} />
            </ListTableCell>{' '}
            <ListTableCell column="creator" layout="fact" textSize="small">
              <LowerLineLabel>생성자</LowerLineLabel>
              <CutText text={creator} className={creatorName ? 'text-text-primary' : undefined} />
            </ListTableCell>{' '}
            <ListTableCell column="updated" layout="fact" textSize="small">
              <LowerLineLabel>업데이트</LowerLineLabel>
              <FeatureTimestamp at={link.updated_at} notation="list" />
            </ListTableCell>{' '}
            <ListTableCell column="id" layout="fact" textSize="small">
              <span className="font-mono">{shortId(link.id)}</span>
            </ListTableCell>
          </ListTableLowerLine>
        </div>
      </ListTableRow>
    </div>
  );
});

/** One line in a column of its own. While it is cut it takes focus and shows its whole text, as in the platform table. */
function CutText({ text, className }: { text: string; className?: string | undefined }) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const cut = useIsTruncated(ref);
  return (
    <TooltipProvider>
      <Tooltip>
        {/* A trigger with nothing to show would still close the tooltip that is open on another cell. */}
        <TooltipTrigger asChild onPointerMove={cut ? undefined : (event) => event.preventDefault()}>
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard way to the text that is cut */}
          <span ref={ref} tabIndex={cut ? 0 : undefined} className={cn('@4xl/list-table:block @4xl/list-table:truncate', className)}>
            {text}
          </span>
        </TooltipTrigger>
        {cut && <TooltipContent className="max-w-sm break-words">{text}</TooltipContent>}
      </Tooltip>
    </TooltipProvider>
  );
}

/** On the lower line the heading is out of sight, so the fact shows its word; it is read from the heading only. */
function LowerLineLabel({ children }: { children: string }) {
  return <span aria-hidden="true" className="@4xl/list-table:hidden">{children} </span>;
}

function RestrictedMark() {
  return (
    <span className="-my-px inline-flex items-center gap-1 whitespace-nowrap rounded border border-border-subtle bg-surface-blocked px-2 font-medium text-text-secondary">
      <Lock className="size-3" aria-hidden="true" />
      권한 제한
    </span>
  );
}

const ENTITY_TYPE_LABEL: Record<EntityLinkDto['source_type'], string> = {
  voc: 'VOC',
  survey: '설문',
  survey_response: '설문 응답',
  finding: 'Finding',
  voc_cluster: '반복 VOC',
  task_request: 'Task 요청',
  task: 'Task',
  // ADR-0123: command-only ends, never in a generic list; the maps stay exhaustive over the entity types.
  validation_round: 'Round',
  manual_validation_attachment: '수동 검증 첨부',
};

function iconTypeFor(type: EntityLinkDto['source_type']): EntityIconType {
  if (type === 'task_request') return 'request';
  if (type === 'voc_cluster') return 'voc';
  if (type === 'survey_response') return 'survey';
  if (type === 'validation_round' || type === 'manual_validation_attachment') return 'evidence';
  return type;
}

/** One readable end: its display ID, or its type and short ID when the summary does not describe this end. */
function LinkEnd({ type, id, summary }: {
  type: EntityLinkDto['source_type'];
  id: string;
  summary: AllowedEntityLinkDto['source_summary'];
}) {
  const displayId = summary?.type === type && summary.id === id ? summary.display_id : undefined;
  return (
    <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
      {/* The text beside the mark names the end; the mark's own name is an internal type word. */}
      <span aria-hidden="true" className="flex shrink-0">
        <EntityIconBadge type={iconTypeFor(type)} size={18} />
      </span>
      {displayId !== undefined ? (
        <span className="font-mono text-text-primary">{displayId}</span>
      ) : (
        <span>
          <span className="font-medium text-text-primary">{ENTITY_TYPE_LABEL[type]}</span>{' '}
          <span className="row-meta ml-1 font-mono">{shortId(id)}</span>
        </span>
      )}
    </span>
  );
}

/** A placeholder bar; the box around it gives the width. */
function SkeletonBar({ width }: { width: string }) {
  return <div className={cn('inline-block max-w-full align-middle', width)}><Skeleton className="h-3 w-full" shape="rounded" /></div>;
}

const LOWER_LINE_SKELETONS = [['system', 'w-16'], ['creator', 'w-20'], ['updated', 'w-24'], ['id', 'w-14']] as const;

/** A loading row: its cells take the same places as a link's at every width. */
export function EntityLinksTableSkeleton() {
  return (
    <ListTableLoadingRow>
      <ListTableCell column="source" textSize="small"><SkeletonBar width="w-20" /></ListTableCell>
      <ListTableCell column="relation" layout="fact" textSize="small" className={STACKED}><SkeletonBar width="w-24" /></ListTableCell>
      <ListTableCell column="target" layout="fact" textSize="small" className={STACKED}><SkeletonBar width="w-20" /></ListTableCell>
      <ListTableCell column="status"><SkeletonBar width="w-12" /></ListTableCell>
      <ListTableLowerLine until="4xl" className={LOWER_LINE}>
        {LOWER_LINE_SKELETONS.map(([column, width]) => (
          <ListTableCell key={column} column={column} layout="fact" textSize="small"><SkeletonBar width={width} /></ListTableCell>
        ))}
      </ListTableLowerLine>
    </ListTableLoadingRow>
  );
}
