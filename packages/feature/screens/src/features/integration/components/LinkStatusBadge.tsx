import type { EntityLinkStatus } from '@ap/feature-shared';
import { StatusBadgeFrame, type StatusBadgeTone } from '@ap/ui';

/** An ordinary status is a dot and a word; one that needs attention is a filled pill, as in `ReporterStatusBadge`'s `list` look. */
const STATUS_META: Record<EntityLinkStatus, { label: string; tone: StatusBadgeTone; filled: boolean }> = {
  active: { label: '활성', tone: 'internal-doing', filled: false },
  stale: { label: '오래됨', tone: 'warning', filled: true },
  detached: { label: '분리됨', tone: 'muted', filled: false },
  revoked: { label: '취소됨', tone: 'danger', filled: true },
};

export interface LinkStatusBadgeProps {
  status: EntityLinkStatus;
}

export function LinkStatusBadge({ status }: LinkStatusBadgeProps) {
  const { label, tone, filled } = STATUS_META[status];
  if (!filled) {
    return (
      <StatusBadgeFrame appearance="plain" tone={tone} dot>
        {label}
      </StatusBadgeFrame>
    );
  }
  return (
    // The pill's padding hangs outside its place, so its dot stands under the other dots.
    <StatusBadgeFrame appearance="reporter" tone={tone} dot className="-my-1 -ml-2.5 shrink-0">
      {label}
    </StatusBadgeFrame>
  );
}
