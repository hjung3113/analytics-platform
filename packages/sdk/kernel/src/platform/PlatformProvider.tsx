import { onlineManager } from '@tanstack/react-query';
import { createHierarchyRefresh } from './hierarchy-refresh';
import { createWriteAttempts } from './write-attempts';
import { stripDetailExpansion } from '../links/detail-expansion';
import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortCache } from '../scope/selection-port-cache';
import { createScopeSelectorRequest } from '../scope/scopeSelectorRequest';
import { createAddressStateLocation, type AddressStatePolicy } from '../context/address-state-location';
import { addressPath, addressStateReference } from '../context/address-state-reference';
import { createBrowserLocation, type PlatformLocation } from '../context/location';
import { createPaletteFocus, useFocusGate } from '../context/paletteFocus';
import { createPageNavigation } from '../context/pageNavigation';
import { menuAccess } from '../registry/menu-access';
import type { MenuEntry, Registry } from '../registry/registry';
import { stripReturnToFromUrl } from '../links/return-to';
import { createSavedViewChanges } from '../saved-view/my-menus';
import { createRefreshEpochs } from '../query/refresh-epochs';
import { commitQueryEngine, createQueryClient, createQueryEngine, invalidateEndpoints, startQueryEngine } from '../query/query-engine';
import { CUSTOM_GROUP_AXIS, menuPermissions, type AddressMode, type AddressStateStore, type EquipmentAxisDescriptor, type JsonValue, type ModuleScopedId, type PeopleSearch, type Permission, type PlatformAdapter, type QueryHistoryStore, type SavedViewStore, type ShareSnapshotStore, type SpaceDef, type SpaceId } from '@ap/contracts';
import type { PlatformSlots, Recent, Toast, ToastOptions } from './types';
import { PreferenceContext, usePreferenceState } from './preferenceContext';
import { createPreferenceController, type PreferenceController } from './preferenceController';
import { sameItems, useStable } from '../stable';
import { ServerLanguage } from '../i18n';
import { PreferenceNotices } from './PreferenceNotices';
import { decodeFavorites, decodeRecent, decodeScopeId, readPreference, readStoredPreference, writePreference } from './preferences';
import { favoritesWithSuccessors, recentWithSuccessors } from './retiredMenus';
import { AppContext, OverlayContext, RecentContext, ToastsContext, type AppValue, type OverlayState, type UsageNavTrail } from './contexts';
import type { DownloadAhead } from './link-preload';
import { MainScreenProvider } from './MainScreenProvider';
import { createSessionDraftStore } from './sessionDraft';
import { createNavigationGuard } from './navigationGuard';
import { createTabMemory, type TabGeneration } from './tab-memory';
import { splitWindow } from './window-stamp';
import { createSupportRegistry } from '../saved-view/useSavedViewSupport';
import { createViewSlotStore } from '../saved-view/table-slots';
import { useOpenRecords } from '../saved-view/open-view';

const NO_EQUIPMENT_AXES: readonly EquipmentAxisDescriptor[] = [];
const NO_SLOTS: PlatformSlots = {};
/** A visit goes first; an earlier visit of the same menu is dropped; the list keeps 12. */
/** `ops`: the edits whose write failed; `memory`: this tab's list after the latest edit (null until there is one). */
type HeldList<T, O = T> = { memory: T[] | null; ops: O[] };
/**
 * One edit of a browser-storage list: the failed edits, then this one, on the freshest stored list (another tab may have changed it, #2033). Storage that has no
 * list or cannot be read leaves this tab's own newest list as the base. The failed edits are dropped only once a write succeeds.
 */
function editStoredList<T, O>(key: string, decode: (value: unknown) => T[] | undefined, held: HeldList<T, O>, own: T[], apply: (list: T[], op: O) => T[], op: O): T[] {
  const stored = readStoredPreference(key, decode);
  const base = stored === undefined ? own : held.ops.reduce(apply, stored);
  const next = apply(base, op);
  held.ops = writePreference(key, next) ? [] : [...held.ops, op];
  held.memory = next;
  return next;
}
const flipFavorite = (list: readonly string[], menuId: string): string[] => list.includes(menuId) ? list.filter(id => id !== menuId) : [...list, menuId];
const mergeVisit = (list: readonly Recent[], visit: Recent): Recent[] => [visit, ...list.filter(r => r.menuId !== visit.menuId)].slice(0, 12);
/** URL changes inside one menu are saved once after this pause (#1671). */
const RECENT_WRITE_DELAY_MS = 1000;
const browserLocation = createBrowserLocation();

/**
 * `state` is the Provider's hold on this adapter. Its layout cleanup only suspends it: StrictMode's replay runs the cleanup, then the
 * descendants' layout setup, then the Provider's setup again, so a current closure called in between must still work. When no setup
 * follows by the end of the commit's synchronous work (microtask), the adapter was replaced or the Provider unmounted: released, final.
 */
