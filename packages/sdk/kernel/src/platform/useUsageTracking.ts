import { useEffect, useRef } from 'react';
import { menuPermissions, type PlatformAdapter, type UsageEvent } from '@ap/contracts';
import type { Registry, RouteMatch } from '../registry/registry';
import { makeStayId, takeNavigation, takePaneNavigation, type AppValue, type PaneUsageTrail, type ScreenSource, type ScreenState } from './contexts';
import type { HostPlatform } from './types';

const ENTRY_DELAY_MS = 0;

/** The pane's trail, replaced by a fresh one when the pane id changed. */
function paneTrailFor(ref: { current: { paneId: string | null; trail: PaneUsageTrail } }, paneId: string | null): PaneUsageTrail {
  if (ref.current.paneId !== paneId) ref.current = { paneId, trail: { user: '', seen: false, prev: null } };
  return ref.current.trail;
}

type UsageInputs = Pick<ScreenSource, 'paneId' | 'mode' | 'myMenuVisit'>
  & Pick<AppValue['internal'], 'enters' | 'usageSessionId' | 'userIdRef' | 'usageNav'>
  & {
    countsUsage: boolean;
    route: RouteMatch | null;
    routeContractError: ScreenState['contractError'];
    pathname: string;
    userId: string;
    can: HostPlatform['can'];
    registry: Registry;
    adapter: PlatformAdapter;
  };

export function useUsageTracking({ countsUsage, route, routeContractError, pathname, userId, can, enters,
  registry, adapter, usageSessionId, userIdRef, usageNav, paneId, mode, myMenuVisit }: UsageInputs) {
  // Usage events (docs/05 메뉴 활용률 계측): one `entry` per admitted stay and a `dwell` on leave, sent
  // fire-and-forget through the adapter — no await, no abort signal, failures are silent, navigation never
  // blocks. Admission is `${userId}\0${menu.id}\0${pathname}` (a pane adds its paneId, so two panes with the same
  // menu each count) and requires the menu gate; a space menu also
  // needs space entry, while a global utility menu does not (06 §9.1). Query-only changes (setGlobal/setPage,
  // default-period replace) never re-admit. An accepted in-place My Menus choice starts a new stay. `path` is the manifest route pattern, never the concrete pathname,
  // search or Context values. A pane's events carry `source: 'board'` and one opaque `stayId` per stay (ADR-0049).
  const lastAdmitted = useRef<string | null>(null);
  // A pane's own trail (#605): never shared with the main `usageNav` or another pane, never persisted, starts over when the pane id changes.
  const paneTrail = useRef<{ paneId: string | null; trail: PaneUsageTrail }>({ paneId, trail: { user: userId, seen: false, prev: null } });
  useEffect(() => {
    // An alias entry in the main screen is replaced by its canonical address next: it is not a stay, and it keeps the trail.
    if (countsUsage && mode === 'main' && route?.viaAlias) return;
    // A pane id or session user change starts the trail over even when the screens in between are not admitted (reset only; consumption stays in the entry timer).
    if (countsUsage && mode === 'pane') {
      const trail = paneTrailFor(paneTrail, paneId);
      if (trail.user !== userId) { trail.user = userId; trail.seen = false; trail.prev = null; }
    }
    if (!countsUsage || !route || routeContractError || !menuPermissions(route.menu).every(can) || !enters(route.menu)) {
      // The main screen is not a menu now (board, contract error, no access): the next entry's `fromMenuId` is null.
      if (mode === 'main' && countsUsage) usageNav.current.prev = null;
      if (mode === 'pane' && countsUsage) paneTrail.current.trail.prev = null;
      return;
    }
    const admitKey = `${userId}\0${paneId ?? ''}\0${route.menu.id}\0${pathname}`;
    if (lastAdmitted.current === admitKey) return;
    lastAdmitted.current = admitKey;
    const fromMyMenus = mode === 'main' && usageNav.current.via === 'my-menus';
    const admitUser = userId;
    const menu = route.menu;
    const spaceId = registry.spaceOf(menu)?.id ?? null;
    const provenance = mode === 'pane' ? { source: 'board' as const, stayId: makeStayId() } : {};
    let enteredAt: number | null = null;
    // Fire-and-forget twice over: a rejected promise and a sync throw both die here — telemetry never
    // surfaces an unhandled rejection and never breaks the navigation that triggered it (docs/05).
    const record = (event: UsageEvent) => {
      try {
        void adapter.recordUsage([event]).catch(() => { /* silent */ });
      } catch { /* silent */ }
    };
    const sendDwell = () => {
      if (enteredAt === null) return;
      // Role switch mid-stay: the dwell would be stamped with the *new* session user at the server, so
      // the old stay is dropped rather than billed to the wrong user.
      if (userIdRef.current !== admitUser) return;
      record({ name: 'dwell', menuId: menu.id, spaceId, path: menu.path, at: Date.now(), sessionId: usageSessionId, dwellMs: Math.max(0, Date.now() - enteredAt), enteredAt, ...provenance });
    };
    const onHidden = () => { if (document.visibilityState === 'hidden') sendDwell(); };
    // setTimeout(0) keeps StrictMode's fake first mount silent: its cleanup clears the timer, so neither an
    // entry nor a dwell is emitted for a stay that never really started. If the session user changed before
    // it fired, the old user's stay never started either.
    const timer = setTimeout(() => {
      if (userIdRef.current !== admitUser) return;
      enteredAt = Date.now();
      record({ name: 'entry', menuId: menu.id, spaceId, path: menu.path, at: enteredAt, sessionId: usageSessionId, ...provenance, ...(mode === 'main' ? takeNavigation(usageNav.current, admitUser, menu.id) : takePaneNavigation(paneTrailFor(paneTrail, paneId), admitUser, menu.id)), ...(fromMyMenus ? { via: 'my-menus' as const } : {}) });
      document.addEventListener('visibilitychange', onHidden);
    }, ENTRY_DELAY_MS);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onHidden);
      lastAdmitted.current = null;
      sendDwell();
    };
  }, [countsUsage, route, routeContractError, pathname, userId, can, enters, registry, adapter, usageSessionId, userIdRef, usageNav, paneId, mode, myMenuVisit]);
}
