import { lazy, Suspense, useState, type ComponentProps, type ReactNode } from 'react';
import { useQuery, type QueryKey } from '@tanstack/react-query';
import type { PermissionRequestTarget, Text } from '@ap/contracts';
import { useI18n, usePlatform, type AccessRequestSlot, type AccessRequestState } from '@ap/kernel';
import { fetchPermissionGrantOptions, fetchPermissionRequestsMine, grantTargetRefusal, isCapability, judgeSelfTargetedPermissionAction, workspaceAdminApproved, permissionGrantOptionsKey, type GrantTarget, isRequestablePermissionState, managedSystemScopeOf, managedSystemsCatalogQuery, meBridgeQueryOptions, meCanOpenGrantedScreen, permissionCheckQueryOptions, permissionRequestProgress, permissionRequestsMineAllKey, permissionRequestsMineKey, roleLevelMayHold, useConfirmedQueryValue } from '@ap/feature-screens/global-screens/core';
import { isPendingFor } from './feature/access-request-match';
import { permissionRequestsHistoryPage } from './feature/links';
import { isReachable } from './feature/reachable';
import { featureQueryClient, useFeatureSession } from './feature/session';

const REQUESTER_MENU_ID = 'permission-requests';

/**
 * Kernel permissions the requester page cannot ask for, each with the wall's own explanation (`AccessRequestState.note`) instead of a bare
 * «관리자에게 요청하세요». `console:access` follows `workspace.admin`: the admin role, or a governed admin grant at a lower Role Level.
 */
const NOT_REQUESTABLE_NOTES: Readonly<Record<string, Text>> = {
  'console:access': {
    ko: '이 화면은 플랫폼 관리자이거나 관리자 권한을 받은 사람만 열 수 있습니다. 이 권한은 요청으로 받을 수 없으니 플랫폼 관리자에게 문의하세요.',
    en: 'Only platform administrators, or people granted administrator access, can open this screen. This access cannot be requested; ask a platform administrator.',
  },
};

/**
 * Why a scoped place's state is unknown (#1933): `checking` only while a fetch really runs, `error` once it failed and nothing re-runs it.
 * A place with no read (not enabled: mock or session not ready) and a read that is not running without having failed
 * (paused offline, cancelled) stay `undefined`: the plain entry, so the user is never held back by a read that is not happening.
 */
export function requestRead(input: { enabled: boolean; hasData: boolean; isError: boolean; fetchStatus: 'fetching' | 'paused' | 'idle' }): 'checking' | 'error' | undefined {
  if (!input.enabled) return undefined;
  if (input.isError) return input.fetchStatus === 'fetching' ? 'checking' : 'error';
  if (input.hasData) return undefined;
  return input.fetchStatus === 'fetching' ? 'checking' : undefined;
}

/** The console menu a self-approving admin's link opens: 운영 콘솔 › 부여 목록, the direct-grant form prefilled with the target. */
const GRANTS_MENU_ID = 'permission-grants';

/**
 * The console link of a blocked place (#3764 owner decision): only for an admin (`workspace.admin`) whose workspace allows self approval
 * and whose own grant options offer the target. Nothing while a read runs or after one failed: the place keeps its request as it is.
 * The admin check comes first, so a reader who is not an admin never reads the grant options (an admin-only route).
 */
