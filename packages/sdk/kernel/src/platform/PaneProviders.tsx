import { PlatformSubscriptionSource, useMainBound } from './subscriptions';
import { createContext, useCallback, useContext, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createAnalysisSelectionAvailability } from '../context/analysisSelectionAvailability';
import { ContractError, parseQuery } from '@ap/contracts';
import { hasDotSegment, isAppPath } from '../context/location';
import { createPageNavigation } from '../context/pageNavigation';
import { paneHref } from '../context/paneContext';
import { createDraftStore, draftConditions, type DraftStore } from '../query/draft-state';
import type { RecentScreensStore } from '../context/recentScreens';
import { enterPane } from '../links/detail-expansion';
import { withPagePreset } from '../registry/registry';
import { keepCarried, resolvePlace, routeKey } from './tab-stamp';
import { useTabKey } from './useMainTab';
import { AppContext, MainTabContext, SideRecordContext, SideScreenContext, type CommitOptions, type PaneWriteKind, type ScreenNavigationOptions, type ScreenSource } from './contexts';
import { useControlledScreen } from './useScreenState';
import { useControlledEntry, type AddressEntry } from './visit';

/** One analysis-board pane's screen (ADR-0049). `query` is `buildQuery(global, page, extras)` of that pane, with its leading `?` (or empty). */
export type PaneScreen = {
  menuId: string; params: Record<string, string>; query: string;
  /** Only on the screen beside the first one («옆에 열기»): its period is a range selected in `menuId`, opened over the period `before`. */
  carried?: CarriedPeriod;
  /** The record place an entry or tab list names for a side screen. */
  home?: { tab: string; side: string | null };
};
export type CarriedPeriod = { menuId: string; before: { from: string | null; to: string | null } };

type PaneStores = { draft: DraftStore; draftVisitKey: symbol; availability: ReturnType<typeof createAnalysisSelectionAvailability> };
/** Navigation options that act only on the main screen: its history entry, address fragment, leave guard and usage trail. */
type MainOnlyOption = 'keepFragment' | 'via' | 'carryProof' | 'guard' | 'restoreHidden';
/** Every other option has to be named where a pane writes its own route, so one that is dropped, or a new one, fails the typecheck. */
type PaneWriteOptions = { [K in Exclude<keyof ScreenNavigationOptions, 'replace' | MainOnlyOption>]-?: ScreenNavigationOptions[K] | undefined };
const PaneStoresContext = createContext<ReadonlyMap<string, PaneStores> | null>(null);

/** Owns drafts and selection availability for each logical pane across body/editor mounts. */
export function PaneQueryDraftProvider({ screens, children }: { screens: Readonly<Record<string, PaneScreen | null>>; children: ReactNode }) {
  const app = useContext(AppContext);
  if (!app) throw new Error('PaneQueryDraftProvider outside PlatformProvider');
  const { adapter, session, revision, registry } = app.pub;
  const identity = JSON.stringify(Object.entries(screens).flatMap(([id, screen]) =>
    screen ? [[id, JSON.stringify([screen.menuId, screen.params]), new URLSearchParams(screen.query).get('scopeId')]] : []));
  const [owned, setOwned] = useState(() => ({
    identity: '[]', adapter, session, revision, registry, stores: new Map<string, PaneStores>(),
  }));
  let stores = owned.stores;
  const sameGeneration = owned.adapter === adapter && owned.session === session && owned.revision === revision && owned.registry === registry;
  if (owned.identity !== identity || !sameGeneration) {
    type Identity = [id: string, route: string, scope: string | null];
    const previous = JSON.parse(owned.identity) as Identity[];
    stores = new Map((JSON.parse(identity) as Identity[]).map(([id, route, scope]) => {
      const old = previous.find(([key]) => key === id);
      const retained = old?.[1] === route ? owned.stores.get(id) : undefined;
      return [id, {
        draft: (owned.session === session ? retained?.draft : undefined) ?? createDraftStore(),
        // The pane and its editor draw one logical visit, even when the editor remounts.
        draftVisitKey: (owned.session === session && old?.[2] === scope ? retained?.draftVisitKey : undefined) ?? Symbol(),
        availability: (sameGeneration && old?.[2] === scope ? retained?.availability : undefined) ?? createAnalysisSelectionAvailability(),
      }];
    }));
    setOwned({ identity, adapter, session, revision, registry, stores });
  }
  return <PaneStoresContext.Provider value={stores}>{children}</PaneStoresContext.Provider>;
}

