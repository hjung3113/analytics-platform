import { mergePlatform } from './mergePlatform';
import { PlatformSubscriptionSource, useScreenSubscription, type ScreenPublication, type ChartInput } from './subscriptions';
import { memo, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useReducer, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { historyOwner } from '../context/address-state-location';
import { addressPath, addressStateReference } from '../context/address-state-reference';
import { hiddenKeysOf } from '../context/hiddenState';
import { isImplementedMenu, routeParamNames, SHARE_PATH } from '../registry/registry';
import { canMountPaneScreen, hasPaneAddress, paneHref } from '../context/paneContext';
import { addressStateId, ContractError, emptyGlobal, isAddressStateHref, isShareSnapshotHref, parseQuery, type MainUsageVia, type Pair, type ShareSnapshotOpened, type SpaceId } from '@ap/contracts';
import { readSpaceLast, writeSpaceLast } from './preferences';
import { resolveStoredResume } from './resume';
import { MainTabContext, type AppValue, type ChartKeysReader, type MainBound, type MainTabs, type ScreenSource } from './contexts';
import { runMainTabAction, type MainTabPort } from './main-tab-action';
import type { DraftStore } from '../query/draft-state';
import type { RecentScreensStore } from '../context/recentScreens';
import { deriveScreenState, useScreenEffects, useScreenRuntime, type ScreenEvent } from './useScreenState';
import type { Recent } from './types';
import { useMyMenuPick, type MyMenuPick, type OpenMyMenu } from '../saved-view/my-menus';
import { MainScreenSavedViews } from '../saved-view/useSavedViews';
import type { EntryKey } from '../saved-view/entry-decision';
import { createOriginProofs } from './return-origin';

import { useMainAddress, type MainAddressEntry, type MainTraversal } from './main-address';
import { nextDerivation, type Derivation } from '../stable-derivation';
import { readArrival, type MainCommitOptions, type OriginAddress } from './main-address-plan';
import type { PaneScreen } from './PaneProviders';
import { narrowedGlobal } from '../query/condition-preset';
import { screenName, type EntryPlace, type Place, type TabEntry, type TabHandover } from './tab-memory';
import { MAX_SIDE_SCREENS, cellOf, newSideId, normalizeSides, placeKey, readFirst, readPaneScreen, recordPlace, sidePlace, type SideEdit, type TabStamp } from './tab-stamp';
import type { ScreenVisit } from './visit';

/** The main screen: the browser URL, history, and the shell navigation that follows it. */
export const MainScreenProvider = memo(function MainScreenProvider({ app, children }: { app: AppValue; children: ReactNode }) {
  const { location, registry, canOpen, user, isCurrentGeneration, savedViewStore, addressStateMode } = app.pub;
  const { mainNavigation: pageNavigation, guard, usageNav, initialUrl, addressState, addressPolicy, recordVisit, spaceIdMigrations, queryEngine, mainTabs, tabMemory } = app.internal;
  const { recents, drafts } = tabMemory;
  const { matchRoute } = registry;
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
  const [mainAddress, addressInput] = useMainAddress({ location, initialUrl, registry, addressState, addressPolicy, arrive });
  const readAddress = useCallback(
    () => addressState && !addressState.isCurrent(addressPolicy) ? null : mainAddress.get().arrival,
    [addressState, addressPolicy, mainAddress],
  );
  const readVisitKey = useCallback(() => mainAddress.get().arrival.visitKey, [mainAddress]);
  // The sidebar pick (saved-view/my-menus.ts): this provider only calls it at its write points.
  const isOnMenu = useCallback((menuId: string) => {
    const current = readAddress();
    if (!current) return false;
    const [path = ''] = current.url.split('?');
    const route = matchRoute(path);
    return route?.menu.id === menuId && !route.viaAlias;
  }, [matchRoute, readAddress]);
  const publishVia = useCallback((via: MainUsageVia | null) => mainAddress.publishVia(via), [mainAddress]);
  const { read: readPick, subscribe: subscribePick, admits: admitsPick, settle: settlePick, drop: dropPick, open: openPick } = useMyMenuPick({ isCurrentGeneration, canOpen, publishVia, isOnMenu });
  const tabOwner = useMemo(() => ({ id: historyOwner(location.absoluteUrl('/'), userId), userId }), [location, userId]);
  /** One function for both asking (`loses`, `giveUp`) and ending (`arrive`): which screens an entry shows or will show, each with its own Scope and normalised destination. */
  const placeOf = useCallback((menu: NonNullable<ReturnType<typeof matchRoute>>['menu'], params: Record<string, string>, search: string, hidden: readonly Pair[] = []): EntryPlace => {
    const screen = screenName(menu.id, params);
    try {
      const { global, page } = parseQuery(search, menu.pageKeys, { repeated: menu.repeatedPageKeys });
      const allPage = hidden.length ? [...page, ...hidden] : page;
      return { screen, scopeId: global.scopeId, destination: { global: narrowedGlobal(menu, allPage, global), page: allPage } };
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      return { screen, scopeId: null, destination: { global: emptyGlobal, page: [] } };
    }
  }, []);
  const keyOf = useCallback((tab: string) => mainAddress.screenKey(tabOwner, { stamp: { owner: tabOwner.id, tab, side: [] } }), [mainAddress, tabOwner]);
  const paneOf = useCallback((screen: PaneScreen): EntryPlace => {
    const menu = registry.has(screen.menuId) ? registry.menuById(screen.menuId) : null;
    return menu ? placeOf(menu, screen.params, screen.query)
      : { screen: screenName(screen.menuId, screen.params), scopeId: null, destination: { global: emptyGlobal, page: [] } };
  }, [registry, placeOf]);
  const entryOf = useCallback((url: string, stamp: TabStamp | undefined, hidden: readonly Pair[] = []): TabEntry => {
    const tab = mainAddress.screenKey(tabOwner, { stamp });
    const sides = new Map<Place, EntryPlace>();
    if (stamp?.owner === tabOwner.id) {
      for (const { id, screen } of stamp.side) sides.set(sidePlace(id), paneOf(screen));
    }
    const first = mainAddress.first(tabOwner, { stamp });
    const pending = pendingAddressFor(url);
    if (pending !== null) {
      const route = matchRoute(pending.path);
      return { kind: 'short', tab, first, main: route ? screenName(route.menu.id, route.params) : null, sides };
    }
    const q = url.indexOf('?');
    const path = q === -1 ? url : url.slice(0, q);
    if (path.startsWith(`${SHARE_PATH}/`)) return { kind: 'share', tab };
    const route = matchRoute(path);
    if (!route) return { kind: 'none', tab };
    return { kind: 'menu', tab, id: stamp?.owner === tabOwner.id ? stamp.tab : mainAddress.shownTab(tabOwner), first, main: placeOf(route.menu, route.params, q === -1 ? '' : url.slice(q), hidden), sides };
  }, [mainAddress, tabOwner, paneOf, placeOf, pendingAddressFor, matchRoute]);
  const losesWork = useCallback((url: string, stamp: TabStamp | undefined, hidden?: readonly Pair[], place?: Place) => mainTabs && tabMemory.loses(entryOf(url, stamp, hidden), place), [mainTabs, entryOf, tabMemory]);
  const giveUpWork = useCallback((url: string, stamp: TabStamp | undefined, hidden?: readonly Pair[]) => { if (mainTabs) tabMemory.giveUp(entryOf(url, stamp, hidden)); }, [mainTabs, entryOf, tabMemory]);
  const keepsTabWork = useCallback((url: string, stamp: TabStamp | undefined): 'all' | 'main' | undefined => {
    if (!mainTabs) return undefined;
    const target = entryOf(url, stamp);
    if (target.kind === 'none') return 'all';
    if (target.kind === 'short') {
      const current = entryOf(mainAddress.get().arrival.url, mainAddress.get().stamp, mainAddress.get().arrival.hidden);
      if (current.kind === 'menu' && current.tab === target.tab && current.first === target.first && current.main.screen === target.main) return 'main';
    }
    return undefined;
  }, [mainTabs, entryOf, mainAddress]);
  const arriveWork = useCallback(({ arrival, stamp }: MainAddressEntry, handover?: TabHandover) => {
    if (mainTabs) tabMemory.arrive(entryOf(arrival.url, stamp, arrival.hidden), handover);
  }, [mainTabs, tabMemory, entryOf]);
  useInsertionEffect(() => {
    mainAddress.bind({ tabOwner: mainTabs ? tabOwner : undefined, location, registry, canOpen, addressState, addressPolicy, addressStateMode, pageNavigation, guard, usageNav,
      originProofs, gen, menuFor, hiddenKeysFor, traversalFrom, admitsPick, settlePick, dropPick, losesWork, keepsTabWork, giveUpWork, arriveWork });
  });

  const commit = useCallback((next: string, how: 'push' | 'replace', options: MainCommitOptions = {}) => {
    if (readAddress() === null) { options.onRefused?.(); return false; }
    return mainAddress.dispatch({
      kind: 'write',
      request: { next, how, options: { ...options, kind: options.kind ?? 'navigate', authority: options.authority ?? isCurrentGeneration } },
    });
  }, [mainAddress, readAddress, isCurrentGeneration]);

  // A render draws one session, so its screen key is that person's. Asking whose entries count now would answer nobody
  // in the middle of a session change and draw the screen under another key for one pass. Without tabs every entry is the one screen.
  const screenKey = useCallback((entry?: Address) => (mainTabs ? mainAddress.screenKey(tabOwner, entry) : ''), [mainTabs, mainAddress, tabOwner]);
  const firstKey = useCallback((entry?: Address) => placeKey(screenKey(entry), recordPlace(mainTabs ? mainAddress.first(tabOwner, entry) : undefined)), [mainTabs, mainAddress, screenKey, tabOwner]);
  const sideOpenings = useRef(0);
  // The initial entry and policy changes have no write plan.
  useLayoutEffect(() => { arriveWork(mainAddress.get()); }, [mainAddress, arriveWork]);
  /** The shown screen's own state, as of the call: opening a tab leaves it as its links do. */
  const mainState = useRef<(() => MainScreenState['state']) | null>(null);
  const sideChartKeys = useRef(new Map<string, ChartKeysReader>());
  const chartKeysListeners = useRef(new Set<() => void>());
  const chartKeysVersion = useRef(0);
  const tabs = useMemo<MainTabs | null>(() => {
    if (!mainTabs) return null;
    const chartKeysFor = (key: string) => (place: Place): ChartKeysReader | undefined =>
      place === 'main'
        ? () => {
            const screen = mainState.current?.().screen;
            const channels = screen?.analysisSelectionAvailability.graph()?.chartChannels;
            return screen && channels?.size ? { scopeId: screen.global.scopeId, keys: [...channels.keys()] } : undefined;
          }
        : sideChartKeys.current.get(`${key}\0${place.slice(5)}`);
    const port: MainTabPort = { isCurrentGeneration, mainAddress, screenKey, commit, chartKeysFor };
    const firstHref = (id: string) => {
      if (!location.readState || !menuFor(mainAddress.get().arrival.url)) return null;
      const target = mainAddress.sides(tabOwner).find(item => item.id === id)?.screen;
      return target && hasPaneAddress(registry, target) && canOpen(target.menuId) ? paneHref(registry, target) : null;
    };
    return {
      subscribe: mainAddress.subscribe,
      mainUrl: () => mainAddress.get().arrival.url,
      first: () => mainAddress.first(tabOwner),
      canCloseFirst: id => firstHref(id) !== null,
      closeFirst: (id, { onWritten, run } = {}) => {
        const href = firstHref(id);
        if (href === null) return false;
        const key = firstKey();
        const visit = readVisitKey();
        return commit(href, 'push', { promote: id, via: null, guard: true, onWritten, run,
          authority: () => isCurrentGeneration() && firstKey() === key && readVisitKey() === visit && firstHref(id) === href });
      },
      putBeside: (tab, places, { onWritten, run } = {}) => {
        const address = mainAddress.get();
        const current = entryOf(address.arrival.url, address.stamp, address.arrival.hidden);
        const existing = mainAddress.sides(tabOwner);
        if (!location.readState || tab === mainAddress.shownTab(tabOwner) || current.kind !== 'menu'
          || places.length === 0 || existing.length + places.length > MAX_SIDE_SCREENS
          || places.some(({ screen }) => !readPaneScreen(screen) || !canMountPaneScreen(registry, canOpen, screen))) return false;
        const occupied = new Set(existing.map(({ id }) => cellOf(id)));
        if (current.first !== undefined) occupied.add(cellOf(current.first));
        for (const { place } of places) if (place !== 'main') occupied.add(cellOf(place.slice('side:'.length)));
        const handover = new Map<Place, Place>();
        const sides = places.map(({ place, screen }) => {
          const base = newSideId();
          let id = base;
          for (let suffix = 2; occupied.has(id); suffix += 1) id = `${base}-${suffix}`;
          occupied.add(id);
          handover.set(sidePlace(id), place);
          return { id, screen };
        });
        return commit(address.arrival.url, 'push', {
          sideEdits: [{ do: 'append', sides }], sideOnly: true, handover: { tab: keyOf(tab), places: handover }, via: null, run,
          authority: () => mainAddress.isBoundTo(originProofs) && mainAddress.get() === address,
          onWritten: () => { if (isCurrentGeneration()) onWritten?.(sides.map(({ id }) => id)); },
        });
      },
      screenKey: () => screenKey(),
      tab: () => mainAddress.shownTab(tabOwner),
      several: () => mainAddress.hasSeveral(tabOwner),
      setSeveral: several => { if (isCurrentGeneration()) mainAddress.setSeveral(tabOwner, several); },
      activate: (tab, href, side = [], { replace, run, onWritten, onRefused, onCancelled, first: given } = {}) => {
        const first = readFirst(given, side.map((item, index) => ('screen' in item ? item.id : undefined) ?? (index === 0 ? 'side' : undefined)));
        const stamp = { owner: tabOwner.id, tab, ...(first !== undefined && { first }), side: normalizeSides(side, first) };
        return commit(href, replace ? 'replace' : 'push', { tab: stamp, guard: true, run, onWritten, onRefused, onCancelled });
      },
      open: (tab, href, { side = [], focus = 'page', via, onWritten } = {}) => {
        const { next, restoreHidden, onWritten: remember } = mainState.current ? mainState.current().departBy(href) : { next: href };
        return commit(next, 'push', { tab: { owner: tabOwner.id, tab, side: normalizeSides(side) }, arrives: true, focus, via, restoreHidden, onWritten: () => { remember?.(); onWritten?.(); } });
      },
      side: () => mainAddress.side(tabOwner),
      sides: () => mainAddress.sides(tabOwner),
      sideOpenings: () => sideOpenings.current,
      sideFocus: mainAddress.sideFocus,
      sideRecent: (key, place) => recents.of(place, key),
      forget: tab => { if (isCurrentGeneration()) tabMemory.close(tab, keyOf); },
      holdTabs: (open, closed) => {
        if (isCurrentGeneration()) tabMemory.hold({ open: new Set(open), closed: new Set(closed) }, keyOf);
      },
      unsavedWork: tabMemory.unsaved,
      writeSide: (key, write, { replace, authority, opens, onWritten, ...options }) => {
        const sideEdit: SideEdit = write.do === 'open'
          ? { ...write, id: newSideId() }
          : write;
        return commit(mainAddress.get().arrival.url, replace ? 'replace' : 'push', {
          ...options, opens, sideEdits: [sideEdit], sideOnly: true, via: null,
          onWritten: () => { if (opens) sideOpenings.current += 1; onWritten?.(); },
          authority: () => isCurrentGeneration() && screenKey() === key && (!authority || authority()),
        });
      },
      act: (key, action) => runMainTabAction(action, port, key),
      setSideChartKeys: (key, id, read) => {
        const slot = `${key}\0${id}`;
        const prev = sideChartKeys.current.get(slot);
        if (read) sideChartKeys.current.set(slot, read);
        else sideChartKeys.current.delete(slot);
        if (prev !== (read ?? undefined)) {
          chartKeysVersion.current += 1;
          for (const listener of chartKeysListeners.current) listener();
        }
      },
      chartKeysFor,
      subscribeChartKeys: listener => {
        chartKeysListeners.current.add(listener);
        return () => { chartKeysListeners.current.delete(listener); };
      },
      chartKeysVersion: () => chartKeysVersion.current,
    };
  }, [mainTabs, mainAddress, screenKey, commit, tabOwner, isCurrentGeneration, recents, tabMemory, keyOf, location, menuFor, registry, canOpen, firstKey, readVisitKey, entryOf, originProofs]);
  const recentStore = useCallback(() => recents.of(recordPlace(mainAddress.first(tabOwner)), screenKey()), [recents, mainAddress, tabOwner, screenKey]);
  const draftStore = useCallback(() => drafts.of(firstKey()), [drafts, firstKey]);
  const draftView = useMemo(() => drafts.view(firstKey), [drafts, firstKey]);
  const runtime = useScreenRuntime(app, draftView);
  const definition = useMemo(() => ({
    inputs: [addressInput, { get: guard.getSnapshot, subscribe: guard.subscribe },
      { get: readPick, subscribe: subscribePick }, ...runtime.inputs] as const,
    derive: (values: MainValues, previous: MainScreenState | undefined, event: ScreenEvent | undefined, dispatch: (event: ScreenEvent) => void, committedEntry: EntryKey | undefined, chart: ChartInput, published: () => ScreenVisit | null) =>
      deriveMainScreen({ app, mainAddress, originProofs, traversalOwner, pendingAddressFor, commit, readAddress, readVisitKey, openPick, draftStore, recentStore, firstKey },
        values, runtime, previous, event, dispatch, committedEntry, chart, published),
  }), [app, mainAddress, originProofs, traversalOwner, pendingAddressFor, commit, readAddress, readVisitKey, openPick, draftStore, recentStore, firstKey,
    addressInput, guard, readPick, subscribePick, runtime]);
  const source = useScreenSubscription(definition);
  useInsertionEffect(() => {
    mainState.current = () => source.readDerived().state;
  }, [source]);
  const rendered = useSyncExternalStore(source.store.subscribe, source.readDerived, source.readDerived);
  const [, refresh] = useReducer((revision: number) => revision + 1, 0);
  useLayoutEffect(() => {
    // A child's first layout write can be accepted before React installs the store subscription.
    if (source.readDerived() !== rendered) refresh();
  });
  const { screen } = rendered.state;
  const { arrival } = rendered;
  const { url } = arrival;
  const { pathname, route, contractError } = screen;
  useScreenEffects(app, runtime, rendered.state);
  useEffect(() => {
    if (arrival.rewrite) mainAddress.dispatch({ kind: 'rewrite-arrival', arrival });
  }, [arrival, mainAddress]);
  useEffect(() => {
    if (!addressState || !route || route.viaAlias || contractError || mainAddress.get().arrival !== arrival) return;
    const legacy = addressState.legacyHref(url);
    if (legacy === undefined) return;
    if (legacy.isVisible) mainAddress.dispatch({ kind: 'rewrite-legacy', arrival });
    else commit(legacy.href, 'replace', { kind: 'materialize' });
  }, [addressState, route, contractError, url, arrival, commit, mainAddress]);

  useLayoutEffect(() => () => mainAddress.forgetSelection(), [mainAddress, app.pub.session, app.pub.revision, registry, pathname, screen.global.scopeId]);
  // The address decides itself what a refusal does to a pending focus request.
  useLayoutEffect(() => { mainAddress.reportWith(screen.reportShellError); }, [mainAddress, screen.reportShellError]);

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
    if (!route || route.viaAlias || contractError || !canOpen(route.menu.id)) return;
    // A registered menu with no screen yet is a place to look at, not one to come back to: no 이어서, no recent visit (#1944).
    if (!isImplementedMenu(route.menu)) return;
    const space = registry.spaceOf(route.menu);
    if (space !== null) writeSpaceLast(userId, space.id, url, spaceIdMigrations);
    recordVisit(route.menu.id, url);
  }, [url, route, contractError, userId, canOpen, registry, recordVisit, spaceIdMigrations]);

  return <MainTabContext.Provider value={tabs}>
    <PlatformSubscriptionSource mode="main" source={source}>
      <MainScreenSavedViews>{children}</MainScreenSavedViews>
    </PlatformSubscriptionSource>
  </MainTabContext.Provider>;
});