function useDirectGrantHref(target: GrantTarget | null): string | undefined {
  const session = useFeatureSession();
  const { registry, resolveLink } = usePlatform();
  const ready = session.status === 'ready' && target !== null && isReachable(registry, { menuId: GRANTS_MENU_ID });
  const admin = useQuery({ ...permissionCheckQueryOptions({ capability: 'workspace.admin' }), enabled: ready, retry: false }, featureQueryClient);
  const isAdmin = ready && admin.isSuccess && workspaceAdminApproved(admin.data);
  const me = useQuery({ ...meBridgeQueryOptions(), enabled: isAdmin, retry: false }, featureQueryClient);
  const meId = isAdmin ? me.data?.actor.id : undefined;
  const options = useQuery({
    queryKey: permissionGrantOptionsKey(meId ?? ''),
    queryFn: ({ signal }) => fetchPermissionGrantOptions(meId ?? '', signal),
    enabled: meId !== undefined,
    retry: false,
  }, featureQueryClient);
  const confirmedSelfPolicy = useConfirmedQueryValue(
    permissionGrantOptionsKey(meId ?? ''),
    (data: NonNullable<typeof options.data>) => (data.recipient.id === meId ? data.self_policy : undefined),
    featureQueryClient,
  );
  const selfDecision = judgeSelfTargetedPermissionAction(
    { kind: 'known', isSelf: true },
    { currentPolicy: confirmedSelfPolicy },
  );
  if (
    target === null ||
    meId === undefined ||
    !options.isSuccess ||
    selfDecision.verdict !== 'allowed' ||
    grantTargetRefusal(target, options.data) !== null
  ) return undefined;
  const page: Record<string, string> = { grantCapability: target.capability };
  if (target.managedSystemId !== null) page.grantSystem = target.managedSystemId;
  if (target.scope !== null) {
    page.grantSite = target.scope.site;
    if (target.scope.kind === 'site_room') page.grantRoom = target.scope.room;
  }
  const link = resolveLink(GRANTS_MENU_ID, { page, returnTo: true });
  return link.allowed && link.droppedPageKeys.length === 0 ? link.href : undefined;
}

/** A Site or 공정 place's grant target: `scope.read` of that site or room. */
function scopeGrantTarget(target: Exclude<PermissionRequestTarget, { kind: 'permission' }>): GrantTarget {
  return { capability: 'scope.read', managedSystemId: null, scope: target.kind === 'site_room' ? { kind: 'site_room', site: target.site, room: target.room } : { kind: 'site', site: target.site, room: '' } };
}

function Pending({ target, children }: { target: PermissionRequestTarget; children: (state: AccessRequestState) => ReactNode }) {
  if (target.kind === 'permission') return <MenuPending permission={target.permission}>{children}</MenuPending>;
  return <ScopePending target={target}>{children}</ScopePending>;
}

function ScopePending({ target, children }: { target: Exclude<PermissionRequestTarget, { kind: 'permission' }>; children: (state: AccessRequestState) => ReactNode }) {
  const session = useFeatureSession();
  const { registry, resolveLink } = usePlatform();
  const enabled = session.status === 'ready';
  const { data, isError, fetchStatus, refetch } = useQuery({
    queryKey: permissionRequestsMineKey,
    queryFn: ({ signal }) => fetchPermissionRequestsMine({ signal }),
    enabled,
    // The home `내 할 일` observer of this key does not retry either.
    retry: false,
  }, featureQueryClient);
  const pending = enabled && !isError && data !== undefined ? isPendingFor(target, data.requests) : null;
  const link = isReachable(registry, { menuId: REQUESTER_MENU_ID })
    ? resolveLink(REQUESTER_MENU_ID, { page: permissionRequestsHistoryPage })
    : null;
  const read = requestRead({ enabled, hasData: data !== undefined, isError, fetchStatus });
  const statusHref = link?.allowed ? link.href : null;
  const retry = () => {
    if (read === 'checking') void featureQueryClient.cancelQueries({ queryKey: permissionRequestsMineKey, exact: true });
    void refetch();
  };
  const readKey = JSON.stringify([session.status === 'ready' ? session.epoch : null, target]);
  const grantHref = useDirectGrantHref(scopeGrantTarget(target));
  return <>{children({ pending, statusHref, readKey, ...(read === undefined ? {} : { read, retry }), ...(grantHref === undefined ? {} : { grantHref }) })}</>;
}

