import { createContext, use, useEffect, useInsertionEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { sameGlobal } from '@ap/contracts';
import { sameItems, shallowEqual, useStable } from '../stable';
import { AppContext, type AppInternal, type MainBound, type SavedViewTraversal, type ScreenState } from './contexts';
import type { MyMenuPick, OpenMyMenu } from '../saved-view/my-menus';
import type { ScreenSavedViewEntry } from '../saved-view/useSavedViews';
import type { ShareArrivalSource } from './useShareArrival';
import type { HostPlatform, MenuPlatform } from './types';
import type { LeaveReleaseSnapshot } from './navigationGuard';

type Store = Source['store'];

type MainMetadata = {
  traversal: SavedViewTraversal | null;
  leave: LeaveReleaseSnapshot;
  isCurrentArrival: () => boolean;
  shareArrival: ShareArrivalSource | null;
  savedViewEntry: ScreenSavedViewEntry;
  myMenus: { pick?: MyMenuPick; open: OpenMyMenu };
};
export type ScreenPlatform = Omit<HostPlatform, 'favorites'>;
export type ScreenPublication = { snapshot: ScreenPlatform; screen?: ScreenState | null; main?: MainMetadata | null; onCommit?: () => void };
type Snapshot = { publication: ScreenPublication; platform: HostPlatform; screen: ScreenState | null; main: MainMetadata | null; actions: ScreenActions; mainReads?: MainReads };
type CommittedScreen = { current: Snapshot | null };
type Source = ReturnType<typeof createSource>;
type MainReads = Pick<MainBound, 'spaceResume' | 'spaceEntry' | 'recentHref'>;

const MainStore = createContext<Source | null>(null);
const PaneStore = createContext<Source | null>(null);
const LentStore = createContext<Source | null>(null);

function createScreenActions() {
  let current: ScreenPlatform | null = null;
  function admitted() {
    return current?.isCurrentGeneration() ? current : null;
  }
  const actions: Pick<HostPlatform, 'navigate' | 'setPage' | 'setGlobal' | 'resetContext' | 'setDetailExpanded' | 'switchSpace'> = {
    navigate: (...args) => admitted()?.navigate(...args) ?? false,
    setPage: (...args) => { admitted()?.setPage(...args); },
    setGlobal: (...args) => { admitted()?.setGlobal(...args); },
    resetContext: () => { admitted()?.resetContext(); },
    setDetailExpanded: (...args) => { admitted()?.setDetailExpanded(...args); },
    switchSpace: (...args) => { admitted()?.switchSpace(...args); },
  };
  return { actions, bind: (next: ScreenPlatform | null) => { current = next; } };
}

type ScreenActions = ReturnType<typeof createScreenActions>;

function sameWriterOwner(a: ScreenPlatform, b: ScreenPlatform) {
  return a.adapter === b.adapter && a.session === b.session && a.revision === b.revision && a.registry === b.registry
    && a.route === b.route && a.pathname === b.pathname && a.paneId === b.paneId && a.scope.scopeId === b.scope.scopeId;
}

function prepare(publication: ScreenPublication, favorites: string[], mainReads: MainReads | undefined, previous: Snapshot | undefined): Snapshot {
  const { snapshot, screen, main } = publication;
  const actions = previous && sameWriterOwner(previous.publication.snapshot, snapshot) ? previous.actions : createScreenActions();
  // Guard and favorite changes publish private metadata without changing the public screen.
  const platform = previous?.publication.snapshot === snapshot && previous.platform.favorites === favorites
    && previous.platform.spaceEntry === (mainReads?.spaceEntry ?? snapshot.spaceEntry) ? previous.platform : {
    ...snapshot, favorites,
    global: previous && sameGlobal(previous.platform.global, snapshot.global) ? previous.platform.global : snapshot.global,
    spaceResume: mainReads?.spaceResume ?? snapshot.spaceResume,
    spaceEntry: mainReads?.spaceEntry ?? snapshot.spaceEntry,
    ...actions.actions,
  };
  return {
    publication, platform, actions, main: main ?? null, mainReads,
    screen: screen ? (previous?.publication.screen === screen ? previous.screen : { ...screen, setPage: actions.actions.setPage }) : null,
  };
}

function createSource(publication: ScreenPublication, favorites: AppInternal['favorites'], committed: CommittedScreen, active: { readonly current: { store: { get: () => Snapshot } } | null }, previous?: Snapshot) {
  // Space destinations are shared by main and pane and resolve against the accepted main address.
  const prior = previous?.publication.snapshot;
  const current = publication.snapshot;
  const sameAccess = prior?.canOpen === current.canOpen && prior.location === current.location;
  const mainReads: MainReads | undefined = publication.main ? (sameAccess && previous?.mainReads) || {
    spaceResume: id => readMain().spaceResume(id),
    spaceEntry: id => readMain().spaceEntry(id),
    recentHref: visit => readMain().recentHref(visit),
  } : undefined;
  let snapshot = prepare(publication, favorites.get(), mainReads, previous);
  function readMain() {
    const live = active.current?.store.get();
    return live?.mainReads === mainReads && live ? live.publication.snapshot : snapshot.publication.snapshot;
  }
  const listeners = new Set<() => void>();
  const store = {
    get: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  function publish(next: ScreenPublication) {
    const list = favorites.get();
    if (snapshot.publication === next && snapshot.platform.favorites === list) return;
    snapshot = prepare(next, list, mainReads, snapshot);
    for (const listener of listeners) listener();
  }
  return { store, committed, favorites, publish, refreshFavorites: () => publish(snapshot.publication) };
}

export function useScreenSubscription(publication: ScreenPublication) {
  const favorites = use(AppContext)?.internal.favorites;
  if (!favorites) throw new Error('Screen subscription outside PlatformProvider');
  const [committed] = useState<CommittedScreen>(() => ({ current: null }));
  const active = useRef<Source | null>(null);
  const previous = active.current?.store.get();
  // React-owned application state and controlled addresses arrive as render inputs.
  const source = active.current?.favorites === favorites && previous?.publication === publication
    ? active.current
    : createSource(publication, favorites, committed, active, previous);
  useInsertionEffect(() => {
    active.current = source;
    return favorites.subscribe(source.refreshFavorites);
  }, [source, favorites]);
  return source;
}

function CommitScreen({ source }: { source: Source }) {
  const { store, committed } = source;
  const value = useSyncExternalStore(store.subscribe, store.get, store.get);
  const { actions, publication } = value;
  useInsertionEffect(() => {
    committed.current = value;
    actions.bind(publication.snapshot);
    return () => {
      committed.current = null;
      actions.bind(null);
    };
  }, [committed, value, actions, publication]);
  useInsertionEffect(() => { publication.onCommit?.(); }, [publication.onCommit]);
  return null;
}

type RepeatedPage = Readonly<Record<string, readonly string[]>>;
const RepeatedPanePage = createContext<RepeatedPage | null>(null);

export function PlatformSubscriptionSource({ mode, source, snapshot, repeatedKeys, children }: {
  mode: 'main' | 'pane' | 'lent'; source: Source; snapshot: ScreenPlatform; repeatedKeys?: readonly string[]; children: ReactNode;
}) {
  const Context = mode === 'lent' ? LentStore : mode === 'pane' ? PaneStore : MainStore;
  // A controlled address can replace the pane source while keeping equal repeated values settled.
  const values = repeatedKeys ? Object.fromEntries(repeatedKeys.map(key => [key, snapshot.pageParams(key)])) : null;
  const repeatedPage = useStable(values, (a, b) => a === b || (a !== null && b !== null
    && Object.keys(a).length === Object.keys(b).length
    && Object.entries(a).every(([key, items]) => {
      const next = b[key];
      return next !== undefined && sameItems(items, next);
    })));
  return <Context.Provider value={source}>
    {/* Hand off the committed snapshot and writer before mutations in the screen body. */}
    <CommitScreen source={source} />
    <RepeatedPanePage.Provider value={repeatedPage}>{children}</RepeatedPanePage.Provider>
  </Context.Provider>;
}

export function ControlledScreenSubscriptions({ mode, snapshot, screen, onCommit, children }: {
  mode: 'main' | 'pane' | 'lent'; snapshot: ScreenPlatform; screen?: ScreenState | null; onCommit?: () => void; children: ReactNode;
}) {
  const publication = useMemo(() => ({ snapshot, screen, onCommit }), [snapshot, screen, onCommit]);
  const source = useScreenSubscription(publication);
  const repeatedKeys = mode === 'pane' ? screen?.route?.menu.repeatedPageKeys : undefined;
  return <PlatformSubscriptionSource mode={mode} source={source} snapshot={snapshot} repeatedKeys={repeatedKeys}>{children}</PlatformSubscriptionSource>;
}

export function ReceivingPlatformSubscriptions({ children }: { children: ReactNode }) {
  return <LentStore.Provider value={null}>{children}</LentStore.Provider>;
}

const noSubscribe = () => () => {};
const noSnapshot = () => null;

function useSource(receiving = false, enabled = true) {
  if (!enabled) return null;
  return (receiving ? null : use(LentStore)) ?? use(PaneStore) ?? use(MainStore);
}

export function usePanePresent() {
  return use(PaneStore) !== null;
}

export function useWholePlatform(fallbackLent: HostPlatform | null) {
  const source = use(LentStore) ?? (fallbackLent ? null : use(PaneStore) ?? use(MainStore));
  const store = source?.store;
  const get = store?.get ?? noSnapshot;
  const snapshot = useSyncExternalStore(store?.subscribe ?? noSubscribe, get, get);
  return snapshot?.platform ?? fallbackLent;
}

function useSelected<T>(selector: (snapshot: Snapshot) => T, equal: (a: T, b: T) => boolean, receiving = false): { value: T } | null {
  return useStoreSelection(useSource(receiving)?.store, selector, equal);
}

function useStoreSelection<T>(store: Store | undefined, selector: (snapshot: Snapshot) => T, equal: (a: T, b: T) => boolean): { value: T } | null {
  const [committed] = useState<{ selection: { value: T } | null }>(() => ({ selection: null }));
  const get = useMemo(() => {
    if (!store) return noSnapshot;
    let previous: Snapshot | undefined;
    let selection: { value: T } | null = null;
    return () => {
      const snapshot = store.get();
      if (snapshot === previous && selection) return selection;
      previous = snapshot;
      const value = selector(snapshot);
      const held = selection ?? committed.selection;
      selection = held && equal(held.value, value) ? held : { value };
      return selection;
    };
  }, [store, selector, equal, committed]);
  const selection = useSyncExternalStore(store?.subscribe ?? noSubscribe, get, get);
  useEffect(() => { committed.selection = selection; }, [committed, selection]);
  return selection;
}

/** Select a field or a derived value from the nearest menu screen. Selectors must be pure. */
export function usePlatformSelector<T>(selector: (snapshot: MenuPlatform) => T, equal: (a: T, b: T) => boolean = Object.is): T {
  return useHostPlatformSelector(selector, equal);
}

function shallowSelection(a: unknown, b: unknown) {
  return Object.is(a, b) || (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && shallowEqual(a, b));
}

/** Host counterpart to usePlatformSelector. */
export function useHostPlatformSelector<T extends object>(selector: (snapshot: HostPlatform) => T, equal: 'shallow'): T;
export function useHostPlatformSelector<T>(selector: (snapshot: HostPlatform) => T, equal?: (a: T, b: T) => boolean): T;
export function useHostPlatformSelector<T>(selector: (snapshot: HostPlatform) => T, equal: ((a: T, b: T) => boolean) | 'shallow' = Object.is): T {
  const selection = useSelected(snapshot => selector(snapshot.platform), equal === 'shallow' ? shallowSelection : equal);
  if (!selection) throw new Error('usePlatformSelector outside PlatformProvider');
  return selection.value;
}

/** Select from the platform when the component can also be used outside the platform. */
export function useHostPlatformSelectorOptional<T>(selector: (snapshot: HostPlatform) => T, equal: (a: T, b: T) => boolean = Object.is): T | null {
  const selection = useSelected(snapshot => selector(snapshot.platform), equal);
  return selection ? selection.value : null;
}

/** Kernel-only metadata owned by the receiving screen, including when a panel is lent. */
export function useScreenMetadata<T>(selector: (screen: ScreenState | null) => T): T | null {
  return useSelected(snapshot => selector(snapshot.screen), Object.is, true)?.value ?? null;
}

export function useMainMetadata<T>(selector: (main: MainMetadata | null) => T): T | null {
  return useSelected(snapshot => selector(snapshot.main), Object.is, true)?.value ?? null;
}

export function useMainScreenMetadata<T>(selector: (main: MainMetadata | null) => T): T | null {
  return useStoreSelection(use(MainStore)?.store, snapshot => selector(snapshot.main), Object.is)?.value ?? null;
}

export function useMainBound(): MainBound | null {
  const source = use(MainStore);
  const selected = useStoreSelection(source?.store, snapshot => {
    const { visibleMenus, sidebarSpace, spaceResume, spaceEntry } = snapshot.platform;
    const recentHref = snapshot.mainReads?.recentHref ?? snapshot.platform.recentHref;
    return { visibleMenus, sidebarSpace, spaceResume, spaceEntry, recentHref };
  }, shallowEqual);
  const committed = source?.committed;
  return useMemo(() => {
    if (!selected || !committed) return null;
    return {
      ...selected.value,
      switchSpace: id => committed.current?.platform.switchSpace(id),
    };
  }, [selected, committed]);
}

/** Read the first value of a page key from the nearest screen. */
export function usePageParam(key: string): string | null {
  return usePlatformSelector(snapshot => snapshot.pageParam(key));
}

/** Read a repeated page key in address order. Equal values keep their identity. */
export function usePageParams(key: string): readonly string[] {
  const repeated = use(RepeatedPanePage);
  const value = repeated && Object.hasOwn(repeated, key) ? repeated[key] : undefined;
  const store = useSource(false, !value)?.store;
  const selected = useStoreSelection(store, snapshot => snapshot.platform.pageParams(key), sameItems);
  if (value) return value;
  if (!selected) throw new Error('usePageParams outside PlatformProvider');
  return selected.value;
}

/** Event-time snapshot access for links and host controls. */
export function useReadHostPlatform(): () => HostPlatform {
  const committed = useSource()?.committed;
  if (!committed) throw new Error('useReadHostPlatform outside PlatformProvider');
  return useMemo(() => () => {
    if (!committed.current) throw new Error('Platform screen is no longer mounted');
    return committed.current.platform;
  }, [committed]);
}
