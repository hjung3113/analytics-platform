import { GLOSSARY } from '../../../lib/copy/glossary';
import { LifecycleStatusBadge, type LifecycleStatusTone } from '../../../ui/badges/LifecycleStatusBadge';

export interface MilestoneStatusBadgeProps {
  /** MilestoneDto.status is the FO ADR-0050 closed set planning | in_progress |
      blocked | released (Accepted); unknown values still fall back to
      Planning defensively. */
  status: string;
  className?: string;
}

// Labels verbatim from MILESTONE_STATUS_META in screen-milestones.jsx. Blocked has no internal-status
// token, so it uses the danger tone (LifecycleStatusBadge owns tint and dot per tone).
type MilestoneStatus = 'planning' | 'in_progress' | 'blocked' | 'released';

const STATUS_META: Record<MilestoneStatus, { label: string; tone: LifecycleStatusTone }> = {
  planning: { label: GLOSSARY.milestoneStatusPlanning, tone: 'internal-todo' },
  in_progress: { label: GLOSSARY.milestoneStatusInProgress, tone: 'internal-doing' },
  blocked: { label: '차단', tone: 'danger' },
  released: { label: GLOSSARY.milestoneStatusReleased, tone: 'internal-done' },
};

/** Plain-text Korean status labels (Task detail Milestone editor options); same source as the badge. */
export const MILESTONE_STATUS_LABELS: Record<MilestoneStatus, string> = {
  planning: STATUS_META.planning.label,
  in_progress: STATUS_META.in_progress.label,
  blocked: STATUS_META.blocked.label,
  released: STATUS_META.released.label,
};

export function MilestoneStatusBadge({ status, className }: MilestoneStatusBadgeProps) {
  const normalizedStatus: MilestoneStatus = Object.hasOwn(STATUS_META, status)
    ? (status as MilestoneStatus)
    : 'planning';
  const meta = STATUS_META[normalizedStatus];

  return (
    <LifecycleStatusBadge tone={meta.tone} {...(className !== undefined ? { className } : {})}>
      {meta.label}
    </LifecycleStatusBadge>
  );
}
