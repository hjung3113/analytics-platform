import { createContext, use, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { sameGlobal } from '@ap/contracts';
import { sameItems, shallowEqual, useStable } from '../stable';
import type { ScreenState } from './contexts';
import type { HostPlatform, MenuPlatform } from './types';

type Store = ReturnType<typeof createStore>;

type Snapshot = { whole: HostPlatform; selected: HostPlatform; screen: ScreenState | null };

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

const MainStore = createContext<Store | null>(null);
const PaneStore = createContext<Store | null>(null);
const LentStore = createContext<Store | null>(null);

function createScreenActions() {
  let current: HostPlatform | null = null;
  function writable() {
    const screen = current;
    if (!screen?.isCurrentGeneration()) return null;
    if (screen.route && !screen.canOpen(screen.route.menu.id)) return null;
    return screen;
  }
  const actions: Pick<HostPlatform, 'navigate' | 'setPage' | 'setGlobal' | 'resetContext' | 'setDetailExpanded' | 'switchSpace'> = {
    navigate: (...args) => current?.isCurrentGeneration() ? current.navigate(...args) : false,
    setPage: (...args) => { writable()?.setPage(...args); },
    setGlobal: (...args) => { writable()?.setGlobal(...args); },
    resetContext: () => { current?.isCurrentGeneration() && current.resetContext(); },
    setDetailExpanded: (...args) => { writable()?.setDetailExpanded(...args); },
    switchSpace: (...args) => { if (current?.isCurrentGeneration()) current.switchSpace(...args); },
  };
  return { actions, bind: (next: HostPlatform | null) => { current = next; } };
}

export function PlatformSubscriptionSource({ mode, snapshot, screen = null, children }: {
  mode: 'main' | 'pane' | 'lent';
  snapshot: HostPlatform;
  screen?: ScreenState | null;
  children: ReactNode;
}) {
  const { adapter, session, revision, registry, route, pathname, platformScreen, contractError, metricInit, scopeGeneration, scope, paneId } = snapshot;
  // Retire functions on screen and session replacement, including a pane reusing the same React position.
  const owner = useStable({ adapter, session, revision, registry, route, pathname, paneId }, shallowEqual);
  const [actionOwner, setActionOwner] = useState(() => ({ owner, binding: createScreenActions() }));
  if (actionOwner.owner !== owner) setActionOwner({ owner, binding: createScreenActions() });
  const actions = actionOwner.binding;
  useInsertionEffect(() => {
    actions.bind(snapshot);
    return () => actions.bind(null);
  }, [actions, snapshot]);
  const { can, canOpen, isCurrentGeneration } = snapshot;
  const permission = useMemo<Pick<HostPlatform, 'can' | 'canOpen'>>(() => ({
    can: name => isCurrentGeneration() && can(name),
    canOpen: menuId => isCurrentGeneration() && canOpen(menuId),
  }), [can, canOpen, isCurrentGeneration]);
  const global = useStable(snapshot.global, sameGlobal);
  const value = useMemo(() => ({ whole: snapshot, selected: { ...snapshot, global, ...actions.actions, ...permission }, screen }), [snapshot, global, actions, permission, screen]);
  // Admission changes start with the current snapshot in render. A descendant must never
  // see an earlier authorization or Scope while mounting on a different screen.
  // A runtime chart can remove its declared key in the address commit. Its graph must
  // publish before the screen's layout effect decides which stale chart keys to clear.
  const chartAddress = screen?.analysisSelectionAvailability.graph()?.chartChannels?.size ? snapshot.appliedUrl : null;
  const boundary = useStable({ actions, platformScreen, contractError, metricInit, scopeGeneration, scope, chartAddress }, shallowEqual);
  const [source, setSource] = useState(() => ({ boundary, store: createStore(value) }));
  if (source.boundary !== boundary) setSource({ boundary, store: createStore(value) });
  const store = source.store;
  useLayoutEffect(() => { store.publish(value); }, [store, value]);
  const Context = mode === 'lent' ? LentStore : mode === 'pane' ? PaneStore : MainStore;
  return <Context.Provider value={store}>{children}</Context.Provider>;
}

export function ReceivingPlatformSubscriptions({ children }: { children: ReactNode }) {
  return <LentStore.Provider value={null}>{children}</LentStore.Provider>;
}

const noSubscribe = () => () => {};
const noSnapshot = () => null;

function useStore(enabled = true, receiving = false) {
  return enabled ? (receiving ? null : use(LentStore)) ?? use(PaneStore) ?? use(MainStore) : null;
}

export function useWholePlatform(enabled: boolean, fallbackLent: HostPlatform | null) {
  const lent = enabled ? use(LentStore) : null;
  const screen = useStore(enabled && !fallbackLent && !lent);
  const store = lent ?? screen;
  const snapshot = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.get ?? noSnapshot);
  return snapshot?.whole ?? fallbackLent;
}

function useSelected<T>(selector: (snapshot: Snapshot) => T, equal: (a: T, b: T) => boolean, receiving = false): { value: T } | null {
  const store = useStore(true, receiving);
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

/** Host counterpart to usePlatformSelector. */
export function useHostPlatformSelector<T>(selector: (snapshot: HostPlatform) => T, equal: (a: T, b: T) => boolean = Object.is): T {
  const selection = useSelected(snapshot => selector(snapshot.selected), equal);
  if (!selection) throw new Error('usePlatformSelector outside PlatformProvider');
  return selection.value;
}

/** Select from the platform when the component can also be used outside the platform. */
export function useHostPlatformSelectorOptional<T>(selector: (snapshot: HostPlatform) => T, equal: (a: T, b: T) => boolean = Object.is): T | null {
  return useSelected(snapshot => selector(snapshot.selected), equal)?.value ?? null;
}

/** Kernel-only metadata owned by the receiving screen, including when a panel is lent. */
export function useScreenMetadata<T>(selector: (screen: ScreenState | null) => T): T | null {
  return useSelected(snapshot => selector(snapshot.screen), Object.is, true)?.value ?? null;
}

/** Subscribe to the listed host fields, comparing each field by identity. */
export function useHostPlatformFields<K extends keyof HostPlatform>(...keys: K[]): Pick<HostPlatform, K> {
  return useHostPlatformSelector(snapshot => {
    const fields = {} as Pick<HostPlatform, K>;
    for (const key of keys) fields[key] = snapshot[key];
    return fields;
  }, shallowEqual);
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
  const store = useStore();
  if (!store) throw new Error('useReadHostPlatform outside PlatformProvider');
  return useMemo(() => () => store.get().selected, [store]);
}