type MainInputs = {
  app: AppValue;
  mainAddress: ReturnType<typeof useMainAddress>[0];
  originProofs: ReturnType<typeof createOriginProofs>;
  traversalOwner: MainTraversal['owner'];
  pendingAddressFor: (href: string) => ReturnType<typeof addressStateReference>;
  commit: (next: string, how: 'push' | 'replace', options?: MainCommitOptions) => boolean;
  readAddress: ScreenSource['readAddress'];
  readVisitKey: ScreenSource['readVisitKey'];
  openPick: ReturnType<typeof useMyMenuPick>['open'];
  /** The shown tab's own store: a writer keeps it after the person moves to another tab. */
  draftStore: () => DraftStore;
  recentStore: () => RecentScreensStore;
  /** The key of the tab an entry shows, the current one by default. */
  firstKey: (entry?: Address) => string;
};
type Address = ReturnType<ReturnType<typeof useMainAddress>[1]['get']>;
type Runtime = ReturnType<typeof useScreenRuntime>;
type MainValues = readonly [Address, ReturnType<AppValue['internal']['guard']['getSnapshot']>,
  readonly [MyMenuPick | undefined, number], ...Parameters<typeof deriveScreenState>[3]];
type MainScreenState = ScreenPublication & {
  cells: Derivation;
  arrival: Address['arrival'];
  state: ReturnType<typeof deriveScreenState>;
  dispatch: (event: ScreenEvent) => void;
};

