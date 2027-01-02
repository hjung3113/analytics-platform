import type { FetchStatus } from '@tanstack/react-query';

export type PermissionCheckStatus = 'pending' | 'error' | 'success';

/** A check that waits for the connection is as open as one on its way: until it settles, an earlier answer decides nothing. */
export function permissionCheckStatus(check: {
  fetchStatus: FetchStatus;
  isPending: boolean;
  isError: boolean;
}): PermissionCheckStatus {
  if (check.fetchStatus !== 'idle' || check.isPending) return 'pending';
  return check.isError ? 'error' : 'success';
}
