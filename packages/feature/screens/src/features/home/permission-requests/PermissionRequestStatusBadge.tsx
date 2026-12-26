import type { MinePermissionRequestRow } from '@ap/feature-shared';
import { StatusBadgeFrame } from '@ap/ui';
import type * as React from 'react';
import { permissionRequestStatusText } from '../../../lib/copy/enum-labels';
import { useHostLang } from '../../../lib/host/host-seam';
import { ReporterStatusBadge } from '../../../ui/badges/ReporterStatusBadge';

type Status = MinePermissionRequestRow['status'];

/** `pending` has no tone of its own: it takes the blue that VOC gives the same state, «검토 중». */
const STATUS_TONE = {
  needs_more_info: 'warning',
  approved: 'success',
  rejected: 'danger',
  cancelled: 'muted',
  expired: 'muted',
  revoked: 'muted',
} as const satisfies Record<Exclude<Status, 'pending'>, string>;

/** The requester's view of a request status, drawn like the reporter's VOC status. */
export function PermissionRequestStatusBadge({ status }: { status: Status }): React.ReactElement {
  const label = permissionRequestStatusText[status][useHostLang()];
  if (status === 'pending') return <ReporterStatusBadge status="reviewing" label={label} />;
  return <StatusBadgeFrame appearance="reporter" tone={STATUS_TONE[status]} dot>{label}</StatusBadgeFrame>;
}
