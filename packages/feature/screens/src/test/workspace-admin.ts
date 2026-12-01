import type { QueryClient } from '@tanstack/react-query';

import { permissionCheckQueryKey } from '../lib/cross-system/usePermissionCheckBridge';

/** The workspace-admin point check every admin list screen reads, built by the production key function. */
export const WORKSPACE_ADMIN_CHECK_KEY = permissionCheckQueryKey({ capability: 'workspace.admin' });

/** Seeds an approved workspace-admin check, as a signed-in admin would have. */
export function approveWorkspaceAdmin(client: QueryClient): void {
  client.setQueryData(WORKSPACE_ADMIN_CHECK_KEY, { state: 'approved', decision: { allow: true } });
}
