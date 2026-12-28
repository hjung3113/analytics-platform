// The one read of `permission-admin.ts` the start needs (the blocked-place slot's direct-grant link).
import type { PermissionGrantOptions } from '@ap/feature-shared';

import { apiRequest } from './client';
import { startParser } from './start-parsers';

export const permissionGrantOptionsKey = (actorId: string) =>
  ['permission-grant-options', actorId] as const;

export async function fetchPermissionGrantOptions(
  actorId: string,
  signal?: AbortSignal,
): Promise<PermissionGrantOptions> {
  const params = new URLSearchParams({ actor_id: actorId });
  const response = await apiRequest(
    'GET',
    `/permissions/grant-options?${params.toString()}`,
    startParser((schemas) => schemas.permissionGrantOptionsSchema),
    signal ? { signal } : {},
  );
  return response.data;
}