/**
 * Gives its subtree a screen of its own: `usePlatform()` there reads this pane's route, Context, page state, Scope and links, while
 * app-wide state and the shell (outside the pane) keep following the main screen. Preconditions (the caller owns them, #497):
 * `screen.menuId` is a registered menu and `screen.params` holds every route param, so that `pathFor(menu, params)` matches the same
 * menu and params again — validate saved screens before mounting. A denied or board-disabled registered menu is not an input
 * failure: it renders the pane-local gates. A malformed `query` is a contract error shown inside the pane, never thrown.
 * Writes (`setGlobal`, `setPage`, `resetContext`, drill, the default-period and metric-version materialization) call
 * `onChange(next, how)` with the pane's own next screen and never touch the URL. `onChange` is a controlled callback: it may
 * apply `next` later and its identity may change every render. Navigation (`navigate`, `PlatformLink`, return links) to another
 * menu with `features.board` that the user can open is `onChange(..., 'push')`; any other destination is `onLeave(href)`.
 */
export function PaneScreenProvider({ onChange, ...pane }: Omit<PaneProps, 'write' | 'readLive' | 'recentStore'> & { onChange: (next: PaneScreen, how: 'push' | 'replace') => void }) {
  const latest = useRef(onChange);
  useInsertionEffect(() => { latest.current = onChange; }, [onChange]);
  // The parent applies a proposal when it wants to, so the pane is done once it is sent.
  const write = useCallback<PaneWrite>((next, how, { run, admit, onWritten }) => {
    if (run && !run()) return false;
    admit();
    latest.current(next, how);
    onWritten?.();
    return true;
  }, []);
  return <PaneScreenBody {...pane} write={write} />;
}

const noSubscribe = () => () => {};

/**
 * The screen beside the main screen's first one (ADR-0190): a pane whose screen lives in the history entry. A write is one Back step at
 * the same address, or a replace. Unlike a board pane, a write that would drop unsaved input waits for the person's answer. Draws nothing
 * while no screen is beside, and throws without `mainTabs`. The caller admits `useMainTab().side` first, under the preconditions of `PaneScreenProvider`. `onLeave` gets
 * a destination that cannot be drawn in a pane; it answers `false` when the host did not go there, and the link then reports no move.
 */
export function SideScreenProvider({ side: sideProp, paneLabel, onLeave, children }: { side?: string; paneLabel?: string; onLeave: (href: string) => unknown; children: ReactNode }) {
  const tabs = useContext(MainTabContext);
  const screenKey = useTabKey();
  const item = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, () => {
    if (!tabs) return null;
    const list = tabs.sides();
    return sideProp === undefined ? list[0] ?? null : list.find(entry => entry.id === sideProp) ?? null;
  });
  const sideId = item?.id ?? null;
  const side = item?.screen ?? null;
  const route = side && routeKey(side);
  const homeTab = side?.home?.tab;
  const homeSide = side?.home?.side;
  // A writer of this pane belongs to the tab, side id, menu and path values it was drawn for; conditions and Scope are what it writes.
  const readLive = useCallback(() => {
    if (sideId === null || tabs?.screenKey() !== screenKey) return null;
    const shown = tabs.sides().find(entry => entry.id === sideId)?.screen ?? null;
    return shown && routeKey(shown) === route && shown.home?.tab === homeTab && shown.home?.side === homeSide ? shown : null;
  }, [tabs, screenKey, sideId, route, homeTab, homeSide]);
  const write = useCallback<PaneWrite>((next, how, { kind, amends, run, admit, onWritten }) => (sideId === null ? false : tabs?.writeSide(screenKey, { do: 'edit', id: sideId, screen: keepCarried(next, readLive()) }, {
    replace: how === 'replace', kind, amends, run, authority: () => readLive() !== null, onWritten: () => { admit(); onWritten?.(); },
  }) ?? false), [tabs, screenKey, sideId, readLive]);
  const homeKey = homeTab === undefined ? undefined : tabs?.keyOf(homeTab);
  const record = useMemo(() => homeKey !== undefined && homeSide !== undefined
    ? resolvePlace(homeKey, homeSide) : null, [homeKey, homeSide]);
  if (!tabs) throw new Error('SideScreenProvider needs a PlatformProvider with mainTabs');
  if (!side || sideId === null) return null;
  const recentPlace = record ?? resolvePlace(screenKey, sideId);
  const paneId = sideId === 'side' ? `side:${screenKey}` : `side:${screenKey}:${sideId}`;
  return <SideScreenContext.Provider value={sideId}>
    <SideRecordContext.Provider value={record}>
      <PaneScreenBody key={record ? JSON.stringify([paneId, record.tab, record.place, route]) : paneId} paneId={paneId} paneLabel={paneLabel} screen={side} record={record ?? undefined} write={write} readLive={readLive} recentStore={tabs.sideRecent(recentPlace.tab, recentPlace.place)} onLeave={onLeave}>{children}</PaneScreenBody>
    </SideRecordContext.Provider>
  </SideScreenContext.Provider>;
}

