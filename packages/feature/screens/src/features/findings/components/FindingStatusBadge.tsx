import type { FindingStatus } from '@ap/feature-shared';
import { StatusBadgeFrame, type StatusBadgeTone } from '@ap/ui';
import { FINDING_STATUS_LABELS } from '../../../lib/copy/enum-labels';

// Same lifecycle badge as Milestone, Survey and cluster status (#3764 C-10, rq17 Q66): draft is not started, active is running,
// converted ended in a Task; not actionable and archived are closed without one.
const STATUS_TONE: Record<FindingStatus, StatusBadgeTone> = {
  draft: 'internal-todo',
  active: 'internal-doing',
  converted: 'internal-done',
  not_actionable: 'muted',
  archived: 'muted',
};

export function FindingStatusBadge({ status }: { status: FindingStatus }) {
  return <span className="inline-flex" data-testid={`finding-status-badge-${status}`}>
    <StatusBadgeFrame appearance="compact" tone={STATUS_TONE[status]} dot>{FINDING_STATUS_LABELS[status]}</StatusBadgeFrame>
  </span>;
}
