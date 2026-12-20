import { mergePlatform } from './mergePlatform';
import { PlatformSubscriptionSource } from './subscriptions';
import { memo, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { addressPath, addressStateReference } from '../context/address-state-location';
import { hiddenKeysOf } from '../context/hiddenState';
import { isImplementedMenu, routeParamNames, SHARE_PATH } from '../registry/registry';
import { addressStateId, isAddressStateHref, menuPermissions, isShareSnapshotHref, type ShareSnapshotOpened, type SpaceId } from '@ap/contracts';
import { readSpaceLast, writeSpaceLast } from './preferences';
import { resolveStoredResume } from './resume';
import { MainBoundContext, SavedViewTraversalContext, ScreenContext, type AppValue, type MainBound, type ScreenSource } from './contexts';
import { useScreenState } from './useScreenState';
import { ShareArrivalContext } from './useShareArrival';
import type { Recent } from './types';
import { MyMenuPickContext, useMyMenuPick, type OpenMyMenu } from '../saved-view/my-menus';
import { ScreenSavedViews } from '../saved-view/useSavedViews';
import { createOriginProofs } from './return-origin';

import { useMainAddress, type MainTraversal } from './main-address';
import { readArrival, type MainCommitOptions, type OriginAddress } from './main-address-plan';

/** The main screen: the browser URL, history, and the shell navigation that follows it. */
export const MainScreenProvider = memo(function MainScreenProvider({ app, children }: { app: AppValue; children: ReactNode }) {
  const { location, registry, can, canOpen, accessibleSpaces, menusInSpace, user, isCurrentGeneration, savedViewStore, addressStateMode } = app.pub;
  const { enters, mainNavigation: pageNavigation, guard, usageNav, initialUrl, addressState, addressPolicy, recordVisit, rememberScope, spaceIdMigrations, queryEngine } = app.internal;
  const { matchRoute } = registry;
  const store = app.pub.shareSnapshotStore;
  const { gen } = queryEngine;
  const userId = user.id;
  // A pending short entry must not carry a selection decision across a store or session change.
  const traversalOwner = useMemo(() => ({ gen, savedViewStore }), [gen, savedViewStore]);
  // Hidden page keys (ADR-0105): `url` is the visible address; the hidden pairs ride in the history entry's state and are mirrored here.
  const menuFor = useCallback((href: string) => {
    const [path = ''] = href.split('?');
    return matchRoute(path)?.menu;
  }, [matchRoute]);
  const pendingAddressFor = useCallback((href: string) => addressStateMode ? addressStateReference(href) : null, [addressStateMode]);
  const hiddenKeysFor = useCallback((href: string) => hiddenKeysOf(menuFor(href), { mode: 'main', addressStateMode }), [menuFor, addressStateMode]);
  // An address that still carries hidden keys (share link, load, Back to an old entry) is split; otherwise the entry's own state decides.
  const arrive = useCallback((raw: string) => readArrival(raw, location.readState?.(), hiddenKeysFor(raw)), [hiddenKeysFor, location]);
  const originProofs = useMemo(() => createOriginProofs(registry, isCurrentGeneration), [registry, isCurrentGeneration]);
  const traversalFrom = useCallback((href: string, from: OriginAddress): MainTraversal => {
    const resolved = pendingAddressFor(href) === null ? from : undefined;
    return { departureMenuId: resolved?.route.menu.id ?? null, departureScopeId: resolved?.scopeId ?? null, owner: traversalOwner };
  }, [pendingAddressFor, traversalOwner]);
  const [mainAddress, { arrival }] = useMainAddress({ location, initialUrl, addressState, addressPolicy, arrive });
  const { url, hidden } = arrival;
  const readAddress = useCallback(
    () => addressState && !addressState.isCurrent(addressPolicy) ? null : mainAddress.get().arrival,
    [addressState, addressPolicy, mainAddress],
  );
  // The sidebar pick (saved-view/my-menus.ts): this provider only calls it at its write points.
  const isOnMenu = useCallback((menuId: string) => {
    const current = readAddress();
    if (!current) return false;
    const [path = ''] = current.url.split('?');
    const route = matchRoute(path);
    return route?.menu.id === menuId && !route.viaAlias;
  }, [matchRoute, readAddress]);
  const { pick, visit: myMenuVisit, admits: admitsPick, settle: settlePick, drop: dropPick, open: openPick } = useMyMenuPick({ isCurrentGeneration, canOpen, usageNav, isOnMenu });
  useInsertionEffect(() => {
    mainAddress.bind({ location, registry, addressState, addressPolicy, addressStateMode, pageNavigation, guard, usageNav,
      originProofs, gen, menuFor, hiddenKeysFor, traversalFrom, admitsPick, settlePick, dropPick });
  });

  useEffect(() => {
    if (arrival.rewrite) mainAddress.dispatch({ kind: 'rewrite-arrival', arrival });
  }, [arrival, mainAddress]);

  const commit = useCallback((next: string, how: 'push' | 'replace', options: MainCommitOptions = {}) =>
    readAddress() !== null && mainAddress.dispatch({ kind: 'write', request: { next, how, options } }), [mainAddress, readAddress]);
  const go = useCallback<ScreenSource['go']>((next, options) => commit(next, options?.replace ? 'replace' : 'push', {
    focus: options?.focus, restoreHidden: options?.restoreHidden, guard: options?.guard, run: options?.run, carryProof: options?.carryProof,
    keepFragment: options?.keepFragment,
  }), [commit]);

  const origin = arrival.origin?.proofs === originProofs ? arrival.origin.record : undefined;
  const mintCarry = useCallback<NonNullable<ScreenSource['mintCarry']>>((href, carried, scopeId) =>
    originProofs.mintCarry({ href, departure: arrival.url, scopeId, generation: arrival.generation }, carried), [originProofs, arrival]);
  const shareNotice = arrival.shareNotice;
  const arrivalNotice = shareNotice?.gen === gen ? shareNotice.value : null;
  const pendingAddress = useMemo(() => pendingAddressFor(url), [pendingAddressFor, url]);
  const source: ScreenSource = { pendingAddressState: pendingAddress !== null, arrivalNotice, origin, mintCarry, myMenuVisit, myMenuArrival: pick?.kind === 'arrival', mode: 'main', paneId: null, paneLabel: null, url, hidden, readAddress, navigation: pageNavigation, commit, go, onScopeValid: rememberScope };
  const { screen, sidebarSpace, resolveEntryLink, entry, entryKey, materializeDefault } = useScreenState(app, source);
  const { pathname, route, contractError, navigate, currentSpace } = screen;
  useEffect(() => {
    if (!addressState || !route || route.viaAlias || contractError || mainAddress.get().arrival !== arrival) return;
    const legacy = addressState.legacyHref(url);
    if (legacy === undefined) return;
    if (legacy === url) mainAddress.dispatch({ kind: 'rewrite-legacy', arrival });
    else commit(legacy, 'replace', { kind: 'materialize' });
  }, [addressState, route, contractError, url, arrival, commit, mainAddress]);

  const shareArrival = useMemo(() => {
    if (screen.platformScreen !== 'share') return null;
    const isLive = () => isCurrentGeneration() && mainAddress.get().arrival === arrival && location.read() === arrival.url;
    if (addressState && pendingAddress) {
      const { id, path } = pendingAddress;
      const requested = matchRoute(path);
      const isLiveAddress = () => addressState.isCurrent(addressPolicy)
        && mainAddress.get().arrival === arrival && addressState.readVisible() === arrival.url;
      const accept = (href: string) => {
        if (!isAddressStateHref(href) || addressStateId(href) !== id
          || !addressPolicy.samePath(path, addressPath(href)) || !addressPolicy.canStore(href)) return false;
        return commit(href, 'replace', { focus: 'page', kind: 'address-open' });
      };
      const cachedHref = () => {
        const local = addressState.read(addressPolicy);
        return local !== arrival.url ? local : null;
      };
      return {
        id,
        fallbackHref: requested && canOpen(requested.menu.id) ? path : undefined,
        async open(signal: AbortSignal) {
          if (signal.aborted || !isLiveAddress()) return false;
          const local = cachedHref();
          if (local !== null) return accept(local);
          const result = await addressState.store.open(id, signal);
          if (signal.aborted || !isLiveAddress()) return false;
          const cached = cachedHref();
          if (cached !== null) return accept(cached);
          if (!result.ok || !accept(result.value.href)) return false;
          addressState.rememberOpen(addressPolicy, id, result.value.href);
          return true;
        },
      };
    }
    const id = pathname.slice(SHARE_PATH.length + 1);
    function accept({ menuId, href, issuedAt }: ShareSnapshotOpened) {
      if (!isLive() || !isShareSnapshotHref(href)) return false;
      const [target = ''] = href.split('?');
      if (matchRoute(target)?.menu.id !== menuId || !canOpen(menuId)) return false;
      return commit(href, 'replace', {
        focus: 'page',
        shareNotice: { value: { kind: 'share', issuedAt }, pathname: target, gen },
      });
    }
    return {
      id,
      open: store && (async (signal: AbortSignal) => {
        const result = await store.open(id, signal);
        return !signal.aborted && result.ok && accept(result.value);
      }),
    };
  }, [screen.platformScreen, pendingAddress, addressState, addressPolicy, pathname, store, gen, isCurrentGeneration, arrival, location, matchRoute, canOpen, commit, mainAddress]);
  const openMyMenu = useCallback<OpenMyMenu>((...pickArgs) => openPick(route, commit, ...pickArgs), [openPick, route, commit]);
  const myMenus = useMemo(() => ({ pick, open: openMyMenu }), [pick, openMyMenu]);
  useLayoutEffect(() => () => mainAddress.forgetSelection(), [mainAddress, app.pub.session, app.pub.revision, registry, pathname, screen.global.scopeId]);
  useLayoutEffect(() => { mainAddress.reportWith(screen.reportError); }, [mainAddress, screen.reportError]);

  useEffect(() => {
    const onPop = () => mainAddress.dispatch({ kind: 'pop' });
    const onUndo = (event: KeyboardEvent) => mainAddress.dispatch({ kind: 'undo', event });
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onUndo);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onUndo);
    };
  }, [mainAddress]);

  // Recent visits (the main screen's own history; a pane never writes them).
  useEffect(() => {
    if (!route || route.viaAlias || contractError || !menuPermissions(route.menu).every(can)) return;
    if (!enters(route.menu)) return;
    // A registered menu with no screen yet is a place to look at, not one to come back to: no 이어서, no recent visit (#1944).
    if (!isImplementedMenu(route.menu)) return;
    const space = registry.spaceOf(route.menu);
    if (space !== null) writeSpaceLast(userId, space.id, url, spaceIdMigrations);
    recordVisit(route.menu.id, url);
  }, [url, route, contractError, userId, can, enters, registry, recordVisit, spaceIdMigrations]);

  const visibleMenus = useMemo(() => (sidebarSpace === null ? [] : menusInSpace(sidebarSpace.id)), [menusInSpace, sidebarSpace]);
  // Read at call time. Stored globals are not restored. Entries start clean: they carry the current global but never the current carry-set page state, and only the target's own stored non-carry-set page values come back.
  const spaceResume = useCallback(
    (spaceId: SpaceId): { menuId: string; href: string } | null =>
      resolveStoredResume(readSpaceLast(userId, spaceIdMigrations)[spaceId], { registry, canOpen, resolveEntryLink }, { spaceId }),
    [userId, registry, canOpen, resolveEntryLink, spaceIdMigrations],
  );
  const recentHref = useCallback(
    (visit: Pick<Recent, 'menuId' | 'url'>): string | null =>
      resolveStoredResume(visit.url, { registry, canOpen, resolveEntryLink }, { menuId: visit.menuId })?.href ?? null,
    [registry, canOpen, resolveEntryLink],
  );
  const spaceEntry = useCallback((spaceId: SpaceId): { menuId: string; href: string; resumed: boolean } | null => {
    const space = accessibleSpaces.find(s => s.id === spaceId);
    if (!space) return null;
    const resume = spaceResume(spaceId);
    if (resume) return { ...resume, resumed: true };
    const home = registry.menuById(space.homeMenuId);
    const eligible = registry.menus.filter(menu => registry.spaceOf(menu)?.id === spaceId
      && !menu.navHidden && routeParamNames(menu.path).length === 0 && canOpen(menu.id));
    const homeAllowed = canOpen(home.id);
    const entry = homeAllowed && isImplementedMenu(home)
      ? home
      : eligible.find(isImplementedMenu);
    // A space with only planned pages still has a destination that explains what is coming.
    const destination = entry ?? (homeAllowed ? home : eligible[0]);
    return destination ? { menuId: destination.id, href: resolveEntryLink(destination.id).href, resumed: false } : null;
  }, [accessibleSpaces, spaceResume, canOpen, resolveEntryLink, registry]);
  // Reselecting the current space never sends the user home; targets without an entry keep the URL.
  const switchSpace = useCallback((spaceId: SpaceId) => {
    if (currentSpace?.id === spaceId) return;
    const entry = spaceEntry(spaceId);
    if (entry) navigate(entry.href, { focus: 'page', via: 'switcher' });
  }, [currentSpace, spaceEntry, navigate]);

  // Stable while the six members are: an unrelated main Scope update must not re-render every pane consumer.
  const mainBound = useMemo<MainBound>(() => ({ visibleMenus, sidebarSpace, spaceResume, spaceEntry, switchSpace, recentHref }), [visibleMenus, sidebarSpace, spaceResume, spaceEntry, switchSpace, recentHref]);
  // A cold short address is a share screen until the live open replaces it with its logical address.
  const traversal = pendingAddress === null && arrival.traversal?.owner === traversalOwner ? arrival.traversal : null;
  const snapshot = useMemo(() => mergePlatform(app.pub, mainBound, screen), [app.pub, mainBound, screen]);
  return <MainBoundContext.Provider value={mainBound}><ScreenContext.Provider value={screen}><PlatformSubscriptionSource mode="main" snapshot={snapshot} screen={screen}>
    <ShareArrivalContext.Provider value={shareArrival}>
      <SavedViewTraversalContext.Provider value={traversal}>
        <MyMenuPickContext.Provider value={myMenus}><ScreenSavedViews entry={entry} entryKey={entryKey} materialize={materializeDefault}>{children}</ScreenSavedViews></MyMenuPickContext.Provider>
      </SavedViewTraversalContext.Provider>
    </ShareArrivalContext.Provider>
  </PlatformSubscriptionSource></ScreenContext.Provider></MainBoundContext.Provider>;
});