/** `admit` records the accepted proposal in the pane and runs once: before a parent gets it, or after the history write. False: nothing was written now. */
type PaneWrite = (next: PaneScreen, how: 'push' | 'replace', step: {
  kind: PaneWriteKind; amends?: boolean; run?: () => boolean; admit: () => void; onWritten?: () => void;
}) => boolean;
type PaneProps = {
  paneId: string; /** Caption for a detail panel opened from this pane (`칸 2 · 메뉴`); read back as `usePlatform().paneLabel`. */ paneLabel?: string; screen: PaneScreen; write: PaneWrite; onLeave: (href: string) => unknown;
  /** What is shown at the time of the call, null once this pane's screen is not. Absent, the pane keeps its unanswered proposals itself. */
  readLive?: () => PaneScreen | null;
  record?: ReturnType<typeof resolvePlace>;
  /** The record of what was seen here; a board pane keeps none. */
  recentStore?: RecentScreensStore;
  /** Default true. Pass false when the host already counts this pane's stay. */
  countUsage?: boolean;
  children: ReactNode;
};

function PaneScreenBody({ paneId, paneLabel, screen, write, readLive, record, recentStore, onLeave, countUsage = true, children }: PaneProps) {
  const app = useContext(AppContext);
  const main = useMainBound();
  const stores = useContext(PaneStoresContext)?.get(paneId);
  if (!app || !main) throw new Error('PaneScreenProvider outside PlatformProvider');
  const { registry, canOpen, isCurrentGeneration } = app.pub;
  const url = paneHref(registry, screen);
  // This body is keyed by the drawing's route and home. Address edits stay in its chosen store.
  const tabDrafts = app.internal.tabMemory.drafts;
  const chooseDraft = () => {
    if (record?.place !== 'main') return undefined;
    const menu = registry.menuById(screen.menuId);
    if (menu.query?.mode !== 'apply') return undefined;
    const store = tabDrafts.of(record.tab);
    const held = store.get();
    if (!held) return { store, adopt: null };
    try {
      const { global, page } = parseQuery(screen.query, menu.pageKeys, { repeated: menu.repeatedPageKeys });
      const path = url.split('?')[0];
      const queryAt = held.address.indexOf('?');
      const prior = parseQuery(queryAt === -1 ? '' : held.address.slice(queryAt), menu.pageKeys, { repeated: menu.repeatedPageKeys });
      return held.identity === `${menu.id}\0${path}` && held.session === app.pub.session
        && draftConditions({ global, page, menu })
          === draftConditions({ ...prior, menu }) ? { store, adopt: held } : undefined;
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      return undefined;
    }
  };
  const [draftBinding, setDraftBinding] = useState(() => ({ owner: tabDrafts, draft: chooseDraft() }));
  const binding = record && draftBinding.owner !== tabDrafts ? { owner: tabDrafts, draft: chooseDraft() } : draftBinding;
  if (binding !== draftBinding) setDraftBinding(binding);
  const homeDraft = binding.draft;
  const entry = useControlledEntry(isCurrentGeneration, registry, paneId, url);
  const committedEntry = useRef<AddressEntry | null>(null);
  const onCommit = useCallback(() => { committedEntry.current = entry; }, [entry]);
  useInsertionEffect(() => () => { committedEntry.current = null; }, []);
  const readAddress = useCallback((): Pick<AddressEntry, 'accepted' | 'url'> | null => {
    if (committedEntry.current?.instance !== entry.instance) return null;
    if (!readLive) return committedEntry.current;
    const live = readLive();
    const shown = live && paneHref(registry, live);
    return shown === null ? null : { accepted: shown, url: shown };
  }, [entry.instance, readLive, registry]);
  const readVisitKey = useCallback(
    () => committedEntry.current?.instance === entry.instance ? committedEntry.current.visitKey : null,
    [entry.instance],
  );
  const readAccepted = useCallback(
    () => committedEntry.current?.instance === entry.instance ? { url: committedEntry.current.accepted } : null,
    [entry.instance],
  );
  const [navigation] = useState(() => createPageNavigation(url, undefined, registry.canonicalHref));
  const latest = useRef(onLeave);
  useInsertionEffect(() => { latest.current = onLeave; }, [onLeave]);
  // A same-pane proposal uses the rendered menu and params, including in a descendant's first layout effect.
  const menuId = screen.menuId;
  const paramsKey = JSON.stringify(Object.entries(screen.params));
  const params = useMemo<Record<string, string>>(() => Object.fromEntries(JSON.parse(paramsKey) as [string, string][]), [paramsKey]);

  const commit = useCallback((next: string, how: 'push' | 'replace', options: CommitOptions = {}) => {
    const current = readAddress();
    if (!current) return false;
    // Only the parent can accept an address. An unchanged proposal can still be sent again.
    if (next === current.accepted && next === current.url) {
      if (options.focus) {
        navigation.advance(next, options.focus);
        navigation.notify();
      }
      else if (options.kind !== 'materialize') navigation.cancel();
      return false;
    }
    const { run, onWritten, kind = 'navigate', focus, amends } = options;
    // Before the write asks its host, so a request made by a move of that host stays.
    if (kind !== 'materialize') navigation.cancel();
    const q = next.indexOf('?');
    return write({ menuId, params, query: q === -1 ? '' : next.slice(q) }, how, {
      kind, amends, run: run && (() => run({ from: current.accepted, to: next })), onWritten,
      admit: () => {
        if (kind === 'materialize') navigation.materialize(next);
        else navigation.advance(next, focus);
        current.url = next;
      },
    });
  }, [navigation, readAddress, menuId, params, write]);
  const { matchRoute } = registry;
  // Refusals raised before the reporter is wired (a child's first layout effect runs before this provider's) wait here and are delivered once.
  const reportRef = useRef<((error: unknown) => string) | null>(null);
  const pendingRef = useRef<unknown[]>([]);
  const go = useCallback<ScreenSource['go']>((to, options) => {
    const href = enterPane(to);
    const current = readAddress();
    if (!current) return false;
    // Path-only check, as on the main screen (#1875): a refused destination is reported, a same-address one is a quiet no-op.
    if (!isAppPath(href)) { navigation.cancel(); const error = new Error('NavTargetRefused'); error.name = 'NavTargetRefused'; if (reportRef.current) reportRef.current(error); else pendingRef.current.push(error); return false; }
    if (href === current.accepted) { navigation.cancel(); return false; }
    const how = options?.replace ? 'replace' : 'push';
    const q = href.indexOf('?');
    const path = q === -1 ? href : href.slice(0, q);
    const renderedPath = current.accepted.split('?')[0];
    // Staying on this pane's own route is a write to the pane, whatever the menu's board support.
    if (path === renderedPath && path === url.split('?')[0]) {
      const write: PaneWriteOptions = { focus: options?.focus, run: options?.run, onWritten: options?.onWritten };
      return commit(href, how, write);
    }
    const matched = hasDotSegment(path) ? null : matchRoute(path);
    if (matched && matched.menu.features.board === true && canOpen(matched.menu.id)) {
      // A retired menu's address adds its page preset here too, as the main screen's alias redirect does (#2330).
      const query = withPagePreset(q === -1 ? '' : href.slice(q), matched.aliasPage);
      const next = { menuId: matched.menu.id, params: matched.params, query };
      const proposalUrl = paneHref(registry, next);
      navigation.cancel();
      // The parent owns pathname changes. Only proposals for the rendered pathname compose.
      return write(next, how, { kind: 'navigate', run: options?.run, onWritten: options?.onWritten, admit: () => {
        if (proposalUrl.split('?')[0] === renderedPath) current.url = proposalUrl;
        navigation.advance(path + query, options?.focus);
      } });
    }
    return latest.current(href) !== false;
  }, [navigation, url, readAddress, commit, matchRoute, canOpen, registry, write]);

  useEffect(() => app.internal.selectionPortCache.retain(`pane:${paneId}`), [app.internal.selectionPortCache, paneId]);
  const source = useMemo<ScreenSource>(() => ({ draftStore: homeDraft?.store ?? stores?.draft, adoptDraft: homeDraft?.adopt, draftVisitKey: homeDraft ? undefined : stores?.draftVisitKey, recentStore, availability: stores?.availability, mode: 'pane', paneId, paneLabel, visitKey: entry.visitKey, readVisitKey, url,
    readAddress, readAccepted, navigation, commit, go, sidebarSpace: main.sidebarSpace, countsUsage: countUsage }),
  [stores, homeDraft, recentStore, paneId, paneLabel, entry.visitKey, readVisitKey, url, readAddress, readAccepted, navigation, commit, go, main.sidebarSpace, countUsage]);
  const { subscription, screen: rendered } = useControlledScreen(app, source, main, onCommit);
  useLayoutEffect(() => {
    reportRef.current = rendered.reportError;
    for (let error = pendingRef.current.shift(); error !== undefined; error = pendingRef.current.shift()) rendered.reportError(error);
  });
  return <PlatformSubscriptionSource mode="pane" source={subscription} repeatedKeys={rendered.route?.menu.repeatedPageKeys}>{children}</PlatformSubscriptionSource>;
}