function counterStore(adapter: PlatformAdapter) {
  let n = 0;
  return { state: 'active' as 'active' | 'suspended' | 'released', subscribe: (listener: () => void) => adapter.subscribe(() => { n++; listener(); }), get: () => n };
}
const MAX_VISIBLE_TOASTS = 2;
const NO_TOASTS: readonly Toast[] = [];
type ToastClock = { phase: 'ready' | 'held'; remainingMs: number };
type ToastEntry = { toast: Toast; clock: ToastClock | null };
type ToastState = { gen: string; entries: readonly ToastEntry[] };

function admitToasts(entries: readonly ToastEntry[]) {
  if (entries.length <= MAX_VISIBLE_TOASTS) return { visible: entries, overflowIds: new Set<number>() };
  const visible: ToastEntry[] = [];
  const overflowIds = new Set<number>();
  for (const entry of entries) {
    if (visible.length === MAX_VISIBLE_TOASTS) {
      const nonDanger = visible.findIndex(({ toast }) => toast.tone !== 'danger');
      if (nonDanger < 0 && entry.toast.tone !== 'danger') {
        overflowIds.add(entry.toast.id);
        continue;
      }
      for (const evicted of visible.splice(Math.max(0, nonDanger), 1)) overflowIds.add(evicted.toast.id);
    }
    visible.push(entry);
  }
  return { visible, overflowIds };
}

function removeToast(state: ToastState, id: number): ToastState {
  const entries = state.entries.filter(({ toast }) => toast.id !== id);
  return entries.length === state.entries.length ? state : { ...state, entries };
}

