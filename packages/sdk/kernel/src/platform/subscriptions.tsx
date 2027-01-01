import { createContext, use, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { sameGlobal } from '@ap/contracts';
import { sameItems, shallowEqual, useStable } from '../stable';
import { AppContext, LentPanelPlatformContext, type AppInternal, type MainBound, type SavedViewTraversal, type ScreenState } from './contexts';
import type { MyMenuPick, OpenMyMenu } from '../saved-view/my-menus';
import type { EntryKey } from '../saved-view/entry-decision';
import type { ScreenSavedViewEntry } from '../saved-view/useSavedViews';
import type { ShareArrivalSource } from './useShareArrival';
import type { HostPlatform, MenuPlatform } from './types';
import type { LeaveReleaseSnapshot } from './navigationGuard';
import type { ScreenVisit } from './visit';

type Store = Source['store'];

type MainMetadata = {
  traversal: SavedViewTraversal | null;
  /** The tab was brought back to the address the person left it at. */
  resumed: boolean;
  /** The entry arrived carrying a sidebar pick from another menu. */
  picked: boolean;
  leave: LeaveReleaseSnapshot;
  isCurrentArrival: () => boolean;
  isAcceptedArrival: () => boolean;
  shareArrival: ShareArrivalSource | null;
  savedViewEntry: ScreenSavedViewEntry;
  myMenus: { pick?: MyMenuPick; open: OpenMyMenu };
};
export type ScreenPlatform = Omit<HostPlatform, 'favorites'>;
export type ScreenPublication = { snapshot: ScreenPlatform; screen?: ScreenState | null; main?: MainMetadata | null; settledEntry?: EntryKey; onCommit?: () => void };
type Snapshot = { publication: ScreenPublication; platform: HostPlatform; screen: ScreenState | null; main: MainMetadata | null; actions: ScreenActions; mainReads?: MainReads };
type ScreenListener = (platform: HostPlatform) => void | (() => void);
type CommittedScreen = {
  current: Snapshot | null;
  visible: boolean;
  readLive: (() => Snapshot) | null;
  subscribe: (listener: ScreenListener) => () => void;
  publish: (phase: 'event' | 'commit') => void;
};
type Source = ScreenConnection;
type MainReads = Pick<MainBound, 'spaceResume' | 'spaceEntry' | 'recentHref'>;

const MainStore = createContext<Source | null>(null);
const PaneStore = createContext<Source | null>(null);
const LentStore = createContext<Source | null>(null);
const NearestOwner = createContext<CommittedScreen | null>(null);

function createScreenActions(initial: ScreenPlatform, ownsMain: boolean) {
  let current = initial;
  const actions: Pick<HostPlatform, 'navigate' | 'setPage' | 'setGlobal' | 'resetContext' | 'setDetailExpanded' | 'setSettingsOpen'> & Partial<Pick<HostPlatform, 'switchSpace'>> = {
    navigate: (...args) => current.navigate(...args),
    setPage: (...args) => { current.setPage(...args); },
    setGlobal: (...args) => { current.setGlobal(...args); },
    resetContext: () => { current.resetContext(); },
    setDetailExpanded: (...args) => { current.setDetailExpanded(...args); },
    setSettingsOpen: (...args) => { current.setSettingsOpen(...args); },
    ...(ownsMain ? { switchSpace: (...args) => { current.switchSpace(...args); } } : {}),
  };
  return { actions, bind: (next: ScreenPlatform) => { current = next; } };
}

type ScreenActions = ReturnType<typeof createScreenActions>;

function prepare(publication: ScreenPublication, favorites: string[], mainReads: MainReads | undefined, previous: Snapshot | undefined): Snapshot {
  const { snapshot, screen, main } = publication;
  const actions = previous && previous.publication.snapshot.visit === snapshot.visit ? previous.actions : createScreenActions(snapshot, Boolean(main));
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

type ScreenInput = { get: () => unknown; subscribe: (listener: () => void, captureOnly?: () => void) => () => void };
type InputValues<I extends readonly ScreenInput[]> = { [K in keyof I]: ReturnType<I[K]['get']> };

type Availability = ScreenState['analysisSelectionAvailability'];
type ChartChannels = NonNullable<ReturnType<Availability['graph']>>['chartChannels'];
export type ChartInput = { owner: Availability | undefined; channels: ChartChannels };
type ScreenDefinition<I extends readonly ScreenInput[], P extends ScreenPublication, E> = {
  inputs: I;
  chart?: (publication: P) => Availability;
  derive: (values: InputValues<I>, previous: P | undefined, event: E | undefined, dispatch: (event: E) => void, committedEntry: EntryKey | undefined, chart: ChartInput, published: () => ScreenVisit | null) => P;
};

type ScreenConnection = { epoch: number; store: { get: () => Snapshot; getPlatform: () => HostPlatform; subscribe: ScreenInput['subscribe'] }; committed: CommittedScreen };

function createSource<I extends readonly ScreenInput[], P extends ScreenPublication, E>(
  definition: ScreenDefinition<I, P, E>, favorites: AppInternal['favorites'], committed: CommittedScreen,
  active: { readonly current: ScreenConnection | null }, dispatch: (event: E) => void, published: () => ScreenVisit | null,
  listeners: Set<() => void>, epoch: number, prior?: { derived: P; snapshot: Snapshot },
) {
  let current = prior;
  let chart: Availability | undefined;
  let channels: ChartChannels;
  let disconnectChart: (() => void) | undefined;
  let connected = false;
  let lastInputs: readonly unknown[] | undefined;
  let lastScreenInputs: readonly unknown[] | undefined;
  const pending: { values: InputValues<I>; favorites: string[]; event?: E; chart: ChartInput; channelsChanged: boolean }[] = [];
  function readChannels() {
    const current = chart?.graph()?.chartChannels;
    return current?.size ? current : undefined;
  }
  const chartInput = {
    get: readChannels,
    subscribe(listener: () => void) {
      chartListener = listener;
      disconnectChart = chart?.subscribe(chartChanged);
      return () => { chartListener = undefined; disconnectChart?.(); };
    },
  };
  let chartListener: (() => void) | undefined;
  const sources = [...definition.inputs, favorites, chartInput];
  function capture(event?: E) {
    const values = sources.map(input => input.get());
    if (event === undefined && lastInputs && sameItems(lastInputs, values)) return;
    lastInputs = values;
    const nextChannels = values.at(-1) as ChartChannels;
    pending.push({
      values: values.slice(0, -2) as InputValues<I>, favorites: values.at(-2) as string[], event,
      chart: { owner: chart, channels: nextChannels }, channelsChanged: channels !== nextChannels,
    });
    channels = nextChannels;
  }
  function notify() {
    for (const listener of listeners) listener();
  }
  function accept(event?: E) {
    capture(event);
    committed.publish('event');
  }
  function invalidate() {
    accept();
    notify();
  }
  function chartChanged() {
    const next = chartInput.get();
    if (channels === next) return;
    if (next !== undefined) {
      chartListener?.();
      return;
    }
    // Unregistering the old graph in layout can be followed by its replacement in the same commit.
    queueMicrotask(() => {
      if (channels !== chartInput.get()) chartListener?.();
    });
  }
  function watch(next: typeof chart) {
    if (chart === next) return;
    disconnectChart?.();
    chart = next;
    channels = readChannels();
    if (lastInputs) lastInputs = [...lastInputs.slice(0, -1), channels];
    disconnectChart = chartListener ? chart?.subscribe(chartChanged) : undefined;
  }
  function read() {
    if (!connected) capture();
    for (const input of pending.splice(0)) {
      const previous = current?.snapshot;
      const derived = current && lastScreenInputs && sameItems(lastScreenInputs, input.values) && input.event === undefined && !input.channelsChanged
        ? current.derived : definition.derive(input.values, current?.derived, input.event, dispatch, committed.current?.publication.settledEntry, input.chart, published);
      lastScreenInputs = input.values;
      const sameAccess = previous?.publication.snapshot.canOpen === derived.snapshot.canOpen
        && previous.publication.snapshot.location === derived.snapshot.location;
      const mainReads: MainReads | undefined = derived.main ? (sameAccess && previous?.mainReads) || {
        spaceResume: id => readMain(mainReads).spaceResume(id),
        spaceEntry: id => readMain(mainReads).spaceEntry(id),
        recentHref: visit => readMain(mainReads).recentHref(visit),
      } : undefined;
      const snapshot = previous?.publication === derived && previous.platform.favorites === input.favorites
        ? previous : prepare(derived, input.favorites, mainReads, previous);
      current = { derived, snapshot };
      watch(definition.chart?.(derived) ?? derived.screen?.analysisSelectionAvailability);
    }
    if (!current) throw new Error('Screen inputs have not been read');
    return current;
  }
  function readMain(mainReads: MainReads | undefined) {
    const live = active.current?.store.get();
    return live?.mainReads === mainReads && live ? live.publication.snapshot : read().snapshot.publication.snapshot;
  }

  const connection: ScreenConnection = {
    epoch,
    store: {
      get: () => (active.current && active.current.epoch > epoch ? active.current.store.get() : read().snapshot),
      getPlatform: () => (active.current && active.current.epoch > epoch ? active.current.store.getPlatform() : read().snapshot.platform),
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
    committed,
  };
  return {
    epoch, definition, favorites, committed, read, readDerived: () => read().derived,
    store: connection.store,
    connect() {
      connected = true;
      const releases = sources.map(input => input.subscribe(invalidate, () => accept()));
      capture();
      return () => {
        connected = false;
        for (const release of releases) release();
      };
    },
    send(event: E) {
      accept(event);
      notify();
    },
  };
}

export function useScreenSubscription<I extends readonly ScreenInput[], P extends ScreenPublication, E>(definition: ScreenDefinition<I, P, E>) {
  const favorites = use(AppContext)?.internal.favorites;
  if (!favorites) throw new Error('Screen subscription outside PlatformProvider');
  const [listeners] = useState(() => new Set<() => void>());
  const [committed] = useState<CommittedScreen>(() => {
    const subscribers = new Set<ScreenListener>();
    let delivered: HostPlatform | null = null;
    const queue: HostPlatform[] = [];
    let delivering = false;
    const wakes: (() => void)[] = [];
    let wakeScheduled = false;
    let drainingWakes = false;
    const scheduleWakes = () => {
      if (wakeScheduled) return;
      wakeScheduled = true;
      queueMicrotask(() => {
        wakeScheduled = false;
        drainWakes();
      });
    };
    const drainWakes = () => {
      if (drainingWakes) return;
      drainingWakes = true;
      try {
        while (wakes.length > 0 && !wakeScheduled) {
          const wake = wakes.shift();
          if (wake) wake();
        }
      } finally {
        drainingWakes = false;
        if (wakes.length > 0) scheduleWakes();
      }
    };
    const owner: CommittedScreen = {
      current: null,
      visible: false,
      readLive: null,
      subscribe(listener) {
        if (!owner.current) throw new Error('Platform screen is no longer mounted');
        if (subscribers.size === 0) delivered = owner.current.platform;
        subscribers.add(listener);
        return () => { subscribers.delete(listener); };
      },
      publish(phase) {
        if (subscribers.size === 0 || !owner.readLive) return;
        const platform = owner.readLive().platform;
        if (platform === delivered) return;
        delivered = platform;
        queue.push(platform);
        if (delivering) return;
        delivering = true;
        let failed = true;
        try {
          for (let next = queue.shift(); next; next = queue.shift()) {
            for (const listener of [...subscribers]) {
              const wake = listener(next);
              if (wake) wakes.push(wake);
            }
          }
          failed = false;
        } finally {
          delivering = false;
          queue.length = 0;
          if (failed && wakes.length > 0) scheduleWakes();
        }
        if (wakes.length === 0) return;
        if (phase === 'commit') scheduleWakes();
        else drainWakes();
      },
    };
    return owner;
  });
  const [published] = useState(() => () => (committed.visible ? committed.current?.publication.snapshot.visit ?? null : null));
  const active = useRef<ReturnType<typeof createSource<I, P, E>> | null>(null);
  const dispatch = useCallback((event: E) => active.current?.send(event), []);
  const previous = active.current;
  const source = previous?.favorites === favorites && previous.definition === definition
    ? previous : createSource(definition, favorites, committed, active, dispatch, published, listeners, (previous?.epoch ?? 0) + 1, previous?.read());
  useInsertionEffect(() => {
    active.current = source;
    committed.readLive = () => source.store.get();
    const disconnect = source.connect();
    committed.publish('commit');
    return () => {
      disconnect();
      active.current = null;
      committed.readLive = null;
    };
  }, [source, committed]);
  return source;
}

function CommitScreen({ source }: { source: Source }) {
  const { store, committed } = source;
  const value = useSyncExternalStore(store.subscribe, store.get, store.get);
  const { actions, publication } = value;
  useInsertionEffect(() => () => { committed.current = null; }, [committed]);
  useInsertionEffect(() => {
    committed.current = value;
    actions.bind(publication.snapshot);
  }, [committed, value, actions, publication]);
  useInsertionEffect(() => { publication.onCommit?.(); }, [publication.onCommit]);
  // Activity hiding cleans up layout effects without unmounting; refuse visits while hidden and restore the same identity on reveal.
  useLayoutEffect(() => {
    committed.visible = true;
    return () => { committed.visible = false; };
  }, [committed]);
  return null;
}

const EMPTY_PARAMS: readonly string[] = [];
type RepeatedKeyEntry = { owner: CommittedScreen; value: readonly string[] };
const NoRepeatedKey = createContext<RepeatedKeyEntry | null>(null);
const keyContexts = new Map<string, ReturnType<typeof createContext<RepeatedKeyEntry | null>>>();

function repeatedKeyContext(key: string) {
  return keyContexts.get(key) ?? null;
}

function ensureRepeatedKeyContext(key: string) {
  let context = keyContexts.get(key);
  if (!context) {
    context = createContext<RepeatedKeyEntry | null>(null);
    keyContexts.set(key, context);
  }
  return context;
}

function RepeatedKeyProvider({ keyName, source, children }: { keyName: string; source: Source; children: ReactNode }) {
  const Context = ensureRepeatedKeyContext(keyName);
  const selector = useCallback((snapshot: Snapshot) => snapshot.platform.pageParams(keyName), [keyName]);
  const selected = useStoreSelection(source.store, selector, sameItems);
  const owner = source.committed;
  const value = useMemo<RepeatedKeyEntry>(() => ({ owner, value: selected?.value ?? EMPTY_PARAMS }), [owner, selected]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function PlatformSubscriptionSource({ mode, source, repeatedKeys, children }: {
  mode: 'main' | 'pane' | 'lent'; source: Source; repeatedKeys?: readonly string[]; children: ReactNode;
}) {
  const Context = mode === 'lent' ? LentStore : mode === 'pane' ? PaneStore : MainStore;
  let body = children;
  if (mode === 'pane' && repeatedKeys) {
    for (let i = repeatedKeys.length - 1; i >= 0; i--) {
      const keyName = repeatedKeys[i];
      if (keyName !== undefined) body = <RepeatedKeyProvider keyName={keyName} source={source}>{body}</RepeatedKeyProvider>;
    }
  }
  return <NearestOwner.Provider value={source.committed}>
    <Context.Provider value={source}>
      {/* Hand off the committed snapshot and writer before mutations in the screen body. */}
      <CommitScreen source={source} />
      {body}
    </Context.Provider>
  </NearestOwner.Provider>;
}

export function ControlledScreenSubscriptions({ snapshot, children }: {
  snapshot: ScreenPlatform; children: ReactNode;
}) {
  const publication = useMemo(() => ({ snapshot }), [snapshot]);
  const definition = useMemo(() => ({ inputs: [], derive: () => publication }), [publication]);
  const source = useScreenSubscription(definition);
  return <PlatformSubscriptionSource mode="lent" source={source}>{children}</PlatformSubscriptionSource>;
}

export function useNearestOwner() {
  return use(NearestOwner);
}

export function ReceivingPlatformSubscriptions({ owner, children }: { owner?: CommittedScreen | null; children: ReactNode }) {
  const fallback = (use(PaneStore) ?? use(MainStore))?.committed ?? null;
  return <NearestOwner.Provider value={owner ?? fallback}>
    <LentStore.Provider value={null}>{children}</LentStore.Provider>
  </NearestOwner.Provider>;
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
  const get = store?.getPlatform ?? noSnapshot;
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, get, get) ?? fallbackLent;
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

function usePlatformSelection<T>(selector: (platform: HostPlatform) => T, equal: (a: T, b: T) => boolean): { value: T } | null {
  const fallback = use(LentPanelPlatformContext);
  const source = use(LentStore) ?? (fallback ? null : use(PaneStore) ?? use(MainStore));
  const selection = useStoreSelection(source?.store, snapshot => selector(snapshot.platform), equal);
  const fallbackSelection = useStable(!source && fallback ? { value: selector(fallback) } : null,
    (a, b) => a === b || (a !== null && b !== null && equal(a.value, b.value)));
  return selection ?? fallbackSelection;
}

/** Host counterpart to usePlatformSelector. */
export function useHostPlatformSelector<T extends object>(selector: (snapshot: HostPlatform) => T, equal: 'shallow'): T;
export function useHostPlatformSelector<T>(selector: (snapshot: HostPlatform) => T, equal?: (a: T, b: T) => boolean): T;
export function useHostPlatformSelector<T>(selector: (snapshot: HostPlatform) => T, equal: ((a: T, b: T) => boolean) | 'shallow' = Object.is): T {
  const selection = usePlatformSelection(selector, equal === 'shallow' ? shallowSelection : equal);
  if (!selection) throw new Error('usePlatformSelector outside PlatformProvider');
  return selection.value;
}

/** Select from the platform when the component can also be used outside the platform. */
export function useHostPlatformSelectorOptional<T>(selector: (snapshot: HostPlatform) => T, equal: (a: T, b: T) => boolean = Object.is): T | null {
  const selection = usePlatformSelection(selector, equal);
  return selection ? selection.value : null;
}

/** Kernel-only metadata owned by the receiving screen, including when a panel is lent. */
export function useScreenMetadata<T>(selector: (screen: ScreenState | null) => T, equal: (a: T, b: T) => boolean = Object.is): T | null {
  return useSelected(snapshot => selector(snapshot.screen), equal, true)?.value ?? null;
}

export function useMainMetadata<T>(selector: (main: MainMetadata | null) => T): T | null {
  return useSelected(snapshot => selector(snapshot.main), Object.is, true)?.value ?? null;
}

/**
 * Host-only: returns a synchronous check for whether the main screen's current arrival
 * is still the entry the Kernel has accepted in this session generation.
 * Identity changes on every new accepted entry or session generation; returns null outside a main screen.
 */
export function useMainArrival(): (() => boolean) | null {
  return useMainMetadata(main => main?.isAcceptedArrival ?? null);
}

export function useMainScreenMetadata<T>(selector: (main: MainMetadata | null) => T): T | null {
  return useStoreSelection(use(MainStore)?.store, snapshot => selector(snapshot.main), Object.is)?.value ?? null;
}

export function useMainBound(): MainBound | null {
  const source = use(MainStore);
  const selected = useStoreSelection(source?.store, snapshot => {
    const { visibleMenus, sidebarSpace, spaceResume, spaceEntry, switchSpace } = snapshot.platform;
    const recentHref = snapshot.mainReads?.recentHref ?? snapshot.platform.recentHref;
    return { visibleMenus, sidebarSpace, spaceResume, spaceEntry, switchSpace, recentHref };
  }, shallowEqual);
  return selected?.value ?? null;
}

/** Read the first value of a page key from the nearest screen. */
export function usePageParam(key: string): string | null {
  return usePlatformSelector(snapshot => snapshot.pageParam(key));
}

/** Read a repeated page key in address order. Equal values keep their identity. */
export function usePageParams(key: string): readonly string[] {
  const lent = use(LentStore);
  const nearestOwner = use(NearestOwner);
  const own = use((lent ? null : repeatedKeyContext(key)) ?? NoRepeatedKey);
  const matched = own !== null && own.owner === nearestOwner;
  const store = useSource(false, !matched)?.store;
  const selector = useCallback((snapshot: Snapshot) => snapshot.platform.pageParams(key), [key]);
  const selected = useStoreSelection(store, selector, sameItems);
  if (matched) return own.value;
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

/** Event-time read of the nearest screen's current Scope and route state from its source (ahead of commit). */
export function useReadLiveScreenScope(): () => Pick<HostPlatform, 'route' | 'scope'> {
  const committed = use(NearestOwner);
  if (!committed) throw new Error('useReadLiveScreenScope outside PlatformProvider');
  return useMemo(() => () => {
    if (!committed.current || !committed.readLive) throw new Error('Platform screen is no longer mounted');
    const { route, scope } = committed.readLive().platform;
    return { route, scope };
  }, [committed]);
}

/** Subscribes to accepted `HostPlatform` snapshots of the nearest owner, delivered in acceptance order. Listeners must not update React state synchronously and may return a notification callback. Throws after the owner unmounts. */
export function useSubscribeScreen(): (listener: ScreenListener) => () => void {
  const committed = use(NearestOwner);
  if (!committed) throw new Error('useSubscribeScreen outside PlatformProvider');
  return committed.subscribe;
}
