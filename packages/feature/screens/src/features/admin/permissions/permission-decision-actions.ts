import type { PermissionRequestAdminDetail } from '@ap/feature-shared';
import type { PermissionRequestDecisionAction } from '../../../lib/api/permission-admin';

const DECISION_ACTIONS: ReadonlyArray<{
  value: PermissionRequestDecisionAction;
  needsReason: boolean;
}> = [
  { value: 'approve', needsReason: false },
  { value: 'need-more-info', needsReason: true },
  { value: 'reject', needsReason: true },
  { value: 'deny', needsReason: true },
];

export function hasPermissionDecisionActions(request: PermissionRequestAdminDetail) {
  return (request.status === 'pending' || request.status === 'needs_more_info') &&
    request.allowed_actions.length > 0;
}

export function offeredPermissionDecisionActions(request: PermissionRequestAdminDetail, isBatch: boolean) {
  if (!hasPermissionDecisionActions(request)) return [];
  // Batch details already aggregate the current rows' allowed actions. Batch and Site·공정 decisions have no explicit deny.
  const canDeny = !isBatch && request.requested_scope_kind !== 'site' && request.requested_scope_kind !== 'site_room';
  return DECISION_ACTIONS.filter(({ value }) =>
    request.allowed_actions.includes(value === 'need-more-info' ? 'need_more_info' : value) &&
    (value !== 'deny' || canDeny),
  );
}
