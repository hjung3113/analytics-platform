import { stripDetailExpansion } from '../links/detail-expansion';
import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortCache } from '../scope/selection-port-cache';
import { createScopeSelectorRequest } from '../scope/scopeSelectorRequest';
import { addressPath, addressStateReference, createAddressStateLocation, type AddressStatePolicy } from '../context/address-state-location';
import { createBrowserLocation, type PlatformLocation } from '../context/location';
import { createPaletteFocus, useFocusGate } from '../context/paletteFocus';
import { createPageNavigation } from '../context/pageNavigation';
import type { MenuEntry, Registry } from '../registry/registry';
import { stripReturnToFromUrl } from '../links/return-to';
import { createSavedViewChanges } from '../saved-view/my-menus';
import { createRefreshEpochs } from '../query/refresh-epochs';
import { commitQueryEngine, createQueryClient, createQueryEngine, invalidateEndpoints, startQueryEngine } from '../query/query-engine';
import { CUSTOM_GROUP_AXIS, menuPermissions, type AddressMode, type AddressStateStore, type EquipmentAxisDescriptor, type JsonValue, type ModuleScopedId, type PeopleSearch, type Permission, type PlatformAdapter, type QueryHistoryStore, type SavedViewStore, type ShareSnapshotStore, type SpaceDef, type SpaceId } from '@ap/contracts';
import type { PlatformSlots, Recent, Toast, ToastOptions } from './types';
import { PreferenceContext, usePreferenceState } from './preferenceContext';
import { createPreferenceController } from './preferenceController';
import { sameItems, useStable } from '../stable';
import { ServerLanguage, textFor } from '../i18n';
import { decodeFavorites, decodeRecent, decodeScopeId, readPreference, readStoredPreference, writePreference } from './preferences';
import { favoritesWithSuccessors, recentWithSuccessors } from './retiredMenus';
import { AppContext, OverlayContext, RecentContext, ToastsContext, type AppValue, type OverlayState, type UsageNavTrail } from './contexts';
import { MainScreenProvider } from './MainScreenProvider';
import { createSessionDraftStore } from './sessionDraft';
import { createNavigationGuard } from './navigationGuard';
import { createSupportRegistry } from '../saved-view/useSavedViewSupport';
import { createViewSlotStore } from '../saved-view/table-slots';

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
const NO_TOASTS: readonly Toast[] = [];
/** The toast list carries the generation it belongs to; an update issued by another generation is a no-op. */
type ToastList = { gen: string; list: readonly Toast[] };
const withoutToast = (id: number) => (held: ToastList): ToastList => held.list.some(t => t.id === id) ? { gen: held.gen, list: held.list.filter(t => t.id !== id) } : held;

