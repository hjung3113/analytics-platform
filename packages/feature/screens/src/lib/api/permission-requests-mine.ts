// The caller's own requests: the one read of `permission-requests.ts` the start needs (the blocked-place slot).
import type { MinePermissionRequestsResponse } from '@ap/feature-shared';

import { apiRequest } from './client';
import { startParser } from './start-parsers';

// Issue #5: shared query key for the caller's requests. The bridge page keys its `status=all` list under it, so
// the standalone `invalidateQueries({ queryKey: permissionRequestsMineKey })` calls match both by prefix.
export const permissionRequestsMineKey = ['permission-requests-mine'] as const;
// The `status=all` list the caller's requests page and the platform home `내 할 일` share, so a withdraw or an admin decision
// that invalidates `permissionRequestsMineKey` refreshes both.
export const permissionRequestsMineAllKey = [
  ...permissionRequestsMineKey,
  { status: 'all' },
] as const;

// No `status`: the caller's open requests. `all`: every status of the caller's own requests (newest 50).
export async function fetchPermissionRequestsMine(options?: {
  status?: 'all';
  signal?: AbortSignal;
}): Promise<MinePermissionRequestsResponse> {
  const suffix = options?.status ? `?${new URLSearchParams({ status: options.status })}` : '';
  const response = await apiRequest(
    'GET',
    `/permission-requests/mine${suffix}`,
    startParser((schemas) => schemas.minePermissionRequestsResponseSchema),
    options?.signal ? { signal: options.signal } : {},
  );
  return response.data;
}
