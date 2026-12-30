import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import type { TaskRequestDto, TaskRequestStatus } from '@ap/feature-shared';
import { UnassignedBadge } from '../../../../ui/index';
import { ObjectRow, personFallbackLabel } from '@ap/ui';
import type { ReactNode } from 'react';

import { TASK_REQUEST_STATUS_LABELS } from '../../../../lib/copy/enum-labels';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { shortId } from '../../../../lib/identity';

const STATUS_CLASS: Record<TaskRequestStatus, string> = {
  pending_review: 'border-accent-warn/30 bg-accent-warn/10 text-text-warning-label in-data-selected:text-text-primary',
  needs_more_evidence: 'border-accent-info/30 bg-accent-info/10 text-text-primary',
  approved: 'border-accent-success/30 bg-accent-success/10 text-text-success-label in-data-selected:text-text-primary',
  rejected: 'border-accent-danger/30 bg-accent-danger/10 text-text-danger-label in-data-selected:text-text-primary',
  converted: 'border-border-subtle bg-surface-raised text-text-muted',
};

export function TaskRequestBadge({ status }: { status: TaskRequestStatus }) {
  return (
    <span className={`rounded-sm border px-2 py-0.5 text-xs font-semibold ${STATUS_CLASS[status]}`}>
      {TASK_REQUEST_STATUS_LABELS[status]}
    </span>
  );
}

export function dot() {
  return <span className="h-1 w-1 rounded-full bg-text-muted/60" aria-hidden="true" />;
}

export interface NameMaps {
  teamsById?: Record<string, { name: string }>;
  actorsById: Record<string, { id: string; display_name: string; email?: string }>;
  actorsPending?: boolean | undefined;
  managedSystemsById: Record<
    string,
    {
      name: string;
      /** Default team ids for picker options (FO ADR-0067). */
      defaultReviewerTeamId?: string;
      defaultOwnerTeamId?: string;
    }
  >;
}

// `exactOptionalPropertyTypes` is on: an optional property must spell `| undefined`
// explicitly for a value that may actually be undefined to be assignable.
export type TaskRequestListItem = TaskRequestDto;

interface TaskRequestRowProps {
  item: TaskRequestListItem;
  selected: boolean;
  names: NameMaps;
  onSelect: (id: string) => void;
  /** #1032: registers the row element for the screen's close-focus return. */
  rowRef?: (element: HTMLDivElement | null) => void;
}

function sourceDisplayId(item: TaskRequestListItem): string {
  return item.source?.display_id?.trim() ? item.source.display_id : 'Finding';
}

export function TaskRequestRow({ item, selected, names, onSelect, rowRef }: TaskRequestRowProps) {
  const requester = names.actorsById[item.requester_actor_id];
  const assignedReviewer = item.assigned_reviewer_actor_id
    ? names.actorsById[item.assigned_reviewer_actor_id]
    : undefined;
  const reviewer = item.reviewer_actor_id ? names.actorsById[item.reviewer_actor_id] : undefined;
  const ms = names.managedSystemsById[item.primary_managed_system_id];
  const showsSourceId = item.source_type === 'finding';
  const evidenceCount = item.source?.evidence_count;
  const metaParts: Array<{ key: string; node: ReactNode }> = [];

  if (showsSourceId) {
    metaParts.push({
      key: 'source',
      node: (
        <span className="inline-flex items-center gap-1">
          <span className="font-mono text-accent-info">↔ {sourceDisplayId(item)}</span>
        </span>
      ),
    });
  }
  if (evidenceCount !== undefined) {
    metaParts.push({ key: 'evidence-count', node: <span>근거 · {evidenceCount}</span> });
  }
  metaParts.push({
    key: 'managed-system',
    node: (
      <>
        <span>{ms?.name ?? '시스템'}</span>
        {!ms && (
          <span className="font-mono text-text-muted">
            {shortId(item.primary_managed_system_id)}
          </span>
        )}
      </>
    ),
  });
  if (item.assigned_reviewer_actor_id || item.assigned_reviewer_team_id) {
    metaParts.push({
      key: 'assigned-reviewer',
      node: (
        <span>
          {RESPONSIBILITY_COPY.assignedShort}{' '}
          {item.assigned_reviewer_actor_id
            ? personFallbackLabel({
                id: item.assigned_reviewer_actor_id,
                displayName: assignedReviewer?.display_name,
                email: assignedReviewer?.email,
                pending: names.actorsPending,
              })
            : `${RESPONSIBILITY_COPY.teamMark} · ${
                names.teamsById?.[item.assigned_reviewer_team_id as string]?.name ??
                `팀 ${shortId(item.assigned_reviewer_team_id as string)}`
              }`}
        </span>
      ),
    });
  }
  if (item.created_at) {
    metaParts.push({
      key: 'created-at',
      node: <span className="text-text-muted"><FeatureTimestamp at={item.created_at} notation="list" /></span>,
    });
  }
  const sourceTitle = item.source?.title?.trim() ? item.source.title : null;

  return (
    <ObjectRow
      ref={rowRef}
      id={item.display_id}
      title={
        sourceTitle ? (
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{sourceTitle}</span>
            <span className="truncate text-xs font-normal text-text-muted">
              {item.requested_outcome}
            </span>
          </span>
        ) : (
          item.requested_outcome
        )
      }
      selected={selected}
      density="default"
      onClick={() => onSelect(item.id)}
      badges={<TaskRequestBadge status={item.status} />}
      meta={metaParts.map(({ key, node }, index) => (
        <span key={key} className="inline-flex items-center gap-2 whitespace-nowrap">
          {index > 0 && dot()}
          {node}
        </span>
      ))}
      trailing={
        <>
          <span className="text-xs text-text-muted">
            요청자{' '}
            <span className="font-normal text-text-muted">
              {personFallbackLabel({
                id: item.requester_actor_id,
                displayName: requester?.display_name,
                email: requester?.email,
                pending: names.actorsPending,
              })}
            </span>
          </span>
          {item.reviewer_actor_id ? (
            <span className="rounded border border-border-subtle px-2 py-1 text-xs text-text-muted">
              {RESPONSIBILITY_COPY.decidedShort} ·{' '}
              {personFallbackLabel({
                id: item.reviewer_actor_id,
                displayName: reviewer?.display_name,
                email: reviewer?.email,
                pending: names.actorsPending,
              })}
            </span>
          ) : item.assigned_reviewer_actor_id || item.assigned_reviewer_team_id ? (
            <span className="rounded border border-border-subtle px-2 py-1 text-xs text-text-muted">
              {RESPONSIBILITY_COPY.undecided}
            </span>
          ) : (
            <UnassignedBadge label="검토자 없음" />
          )}
        </>
      }
    />
  );
}
