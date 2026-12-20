import { PlatformSubscriptionSource, useMainBound } from './subscriptions';
import { createContext, useCallback, useContext, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createAnalysisSelectionAvailability } from '../context/analysisSelectionAvailability';
import { hasDotSegment, isAppPath } from '../context/location';
import { createPageNavigation, type PageFocus } from '../context/pageNavigation';
import { paneHref } from '../context/paneContext';
import { createDraftStore, type DraftStore } from '../query/draft-state';
import { withPagePreset } from '../registry/registry';
import { AppContext, type CommitOptions, type ScreenSource } from './contexts';
import { useControlledScreen } from './useScreenState';
import { useControlledVisitKey } from './visit';

/** One analysis-board pane's screen (ADR-0049). `query` is `buildQuery(global, page, extras)` of that pane, with its leading `?` (or empty). */
export type PaneScreen = { menuId: string; params: Record<string, string>; query: string };

type PaneStores = { draft: DraftStore; availability: ReturnType<typeof createAnalysisSelectionAvailability> };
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
export function PaneScreenProvider({ paneId, paneLabel, screen, onChange, onLeave, countUsage = true, children }: {
  paneId: string; /** Caption for a detail panel opened from this pane (`칸 2 · 메뉴`); read back as `usePlatform().paneLabel`. */ paneLabel?: string; screen: PaneScreen; onChange: (next: PaneScreen, how: 'push' | 'replace') => void; onLeave: (href: string) => void;
  /** Default true. Pass false when the host already counts this pane's stay. */
  countUsage?: boolean;
  children: ReactNode;
}) {
  const app = useContext(AppContext);
  const main = useMainBound();
  const stores = useContext(PaneStoresContext)?.get(paneId);
  if (!app || !main) throw new Error('PaneScreenProvider outside PlatformProvider');
  const { registry, canOpen } = app.pub;
  const url = paneHref(registry, screen);
  const visitKey = useControlledVisitKey(registry, paneId, url);
  // One pane-instance identity across visits within a pane; retired on pane replacement.
  const [paneState, setPaneState] = useState(() => ({ paneId, instance: Symbol('pane') }));
  let paneInstance = paneState.instance;
  if (paneState.paneId !== paneId) {
    paneInstance = Symbol('pane');
    setPaneState({ paneId, instance: paneInstance });
  }
  const address = useRef<{ paneInstance: symbol; visitKey: symbol; renderedUrl: string; url: string } | null>(null);
  // Reset on a new controlled address before any descendant layout writer can run.
  const commitAddress = useCallback(() => {
    address.current = { paneInstance, visitKey, renderedUrl: url, url };
  }, [paneInstance, visitKey, url]);
  useInsertionEffect(() => () => { address.current = null; }, []);
  const readAddress = useCallback(
    () => address.current?.paneInstance === paneInstance ? address.current : null,
    [paneInstance],
  );
  const readVisitKey = useCallback(
    () => address.current?.paneInstance === paneInstance ? address.current.visitKey : null,
    [paneInstance],
  );
  const [navigation] = useState(() => createPageNavigation(url, undefined, registry.canonicalHref));
  const latest = useRef({ onChange, onLeave });
  useInsertionEffect(() => { latest.current = { onChange, onLeave }; }, [onChange, onLeave]);
  // A same-pane proposal uses the rendered menu and params, including in a descendant's first layout effect.
  const menuId = screen.menuId;
  const paramsKey = JSON.stringify(Object.entries(screen.params));
  const params = useMemo<Record<string, string>>(() => Object.fromEntries(JSON.parse(paramsKey) as [string, string][]), [paramsKey]);

  const commit = useCallback((next: string, how: 'push' | 'replace', options: CommitOptions = {}) => {
    const current = readAddress();
    if (!current) return false;
    // Only the parent can accept an address. An unchanged proposal can still be sent again.
    if (next === current.renderedUrl && next === current.url) {
      if (options.focus) {
        navigation.advance(next, options.focus);
        navigation.notify();
      }
      else if (options.kind !== 'materialize') navigation.cancel();
      return false;
    }
    if (options.run && !options.run({ from: current.renderedUrl, to: next })) return false;
    if (options.kind === 'materialize') navigation.materialize(next);
    else navigation.advance(next, options.focus);
    current.url = next;
    const q = next.indexOf('?');
    latest.current.onChange({ menuId, params, query: q === -1 ? '' : next.slice(q) }, how);
    options.onWritten?.();
    return true;
  }, [navigation, readAddress, menuId, params]);
  const { matchRoute } = registry;
  // Refusals raised before the reporter is wired (a child's first layout effect runs before this provider's) wait here and are delivered once.
  const reportRef = useRef<((error: unknown) => string) | null>(null);
  const pendingRef = useRef<unknown[]>([]);
  const go = useCallback((href: string, options?: { replace?: boolean; focus?: PageFocus }) => {
    const current = readAddress();
    if (!current) return false;
    // Path-only check, as on the main screen (#1875): a refused destination is reported, a same-address one is a quiet no-op.
    if (!isAppPath(href)) { navigation.cancel(); const error = new Error('NavTargetRefused'); error.name = 'NavTargetRefused'; if (reportRef.current) reportRef.current(error); else pendingRef.current.push(error); return false; }
    if (href === current.renderedUrl) { navigation.cancel(); return false; }
    const how = options?.replace ? 'replace' : 'push';
    const q = href.indexOf('?');
    const path = q === -1 ? href : href.slice(0, q);
    const renderedPath = current.renderedUrl.split('?')[0];
    // Staying on this pane's own route is a write to the pane, whatever the menu's board support.
    if (path === renderedPath && path === url.split('?')[0]) return commit(href, how, { focus: options?.focus });
    const matched = hasDotSegment(path) ? null : matchRoute(path);
    if (matched && matched.menu.features.board === true && canOpen(matched.menu.id)) {
      // A retired menu's address adds its page preset here too, as the main screen's alias redirect does (#2330).
      const query = withPagePreset(q === -1 ? '' : href.slice(q), matched.aliasPage);
      const next = { menuId: matched.menu.id, params: matched.params, query };
      const proposalUrl = paneHref(registry, next);
      // The parent owns pathname changes. Only proposals for the rendered pathname compose.
      if (proposalUrl.split('?')[0] === renderedPath) current.url = proposalUrl;
      navigation.advance(path + query, options?.focus);
      latest.current.onChange(next, how);
    } else latest.current.onLeave(href);
    return true;
  }, [navigation, url, readAddress, commit, matchRoute, canOpen, registry]);

  useEffect(() => app.internal.selectionPortCache.retain(`pane:${paneId}`), [app.internal.selectionPortCache, paneId]);
  const source = useMemo<ScreenSource>(() => ({ draftStore: stores?.draft, availability: stores?.availability, mode: 'pane', paneId, paneLabel, visitKey, readVisitKey, url,
    readAddress, navigation, commit, go, sidebarSpace: main.sidebarSpace, countsUsage: countUsage }),
  [stores, paneId, paneLabel, visitKey, readVisitKey, url, readAddress, navigation, commit, go, main.sidebarSpace, countUsage]);
  const { subscription, screen: rendered } = useControlledScreen(app, source, main, commitAddress);
  useLayoutEffect(() => {
    reportRef.current = rendered.reportError;
    for (let error = pendingRef.current.shift(); error !== undefined; error = pendingRef.current.shift()) rendered.reportError(error);
  });
  return <PlatformSubscriptionSource mode="pane" source={subscription} repeatedKeys={rendered.route?.menu.repeatedPageKeys}>{children}</PlatformSubscriptionSource>;
}