function MenuPending({ permission, children }: { permission: string; children: (state: AccessRequestState) => ReactNode }) {
  const { registry, resolveLink, route } = usePlatform();
  const { tx } = useI18n();
  const declaration = route?.menu.requiredCapability;
  if (declaration?.requestOnMenuDenial !== undefined && permission === route?.menu.permission) {
    return <CapabilityPending capability={declaration.id} copy={declaration.requestOnMenuDenial}>{children}</CapabilityPending>;
  }
  const note = NOT_REQUESTABLE_NOTES[permission];
  if (note !== undefined) return <>{children({ pending: null, statusHref: null, requestHref: null, note: tx(note) })}</>;
  const link = permission !== 'features:access'
    && isReachable(registry, { menuId: REQUESTER_MENU_ID }) ? resolveLink(REQUESTER_MENU_ID, { returnTo: true }) : null;
  const href = link?.allowed ? link.href : null;
  return <>{children({ pending: null, statusHref: href, requestHref: href })}</>;
}

/**
 * The read deadline's System identity (#2685): it follows the route's `managedSystem` from the first paint, because the
 * catalog-selected System only exists once the catalog arrives, and keying on it restarted the cap when a slow catalog came
 * in and could not tell A from B while it was missing. A route change starts a new generation unless both values name the
 * Platform System (omitted, `all`, or its id once the catalog knows it), which the permission check reads as one target.
 */
function useRouteSystemGeneration(managedSystem: string | null, platformId: string | undefined): number {
  const [generation, setGeneration] = useState({ route: managedSystem, count: 0 });
  if (generation.route !== managedSystem) {
    const platform = (value: string | null) => value === null || value === 'all' || (platformId !== undefined && value === platformId);
    setGeneration({ route: managedSystem, count: platform(generation.route) && platform(managedSystem) ? generation.count : generation.count + 1 });
  }
  return generation.count;
}

