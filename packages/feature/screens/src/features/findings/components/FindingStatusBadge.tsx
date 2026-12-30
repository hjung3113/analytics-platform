import type { FindingStatus } from '@ap/feature-shared';
import { StatusBadgeFrame } from '@ap/ui';
import type { ComponentProps } from 'react';
import { FINDING_STATUS_LABELS } from '../../../lib/copy/enum-labels';
import { LifecycleListStatus } from '../../../ui/badges/LifecycleListStatus';

// Same lifecycle badge as Milestone, Survey and cluster status (#3764 C-10, rq17 Q66): draft is not started, active is running,
// converted ended in a Task; not actionable and archived are closed without one.
const STATUS_TONE: Record<FindingStatus, ComponentProps<typeof LifecycleListStatus>['tone']> = {
  draft: 'internal-todo',
  active: 'internal-doing',
  converted: 'internal-done',
  not_actionable: 'muted',
  archived: 'muted',
};

export function FindingStatusBadge({ status, appearance = 'compact' }: { status: FindingStatus; appearance?: 'compact' | 'list' }) {
  const tone = STATUS_TONE[status];
  const label = FINDING_STATUS_LABELS[status];
  return <span className="inline-flex" data-testid={`finding-status-badge-${status}`}>
    {appearance === 'list'
      ? <LifecycleListStatus tone={tone}>{label}</LifecycleListStatus>
      : <StatusBadgeFrame appearance="compact" tone={tone} dot>{label}</StatusBadgeFrame>}
  </span>;
}
