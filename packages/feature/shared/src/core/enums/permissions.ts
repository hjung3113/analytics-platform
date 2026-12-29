export const PERMISSION_GROUP_KINDS = ['operator', 'personal'] as const;
export type PermissionGroupKind = (typeof PERMISSION_GROUP_KINDS)[number];

export const PERMISSION_REQUEST_STATUSES = [
  'pending',
  'needs_more_info',
  'approved',
  'rejected',
  'cancelled',
  'expired',
  'revoked',
] as const;
export type PermissionRequestStatus = (typeof PERMISSION_REQUEST_STATUSES)[number];

export const PERMISSION_DECISION_STATUSES = [
  'approved',
  'rejected',
  'needs_more_info',
] as const satisfies readonly PermissionRequestStatus[];

export const OPEN_PERMISSION_REQUEST_STATUS_VALUES = [
  'pending',
  'needs_more_info',
] as const satisfies readonly PermissionRequestStatus[];

/** Statuses a requester can still act on (withdraw, supplement): the request is not decided yet. */
export const OPEN_PERMISSION_REQUEST_STATUSES: ReadonlySet<PermissionRequestStatus> = new Set(OPEN_PERMISSION_REQUEST_STATUS_VALUES);