/** A writer belongs to the tab it was drawn for: kept past that tab, or outrun by a host `run` that shows another, it reads and writes nothing. */
function writersOfTab({ commit, firstKey, readAddress, app, mainAddress }: MainInputs, instance: string): Pick<ScreenSource, 'go' | 'readAddress' | 'setSettingsOpen'> & Pick<MainInputs, 'commit'> {
  const isShown = () => firstKey() === instance;
  const { isCurrentGeneration } = app.pub;
  const write: MainInputs['commit'] = (next, how, options = {}) =>
    commit(next, how, { ...options, authority: () => (options.authority ?? isCurrentGeneration)() && isShown() });
  return {
    readAddress: () => (isShown() ? readAddress() : null),
    commit: write,
    setSettingsOpen: on => {
      const address = isShown() ? readAddress() : null;
      if (!address) return;
      if (on) write(address.url, 'push', { settings: true });
      else mainAddress.dispatch({ kind: 'close-window', authority: () => isCurrentGeneration() && isShown() });
    },
    go: (next, options) => write(next, options?.replace ? 'replace' : 'push', {
      focus: options?.focus, restoreHidden: options?.restoreHidden, guard: options?.guard, run: options?.run, carryProof: options?.carryProof,
      keepFragment: options?.keepFragment, via: options?.via, onSame: options?.onShown, onRefused: options?.onRefused, onCancelled: options?.onCancelled,
      onWritten: options?.onShown ? () => { options.onWritten?.(); options.onShown?.(); } : options?.onWritten,
    }),
  };
}

