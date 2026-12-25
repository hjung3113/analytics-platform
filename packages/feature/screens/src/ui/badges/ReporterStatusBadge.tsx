import { StatusBadgeFrame, cn } from '@ap/ui';
import type * as React from 'react';

/**
 * Reporter-facing VOC status enum — mirrors `reporterFacingStatusEnumSchema`
 * from `@ap/feature-shared/vocs/list-item`.
 */
export type ReporterFacingStatusEnum =
  | 'received'
  | 'reviewing'
  | 'assigned'
  | 'progress'
  | 'prep'
  | 'resolved'
  | 'reopened'
  | 'closed';

export interface ReporterStatusBadgeProps {
  status: ReporterFacingStatusEnum;
  /**
   * `list`: a dot and a word; only a status that needs attention keeps the filled pill (DESIGN.md §Status & Badges).
   * That pill hangs its padding outside its place, so its dot stands under the other dots and the row keeps its height.
   */
  appearance?: 'pill' | 'list';
  className?: string;
}

/**
 * Korean labels verbatim from `ReporterStatusLabels` in
 * `docs/design/history/feedbackops-prototype/data.js`.
 */
const LABELS: Record<ReporterFacingStatusEnum, string> = {
  received: '접수됨',
  reviewing: '검토 중',
  assigned: '담당자 배정됨',
  progress: '처리 중',
  prep: '해결 준비 중',
  resolved: '해결됨',
  reopened: '다시 처리 중',
  closed: '종료됨',
};

const STATUS_CLASS: Record<ReporterFacingStatusEnum, { text: string; dot: string }> = {
  received: { text: 'text-status-reporter-received-label', dot: 'bg-status-reporter-received' },
  reviewing: { text: 'text-status-reporter-reviewing-label', dot: 'bg-status-reporter-reviewing' },
  assigned: { text: 'text-status-reporter-assigned-label', dot: 'bg-status-reporter-assigned' },
  progress: { text: 'text-status-reporter-progress-label', dot: 'bg-status-reporter-progress' },
  prep: { text: 'text-status-reporter-prep-label', dot: 'bg-status-reporter-prep' },
  resolved: { text: 'text-status-reporter-resolved-label', dot: 'bg-status-reporter-resolved' },
  reopened: { text: 'text-status-reporter-reopened-label', dot: 'bg-status-reporter-reopened' },
  closed: { text: 'text-status-reporter-closed-label', dot: 'bg-status-reporter-closed' },
};

/** The padding of the frame's `reporter` pill, taken back; a narrow place must not squeeze the pill's word. */
const LIST_PILL = '-my-1 -ml-2.5 shrink-0';

/** Work that came back is the one status a list keeps filled. */
function reporterStatusNeedsAttention(status: ReporterFacingStatusEnum): boolean {
  return status === 'reopened';
}

/**
 * Pill badge (`rounded-full`) for reporter-facing VOC status.
 *
 * Visual contract (per `.review/title-reference.png`):
 *   - a soft tinted pill background — `--status-reporter-<status>` at ~18 % opacity
 *     so the pill is unambiguously a pill, not naked muted text;
 *   - a leading 6 px solid dot in the same token, so the status is scannable
 *     before reading the label;
 *   - the label text uses the same token directly.
 */
export function ReporterStatusBadge({ status, appearance = 'pill', className }: ReporterStatusBadgeProps) {
  const token = `--status-reporter-${status}`;
  const statusClass = STATUS_CLASS[status];

  const indicator = (
    <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 rounded-full ${statusClass.dot}`} />
  );

  if (appearance === 'list' && !reporterStatusNeedsAttention(status)) {
    return (
      <StatusBadgeFrame appearance="plain" indicator={indicator} {...(className !== undefined ? { className } : {})}>
        {LABELS[status]}
      </StatusBadgeFrame>
    );
  }

  const pillClass = cn(appearance === 'list' && LIST_PILL, className);
  return (
    <StatusBadgeFrame
      appearance="reporter"
      textClassName={statusClass.text}
      tintClassName="bg-(--status-badge-tint)"
      className={pillClass}
      // eslint-disable-next-line shadcn/no-inline-styles -- tint is picked from the closed status map and keeps the exact rgb alpha measured for #525 contrast
      style={{ '--status-badge-tint': `rgb(var(${token}) / 0.14)` } as React.CSSProperties}
      token={token}
      indicator={indicator}
    >
      {LABELS[status]}
    </StatusBadgeFrame>
  );
}