/** Fallback tab-session id when sessionStorage is unavailable (privacy mode, tests). One per JS runtime. */
let fallbackUsageSession: string | null = null;
export function PlatformProvider({ adapter, registry, location: baseLocation = browserLocation, slots = NO_SLOTS, equipmentAxes = NO_EQUIPMENT_AXES, queryHistory, savedViews, shareSnapshots, addressMode = 'v1', addressStates, spaceIdMigrations, serverPreferences = false, children }: { addressMode?: AddressMode; addressStates?: AddressStateStore; serverPreferences?: boolean; spaceIdMigrations?: Readonly<Record<string, string>>; queryHistory?: QueryHistoryStore; savedViews?: SavedViewStore; shareSnapshots?: ShareSnapshotStore; equipmentAxes?: readonly EquipmentAxisDescriptor[]; location?: PlatformLocation; adapter: PlatformAdapter; registry: Registry; slots?: PlatformSlots; children: ReactNode }) {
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
  const [{ refreshEpochs, queryClient }] = useState(() => {
    const queryClient = createQueryClient();
    return { queryClient, refreshEpochs: createRefreshEpochs(ids => invalidateEndpoints(queryClient, ids)) };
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
  // A global utility menu skips space entry; a space menu still has to pass it.
  const enters = useCallback((menu: MenuEntry) => {
    const space = registry.spaceOf(menu);
    return space === null || canEnter(space);
  }, [registry, canEnter]);
  // An unregistered id is not openable (06 §22, ADR-0158): `false`, never a throw.
  const canOpen = useCallback((menuId: string) => {
    if (!registry.has(menuId)) return false;
    const menu = menuById(menuId);
    return menuPermissions(menu).every(can) && enters(menu);
  }, [registry, menuById, can, enters]);

  const addressPolicy = useMemo<AddressStatePolicy>(() => ({
    userId,
    canStore: href => {
      const route = registry.matchRoute(addressPath(href));
      return route !== null && canOpen(route.menu.id);
    },
    samePath: (a, b) => addressPath(registry.canonicalHref(a)) === addressPath(registry.canonicalHref(b)),
    isCurrent: () => revisions.get() === revision && adapter.session() === session,
  }), [registry, canOpen, userId, revisions, revision, adapter, session]);
  const deployment = baseLocation.absoluteUrl('/');
  const committedAddress = useRef<{ state: ReturnType<typeof createAddressStateLocation>; policy: AddressStatePolicy } | null>(null);
  const addressState = useMemo(() => {
    if (effectiveAddressMode !== 'state' || !addressStates) return undefined;
    const state: ReturnType<typeof createAddressStateLocation> = createAddressStateLocation({
      location: baseLocation, store: addressStates, userId, deployment,
      getPolicy: () => {
        const committed = committedAddress.current;
        return committed?.state === state ? committed.policy : undefined;
      },
    });
    return state;
  }, [effectiveAddressMode, addressStates, baseLocation, userId, deployment]);
  // Layout effects in children can read and write addresses. Publish their policy before any layout setup.
  useInsertionEffect(() => {
    committedAddress.current = addressState ? { state: addressState, policy: addressPolicy } : null;
    return () => { committedAddress.current = null; };
  }, [addressState, addressPolicy]);
  const previousAddressOwner = useRef({ userId, deployment, mode: effectiveAddressMode, addressState });
  useLayoutEffect(() => {
    const previous = previousAddressOwner.current;
    if (previous.userId !== userId || previous.deployment !== deployment || previous.mode !== effectiveAddressMode) {
      previous.addressState?.clearCache();
    }
    previousAddressOwner.current = { userId, deployment, mode: effectiveAddressMode, addressState };
  }, [addressState, deployment, userId, effectiveAddressMode]);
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
    const pageNavigation = createPageNavigation(initialUrl, () => paletteFocus.isBlocked() || switcherFocus.isBlocked(), href => addressState && addressStateReference(href) ? href : registry.canonicalHref(href));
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
  const preferenceState = usePreferenceState(preferences);
  // Another tab of the account may have changed a list since this tab's snapshot (#2033): coming back to the tab re-reads the server once,
  // so the next change applies on top of the fresh value. The controller skips the read while any edit of this account is pending or in flight.
  useEffect(() => {
    if (!preferences) return;
    const onVisible = () => { if (document.visibilityState === 'visible') preferences.refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible); };
  }, [preferences]);
  const [localFavorites, setFavorites] = useState<string[]>(() => serverPreferences ? [] : readPreference(`platform:favorites:${userId}`, decodeFavorites, []));
  const [localRecent, setRecent] = useState<Recent[]>(() => serverPreferences ? [] : readPreference(`platform:recent:${userId}`, decodeRecent, []));
  const [localLastScope, setLastScope] = useState<string | null>(() => serverPreferences ? null : readPreference(`platform:lastScope:${userId}`, decodeScopeId, null));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `preferenceState.version` is the trigger: the controller is read through it
  const decodedFavorites = useMemo(() => preferences ? decodeFavorites(preferences.get('favorites')) ?? [] : null, [preferences, preferenceState.version]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- same trigger
  const decodedRecent = useMemo(() => preferences ? decodeRecent(preferences.get('recents')) ?? [] : null, [preferences, preferenceState.version]);
  // Decoding builds new arrays on every controller notice; equal content keeps one identity so `usePlatform()` consumers are not woken (#1671).
  const serverFavorites = useStable(decodedFavorites, (held, next) => held === null || next === null ? held === next : sameItems(held, next));
  const serverRecent = useStable(decodedRecent, (held, next) => held === null || next === null ? held === next : held.length === next.length && held.every((r, i) => {
    const other = next[i];
    if (other === undefined) throw new Error('Equal-length recent lists must have matching entries');
    return r.menuId === other.menuId && r.url === other.url && r.at === other.at;
  }));
  const serverScope = preferences ? decodeScopeId(preferences.get('lastScope')) ?? null : null;
  // Server mode: a favorite toggled before the account's list is known is an ordered edit on the account lane of the controller (it survives a controller replacement of the same account) and is applied to the delivered list.
  // A stored retired menu id reads as its successor (#2330); the stored list is rewritten at the next edit.
  // A hidden menu (`navHidden`) stored before it was hidden is not offered (#3689): filtered here only. The stored list keeps the id, so the
  // preference survives a later unhide, and an id the Registry does not know stays as is.
  const favorites = useMemo(
    () => favoritesWithSuccessors(registry, serverFavorites ?? localFavorites).filter(id => !(registry.has(id) && registry.menuById(id).navHidden)),
    [registry, serverFavorites, localFavorites],
  );
  const recent = useMemo(() => recentWithSuccessors(registry, serverRecent ?? localRecent), [registry, serverRecent, localRecent]);
  const lastScope = preferences ? serverScope : localLastScope;
  // Tab-scoped usage session id (docs/05): sessionStorage, never localStorage — tabs must not share it.
  const [savedViewChanges] = useState(createSavedViewChanges);
  const [savedViewSupports] = useState(createSupportRegistry);
  const savedViewSlots = useMemo(() => createViewSlotStore(gen), [gen]);
  const [guard] = useState(createNavigationGuard);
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
      setFavorites(readPreference(`platform:favorites:${userId}`, decodeFavorites, []));
      setRecent(readPreference(`platform:recent:${userId}`, decodeRecent, []));
      setLastScope(readPreference(`platform:lastScope:${userId}`, decodeScopeId, null));
    }
  }
  // Toasts belong to one session generation (#2075): a toast can name the previous user's data (a private view name), so a new
  // generation drops the list (and with it every action) in the same render; their timers are retired in the layout effect below.
  // The list is tagged with its generation and every update with the generation that issued it: an old screen's layout cleanup runs in
  // the swap commit after this render, and its update must not land in the new list. Only the current generation's list is exposed.
  const [toastList, setToastList] = useState<ToastList>(() => ({ gen, list: NO_TOASTS }));
  if (toastList.gen !== gen) setToastList({ gen, list: NO_TOASTS });
  const toasts = toastList.gen === gen ? toastList.list : NO_TOASTS;
  const { open: paletteOpen, session: paletteSession, setOpen: setPaletteOpen } = useFocusGate(paletteFocus, session);
  const { open: switcherOpen, session: switcherSession, setOpen: setSwitcherOpen } = useFocusGate(switcherFocus, session);
  const toastId = useRef(1);

  // An auto-dismiss timer can outlive the provider (an unmount, a torn-down test DOM); it must not set state then.
  // A mounted flag, not clearTimeout in the cleanup: StrictMode's fake unmount would cancel the dismissal of a
  // toast raised during mount, and that toast would never close.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const durations = useRef(new Map<number, number>());
  // The generation each live toast was raised in; a toast of another generation has its timer and duration retired.
  const toastOwners = useRef(new Map<number, string>());
  const armToast = useCallback((id: number) => {
    clearTimeout(timers.current.get(id));
    // An action toast without an explicit durationMs has no timer (Infinity): it stays until acted on or dismissed (06 Toast).
    if (!Number.isFinite(durations.current.get(id))) return;
    timers.current.set(id, setTimeout(() => {
      timers.current.delete(id);
      durations.current.delete(id);
      toastOwners.current.delete(id);
      if (mounted.current) setToastList(withoutToast(id));
    }, durations.current.get(id)));
  }, []);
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
    for (const [id, owner] of toastOwners.current) {
      if (owner === gen) continue;
      clearTimeout(timers.current.get(id));
      timers.current.delete(id);
      durations.current.delete(id);
      toastOwners.current.delete(id);
    }
  }, [gen]);
  const isCurrentGeneration = useCallback(() => revisions.state === 'active' && revisions.get() === revision
    && !retiredGens.current.has(gen) && adapter.session() === session, [revisions, revision, gen, adapter, session]);
  // The cap is two. A toast retires (timer, duration, owner) with the commit that evicts it, not with the call that raised its
  // successor: raised inside a transition that suspends, the third toast is not on screen yet and the first still is, with its timer.
  // Toast ids only rise, so a duration key older than the newest committed toast of its list is the one that commit dropped.
  useLayoutEffect(() => {
    const newest = toasts[toasts.length - 1]?.id;
    if (newest === undefined) return;
    const shown = new Set(toasts.map(toast => toast.id));
    for (const old of durations.current.keys()) {
      if (old >= newest || shown.has(old)) continue;
      clearTimeout(timers.current.get(old));
      timers.current.delete(old);
      durations.current.delete(old);
      toastOwners.current.delete(old);
    }
  }, [toasts]);
  const toast = useCallback((text: string, options: ToastOptions = {}) => {
    const { tone = 'info', detail, action, durationMs } = options;
    // A call from an older generation (a callback that resolved after a session change notice or an adapter swap) shows nothing: the
    // counter moves at the notice itself, before any re-render, so even a call in the same task as the notice is refused. The id is never live.
    // A suspended adapter (StrictMode replay) still takes calls of its current generation; inside the swap commit, before the Provider's
    // setup, an old call is taken but its list update is a no-op on the new list and its timer is retired with the old generation.
    if (revisions.state === 'released' || revisions.get() !== revision || retiredGens.current.has(gen)) return -1;
    const id = toastId.current++;
    toastOwners.current.set(id, gen);
    const entry: Toast = { id, text, tone, ...(detail === undefined ? {} : { detail }), ...(action ? { action } : {}) };
    // Live ids are the duration keys (set here, deleted on expiry, dismiss or committed eviction).
    setToastList(held => held.gen === gen ? { gen, list: [...held.list.slice(-1), entry] } : held);
    // An action toast stays by default: the user has to reach and read it first (06 Toast paragraph).
    durations.current.set(id, durationMs ?? (action ? Infinity : 5000));
    armToast(id);
    return id;
  }, [armToast, revisions, revision, gen]);
  const dismissToast = useCallback((id: number) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    durations.current.delete(id);
    toastOwners.current.delete(id);
    setToastList(withoutToast(id));
  }, []);
  const holdToast = useCallback((id: number, held: boolean) => {
    if (held) { clearTimeout(timers.current.get(id)); timers.current.delete(id); }
    else if (durations.current.has(id)) armToast(id);
  }, [armToast]);

  // A failed read / import / write keeps the local data and the pending intent; the person is told once per failure.
  const failure = preferenceState.failure;
  useEffect(() => {
    if (failure !== null && preferences) toast(textFor('preferencesUnsaved', preferences.get('lang') === 'en' ? 'en' : 'ko'), { tone: 'warning' });
  }, [failure, preferences, toast]);
  const partialImport = preferenceState.partialImport;
  useEffect(() => {
    if (partialImport && preferences) toast(textFor('preferencesPartialImport', preferences.get('lang') === 'en' ? 'en' : 'ko'), { tone: 'warning' });
  }, [partialImport, preferences, toast]);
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
    const next = editStoredList(`platform:favorites:${userId}`, decodeFavorites, held, held.memory ?? localFavorites, flip, menuId);
    setFavorites(next);
  }, [userId, preferences, localFavorites, memoryLists, registry]);

  // `readRecent` reads this ref: it follows the state in a layout effect and at once in `recordVisit` (never written during render).
  const recentRef = useRef(recent);
  useLayoutEffect(() => { recentRef.current = recent; }, [recent]);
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
    setRecent(next);
  }, [userId, preferences, memoryLists, registry]);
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
  const searchPeople = useMemo((): PeopleSearch | undefined => savedViews && ((query, signal) => savedViews.searchPeople(query, signal)), [savedViews]);
  const value = useMemo((): AppValue => ({
    pub: {
      registry, adapter, location, absoluteUrl, equipmentAxes, queryHistoryStore: queryHistory, savedViewStore: savedViews, searchPeople, shareSnapshotStore: shareSnapshots,
      addressStateMode: addressState !== undefined, ...(addressState && { ensureAddressStored: addressState.ensureAddressStored }),
      session, user, revision, isCurrentGeneration, refreshEpochs, can, canOpen, globalMenus, menusInSpace, accessibleSpaces, lastScope, favorites, toggleFavorite, readRecent,
      toast, dismissToast, holdToast, defaultRangeTo, slots, homeTodo, setPaletteOpen, setSwitcherOpen, scopeSelector,
    },
    internal: { sessionDrafts, currentRevision: revisions.get, selectionPortCache, queryEngine, screenSessionGeneration, enters, usageSessionId, savedViewChanges, savedViewSupports, savedViewSlots, userIdRef, usageNav, mainNavigation: pageNavigation, guard, initialUrl, addressState, addressPolicy, recordVisit, rememberScope, spaceIdMigrations },
  }), [registry, adapter, location, absoluteUrl, equipmentAxes, queryHistory, savedViews, searchPeople, shareSnapshots, session, user, revision, isCurrentGeneration, refreshEpochs, can, canOpen, globalMenus, menusInSpace, accessibleSpaces, lastScope, favorites, toggleFavorite, readRecent,
    toast, dismissToast, holdToast, defaultRangeTo, slots, homeTodo, setPaletteOpen, setSwitcherOpen, scopeSelector, revisions, selectionPortCache, queryEngine, screenSessionGeneration, sessionDrafts, enters, usageSessionId, savedViewChanges, savedViewSupports, savedViewSlots, userIdRef, usageNav, pageNavigation, guard, initialUrl, addressState, addressPolicy, recordVisit, rememberScope, spaceIdMigrations]);
  const overlay = useMemo((): OverlayState => ({ paletteOpen, paletteSession, switcherOpen, switcherSession }), [paletteOpen, paletteSession, switcherOpen, switcherSession]);
  return (
    <AppContext.Provider value={value}>
      <ToastsContext.Provider value={toasts}>
        <OverlayContext.Provider value={overlay}>
          <RecentContext.Provider value={recent}>
            <PreferenceContext.Provider value={preferences}>
              {preferences ? <ServerLanguage><MainScreenProvider app={value}>{children}</MainScreenProvider></ServerLanguage> : <MainScreenProvider app={value}>{children}</MainScreenProvider>}
            </PreferenceContext.Provider>
          </RecentContext.Provider>
        </OverlayContext.Provider>
      </ToastsContext.Provider>
    </AppContext.Provider>
  );
}