function deriveMainScreen(inputs: MainInputs, [address, leave, [pick, myMenuVisit], ...values]: MainValues, runtime: Runtime,
  previous: MainScreenState | undefined, event: ScreenEvent | undefined, dispatch: (event: ScreenEvent) => void, committedEntry: EntryKey | undefined, chart: ChartInput, published: () => ScreenVisit | null): MainScreenState {
  const { app, mainAddress, originProofs, traversalOwner, pendingAddressFor, readVisitKey, openPick, draftStore, recentStore, firstKey } = inputs;
  const { arrival, traversed } = address;
  const { registry, location, isCurrentGeneration, canOpen, accessibleSpaces, menusInSpace, user, shareSnapshotStore: store } = app.pub;
  const { addressState, addressPolicy, spaceIdMigrations, queryEngine, guard, mainNavigation: pageNavigation, rememberScope } = app.internal;
  const { gen } = queryEngine;
  const { matchRoute } = registry;
  const { url, hidden } = arrival;
  const userId = user.id;
  const { cells, derive, retain } = nextDerivation(previous?.cells);
  const { commit, go, readAddress, setSettingsOpen } = derive('writers', [inputs.commit, inputs.readAddress, firstKey, firstKey(address)], () => writersOfTab(inputs, firstKey(address)));
  const origin = arrival.origin?.proofs === originProofs ? arrival.origin.record : undefined;
  const mintCarry = derive<NonNullable<ScreenSource['mintCarry']>>('mintCarry', [originProofs, arrival], () => (href, carried, scopeId) =>
    originProofs.mintCarry({ href, departure: arrival.url, scopeId, generation: arrival.generation }, carried));
  const shareNotice = arrival.shareNotice;
  const arrivalNotice = shareNotice?.gen === gen ? shareNotice.value : null;
  const pendingAddress = retain('pendingAddress', pendingAddressFor(url), (a, b) => a?.id === b?.id && a?.path === b?.path);
  const source: ScreenSource = { draftStore: draftStore(), recentStore: recentStore(), pendingAddressState: pendingAddress !== null, arrivalNotice, origin, mintCarry, myMenuVisit, myMenuArrival: pick?.kind === 'arrival', mode: 'main', settingsOpen: address.window === true, setSettingsOpen, paneId: null, paneLabel: null, visitKey: arrival.visitKey, readVisitKey, url, hidden, readAddress, readAccepted: readAddress, navigation: pageNavigation, commit, go, onScopeValid: rememberScope };
  const state = deriveScreenState(app, source, runtime, values, previous?.state, event, dispatch, committedEntry, chart, published, traversed);
  const { screen, sidebarSpace, resolveEntryLink, entry, entryKey, materializeDefault } = state;
  const { pathname, route, contractError, navigate, currentSpace } = screen;
  const shareArrival = derive('shareArrival', [screen.platformScreen, pendingAddress, addressState, addressPolicy, pathname, store, gen, isCurrentGeneration, arrival, location, matchRoute, canOpen, commit, mainAddress], () => {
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
        kind: 'address-open',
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
  });
  const openMyMenu = derive<OpenMyMenu>('openMyMenu', [openPick, route, commit], () => (...pickArgs) => openPick(route, commit, ...pickArgs));
  const myMenus = derive('myMenus', [pick, openMyMenu], () => ({ pick, open: openMyMenu }));
  const visibleMenus = derive('visibleMenus', [menusInSpace, sidebarSpace], () => (sidebarSpace === null ? [] : menusInSpace(sidebarSpace.id)));
  // Read at call time. Stored globals are not restored. Entries start clean: they carry the current global but never the current carry-set page state, and only the target's own stored non-carry-set page values come back.
  const spaceResume = derive('spaceResume', [userId, registry, canOpen, resolveEntryLink, spaceIdMigrations],
    () => (spaceId: SpaceId): { menuId: string; href: string } | null =>
      resolveStoredResume(readSpaceLast(userId, spaceIdMigrations)[spaceId], { registry, canOpen, resolveEntryLink }, { spaceId }));
  const recentHref = derive('recentHref', [registry, canOpen, resolveEntryLink],
    () => (visit: Pick<Recent, 'menuId' | 'url'>): string | null =>
      resolveStoredResume(visit.url, { registry, canOpen, resolveEntryLink }, { menuId: visit.menuId })?.href ?? null);
  const spaceEntry = derive('spaceEntry', [accessibleSpaces, spaceResume, canOpen, resolveEntryLink, registry, userId, spaceIdMigrations],
    () => (spaceId: SpaceId): ReturnType<MainBound['spaceEntry']> => {
    const space = accessibleSpaces.find(s => s.id === spaceId);
    if (!space) return null;
    const resume = spaceResume(spaceId);
    if (resume) return { ...resume, resumed: true, recorded: readSpaceLast(userId, spaceIdMigrations)[spaceId] };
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
  });
  // Reselecting the current space never sends the user home; targets without an entry keep the URL.
  const switchSpace = derive('switchSpace', [currentSpace, spaceEntry, navigate], () => (spaceId: SpaceId) => {
    if (currentSpace?.id === spaceId) return;
    const entry = spaceEntry(spaceId);
    if (entry) navigate(entry.href, { focus: 'page', via: 'switcher' });
  });

  // Stable while the six members are: an unrelated main Scope update must not re-render every pane consumer.
  const mainBound = derive<MainBound>('mainBound', [visibleMenus, sidebarSpace, spaceResume, spaceEntry, switchSpace, recentHref], () => ({ visibleMenus, sidebarSpace, spaceResume, spaceEntry, switchSpace, recentHref }));
  // A cold short address is a share screen until the live open replaces it with its logical address.
  const traversal = pendingAddress === null && arrival.traversal?.owner === traversalOwner ? arrival.traversal : null;
  const snapshot = derive('snapshot', [app.pub, mainBound, screen], () => mergePlatform(app.pub, mainBound, screen));
  const savedViewEntry = derive('savedViewEntry', [entry, entryKey, materializeDefault], () => ({ entry, entryKey, materialize: materializeDefault }));
  const isCurrentArrival = derive('isCurrentArrival', [mainAddress, arrival, guard, leave], () => () => mainAddress.get().arrival === arrival && guard.getSnapshot() === leave);
  const isAcceptedArrival = derive('isAcceptedArrival', [arrival, isCurrentGeneration, readAddress], () => () => isCurrentGeneration() && readAddress() === arrival);
  const resumed = arrival.resumed === true;
  const picked = arrival.picked === true;
  const main = derive('main', [traversal, resumed, picked, shareArrival, myMenus, leave, isCurrentArrival, isAcceptedArrival, savedViewEntry], () => ({ traversal, resumed, picked, shareArrival, myMenus, leave, isCurrentArrival, isAcceptedArrival, savedViewEntry }));
  return { cells, arrival, state, dispatch, snapshot, screen, main, settledEntry: state.reducer.settling ?? undefined };
}