function CapabilityPending({ capability, copy, children }: {
  capability: string;
  copy: { label: Text; roleRequired: Text };
  children: (state: AccessRequestState) => ReactNode;
}) {
  const session = useFeatureSession();
  const { lang } = useI18n();
  const { registry, resolveLink, pageParam, route } = usePlatform();
  const ready = session.status === 'ready';
  const meOptions = meBridgeQueryOptions();
  const me = useQuery({ ...meOptions, enabled: ready, retry: false }, featureQueryClient);
  const platformCapability = isCapability(capability) ? capability : null;
  const systemScope = platformCapability === null ? 'none' : managedSystemScopeOf(platformCapability) ?? 'none';
  const takesSystem = systemScope !== 'none';
  const role = me.data?.actor.role_level;
  const enabled = ready && me.isSuccess && role !== undefined && meCanOpenGrantedScreen(capability, role)
    && (platformCapability === null || roleLevelMayHold(platformCapability, role));
  const managedSystem = takesSystem ? pageParam('managedSystem') : null;
  const systemsEnabled = enabled && takesSystem;
  const systemsOptions = managedSystemsCatalogQuery();
  const systems = useQuery({ ...systemsOptions, enabled: systemsEnabled, retry: false }, featureQueryClient);
  const activeSystems = systemsEnabled ? systems.data?.items.filter(item => item.archived_at === null) ?? [] : [];
  const platformSystem = activeSystems.find(item => item.external_key === 'platform');
  const selected = activeSystems.find(item => item.id === managedSystem)
    ?? (managedSystem === null || managedSystem === 'all' ? platformSystem : undefined);
  const checkOptions = permissionCheckQueryOptions({ capability, ...(selected ? { managedSystemId: selected.id } : {}) });
  const checkEnabled = enabled && (!takesSystem || selected !== undefined);
  const check = useQuery({ ...checkOptions, enabled: checkEnabled }, featureQueryClient);
  const current = checkEnabled && check.isSuccess && !check.isFetching && !check.data.decision.allow
    ? check.data.state
    : null;
  const pending = current === null ? null : current === 'pending_request';
  const requestable = isRequestablePermissionState(current);
  const mine = useQuery({
    queryKey: permissionRequestsMineAllKey,
    queryFn: ({ signal }) => fetchPermissionRequestsMine({ status: 'all', signal }),
    enabled: requestable,
    retry: false,
  }, featureQueryClient);
  const systemsRead = requestRead({ enabled: systemsEnabled, hasData: systems.data !== undefined, isError: systems.isError, fetchStatus: systems.fetchStatus });
  const permissionRead = requestRead({ enabled: checkEnabled, hasData: check.data !== undefined && !check.isFetching, isError: check.isError, fetchStatus: check.fetchStatus });
  const historyRead = requestRead({ enabled: requestable, hasData: mine.data !== undefined && !mine.isFetching, isError: mine.isError, fetchStatus: mine.fetchStatus });
  const roleRead = requestRead({ enabled: ready, hasData: me.data !== undefined, isError: me.isError, fetchStatus: me.fetchStatus });
  const reads = [roleRead, systemsRead, permissionRead, historyRead];
  const read = reads.includes('checking') ? 'checking' : reads.find(status => status === 'error');
  const routeTarget = useRouteSystemGeneration(managedSystem, platformSystem?.id);
  const readKey = JSON.stringify([session.status === 'ready' ? session.epoch : null, route?.menu.id, capability, routeTarget]);
  const retry = () => {
    const retryRead = (status: typeof read, queryKey: QueryKey, refetch: () => Promise<unknown>) => {
      if (status === undefined) return;
      // React Query reuses an in-flight first fetch until it is explicitly cancelled.
      if (status === 'checking') void featureQueryClient.cancelQueries({ queryKey, exact: true });
      void refetch();
    };
    retryRead(roleRead, meOptions.queryKey, me.refetch);
    retryRead(systemsRead, systemsOptions.queryKey, systems.refetch);
    retryRead(permissionRead, checkOptions.queryKey, check.refetch);
    retryRead(historyRead, permissionRequestsMineAllKey, mine.refetch);
  };
  const reachable = isReachable(registry, { menuId: REQUESTER_MENU_ID });
  const link = reachable ? resolveLink(REQUESTER_MENU_ID, { page: permissionRequestsHistoryPage }) : null;
  const statusHref = link?.allowed ? link.href : null;
  // The menu's own capability, on the route's System when the capability takes one (#3764): unknown System → no link.
  const grantSystem = takesSystem ? selected?.id ?? null : null;
  const grantHref = useDirectGrantHref(takesSystem && grantSystem === null ? null : { capability, managedSystemId: grantSystem, scope: null });
  const grant = grantHref === undefined ? {} : { grantHref };
  const requirement = ready && me.isSuccess && !enabled
    ? { requiredRole: copy.roleRequired[lang] }
    : { missing: { permission: copy.label[lang], ...(selected ? { system: selected.name } : {}) } };
  if (read !== undefined) {
    return <>{children({ pending: null, statusHref: null, ...requirement, read, readKey, retry, ...grant })}</>;
  }
  const progress = requestable && mine.isSuccess ? permissionRequestProgress(
    mine.data.requests, capability, selected?.id, { pending: false },
  ) : 'none';
  const requestLink = requestable && mine.isSuccess && reachable ? resolveLink(REQUESTER_MENU_ID, {
    page: { capability, managedSystem: selected?.id ?? null },
    returnTo: true,
  }) : null;
  return <>{children({
    pending, readKey, statusHref: enabled ? statusHref : null, requestHref: requestLink?.allowed ? requestLink.href : null,
    approvedPartial: progress === 'approved-partial',
    ...requirement,
    ...grant,
  })}</>;
}

// The dialog page (and with it the feature request form) loads on the first open, so none of it is in the main chunk.
const AccessRequest = lazy(() => import('./pages/AccessRequest'));

/** The controlled request dialog. Mounted from the first open on (so its close animation and completion step stay), only in a ready session and only for a site or room place. */
function Dialog({ target, returnTo, open, onOpenChange, exactTarget }: ComponentProps<AccessRequestSlot['Dialog']>) {
  const session = useFeatureSession();
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  if (target.kind === 'permission' || session.status !== 'ready' || !opened) return null;
  return <Suspense fallback={null}><AccessRequest exactTarget={exactTarget} target={target} returnTo={returnTo} open={open} onOpenChange={onOpenChange} /></Suspense>;
}

/** The blocked-place request entry (Kernel `accessRequest`, ADR-0154 decision 6). Only `apps/platform-web/src/main.tsx` imports this; the app passes it only with a feature API. */
export const accessRequestSlot: AccessRequestSlot = { Pending, Dialog, supportsExactTarget: true };