function createPreferenceList<T>(initial: T[]) {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(next: T[]) {
      current = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

function createFavoritesView(registry: Registry, local: ReturnType<typeof createPreferenceList<string>>, controller: PreferenceController | null) {
  const read = () => {
    const stored = controller ? decodeFavorites(controller.get('favorites')) ?? [] : local.get();
    // Retired IDs read as their successor. Hidden IDs stay in storage so a later unhide restores them.
    return favoritesWithSuccessors(registry, stored).filter(id => !(registry.has(id) && registry.menuById(id).navHidden));
  };
  const list = createPreferenceList(read());
  const upstream = controller ?? local;
  return {
    get: list.get,
    subscribe: list.subscribe,
    connect: () => upstream.subscribe(() => {
      const next = read();
      if (!sameItems(list.get(), next)) list.set(next);
    }),
  };
}

function RecentVisits({ local, preferences, registry, recentRef, children }: {
  local: ReturnType<typeof createPreferenceList<Recent>>;
  preferences: ReturnType<typeof createPreferenceController> | null;
  registry: Registry;
  recentRef: { current: Recent[] };
  children: ReactNode;
}) {
  const localList = useSyncExternalStore(local.subscribe, local.get);
  const { version } = usePreferenceState(preferences, ['recents']);
  // The watched version advances only for recents or preference health.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the subscribed version is the cache key for the controller read
  const list = useMemo(() => preferences ? decodeRecent(preferences.get('recents')) ?? [] : localList, [preferences, localList, version]);
  const recent = useMemo(() => recentWithSuccessors(registry, list), [registry, list]);
  useLayoutEffect(() => { recentRef.current = recent; }, [recent, recentRef]);
  return <RecentContext.Provider value={recent}>{children}</RecentContext.Provider>;
}

function CommitGeneration({ authority, generation, tabMemories, tabGeneration }: { authority: { current: string | null }; generation: string; tabMemories: ReturnType<typeof createTabMemory>; tabGeneration: TabGeneration }) {
  // Insertion effects on an earlier sibling run before child unmounts and layout cleanups in the subtree.
  useInsertionEffect(() => {
    authority.current = generation;
    return () => { authority.current = null; };
  }, [authority, generation]);
  useInsertionEffect(() => { tabMemories.enter(tabGeneration); }, [tabMemories, tabGeneration]);
  return null;
}

/** Fallback tab-session id when sessionStorage is unavailable (privacy mode, tests). One per JS runtime. */
let fallbackUsageSession: string | null = null;
export function PlatformProvider({ adapter, registry, location: firstLocation = browserLocation, slots = NO_SLOTS, equipmentAxes = NO_EQUIPMENT_AXES, queryHistory, savedViews, shareSnapshots, addressMode = 'v1', addressStates, spaceIdMigrations, serverPreferences = false, mainTabs: asksForTabs = false, downloadAhead, children }: { addressMode?: AddressMode; addressStates?: AddressStateStore; serverPreferences?: boolean; spaceIdMigrations?: Readonly<Record<string, string>>; queryHistory?: QueryHistoryStore; savedViews?: SavedViewStore; shareSnapshots?: ShareSnapshotStore; equipmentAxes?: readonly EquipmentAxisDescriptor[]; /** The browser boundary, by default the page's own address without a base path. Read once, at the first render: the history entries of a document belong to one deployment. For another base path start a new document or remount the Provider. */ location?: PlatformLocation; adapter: PlatformAdapter; registry: Registry; slots?: PlatformSlots; /** The Host's runner for code downloaded ahead of need (#4380); without it a rest on a menu link downloads nothing. */ downloadAhead?: DownloadAhead; /** Keeps live tabs on the main screen (ADR-0190): history entries say which tab they belong to, and `useMainTab` works. Read once, at the first render. */ mainTabs?: boolean; children: ReactNode }) {
  const [mainTabs] = useState(asksForTabs);
  const [baseLocation] = useState(firstLocation);
  const effectiveAddressMode = addressStates ? addressMode : 'v1';
  if (equipmentAxes.some(axis => axis.id === CUSTOM_GROUP_AXIS)) throw new Error(`Equipment axis "${CUSTOM_GROUP_AXIS}" is reserved for platform custom groups`);
  const { menuById } = registry;
  // The Registry never sees `equipmentAxes`, so a Condition preset naming an unknown axis surfaces here (06 §6.4, ADR-0083).
  for (const menu of registry.menus) {
    for (const preset of menu.conditionPresets ?? []) {
      const unknown = preset.axes.find(axisId => !equipmentAxes.some(axis => axis.id === axisId));
      if (unknown !== undefined) throw new Error(`Menu "${menu.id}" condition preset "${preset.id}" names axis "${unknown}", which equipmentAxes does not declare`);
    }
  }
  // Bound here so class-based adapters keep their receiver when React calls these.
  const sessionStore = useMemo(() => ({ subscribe: (l: () => void) => adapter.subscribe(l), get: () => adapter.session() }), [adapter]);
  const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.get);
  const revisions = useMemo(() => counterStore(adapter), [adapter]);
  const revision = useSyncExternalStore(revisions.subscribe, revisions.get);
  // Created together: the store hears the engine from its first bump (a descendant's mount effect may bump before any Provider effect).
  const [{ refreshEpochs, queryClient, hierarchyRefresh, registerIsolatedReadClient }] = useState(() => {
    const hierarchyRefresh = createHierarchyRefresh();
    const queryClient = createQueryClient(undefined, hierarchyRefresh.accept);
    const isolatedClients = new Set<ReturnType<typeof createQueryClient>>();
    return {
      queryClient, hierarchyRefresh,
      refreshEpochs: createRefreshEpochs(ids => {
        invalidateEndpoints(queryClient, ids);
        for (const client of isolatedClients) invalidateEndpoints(client, ids);
      }),
      registerIsolatedReadClient(client: ReturnType<typeof createQueryClient>) {
        isolatedClients.add(client);
        return () => { isolatedClients.delete(client); };
      },
    };
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `adapter`, `session` and `revision` are deliberate triggers: the cache is dropped and rebuilt when the server side changes
  const selectionPortCache = useMemo(() => createPortCache(), [adapter, session, revision]);
  const user = session.user;
  const userId = user.id;
  // `adapterEpoch` counts adapter swaps (ADR-0071 §5: the generation includes the adapter), adjusted during render so the new key is used at once.
  const [adapterEpoch, setAdapterEpoch] = useState({ adapter, epoch: 0 });
  let epoch = adapterEpoch.epoch;
  if (adapterEpoch.adapter !== adapter) {
    epoch++;
    setAdapterEpoch({ adapter, epoch });
  }
  const gen = `${epoch}:${revision}:${userId}`;
  const [writeAttempts] = useState(createWriteAttempts);
  // Temporary screen UI also resets on a new session snapshot without a query revision bump.
  const [screenSession, setScreenSession] = useState({ session, epoch: 0 });
  const sessionEpoch = screenSession.session === session ? screenSession.epoch : screenSession.epoch + 1;
  if (screenSession.session !== session) setScreenSession({ session, epoch: sessionEpoch });
  const screenSessionGeneration = `${gen}:${sessionEpoch}`;
  const [heldDrafts, setHeldDrafts] = useState(() => createSessionDraftStore(userId, gen));
  const sessionDrafts = heldDrafts.gen === gen ? heldDrafts : createSessionDraftStore(userId, gen, heldDrafts);
  // Render-phase state adjustment: another user gets an empty map before descendants render, without mutating refs or old maps.
  if (heldDrafts !== sessionDrafts) setHeldDrafts(sessionDrafts);
  const [heldQueryEngine, setQueryEngine] = useState(() => createQueryEngine(queryClient, gen));
  const queryEngine = heldQueryEngine.gen === gen ? heldQueryEngine : createQueryEngine(queryClient, gen);
  if (heldQueryEngine !== queryEngine) setQueryEngine(queryEngine);
  useLayoutEffect(() => { commitQueryEngine(queryEngine); }, [queryEngine]);
  useEffect(() => startQueryEngine(queryClient), [queryClient]);
  const can = useCallback((p: Permission | ModuleScopedId) => user.permissions.includes(p), [user]);
  // Space entry gate (06 §9.1): a space without permission is open to every signed-in user.
  const canEnter = useCallback((space: SpaceDef) => !space.permission || can(space.permission), [can]);
  // An unregistered id is not openable (06 §22, ADR-0158): `false`, never a throw.
  const canOpen = useCallback((menuId: string) => {
    if (!registry.has(menuId)) return false;
    const menu = menuById(menuId);
    return menuAccess(registry.spaceOf(menu), menu, can).missing?.length === 0;
  }, [registry, menuById, can]);

  const addressPolicy = useMemo<AddressStatePolicy>(() => ({
    userId,
    canStore: href => {
      const route = registry.matchRoute(addressPath(href));
      return route !== null && canOpen(route.menu.id);
    },
    samePath: (a, b) => addressPath(registry.canonicalHref(a)) === addressPath(registry.canonicalHref(b)),
    isCurrent: () => revisions.get() === revision && adapter.session() === session,
  }), [registry, canOpen, userId, revisions, revision, adapter, session]);
  const committedAddress = useRef<{ state: ReturnType<typeof createAddressStateLocation>; policy: AddressStatePolicy } | null>(null);
  const addressState = useMemo(() => {
    if (effectiveAddressMode !== 'state' || !addressStates) return undefined;
    const state: ReturnType<typeof createAddressStateLocation> = createAddressStateLocation({
      location: baseLocation, store: addressStates, userId,
      getPolicy: () => {
        const committed = committedAddress.current;
        return committed?.state === state ? committed.policy : undefined;
      },
    });
    return state;
  }, [effectiveAddressMode, addressStates, baseLocation, userId]);
  // Layout effects in children can read and write addresses. Publish their policy before any layout setup.
  useInsertionEffect(() => {
    committedAddress.current = addressState ? { state: addressState, policy: addressPolicy } : null;
    return () => { committedAddress.current = null; };
  }, [addressState, addressPolicy]);
  const previousAddressOwner = useRef({ userId, mode: effectiveAddressMode, addressState });
  useLayoutEffect(() => {
    const previous = previousAddressOwner.current;
    if (previous.userId !== userId || previous.mode !== effectiveAddressMode) {
      previous.addressState?.clearCache();
    }
    previousAddressOwner.current = { userId, mode: effectiveAddressMode, addressState };
  }, [addressState, userId, effectiveAddressMode]);
  useEffect(() => {
    if (addressState?.isCurrent(addressPolicy)) return addressState.start();
  }, [addressState, addressPolicy]);
  const location = addressState?.location ?? baseLocation;
  const [initialUrl] = useState(() => (addressState ? addressState.read(addressPolicy) : baseLocation.read()) ?? '');
  const [scopeSelector] = useState(createScopeSelectorRequest);
  const [{ pageNavigation, paletteFocus, switcherFocus }] = useState(() => {
    const paletteFocus = createPaletteFocus({ cancel: () => pageNavigation.cancel(), notify: () => pageNavigation.notify() });
    // Reopening the switcher must not cancel an arrival that is still resolving: it keeps its title focus.
    const switcherFocus = createPaletteFocus({ cancel: () => {}, notify: () => pageNavigation.notify() });
    const pageNavigation = createPageNavigation(splitWindow(initialUrl, addressState !== undefined).url, () => paletteFocus.isBlocked() || switcherFocus.isBlocked(), href => addressState && addressStateReference(href) ? href : registry.canonicalHref(href));
    return { pageNavigation, paletteFocus, switcherFocus };
  });
  // Server preferences (opt-in): one controller per adapter / user / revision, so an old generation can never apply to a new one.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision` is a deliberate trigger: a server-side change starts a new generation
  const preferences = useMemo(() => (serverPreferences ? createPreferenceController({ adapter, userId }) : null), [serverPreferences, adapter, userId, revision]);
  useEffect(() => {
    if (!preferences) return;
    preferences.start();
    return () => preferences.stop();
  }, [preferences]);
  const wasHidden = useRef(false);
  const preferenceState = usePreferenceState(preferences, ['lastScope']);
  // Another tab of the account may have changed a list since this tab's snapshot (#2033): coming back to the tab re-reads the server once,
  // so the next change applies on top of the fresh value. A return through the back/forward cache also resumes table edits.
  useEffect(() => {
    if (document.visibilityState === 'hidden') wasHidden.current = true;
    let returnEvent: string | undefined;
    let returnTimer: number | undefined;
    const clearReturn = () => {
      window.clearTimeout(returnTimer);
      returnEvent = undefined;
    };
    const onVisible = (event: Event) => {
      if (document.visibilityState !== 'visible') {
        wasHidden.current = true;
        clearReturn();
        return;
      }
      if (wasHidden.current) {
        wasHidden.current = false;
        hierarchyRefresh.publish({ reason: 'tab-return' });
      }
      if (!preferences || (returnEvent !== undefined && returnEvent !== event.type)) return;
      // Paired notifications in the same turn describe one return. Mark it before any later edit can send.
      clearReturn();
      returnEvent = event.type;
      returnTimer = window.setTimeout(clearReturn, 0);
      preferences.refresh();
    };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) onVisible(event); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      clearReturn();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [hierarchyRefresh, preferences]);
  useEffect(() => onlineManager.subscribe(online => {
    if (online) hierarchyRefresh.publish({ reason: 'reconnect' });
  }), [hierarchyRefresh]);
  const localFavorites = useMemo(() => createPreferenceList<string>(serverPreferences ? [] : readPreference(`platform:favorites:${userId}`, decodeFavorites, [])), [userId, serverPreferences]);
  const favorites = useMemo(() => createFavoritesView(registry, localFavorites, preferences), [registry, localFavorites, preferences]);
  useInsertionEffect(() => favorites.connect(), [favorites]);
  const localRecent = useMemo(() => createPreferenceList<Recent>(serverPreferences ? [] : readPreference(`platform:recent:${userId}`, decodeRecent, [])), [userId, serverPreferences]);
  const [localLastScope, setLastScope] = useState<string | null>(() => serverPreferences ? null : readPreference(`platform:lastScope:${userId}`, decodeScopeId, null));
  const serverScope = preferences ? decodeScopeId(preferences.get('lastScope')) ?? null : null;
  const lastScope = preferences ? serverScope : localLastScope;
  // Tab-scoped usage session id (docs/05): sessionStorage, never localStorage — tabs must not share it.
  const [savedViewChanges] = useState(createSavedViewChanges);
  const [savedViewSupports] = useState(createSupportRegistry);
  const savedViewSlots = useMemo(() => createViewSlotStore(gen), [gen]);
  const openRecords = useOpenRecords(savedViews, userId);
  const [guard] = useState(createNavigationGuard);
  const [tabMemories] = useState(() => createTabMemory(guard));
  const tabGeneration = useMemo(() => ({ user: `${epoch}:${userId}`, session: `${epoch}:${userId}:${sessionEpoch}`, renewal: screenSessionGeneration }), [epoch, userId, sessionEpoch, screenSessionGeneration]);
  const tabMemory = useMemo(() => tabMemories.of(tabGeneration, { userId, openRecords, slots: savedViewSlots }), [tabMemories, tabGeneration, userId, openRecords, savedViewSlots]);
  useInsertionEffect(() => { tabMemories.serve(savedViews); }, [tabMemories, savedViews]);
  useLayoutEffect(() => tabMemories.attach(), [tabMemories, tabGeneration]);
  useLayoutEffect(() => { tabMemories.reconcile(); }, [tabMemories, savedViews]);
  // A new session generation never asks: a request still open for the old one is dropped (never confirmed).
  useEffect(() => { guard.dropRequest(); }, [guard, gen]);
  const [usageSessionId] = useState(() => {
    try {
      const existing = sessionStorage.getItem('platform:usageSession');
      if (existing) return existing;
      const next = crypto.randomUUID();
      sessionStorage.setItem('platform:usageSession', next);
      return next;
    } catch {
      fallbackUsageSession ??= `usage-${Math.random().toString(36).slice(2)}`;
      return fallbackUsageSession;
    }
  });
  // Per-user state is swapped in the same render the session changes, so no frame shows another user's lists.
  const [loadedFor, setLoadedFor] = useState(userId);
  if (loadedFor !== userId) {
    setLoadedFor(userId);
    if (!serverPreferences) {
      setLastScope(readPreference(`platform:lastScope:${userId}`, decodeScopeId, null));
    }
  }
  // Toast text and actions can carry private data (#2075). Reset during render so descendants never see the old session's entries.
  const [toastState, setToastState] = useState<ToastState>(() => ({ gen, entries: [] }));
  if (toastState.gen !== gen) setToastState({ gen, entries: [] });
  const { visible: admitted, overflowIds } = useMemo(() => admitToasts(toastState.entries), [toastState.entries]);
  const visible = useStable(admitted, sameItems);
  const toasts = useStable(toastState.gen === gen ? visible.map(entry => entry.toast) : NO_TOASTS, sameItems);
  const { open: paletteOpen, session: paletteSession, setOpen: setPaletteOpen } = useFocusGate(paletteFocus, session);
  const { open: switcherOpen, session: switcherSession, setOpen: setSwitcherOpen } = useFocusGate(switcherFocus, session);
  const toastId = useRef(1);

  // Arm timers in the visible commit. Publishing deadlines to React state from layout would also flush pending menu effects.
  const toastDeadlines = useRef(new Map<number, { clock: ToastClock; deadline: number }>());
  useLayoutEffect(() => {
    const previous = toastDeadlines.current;
    const active = new Map<number, { clock: ToastClock; deadline: number }>();
    toastDeadlines.current = active;
    if (toastState.gen !== gen || visible.length === 0) return;
    const now = performance.now();
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const { toast, clock } of visible) {
      if (clock?.phase !== 'ready') continue;
      const prior = previous.get(toast.id);
      const deadline = prior?.clock === clock ? prior.deadline : now + clock.remainingMs;
      active.set(toast.id, { clock, deadline });
      timers.push(setTimeout(() => {
        setToastState(state => {
          const current = state.entries.find(entry => entry.toast.id === toast.id)?.clock;
          return current === clock ? removeToast(state, toast.id) : state;
        });
      }, Math.max(0, deadline - now)));
    }
    return () => { for (const timer of timers) clearTimeout(timer); };
  }, [gen, toastState.gen, visible]);

  useEffect(() => {
    if (toastState.gen !== gen || overflowIds.size === 0) return;
    // Retire committed overflow by ID, even if React replays the queue with a different set of candidates.
    setToastState(state => {
      if (state.gen !== gen) return state;
      const entries = state.entries.filter(entry => !overflowIds.has(entry.toast.id));
      return entries.length === state.entries.length ? state : { ...state, entries };
    });
  }, [gen, toastState.gen, overflowIds]);

  useLayoutEffect(() => {
    revisions.state = 'active';
    return () => {
      revisions.state = 'suspended';
      queueMicrotask(() => { if (revisions.state === 'suspended') revisions.state = 'released'; });
    };
  }, [revisions]);
  // Generations the Provider committed and then replaced. One is retired in the Provider's own layout setup, after the descendants'
  // (old screens' cleanups, new screens' mount setups), so from then on a closure of it is refused; the new generation's mount toasts are not.
  // Generation strings never repeat (the adapter epoch and the revision only rise); the set grows by one per session change.
  const committedGen = useRef(gen);
  const retiredGens = useRef(new Set<string>());
  useLayoutEffect(() => {
    if (committedGen.current !== gen) retiredGens.current.add(committedGen.current);
    committedGen.current = gen;
  }, [gen]);
  useLayoutEffect(() => { writeAttempts.retainGeneration(gen); }, [writeAttempts, gen]);
  const [generationAuthority] = useState(() => ({ current: null as null | string }));
  const isCurrentGeneration = useCallback(() => generationAuthority.current === gen && revisions.get() === revision
    && adapter.session() === session, [generationAuthority, revisions, revision, gen, adapter, session]);
  const toast = useCallback((text: string, options: ToastOptions = {}) => {
    const { tone = 'info', detail, action, durationMs } = options;
    // The counter advances at the notice itself. During a swap commit the state guard also rejects adds from old layout cleanups.
    // A suspended adapter still accepts its current generation's calls during StrictMode replay.
    if (revisions.state === 'released' || revisions.get() !== revision || retiredGens.current.has(gen)) return -1;
    const id = toastId.current++;
    const duration = durationMs ?? (action ? Infinity : 5000);
    const entry: ToastEntry = {
      toast: { id, text, tone, ...(detail === undefined ? {} : { detail }), ...(action ? { action } : {}) },
      clock: Number.isFinite(duration) ? { phase: 'ready', remainingMs: duration } : null,
    };
    setToastState(state => state.gen === gen ? { ...state, entries: [...state.entries, entry] } : state);
    return id;
  }, [revisions, revision, gen]);
  const dismissToast = useCallback((id: number) => {
    setToastState(state => removeToast(state, id));
  }, []);
  const rewordToast = useCallback((id: number, text: string, detail?: string) => {
    setToastState(state => ({
      ...state,
      entries: state.entries.map(entry => entry.toast.id === id
        ? { ...entry, toast: { ...entry.toast, text, ...(detail === undefined ? {} : { detail }) } }
        : entry),
    }));
  }, []);
  const holdToast = useCallback((id: number, held: boolean) => {
    const now = performance.now();
    const active = toastDeadlines.current.get(id);
    setToastState(state => {
      const entry = state.entries.find(item => item.toast.id === id);
      const clock = entry?.clock;
      if (!clock || held === (clock.phase === 'held')) return state;
      const remainingMs = active?.clock === clock ? Math.max(0, active.deadline - now) : clock.remainingMs;
      const next: ToastEntry = { ...entry, clock: { phase: held ? 'held' : 'ready', remainingMs } };
      return { ...state, entries: state.entries.map(item => item === entry ? next : item) };
    });
  }, []);

  const failure = preferenceState.failure;
  // A bounded recovery trigger: the browser coming back online retries the failed step once per event (no timer, no loop). A permanent too-large import is not retried.
  useEffect(() => {
    if (failure === null || failure === 'import_too_large' || !preferences) return;
    const retry = () => preferences.retry();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [failure, preferences]);

  // Permission-visible menus grouped by their space; membership lives on the group, never the menu.
  const spaceMenus = useMemo(() => {
    const map = new Map<SpaceId, MenuEntry[]>();
    for (const space of registry.spaces) map.set(space.id, []);
    for (const m of registry.menus) {
      if (!menuPermissions(m).every(can)) continue;
      const space = registry.spaceOf(m);
      if (space === null) continue;
      const list = map.get(space.id);
      if (list) list.push(m);
    }
    return map;
  }, [registry, can]);
  const menusInSpace = useCallback((spaceId: SpaceId) => {
    const space = registry.spaces.find(s => s.id === spaceId);
    return space !== undefined && canEnter(space) ? spaceMenus.get(spaceId) ?? [] : [];
  }, [registry, canEnter, spaceMenus]);
  const accessibleSpaces = useMemo(
    () => registry.spaces.filter(s => canEnter(s) && (spaceMenus.get(s.id)?.length ?? 0) > 0),
    [registry, canEnter, spaceMenus],
  );
  const globalMenus = useMemo(
    () => registry.menus.filter(m => registry.spaceOf(m) === null && menuPermissions(m).every(can)),
    [registry, can],
  );

  // Browser-storage mode, a write that failed (quota, blocked): the edits not stored yet, and this tab's accumulated list. Refs: two actions may run before a render.
  const listsHeld = useRef<{ userId: string; favorites: HeldList<string>; recents: HeldList<Recent> }>({ userId, favorites: { memory: null, ops: [] }, recents: { memory: null, ops: [] } });
  const memoryLists = useCallback((owner: string) => {
    if (listsHeld.current.userId !== owner) listsHeld.current = { userId: owner, favorites: { memory: null, ops: [] }, recents: { memory: null, ops: [] } };
    return listsHeld.current;
  }, []);
  const toggleFavorite = useCallback((menuId: string) => {
    const flip = (list: string[], id: string) => flipFavorite(favoritesWithSuccessors(registry, list), id);
    if (preferences) {
      preferences.update('favorites', current => flip(decodeFavorites(current) ?? [], menuId));
      return;
    }
    // Browser-storage mode: on top of the stored list (another tab may have changed it, #2033), this tab's list only when storage has none.
    const held = memoryLists(userId).favorites;
    const next = editStoredList(`platform:favorites:${userId}`, decodeFavorites, held, held.memory ?? localFavorites.get(), flip, menuId);
    localFavorites.set(next);
  }, [userId, preferences, localFavorites, memoryLists, registry]);

  // `readRecent` reads this ref: it follows the state in a layout effect and at once in `recordVisit` (never written during render).
  const recentRef = useRef<Recent[]>([]);
  const readRecent = useCallback((): readonly Recent[] => recentRef.current, []);
  const recordVisit = useCallback((menuId: string, url: string) => {
    const visit: Recent = { menuId, url: stripDetailExpansion(stripReturnToFromUrl(url)), at: Date.now() };
    const merge = (list: Recent[], v: Recent) => mergeVisit(recentWithSuccessors(registry, list), v);
    if (preferences) {
      const apply = (current: JsonValue | undefined): JsonValue => merge(decodeRecent(current) ?? [], visit);
      // Entering a menu saves at once; URL changes inside the same menu are saved once after a pause (#1671).
      // Before readiness, queue on the account lane so visits survive a controller replacement and retry failed reads.
      if (preferences.state().status === 'ready' && decodeRecent(preferences.get('recents'))?.[0]?.menuId === menuId) preferences.hold('recents', apply, RECENT_WRITE_DELAY_MS);
      else preferences.update('recents', apply);
      recentRef.current = recentWithSuccessors(registry, decodeRecent(preferences.get('recents')) ?? []);
      return;
    }
    // On top of the stored list, as for favorites (#2033).
    const held = memoryLists(userId).recents;
    const next = editStoredList(`platform:recent:${userId}`, decodeRecent, held, recentRef.current, merge, visit);
    recentRef.current = next;
    localRecent.set(next);
  }, [userId, preferences, memoryLists, registry, localRecent]);
  const rememberScope = useCallback((scopeId: string) => {
    if (preferences) { preferences.set('lastScope', scopeId); return; }
    setLastScope(scopeId);
    writePreference(`platform:lastScope:${userId}`, scopeId);
  }, [userId, preferences]);
  // Latest session user id, readable from a usage effect's cleanup at call time: a role switch
  // re-renders before the previous effect's cleanup runs, so the closure's own userId is stale there.
  const userIdRef = useRef(userId);
  const usageNav = useRef<UsageNavTrail>({ user: userId, via: null, seen: false, prev: null });
  // A layout effect: it must be current before the previous usage effect's passive cleanup reads it on a role switch.
  useLayoutEffect(() => {
    userIdRef.current = userId;
    // The identity boundary: a new session user starts the navigation trail over before any of their marks arrive.
    if (usageNav.current.user !== userId) usageNav.current = { user: userId, via: null, seen: false, prev: null };
  });

  const absoluteUrl = useCallback((next: string) => location.absoluteUrl(next), [location]);
  const defaultRangeTo = adapter.defaultRangeTo();

  const homeTodo = slots.homeTodo ?? null;
  // One identity per store, so a menu's people search does not run again on unrelated platform changes.
  const searchPeople = useMemo((): PeopleSearch | undefined => savedViews && ((...args) => savedViews.searchPeople(...args)), [savedViews]);
  const value = useMemo((): AppValue => ({
    pub: {
      registry, adapter, location, absoluteUrl, equipmentAxes, queryHistoryStore: queryHistory, savedViewStore: savedViews, searchPeople, shareSnapshotStore: shareSnapshots,
      addressStateMode: addressState !== undefined, ...(addressState && { ensureAddressStored: addressState.ensureAddressStored }),
      session, user, revision, isCurrentGeneration, refreshEpochs, writeAttempts, can, canOpen, globalMenus, menusInSpace, accessibleSpaces, lastScope, toggleFavorite, readRecent,
      toast, dismissToast, holdToast, defaultRangeTo, slots, homeTodo, setPaletteOpen, setSwitcherOpen, scopeSelector,
    },
    internal: { downloadAhead, mainTabs, favorites, sessionDrafts, currentRevision: revisions.get, selectionPortCache, queryEngine, registerIsolatedReadClient, hierarchyRefresh, screenSessionGeneration, usageSessionId, savedViewChanges, savedViewSupports, savedViewSlots, openRecords, userIdRef, usageNav, mainNavigation: pageNavigation, guard, tabMemory, tabWork: tabMemory.work, initialUrl, addressState, addressPolicy, recordVisit, rememberScope, spaceIdMigrations },
  }), [registry, adapter, location, absoluteUrl, equipmentAxes, queryHistory, savedViews, searchPeople, shareSnapshots, session, user, revision, isCurrentGeneration, refreshEpochs, writeAttempts, can, canOpen, globalMenus, menusInSpace, accessibleSpaces, lastScope, favorites, toggleFavorite, readRecent,
    toast, dismissToast, holdToast, defaultRangeTo, slots, homeTodo, setPaletteOpen, setSwitcherOpen, scopeSelector, revisions, selectionPortCache, queryEngine, registerIsolatedReadClient, hierarchyRefresh, screenSessionGeneration, sessionDrafts, usageSessionId, savedViewChanges, savedViewSupports, savedViewSlots, openRecords, userIdRef, usageNav, pageNavigation, guard, tabMemory, initialUrl, addressState, addressPolicy, recordVisit, rememberScope, spaceIdMigrations, downloadAhead, mainTabs]);
  const overlay = useMemo((): OverlayState => ({ paletteOpen, paletteSession, switcherOpen, switcherSession }), [paletteOpen, paletteSession, switcherOpen, switcherSession]);
  return (
    <AppContext.Provider value={value}>
      {/* Replace the session authority and tab generation before layout cleanups in its subtree. */}
      <CommitGeneration authority={generationAuthority} generation={gen} tabMemories={tabMemories} tabGeneration={tabGeneration} />
      <ToastsContext.Provider value={toasts}>
        <OverlayContext.Provider value={overlay}>
          <RecentVisits local={localRecent} preferences={preferences} registry={registry} recentRef={recentRef}>
            <PreferenceContext.Provider value={preferences}>
              {preferences ? <ServerLanguage><MainScreenProvider app={value}>{children}</MainScreenProvider><PreferenceNotices preferences={preferences} toast={toast} reword={rewordToast} /></ServerLanguage> : <MainScreenProvider app={value}>{children}</MainScreenProvider>}
            </PreferenceContext.Provider>
          </RecentVisits>
        </OverlayContext.Provider>
      </ToastsContext.Provider>
    </AppContext.Provider>
  );
}
