// The platform bridge's only entry into feature (platform ADR-0071). Nothing
// reachable from here may import TanStack Router, `routes/**`, `lib/router/**`,
// `lib/layout/**`, `lib/auth/**`, `lib/api/auth.ts` or the `../lib/api` barrel,
// or reach the network outside `lib/api/client.ts` (a test in the bridge menu walks this graph).
// Eagerly loaded bridge code (the notifications slot) imports this subset, so the screen barrel stays out of the main chunk.
export { configureApiClient } from '../lib/api/client';
export { useUnreadNotificationCount } from '../lib/cross-system/useUnreadNotificationCount';
export type { DetailParts } from '../lib/host/detail-parts';
export type { HostLinkProps, HostNavigate, HostNotice, HostSeam } from '../lib/host/host-seam';
export type { HostSearch } from '../lib/host/search';
export { VOC_CREATE_TARGETS_QUERY_KEY, VOC_CREATE_TARGETS_STALE_MS } from '../lib/api/voc-create-targets';
export { createFeatureQueryClient } from '../lib/query/query-client';
export {
  isConfirmedRead,
  useCheckInfiniteQuery,
  useCheckQueries,
  useCheckQuery,
  useContentInfiniteQuery,
  useContentQueries,
  useContentQuery,
} from '../lib/query/use-read';
export type {
  CheckInfiniteQueryResult,
  CheckQueriesResults,
  CheckQueryResult,
  CheckReadFields,
  ContentInfiniteQueryResult,
  ContentQueriesResults,
  ContentQueryResult,
  ContentReadFields,
  ReadRereadFailure,
} from '../lib/query/use-read';
export { FeatureScreenRoot } from './FeatureScreenRoot';
export { scopeSwitchClears } from '../lib/host/scope-switch';
export type { ScopeSwitchInput } from '../lib/host/scope-switch';
// The blocked-place request slot's pending read (ADR-0154 decision 6): the caller's open requests under the shared mine key.
export { fetchPermissionRequestsMine, permissionRequestsMineKey } from '../lib/api/permission-requests';
export type { MinePermissionRequestRow } from '../lib/api/permission-requests';
// Session-expiry drafts (#1887): the session snapshots registered form drafts when it is lost and binds them to the next ready user.
// `registerSessionDraft`/`takeSessionDraft` serve a bridge-side form outside feature screens (and the bridge's session tests).
export { beginSessionDraftOwner, registerSessionDraft, snapshotSessionDrafts, takeSessionDraft } from '../lib/session-draft/registry';
export type { DraftJson } from '../lib/session-draft/registry';

export { fetchNavCounts } from '../lib/api/nav';
export { NAV_COUNTS_QUERY_KEY, invalidateNavCounts } from '../lib/query/navCounts';
export { HostPrimaryAction } from '../lib/host/HostPrimaryAction';
export { setMountedHostNotice, useHostSearch, useHostSeam } from '../lib/host/host-seam';

export { isRequestablePermissionState, permissionRequestProgress } from '../lib/api/permission-request-progress';
export { permissionRequestsMineAllKey } from '../lib/api/permission-requests';
export { managedSystemsCatalogQuery } from '../lib/cross-system/useManagedSystemNames';
export { fetchPermissionCheckViaClient } from '../lib/api/permission-reads';
export { permissionCheckQueryOptions } from '../lib/cross-system/usePermissionCheckBridge';

export { meBridgeQueryOptions, meCanOpenGrantedScreen } from '../lib/api/me';
// The direct-grant link of a blocked place (#3764): the reader's own grant options and the console's target rule.
export { fetchPermissionGrantOptions, permissionGrantOptionsKey } from '../lib/api/permission-admin';
export { workspaceAdminApproved } from '../lib/api/admin-read-denial';
export { grantTargetRefusal, type GrantTarget } from '../features/admin/permissions/permission-grant-target';
export { SESSION_ACTOR_HEADER, isCapability, managedSystemScopeOf, roleLevelMayHold, VOC_VIEW_MENUS } from '@ap/feature-shared';
