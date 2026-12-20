import { createContext, use, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { sameGlobal } from '@ap/contracts';
import { sameItems, shallowEqual, useStable } from '../stable';
import type { MainBound, SavedViewTraversal, ScreenState } from './contexts';
import type { MyMenuPick, OpenMyMenu } from '../saved-view/my-menus';
import type { ScreenSavedViewEntry } from '../saved-view/useSavedViews';
import type { ShareArrivalSource } from './useShareArrival';
import type { HostPlatform, MenuPlatform } from './types';
import type { LeaveReleaseSnapshot } from './navigationGuard';

type Store = ReturnType<typeof createStore>;

type MainMetadata = {
  traversal: SavedViewTraversal | null;
  leave: LeaveReleaseSnapshot;
  isCurrentArrival: () => boolean;
  shareArrival: ShareArrivalSource | null;
  savedViewEntry: ScreenSavedViewEntry;
  myMenus: { pick?: MyMenuPick; open: OpenMyMenu };
};
type Snapshot = { input: HostPlatform; platform: HostPlatform; selected: HostPlatform; screen: ScreenState | null; main: MainMetadata | null; onCommit?: () => void };
type CommittedScreen = { current: Snapshot | null };
type Source = { store: Store; committed: CommittedScreen };

function createStore(initial: Snapshot) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => snapshot,
    publish(next: Snapshot) {
      if (snapshot === next) return;
      snapshot = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const MainStore = createContext<Source | null>(null);
const PaneStore = createContext<Source | null>(null);
const LentStore = createContext<Source | null>(null);

function createScreenActions() {
  let current: HostPlatform | null = null;
  function admitted() {
    return current?.isCurrentGeneration() ? current : null;
  }
  function writable() {
    const screen = admitted();
    return screen && (!screen.route || screen.canOpen(screen.route.menu.id)) ? screen : null;
  }
  const actions: Pick<HostPlatform, 'navigate' | 'setPage' | 'setGlobal' | 'resetContext' | 'setDetailExpanded' | 'switchSpace'> = {
    navigate: (...args) => admitted()?.navigate(...args) ?? false,
    setPage: (...args) => { admitted()?.setPage(...args); },
    setGlobal: (...args) => { admitted()?.setGlobal(...args); },
    resetContext: () => { admitted()?.resetContext(); },
    setDetailExpanded: (...args) => { admitted()?.setDetailExpanded(...args); },
    switchSpace: (...args) => { admitted()?.switchSpace(...args); },
  };
  // The whole screen's own address writers keep their existing policy. Selectors also check menu admission.
  const selected: Pick<HostPlatform, 'setPage' | 'setGlobal' | 'setDetailExpanded'> = {
    setPage: (...args) => { writable()?.setPage(...args); },
    setGlobal: (...args) => { writable()?.setGlobal(...args); },
    setDetailExpanded: (...args) => { writable()?.setDetailExpanded(...args); },
  };
  return { actions, selected, bind: (next: HostPlatform | null) => { current = next; } };
}

type ScreenActions = ReturnType<typeof createScreenActions>;

function CommitScreen({ source, actions }: { source: Source; actions: ScreenActions }) {
  const { store, committed } = source;
  const value = useSyncExternalStore(store.subscribe, store.get);
  useInsertionEffect(() => {
    committed.current = value;
    actions.bind(value.input);
    return () => {
      committed.current = null;
      actions.bind(null);
    };
  }, [committed, value, actions]);
  useInsertionEffect(() => { value.onCommit?.(); }, [value.onCommit]);
  return null;
}

export function PlatformSubscriptionSource({ mode, snapshot, screen = null, main = null, immediate = false, onCommit, children }: {
  mode: 'main' | 'pane' | 'lent';
  snapshot: HostPlatform;
  screen?: ScreenState | null;
  main?: MainMetadata | null;
  immediate?: boolean;
  onCommit?: () => void;
  children: ReactNode;
}) {
  const { adapter, session, revision, registry, route, pathname, platformScreen, contractError, metricInit, scopeGeneration, scope, paneId } = snapshot;
  const owner = useStable({ adapter, session, revision, registry, route, pathname, paneId, scopeId: scope.scopeId }, shallowEqual);
  const [binding, setBinding] = useState(() => ({ owner, actions: createScreenActions() }));
  if (binding.owner !== owner) setBinding({ owner, actions: createScreenActions() });
  const { actions } = binding;
  const [committed] = useState<CommittedScreen>(() => ({ current: null }));
  const global = useStable(snapshot.global, sameGlobal);
  const value = useMemo<Snapshot>(() => {
    const platform = { ...snapshot, global, ...actions.actions };
    return {
      input: snapshot, platform, selected: { ...platform, ...actions.selected },
      screen: screen && { ...screen, setPage: actions.actions.setPage },
      main, onCommit,
    };
  }, [snapshot, global, actions, screen, main, onCommit]);

  // Admissions and projections get a fresh source. Changes to chart registration
  // also need the new address immediately for layout work that clears stale keys.
  const chartAddress = screen?.analysisSelectionAvailability.graph()?.chartChannels?.size ? snapshot.appliedUrl : null;
  const direct = mode === 'lent' || immediate ? value : null;
  const boundary = useStable({ actions, platformScreen, contractError, metricInit, scopeGeneration, scope, chartAddress, direct }, shallowEqual);
  const [state, setState] = useState(() => ({ boundary, source: { committed, store: createStore(value) } }));
  if (state.boundary !== boundary) setState({ boundary, source: { committed, store: createStore(value) } });
  const { source } = state;
  useLayoutEffect(() => { source.store.publish(value); }, [source, value]);
  const Context = mode === 'lent' ? LentStore : mode === 'pane' ? PaneStore : MainStore;
  return <Context.Provider value={source}>
    {/* Hand off the committed snapshot and writer before any mutations, including layout cleanup, in the screen body. */}
    <CommitScreen source={source} actions={actions} />
    <>{children}</>
  </Context.Provider>;
}

export function ReceivingPlatformSubscriptions({ children }: { children: ReactNode }) {
  return <LentStore.Provider value={null}>{children}</LentStore.Provider>;
}

const noSubscribe = () => () => {};
const noSnapshot = () => null;

function useSource(receiving = false) {
  return (receiving ? null : use(LentStore)) ?? use(PaneStore) ?? use(MainStore);
}

export function usePanePresent() {
  return use(PaneStore) !== null;
}

export function useWholePlatform(fallbackLent: HostPlatform | null) {
  const source = use(LentStore) ?? (fallbackLent ? null : use(PaneStore) ?? use(MainStore));
  const store = source?.store;
  const snapshot = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.get ?? noSnapshot);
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
  const selection = useSyncExternalStore(store?.subscribe ?? noSubscribe, get);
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
  const selection = useSelected(snapshot => selector(snapshot.selected), equal === 'shallow' ? shallowSelection : equal);
  if (!selection) throw new Error('usePlatformSelector outside PlatformProvider');
  return selection.value;
}

/** Select from the platform when the component can also be used outside the platform. */
export function useHostPlatformSelectorOptional<T>(selector: (snapshot: HostPlatform) => T, equal: (a: T, b: T) => boolean = Object.is): T | null {
  const selection = useSelected(snapshot => selector(snapshot.selected), equal);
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
  const source = use(MainStore)?.store;
  return useStoreSelection(source, snapshot => {
    const { visibleMenus, sidebarSpace, spaceResume, spaceEntry, switchSpace, recentHref } = snapshot.platform;
    return { visibleMenus, sidebarSpace, spaceResume, spaceEntry, switchSpace, recentHref };
  }, shallowEqual)?.value ?? null;
}

/** Read the first value of a page key from the nearest screen. */
export function usePageParam(key: string): string | null {
  return usePlatformSelector(snapshot => snapshot.pageParam(key));
}

/** Read a repeated page key in address order. Equal values keep their identity. */
export function usePageParams(key: string): readonly string[] {
  return usePlatformSelector(snapshot => snapshot.pageParams(key), sameItems);
}

/** Event-time snapshot access for links and host controls. */
export function useReadHostPlatform(): () => HostPlatform {
  const committed = useSource()?.committed;
  if (!committed) throw new Error('useReadHostPlatform outside PlatformProvider');
  return useMemo(() => () => {
    if (!committed.current) throw new Error('Platform screen is no longer mounted');
    return committed.current.selected;
  }, [committed]);
}
