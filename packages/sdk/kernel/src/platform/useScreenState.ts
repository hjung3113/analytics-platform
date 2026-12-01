import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createAnalysisSelectionAvailability, subscribeToEmptyAvailability } from '../context/analysisSelectionAvailability';
import { analysisSelectionParam, parseAnalysisSelection } from '../context/analysisSelectionCodec';
import { NAVIGATION_URL_MAX_LENGTH } from '../context/shareLink';
import { hiddenKeysOf } from '../context/hiddenState';
import { menuAnalysisSelections, type LentSelectionWriter } from '../registry/analysis-selections';
import { classifyMetricInit, sameMetricInit } from '../registry/metric-init';
import { sameItems, useStable } from '../stable';
import { isBoardPath, isSharePath, pathFor, RegistryError, type MenuEntry } from '../registry/registry';
import { useI18n, type Lang } from '../i18n';
import { roundTrips } from './return-origin';
import { readReturnHidden, rememberReturnHidden, type ReturnHiddenOwner } from '../context/returnHidden';
import { DETAIL_EXPAND_KEY, stripDetailExpansion, withDetailExpansion } from '../links/detail-expansion';
import { sameParams } from './preferences';
import { dropResetKeys } from '../context/paneContext';
import { drillLevelChanged, drillLevelKeys, dropDrillResetKeys, firstDrillProblem } from '../context/drillReset';
import { drillValueLabel } from '../context/drillValueLabel';
import { appliedQueryPolicy, defaultQueryPeriod, queryMissingRequired, useScreenDraft } from '../query/draft-state';
import { SITE_BOUND_FIELDS } from '../context/siteBound';
import { hasExplicitContext } from '../saved-view/restore';
import type { InitialSavedView } from '../saved-view/useSavedViews';
import { ADDRESS_STATE_KEY, buildQuery, carriesReturnTo, clientCorrelationId, ContractError, CUSTOM_GROUP_AXIS, emptyGlobal, incompleteMetricPair, menuPermissions, type GlobalContext, type Pair, type ParsedQuery, parseQuery, RETURN_TO_KEY, sameGlobal, type SpaceDef, type UsageEvent } from '@ap/contracts';
import type { DroppedSelection, HostPlatform, LinkOptions, LinkResolution, ObjectLinkOptions, ReturnContextKey, ReturnOrigin, ScopeState, SelectionLinkResolution } from './types';
import { makeStayId, takeNavigation, takePaneNavigation, type PaneUsageTrail, type AppValue, type CommitOptions, type PageWriteOptions, type ScreenAddress, type ScreenSource, type ScreenState } from './contexts';

const noSelectionChannels = { panels: [] };
const noChartChannels = () => undefined;
let lastScopeValidationId = 0;

// Hidden pairs are parsed with the public query, then split again by the main screen's commit (ADR-0105).
function fullAddress({ url, hidden }: ScreenAddress): string {
  if (!hidden?.length) return url;
  return url + (url.includes('?') ? '&' : '?') + new URLSearchParams([...hidden]).toString();
}

function hasDetailExpansion(url: string): boolean {
  return new URLSearchParams(url.split('?')[1] ?? '').get(DETAIL_EXPAND_KEY) === '1';
}

function hasSiteBound(g: GlobalContext): boolean { return SITE_BOUND_FIELDS.some(f => g[f] !== null); }
function withoutSiteBound(g: GlobalContext): GlobalContext { return { ...g, ...Object.fromEntries(SITE_BOUND_FIELDS.map(f => [f, null])) }; }
/** The pane's trail, replaced by a fresh one when the pane id changed. */
function paneTrailFor(ref: { current: { paneId: string | null; trail: PaneUsageTrail } }, paneId: string | null): PaneUsageTrail {
  if (ref.current.paneId !== paneId) ref.current = { paneId, trail: { user: '', seen: false, prev: null } };
  return ref.current.trail;
}
function sameQueryPolicy(a: HostPlatform['queryPolicy'], b: HostPlatform['queryPolicy']): boolean {
  return a.ready === b.ready && a.idle === b.idle && a.drillGap === b.drillGap && a.autoApplyingDefault === b.autoApplyingDefault && JSON.stringify(a.missing) === JSON.stringify(b.missing);
}
function sameScopeState(a: ScopeState, b: ScopeState): boolean {
  return a.scopeId === b.scopeId && a.status === b.status && a.validatedFor === b.validatedFor && sameItems(a.grantedRooms, b.grantedRooms);
}
/** Leading drill values on `search`, stopping at the first missing step. A menu without `drill` contributes nothing. */
function consecutiveDrillTrail(menu: MenuEntry, search: string, lang: Lang): ReturnOrigin['trail'] {
  const levels = menu.drill?.levels ?? [];
  if (levels.length === 0) return [];
  let page: Pair[];
  try { page = parseQuery(search, menu.pageKeys, { repeated: menu.repeatedPageKeys }).page; } catch { return []; }
  const values = new Map(page);
  const trail: ReturnOrigin['trail'] = [];
  for (const level of levels) {
    const value = values.get(level.key);
    if (value === undefined || value === '') break;
    trail.push({ label: level.label, value, ...drillValueLabel(level, value, lang) });
  }
  return trail;
}
type RegisteredLink = Extract<LinkResolution, { kind: 'link' }>;
type OpeningOutput = { key: string; objectId: string };

function planSelectionCarry(source: MenuEntry | undefined, target: MenuEntry, page: Pair[], explicit: LinkOptions['page'], sameScope: boolean, lent: readonly LentSelectionWriter[], openingOutput?: OpeningOutput) {
  const inbound = target.analysisSelectionInbound ?? [];
  const candidates = new Map<string, Pair[][]>();
  const droppedSelections: DroppedSelection[] = [];
  // A key written only by a lent panel carries like the menu's own outputs (#2763 R C5).
  for (const [key, channel] of menuAnalysisSelections(source ?? noSelectionChannels, lent)) {
    if (channel.writers.length === 0) continue;
    const { dimension, shape } = channel;
    const selection = parseAnalysisSelection(shape, page.filter(([name]) => name === key).map(([, value]) => value));
    if (!selection) continue;
    const match = inbound.find(declaration => declaration.dimension === dimension && declaration.shape === shape);
    if (match && Object.hasOwn(explicit ?? {}, match.key)) continue;
    if (!sameScope) droppedSelections.push({ dimension, reason: 'scope' });
    else if (!match) {
      const carriedAsObject = openingOutput?.key === key && selection.shape === 'set'
        && selection.values.length === 1 && selection.values[0] === openingOutput.objectId;
      if (!carriedAsObject) droppedSelections.push({ dimension, reason: 'noInbound' });
    }
    else {
      const matches = candidates.get(match.key) ?? [];
      matches.push([analysisSelectionParam(selection)].flat().map(value => [match.key, value]));
      candidates.set(match.key, matches);
    }
  }
  const selections = inbound.flatMap(({ key, dimension }) => {
    const matches = candidates.get(key);
    if (matches?.length === 1) {
      const pairs = matches[0];
      if (pairs === undefined) throw new Error('A single selection match requires its pairs');
      return [{ dimension, pairs }];
    }
    if (matches) droppedSelections.push({ dimension, reason: 'ambiguous' });
    return [];
  });
  return { selections, droppedSelections };
}

/** The path part of a screen address (`/` for an empty one). */
const pathOf = (address: string) => address.split('?')[0] || '/';

/** The same `RegistryError` `menuById` throws (`Unknown menu …`) when the id is not registered. */
function registered(link: SelectionLinkResolution, menuId: string): RegisteredLink {
  if (link.kind === 'link') return link;
  throw new RegistryError(`Unknown menu ${menuId}`);
}

/**
 * Everything derived from one screen's address (06 §6.4): route, Context, page state, writes, links, Scope and the
 * usage stay. The main screen feeds it the browser URL; a board pane feeds it its own `PaneScreen` (ADR-0049), so
 * the same rules run per screen.
 */
export function useScreenState(app: AppValue, source: ScreenSource): { screen: ScreenState; sidebarSpace: SpaceDef | null; resolveEntryLink: (menuId: string, options?: LinkOptions) => RegisteredLink; initialSavedView: InitialSavedView | null } {
  const { registry, location, adapter, session, user, can, canOpen, toast, accessibleSpaces, defaultRangeTo, equipmentAxes, isCurrentGeneration, addressStateMode } = app.pub;
  const { enters, usageSessionId, userIdRef, usageNav } = app.internal;
  const { matchRoute, menuById, safeReturnTo } = registry;
  const { url: visibleUrl, hidden, readAddress, navigation: pageNavigation, commit, go, mode, paneId, origin, mintCarry, myMenuVisit } = source;
  const url = useMemo(() => fullAddress({ url: visibleUrl, hidden }), [visibleUrl, hidden]);
  const paneLabel = source.paneLabel ?? null;
  const { t, lang } = useI18n();
  const userId = user.id;

  const pathname = pathOf(url);
  /** The live address while it is still this screen; null once the screen has moved on, so a late writer does nothing (#2870 Q5). */
  const readSameScreen = useCallback(() => {
    const current = readAddress();
    return current && pathOf(current.url) === pathname ? current : null;
  }, [readAddress, pathname]);
  const appliedUrl = useMemo(() => stripDetailExpansion(url), [url]);
  const search = appliedUrl.includes('?') ? appliedUrl.slice(appliedUrl.indexOf('?')) : '';
  const outsideDeployment = url === '';

  let platformScreen: ScreenState['platformScreen'] = null;
  if (mode === 'main' && !outsideDeployment) {
    if (isBoardPath(pathname)) platformScreen = 'board';
    else if (source.pendingAddressState || isSharePath(pathname)) platformScreen = 'share';
  }
  const arrivalNotice = source.arrivalNotice ?? null;
  const detailExpanded = mode === 'main' && platformScreen === null && hasDetailExpansion(url);
  const setDetailExpanded = useCallback((on: boolean) => {
    if (mode !== 'main' || platformScreen !== null) return;
    const current = readSameScreen();
    if (!current) return;
    commit(withDetailExpansion(fullAddress(current), on), 'replace');
  }, [mode, platformScreen, readSameScreen, commit]);
  // All same-screen writers (including Apply and materialization) retain presentation state.
  const commitState = useCallback<typeof commit>((next, how, options) => {
    const current = readSameScreen();
    if (!current) return false;
    return commit(withDetailExpansion(next, mode === 'main' && platformScreen === null && hasDetailExpansion(current.url)), how, options);
  }, [commit, mode, platformScreen, readSameScreen]);
  const route = useMemo(() => {
    if (outsideDeployment || platformScreen !== null) return null;
    const matched = matchRoute(pathname);
    return matched && roundTrips(registry, matched) ? matched : null;
  }, [matchRoute, pathname, outsideDeployment, platformScreen, registry]);
  const routeMenu = route?.menu ?? null;
  const revision = app.pub.revision;
  const parseScreenQuery = useCallback((search: string, chartKeys?: { all: string[]; repeated: string[] }): { parsed: ParsedQuery | null; contractError: ContractError | null } => {
    // The board owns its own query (`?sheet=`), not the Context codec: the main Context there is empty.
    if (platformScreen !== null) return { parsed: null, contractError: null };
    try {
      const parsed = parseQuery(search, chartKeys?.all ?? routeMenu?.pageKeys ?? [], { repeated: chartKeys?.repeated ?? routeMenu?.repeatedPageKeys });
      for (const axisId of Object.keys(parsed.global.condition ?? {})) {
        if (axisId === CUSTOM_GROUP_AXIS) {
          if (parsed.global.membershipBasis === 'asOf') throw new ContractError('membership_basis_unsupported', 'Custom groups only support current membership');
          continue;
        }
        const axis = equipmentAxes.find(a => a.id === axisId);
        if (!axis) throw new ContractError('invalid_condition', 'Unknown equipment axis', 'equipmentGroup', new URLSearchParams(search).get('equipmentGroup') ?? '');
        if (parsed.global.membershipBasis === 'asOf' && !axis.membershipHistory) throw new ContractError('membership_basis_unsupported', 'Axis has no membership history');
      }
      return { parsed, contractError: null };
    } catch (e) {
      if (e instanceof ContractError) return { parsed: null, contractError: e };
      throw e;
    }
  }, [routeMenu, platformScreen, equipmentAxes]);
  const declared = useMemo(() => parseScreenQuery(search), [parseScreenQuery, search]);
  const scopeId = declared.parsed?.global.scopeId ?? null;
  const localAvailability = useMemo(createAnalysisSelectionAvailability, [routeMenu, pathname, paneId, session, revision, scopeId]);
  const analysisSelectionAvailability = source.availability ?? localAvailability;
  const readChartChannels = useCallback(() => {
    const channels = analysisSelectionAvailability.graph()?.chartChannels;
    return channels?.size ? channels : undefined;
  }, [analysisSelectionAvailability]);
  const chartChannels = useSyncExternalStore(analysisSelectionAvailability.subscribe, readChartChannels, noChartChannels);
  const chartKeys = useMemo(() => routeMenu && chartChannels ? {
    all: [...routeMenu.pageKeys, ...chartChannels.keys()],
    // Runtime instance keys are user-made: parse all of them as repeated so a duplicate range key is rejected by parseAnalysisSelection rather than triggering a ContractError unmount loop.
    repeated: [...routeMenu.repeatedPageKeys ?? [], ...chartChannels.keys()],
    contextResetKeys: [...routeMenu.contextResetKeys ?? [], ...chartChannels.keys()],
  } : undefined, [routeMenu, chartChannels]);
  const { parsed, contractError } = useMemo(() => chartKeys && declared.parsed?.extras.some(([key]) => chartChannels?.has(key))
    ? parseScreenQuery(search, chartKeys) : declared, [declared, search, chartKeys, chartChannels, parseScreenQuery]);
  const global = parsed?.global ?? emptyGlobal;
  const routeContractError = useMemo(
    () => contractError ?? incompleteMetricPair(routeMenu, global.metricId, global.metricVersion),
    [contractError, routeMenu, global.metricId, global.metricVersion],
  );
  const metricInit = useStable(classifyMetricInit(adapter.publishedMetrics(), route?.menu.initializesMetric === true, global.metricId, global.metricVersion), sameMetricInit);
  const rawPage = useMemo(() => parsed?.page ?? [], [parsed]);
  const extras = useMemo(() => parsed?.extras ?? [], [parsed]);
  const drill = routeMenu?.drill;
  const drillProblem = useMemo(() => firstDrillProblem(drill, rawPage, global, can), [drill, rawPage, global, can]);
  const badDrillFormat = drillProblem?.kind === 'format';
  const rejectedLevel = drillProblem?.kind === 'basis' ? drillProblem.index : -1;
  const rejectedLevelKey = drill?.levels[rejectedLevel]?.key;
  // Expose the parent path immediately, before the history entry is replaced.
  const page = useMemo(() => {
    if (!drill || rejectedLevel < 0) return rawPage;
    const removed = new Set([...drill.levels.slice(rejectedLevel).flatMap(drillLevelKeys), ...drill.resetKeys ?? []]);
    return rawPage.filter(([key]) => !removed.has(key));
  }, [drill, rejectedLevel, rawPage]);
  const [basisNotice, setBasisNotice] = useState<{ revision: number; url: string; paneId: string | null; notice: NonNullable<ScreenState['rejectedBasis']> } | null>(null);
  const settledNotice = basisNotice?.url === url && basisNotice.revision === revision && basisNotice.paneId === paneId ? basisNotice.notice : null;
  if (basisNotice && !settledNotice && rejectedLevelKey === undefined) setBasisNotice(null);
  const rejectedBasis = useMemo(() => rejectedLevelKey === undefined ? settledNotice : { levelKey: rejectedLevelKey }, [rejectedLevelKey, settledNotice]);
  const readWriteBase = useCallback(() => {
    const current = readSameScreen();
    if (!current) return null;
    const currentUrl = stripDetailExpansion(fullAddress(current));
    // Wait for recovery before another same-screen writer can propagate the rejected path.
    if (currentUrl === appliedUrl && rejectedLevel >= 0) return null;
    const q = currentUrl.indexOf('?');
    const currentSearch = q === -1 ? '' : currentUrl.slice(q);
    const keys = chartKeys && new URLSearchParams(currentSearch).get('scopeId') === scopeId ? chartKeys : undefined;
    const state = currentUrl === appliedUrl ? parsed : parseScreenQuery(currentSearch, keys).parsed;
    return state ?? { global: emptyGlobal, page: [], extras: [] };
  }, [readSameScreen, appliedUrl, parsed, parseScreenQuery, rejectedLevel, chartKeys, scopeId]);
  const pageParamsNow = useCallback((key: string) => {
    const current = readWriteBase();
    return current && current.page.filter(([k]) => k === key).map(([, v]) => v);
  }, [readWriteBase]);

  // Only the main screen's navigation marks how the next entry was reached; a pane that leaves hands over to the main one (onLeave).
  const returnOwner = useCallback((address: string): ReturnHiddenOwner | null => {
    const menu = matchRoute(pathOf(address))?.menu.id;
    return menu === undefined ? null : { user: userId, deployment: app.pub.location.absoluteUrl('/'), menu };
  }, [matchRoute, userId, app.pub.location]);
  const navigate = useCallback<HostPlatform['navigate']>((next, options) => {
    const trail = usageNav.current;
    const before = trail.via;
    if (mode === 'main') trail.via = options?.via ?? null;
    let restoreHidden: readonly Pair[] | undefined;
    if (mode === 'main' && !addressStateMode) {
      // The return link names only the visible address (ADR-0105): leaving with this screen as the origin parks its hidden pairs in the session, following the return link takes them back.
      const q = next.indexOf('?');
      if (q !== -1 && new URLSearchParams(next.slice(q + 1)).get(RETURN_TO_KEY) === stripDetailExpansion(visibleUrl)) { const owner = returnOwner(visibleUrl); if (owner !== null) rememberReturnHidden(stripDetailExpansion(visibleUrl), hidden ?? [], owner); }
      const origin = safeReturnTo(page.find(([k]) => k === RETURN_TO_KEY)?.[1] ?? null);
      if (origin !== null && origin === next) { const owner = returnOwner(origin); if (owner !== null) restoreHidden = readReturnHidden(origin, owner); }
    }
    if (next.split('?')[0] !== readAddress()?.url.split('?')[0]) next = stripDetailExpansion(next);
    const moved = go(next, restoreHidden && restoreHidden.length > 0 ? { ...options, restoreHidden } : options);
    if (mode === 'main' && !moved) trail.via = before;
    return moved;
  }, [go, mode, usageNav, visibleUrl, hidden, safeReturnTo, page, returnOwner, readAddress, addressStateMode]);

  // A deliberate global-Context change drops the manifest's contextResetKeys (e.g. the result-set page index)
  // from the page pairs in the SAME navigation — one history entry, so Back returns to the pre-change URL
  // exactly (06 §6.4). History traversal (popstate, navigate) and no-op setGlobal calls never drop anything.
  // Writers commit this screen's own address; they are not cross-menu navigation (a pane keeps writing to itself
  // even after its menu lost permission or board support).
  const write = useCallback((next: string, options?: PageWriteOptions & Pick<CommitOptions, 'bypassGuard' | 'analysisSelection'>) => {
    commitState(next, options?.replace ? 'replace' : 'push', { focus: options?.focus, bypassGuard: options?.bypassGuard, run: options?.run, analysisSelection: options?.analysisSelection, preserveSelectionUndo: options?.preserveSelectionUndo });
  }, [commitState]);

  const previousCharts = useRef({ chartChannels, analysisSelectionAvailability, appliedUrl });
  useLayoutEffect(() => {
    const previous = previousCharts.current;
    const sameAddress = previous.analysisSelectionAvailability === analysisSelectionAvailability && previous.appliedUrl === appliedUrl;
    previousCharts.current = { chartChannels: sameAddress ? chartChannels : readChartChannels(), analysisSelectionAvailability, appliedUrl };
    // A new address owns its own values. Clean up a registration removed from the address that is still open.
    if (!sameAddress || !previous.chartChannels || source.countsUsage === false) return;
    const current = readSameScreen();
    if (!current || stripDetailExpansion(fullAddress(current)) !== appliedUrl || !parsed) return;
    const kept = extras.filter(([key]) => !previous.chartChannels?.has(key) || chartChannels?.has(key));
    if (kept.length !== extras.length) write(pathname + buildQuery(global, rawPage, kept), { replace: true });
  }, [chartChannels, analysisSelectionAvailability, appliedUrl, source.countsUsage, readSameScreen, readChartChannels, parsed, extras, pathname, global, rawPage, write]);

  const setGlobal = useCallback((patch: Partial<GlobalContext>, options?: { replace?: boolean; silent?: boolean }) => {
    const current = readWriteBase();
    if (!current) return;
    const { global, page, extras } = current;
    let next: GlobalContext = { ...global, ...patch };
    if ('scopeId' in patch && patch.scopeId !== global.scopeId) {
      // Site is a Scope grant boundary (ADR-0153): the carried site-bound sets are cleared explicitly, never re-mapped. Values the same patch passes stay: the caller meant them for the new Scope (as in `resolveLink`).
      const had = hasSiteBound(global);
      next = { ...withoutSiteBound(global), ...patch };
      // Say so when the same change supplied some of those values: they stay (the toast would otherwise contradict the filter the user just set).
      const kept = SITE_BOUND_FIELDS.some(f => f in patch && patch[f] != null);
      if (had && !options?.silent) toast(kept ? `${t('scopeChangedSiteReset')}${t('scopeChangedSiteKept')}` : t('scopeChangedSiteReset'), { tone: 'warning' });
    }
    // A Scope change is never held by the unsaved-edit guard, even for a guard that leaves on address change (ADR-0115 decision 4).
    write(pathname + buildQuery(next, dropResetKeys(chartKeys ?? routeMenu, page, global, next), extras), 'scopeId' in patch && patch.scopeId !== global.scopeId ? { ...options, bypassGuard: true } : options);
  }, [readWriteBase, pathname, write, toast, t, routeMenu, chartKeys]);

  const selectionChannels = useMemo(() => menuAnalysisSelections(route?.menu ?? noSelectionChannels), [route?.menu]);
  // A patch that changes a drill level value also drops the menu's `drill.resetKeys` in the same write (one history entry, 06 §6.4).
  const setPage = useCallback<ScreenState['setPage']>((requested, options) => {
    const current = readWriteBase();
    if (!current) return;
    const { global, page, extras } = current;
    for (const key of [DETAIL_EXPAND_KEY, ADDRESS_STATE_KEY]) {
      if (Object.hasOwn(requested, key)) throw new RangeError(`${key} is a reserved platform key`);
    }
    for (const [key, value] of Object.entries(requested)) {
      if (chartChannels?.has(key) && (scopeId !== global.scopeId || !isCurrentGeneration() || readChartChannels()?.get(key) !== chartChannels.get(key))) return;
      if (typeof value === 'object' && value !== null && value.filter(v => v !== '').length > 1
        && !route?.menu.repeatedPageKeys?.includes(key) && chartChannels?.get(key)?.shape !== 'set') throw new RangeError(`setPage: "${key}" is not a repeated page key`);
    }
    // Drill resets look at one value per step; a repeated key is never a drill level, so its first written (non-empty) value stands for it there.
    const single: Record<string, string | null> = Object.assign(Object.create(null) as Record<string, string | null>, Object.fromEntries(Object.entries(requested).map(([k, v]) => [k, typeof v === 'string' || v === null ? v : (v.find(item => item !== '') ?? null)])));
    const dropped = dropDrillResetKeys(route?.menu, page, single);
    const patch: Record<string, string | readonly string[] | null> = Object.assign(Object.create(null) as Record<string, string | readonly string[] | null>, requested);
    for (const [key, value] of Object.entries(dropped)) if (!Object.hasOwn(patch, key)) patch[key] = value;
    const keys = Object.keys(patch);
    const kept = page.filter(([k]) => !keys.includes(k));
    const added = Object.entries(patch).flatMap(([k, v]): Pair[] => (v === null ? [] : (typeof v === 'string' ? [v] : v).map((item): Pair => [k, item]))).filter(([, item]) => item !== '');
    const isSelection = (key: string) => selectionChannels.has(key) || chartChannels?.has(key);
    const analysisSelection = mode === 'main' && keys.length > 0 && keys.every(isSelection)
      && keys.some(key => !sameItems(page.filter(([k]) => k === key).map(([, v]) => v), added.filter(([k]) => k === key).map(([, v]) => v)));
    const preserveSelectionUndo = options?.preserveSelectionUndo && keys.every(key => !isSelection(key))
      && !drillLevelChanged(route?.menu, page, single);
    write(pathname + buildQuery(global, [...kept, ...added], extras), { ...options, analysisSelection, preserveSelectionUndo });
  }, [readWriteBase, pathname, write, route, mode, selectionChannels, chartChannels, scopeId, isCurrentGeneration, readChartChannels]);

  // Reset clears analysis Context but keeps the requested Scope (a separate header control).
  const resetContext = useCallback(() => {
    const current = readWriteBase();
    if (!current) return;
    const { global, page, extras } = current;
    const next: GlobalContext = { ...emptyGlobal, scopeId: global.scopeId };
    write(pathname + buildQuery(next, dropResetKeys(chartKeys ?? routeMenu, page, global, next), extras));
  }, [pathname, write, readWriteBase, routeMenu, chartKeys]);

  // Context Link helper (§22/§6.4): every registered global is preserved regardless of target support;
  // page-owned state and unregistered extras are never copied implicitly — the one exception is a carry set's
  // page keys between member menus of that same set, in any space (ADR-0081 decision 4 as replaced by #1099b). Changing the site applies the same
  // site boundary as setGlobal (ADR-0153) to the values carried over from the current URL — values the caller
  // passes explicitly are meant for the destination and stay. `allowed` is a display hint (permission, plus
  // space entry for a space menu — a global utility menu is permission only, 06 §9.1); the server re-checks on arrival.
  // An id this assembly does not register resolves to `none` (no href, never a permission reason, ADR-0158); `linkTo` keeps throwing for it.
  const resolveWith = useCallback((menuId: string, options: LinkOptions, carry: 'none' | 'page' | 'analysis', openingOutput?: OpeningOutput): SelectionLinkResolution => {
    if (!registry.has(menuId)) return { kind: 'none', href: null, allowed: false, droppedPageKeys: [] };
    const target = menuById(menuId);
    const carried: GlobalContext = options.global && 'scopeId' in options.global && options.global.scopeId !== global.scopeId
      ? withoutSiteBound(global)
      : global;
    const g = { ...carried, ...options.global };
    const requested = Object.entries(options.page ?? {});
    const pagePairs: Pair[] = [];
    for (const [k, v] of requested) if (v !== null && target.pageKeys.includes(k)) for (const item of typeof v === 'string' ? [v] : v) pagePairs.push([k, item]);
    // Carried keys: same carry set, every member declares them; explicit value wins, explicit null omits.
    // A set that carries `returnTo` only carries it: inside that set `options.returnTo` never mints or replaces the origin (#760, ADR-0081 UX-10).
    // Kernel entries (space entry/resume) start clean. Favorites use the public resolver with explicit nulls.
    const targetSet = registry.carrySetOf(target);
    let sameCarryingSet = false;
    if (carry !== 'none' && route && targetSet && registry.carrySetOf(route.menu)?.id === targetSet.id) {
      sameCarryingSet = carriesReturnTo(targetSet);
      for (const k of targetSet.pageKeys) {
        if (!target.pageKeys.includes(k) || options.page?.[k] !== undefined) continue;
        // The whole ordered collection travels; a key the destination does not take as a list keeps one value (members agree on this, the Registry checks).
        const values = page.filter(([pk]) => pk === k);
        for (const pair of target.repeatedPageKeys?.includes(k) ? values : values.slice(0, 1)) pagePairs.push(pair);
      }
    }
    if (options.returnTo && !sameCarryingSet && target.pageKeys.includes(RETURN_TO_KEY) && !pagePairs.some(([k]) => k === RETURN_TO_KEY) && options.page?.[RETURN_TO_KEY] === undefined) pagePairs.push([RETURN_TO_KEY, stripDetailExpansion(visibleUrl)]);
    const path = pathFor(target, options.params);
    const basePairs: Pair[] = pagePairs.map(([key, value]) => [key, key === RETURN_TO_KEY ? stripDetailExpansion(value) : value]);
    const plan = carry === 'analysis' ? planSelectionCarry(route?.menu, target, page, options.page, g.scopeId === global.scopeId, route ? registry.lentPanels(route.menu.id) : [], openingOutput) : undefined;
    let finalPairs = basePairs.concat(plan?.selections.flatMap(selection => selection.pairs) ?? []);
    let href = path + buildQuery(g, finalPairs);
    if (plan) {
      while (true) {
        const deployed = new URL(location.href(href), 'http://app.invalid');
        if (deployed.pathname.length + deployed.search.length <= NAVIGATION_URL_MAX_LENGTH) break;
        const dropped = plan.selections.pop();
        if (!dropped) return { kind: 'tooLong', href: null, allowed: false, droppedPageKeys: [], droppedSelections: plan.droppedSelections };
        plan.droppedSelections.push({ dimension: dropped.dimension, reason: 'length' });
        finalPairs = finalPairs.slice(0, finalPairs.length - dropped.pairs.length);
        href = path + buildQuery(g, finalPairs);
      }
    }
    const proof = plan?.selections.length
      ? mintCarry?.(href, Object.fromEntries(plan.selections.map(({ pairs }) => {
          const head = pairs[0];
          if (head === undefined) throw new Error('A carried selection requires a pair');
          return [head[0], pairs.map(([, value]) => value)] as const;
        })), g.scopeId)
      : undefined;
    const allowed = canOpen(menuId);
    const requiredPagePairs = plan ? finalPairs : pagePairs;
    const missingRequired = allowed ? queryMissingRequired(target, g, requiredPagePairs) : [];
    return {
      kind: 'link',
      href,
      allowed,
      ...(plan && { droppedSelections: plan.droppedSelections }),
      ...(proof && { proof }),
      ...(missingRequired.length > 0 && { missingRequired }),
      droppedPageKeys: requested.map(([k]) => k).filter(k => !target.pageKeys.includes(k)),
    };
  }, [global, visibleUrl, menuById, canOpen, page, route, registry, location, mintCarry]);
  const { resolveLink, objectLinks, resolveSelectionLink, objectSelectionLinks } = useMemo(() => {
    function resolveLink(menuId: string, options: LinkOptions = {}): LinkResolution {
      const link = resolveWith(menuId, options, 'page');
      if (link.kind === 'tooLong') throw new Error('Page links do not enforce the selection URL limit');
      return link;
    }
    function resolveSelectionLink(menuId: string, options: LinkOptions = {}): SelectionLinkResolution {
      return resolveWith(menuId, options, 'analysis');
    }
    function resolveObjectLinks<Result extends Exclude<SelectionLinkResolution, { kind: 'none' }>>(
      resolve: (menuId: string, options: LinkOptions) => Result | Extract<LinkResolution, { kind: 'none' }>,
      { kind, id }: { kind: string; id: string },
      options: ObjectLinkOptions,
    ) {
      if (!id) return [];
      return registry.objectDestinations(kind).flatMap(menu => {
        if (menu.id === route?.menu.id) return [];
        const declarations = menu.opensObject;
        if (declarations === undefined) throw new Error('Object destination must declare opensObject');
        const declaration = declarations[kind];
        if (declaration === undefined) throw new Error('Object destination must declare the requested kind');
        const link = resolve(menu.id, declaration.param !== undefined
          ? { ...options, params: { [declaration.param]: id } }
          : { ...options, page: { ...options.page, [declaration.pageKey]: id } });
        return link.kind === 'none' ? [] : [{ ...link, menuId: menu.id, label: menu.label }];
      });
    }
    return {
      resolveLink,
      objectLinks: (object, options = {}) => resolveObjectLinks(resolveLink, object, options),
      resolveSelectionLink,
      objectSelectionLinks: (object, { objectOutput, ...options } = {}) => {
        const openingOutput = objectOutput === undefined ? undefined : { key: objectOutput, objectId: object.id };
        return resolveObjectLinks((menuId, linkOptions) => resolveWith(menuId, linkOptions, 'analysis', openingOutput), object, options);
      },
    } satisfies Pick<HostPlatform, 'resolveLink' | 'objectLinks' | 'resolveSelectionLink' | 'objectSelectionLinks'>;
  }, [registry, resolveWith, route?.menu.id]);
  // Kernel entries (space entry/resume) resolve only registered, openable menus; `linkTo` is for destinations the assembly guarantees (06 §22).
  const resolveEntryLink = useCallback((menuId: string, options: LinkOptions = {}): RegisteredLink => registered(resolveWith(menuId, options, 'none'), menuId), [resolveWith]);
  const linkTo = useCallback((menuId: string, options: LinkOptions = {}): string => registered(resolveWith(menuId, options, 'page'), menuId).href, [resolveWith]);

  const currentSpace = useMemo(() => (route ? registry.spaceOf(route.menu) : null), [registry, route]);
  const ownSidebarSpace = source.sidebarSpace;
  const sidebarSpace = useMemo((): SpaceDef | null => {
    if (ownSidebarSpace !== undefined) return ownSidebarSpace;
    if (registry.spaces.length === 0) throw new Error('registry declares no spaces');
    if (currentSpace !== null && accessibleSpaces.some(s => s.id === currentSpace.id)) return currentSpace;
    return accessibleSpaces[0] ?? null;
  }, [ownSidebarSpace, currentSpace, accessibleSpaces, registry]);

  // The screen validates its own requested Scope. Capture the board copy generation at request start
  // without making a same-session adapter notice restart the screen's check.
  const copyGeneration = useRef(isCurrentGeneration);
  useLayoutEffect(() => { copyGeneration.current = isCurrentGeneration; }, [isCurrentGeneration]);
  const [scopeCheck, setScopeCheck] = useState<{ adapter: HostPlatform['adapter']; generation: HostPlatform['scopeGeneration']; validationId: number; retry: number; scope: ScopeState } | null>(null);
  const [scopeRetry, setScopeRetry] = useState(0);
  const retryScope = useCallback(() => setScopeRetry(n => n + 1), []);
  const { onScopeValid } = source;
  const rememberScope = useRef(onScopeValid);
  useLayoutEffect(() => { rememberScope.current = onScopeValid; }, [onScopeValid]);
  useEffect(() => {
    const scopeId = global.scopeId;
    if (scopeId === null) { setScopeCheck(null); return; }
    const controller = new AbortController();
    const generation = copyGeneration.current;
    const validationId = ++lastScopeValidationId;
    const setVerdict = (status: ScopeState['status'], grantedRooms: string[] = []) => {
      setScopeCheck({ adapter, generation, validationId, retry: scopeRetry, scope: { scopeId, status, validatedFor: session, grantedRooms } });
    };
    setVerdict('validating');
    adapter.validateScope(scopeId, controller.signal).then(result => {
      if (controller.signal.aborted || adapter.session() !== session) return;
      setVerdict(result.status, result.grantedRooms);
      // The screen can accept a same-session verdict after a notice. Preference writes require a live generation.
      if (result.status === 'valid' && rememberScope.current && generation()) rememberScope.current(scopeId);
    }).catch(() => {
      // An adapter-internal AbortError is an error if the Kernel's request is still current (#167).
      if (controller.signal.aborted || adapter.session() !== session) return;
      setVerdict('error');
    });
    return () => controller.abort();
  }, [global.scopeId, session, adapter, scopeRetry]);

  // A Scope, session, adapter change or explicit retry masks the old verdict before the validation effect runs.
  const currentCheck = scopeCheck?.adapter === adapter && scopeCheck.scope.validatedFor === session
    && scopeCheck.scope.scopeId === global.scopeId && scopeCheck.retry === scopeRetry ? scopeCheck : null;
  const scopeGeneration = currentCheck?.generation ?? isCurrentGeneration;
  const scopeValidationId = currentCheck?.scope.status === 'valid' ? currentCheck.validationId : null;
  const maskedScope: ScopeState = currentCheck
    ? currentCheck.scope
    : { scopeId: global.scopeId, status: global.scopeId === null ? 'none' : 'validating', validatedFor: session, grantedRooms: [] };
  const scopeView = useStable(maskedScope, sameScopeState);
  const scopeReady = !routeMenu?.requiresScope || scopeView.status === 'valid';

  // Closing first entry on a complete or invalid address also keeps a later Reset or Back exact.
  const query = route?.menu.query;
  const autoApplyRoute = query?.mode === 'apply' && query.autoApplyDefault === true ? route : null;
  // Recovery keeps the original entry explicit even when its corrected address has no page keys.
  const explicitSavedViewEntry = settledNotice !== null || hasExplicitContext({ global, page: rawPage }, { includeReturnTo: autoApplyRoute !== null });
  let candidate: 'bare' | 'legacy' | null = null;
  if (autoApplyRoute !== null && routeContractError === null && global.from === null && global.to === null) {
    if (!explicitSavedViewEntry) candidate = 'bare';
    else if (autoApplyRoute.menu.query?.mode === 'apply' && autoApplyRoute.menu.query.applyPeriodOnLegacyEntry === true) candidate = 'legacy';
  }
  const [traversal, setTraversal] = useState(0);
  useEffect(() => (mode === 'main' ? app.internal.guard.onTraversal(() => setTraversal(n => n + 1)) : undefined), [app.internal.guard, mode]);
  const [entry, setEntry] = useState<{ route: typeof autoApplyRoute; paneId: typeof paneId; kind: typeof candidate; pendingDefault: boolean; traversal: number }>(() => ({
    route: autoApplyRoute, paneId, kind: candidate, pendingDefault: false, traversal,
  }));
  const newEntry = entry.route !== autoApplyRoute || entry.paneId !== paneId;
  const switchingToLegacy = !newEntry && entry.kind === 'bare' && candidate === 'legacy' && entry.pendingDefault && entry.traversal === traversal;
  const entryKind = newEntry || entry.kind === candidate || switchingToLegacy ? candidate : null;
  const canApplyEntryDefault = autoApplyRoute !== null && entryKind !== null && canOpen(autoApplyRoute.menu.id);
  const arrival = useMemo(() => ({ autoApplyRoute, appliedUrl, session }), [autoApplyRoute, appliedUrl, session]);
  const [failedArrival, setFailedArrival] = useState<typeof arrival | null>(null);
  const scopeFailed = scopeView.status !== 'valid' && scopeView.status !== 'validating' && scopeView.status !== 'none';
  // A retry can recover Scope access, but edits made after a failure own this arrival.
  if (mode === 'main' && canApplyEntryDefault && scopeFailed && failedArrival !== arrival) setFailedArrival(arrival);
  const eligible = mode === 'main' && canApplyEntryDefault && !scopeFailed && failedArrival !== arrival;
  const scopeReadyForDefault = scopeReady && scopeView.status !== 'validating';
  const savedViewStore = app.pub.savedViewStore;
  const savedViewEnabled = routeMenu?.features.savedView === true && savedViewStore !== undefined;
  // A decision belongs to one applied address and one store/session/Scope generation.
  const savedViewEntry = useMemo(() => ({ arrival, revision, scopeView, savedViewStore }), [arrival, revision, scopeView, savedViewStore]);
  const [settledSavedView, setSettledSavedView] = useState<typeof savedViewEntry | null>(null);
  // Chart selections are applied immediately. Keep them out of the editable Apply draft and its history.
  const applyMode = routeMenu?.query?.mode === 'apply';
  const draftPage = useMemo(() => applyMode && chartChannels ? page.filter(([key]) => !chartChannels.has(key)) : page, [applyMode, page, chartChannels]);
  const draftExtras = applyMode ? declared.parsed?.extras ?? extras : extras;
  const hiddenKeys = hiddenKeysOf(routeMenu, { mode, addressStateMode });
  const { queryDraft, queryHistory } = useScreenDraft({ hiddenKeys, store: source.draftStore, menu: routeMenu, identity: `${routeMenu?.id ?? ''}\0${pathname}`, session, url: hidden && hidden.length > 0 && parsed ? pathname + buildQuery(global, draftPage, draftExtras) : appliedUrl,
    global, page: draftPage, extras: draftExtras, extraContextReset: chartKeys, defaultRangeTo, scope: scopeView, adapter, axes: equipmentAxes, can, invalid: routeContractError !== null || rejectedLevel >= 0, badDrillFormat,
    commit: commitState, setGlobal, setPage, history: app.pub.queryHistoryStore, revision: app.pub.revision, currentRevision: app.internal.currentRevision, allowed: route !== null && app.pub.canOpen(route.menu.id) });
  const materializeDefault = useCallback((href: string) => commitState(href, 'replace', { materialize: true }), [commitState]);
  const materializer = useRef(materializeDefault);
  useLayoutEffect(() => { materializer.current = materializeDefault; }, [materializeDefault]);
  // Presentation changes update the writer without starting a new default-read budget.
  const initialDecision = useMemo<InitialSavedView>(() => ({
    settle: () => setSettledSavedView(savedViewEntry),
    materialize: href => materializer.current(href),
  }), [savedViewEntry]);
  const waitingForSavedView = eligible && entryKind === 'bare' && savedViewEnabled && !source.myMenuArrival && settledSavedView !== savedViewEntry;
  if (newEntry || entry.kind !== entryKind || entry.pendingDefault !== waitingForSavedView || entry.traversal !== traversal) {
    setEntry({ route: autoApplyRoute, paneId, kind: entryKind, pendingDefault: waitingForSavedView, traversal });
  }
  const defaultPeriod = defaultQueryPeriod(route?.menu ?? null, defaultRangeTo);
  const autoApplyingDefault = eligible && (defaultPeriod !== null || waitingForSavedView);
  const canAutoApply = mode === 'pane' ? canApplyEntryDefault : eligible && scopeReadyForDefault && !waitingForSavedView;
  const initialSavedView = waitingForSavedView && scopeReadyForDefault && !route?.viaAlias ? initialDecision : null;

  // Materialize the default period for time-applying menus (§6.3/§6.4: absolute from/to written into the address)
  // and the server-confirmed metric version in ONE replace computed from the same parsed snapshot. A pane's `onChange` is a
  // controlled callback that may not echo at once, so the same input/output proposal is made only once; a changed
  // input (or nothing left to do) re-arms it.
  const proposed = useRef<string | null>(null);
  useEffect(() => {
    // Alias entry (ADR-0093): one replace of the path — the search is the current address's, byte for byte, plus a retired menu's page
    // preset for the keys it does not hold (#2330). A default period or metric version is materialized afterwards on the canonical
    // address, as for any visit, so no query runs on the alias.
    if (mode === 'main' && route?.viaAlias) { commit(pathFor(route.menu, route.params) + search, 'replace', { redirect: true, redirectPage: route.aliasPage }); return; }
    if (!route || routeContractError) return;
    let next = global;
    const period = defaultQueryPeriod(route.menu, defaultRangeTo);
    if ((route.menu.query?.mode !== 'apply' || canAutoApply) && global.from === null && period) next = { ...next, ...period };
    if (metricInit.phase === 'confirm') next = { ...next, metricVersion: metricInit.metricVersion };
    if (next === global && rejectedLevelKey === undefined) { proposed.current = null; return; }
    const target = pathname + buildQuery(next, page, extras);
    const key = `${paneId}\0${url}\0${target}`;
    if (proposed.current === key) return;
    if (rejectedLevelKey !== undefined) {
      const current = readSameScreen();
      if (!current || fullAddress(current) !== url) return;
    }
    proposed.current = key;
    const committed = materializeDefault(target);
    const landed = committed && rejectedLevelKey !== undefined ? readSameScreen() : null;
    if (landed && rejectedBasis) setBasisNotice({ revision, url: fullAddress(landed), paneId, notice: rejectedBasis });
  }, [mode, paneId, search, route, routeContractError, global, metricInit, page, extras, pathname, url, commit, defaultRangeTo, canAutoApply, materializeDefault, rejectedLevelKey, rejectedBasis, readSameScreen, revision]);

  useLayoutEffect(() => {
    // A platform screen owns its arrival; an alias keeps the same request until its canonical screen mounts (ADR-0093).
    if (platformScreen !== null || route?.viaAlias) return;
    // A mounted blocked main screen subscribes for page arrival too; a dialog may still be holding its focus gate (#1893).
    if (!route || routeContractError || !menuPermissions(route.menu).every(can) || !enters(route.menu)) pageNavigation.cancel(mode === 'main');
    else if (metricInit.phase === 'blocked') pageNavigation.cancel();
  }, [route, routeContractError, can, enters, metricInit.phase, pageNavigation, platformScreen, mode]);

  // Usage events (docs/05 메뉴 활용률 계측): one `entry` per admitted stay and a `dwell` on leave, sent
  // fire-and-forget through the adapter — no await, no abort signal, failures are silent, navigation never
  // blocks. Admission is `${userId}\0${menu.id}\0${pathname}` (a pane adds its paneId, so two panes with the same
  // menu each count) and requires the menu gate; a space menu also
  // needs space entry, while a global utility menu does not (06 §9.1). Query-only changes (setGlobal/setPage,
  // default-period replace) never re-admit. An accepted in-place My Menus choice starts a new stay. `path` is the manifest route pattern, never the concrete pathname,
  // search or Context values. A pane's events carry `source: 'board'` and one opaque `stayId` per stay (ADR-0049).
  const lastAdmitted = useRef<string | null>(null);
  // A pane's own trail (#605): never shared with the main `usageNav` or another pane, never persisted, starts over when the pane id changes.
  const paneTrail = useRef<{ paneId: string | null; trail: PaneUsageTrail }>({ paneId, trail: { user: userId, seen: false, prev: null } });
  const countsUsage = source.countsUsage !== false;
  useEffect(() => {
    // An alias entry in the main screen is replaced by its canonical address next: it is not a stay, and it keeps the trail.
    if (countsUsage && mode === 'main' && route?.viaAlias) return;
    // A pane id or session user change starts the trail over even when the screens in between are not admitted (reset only; consumption stays in the entry timer).
    if (countsUsage && mode === 'pane') {
      const trail = paneTrailFor(paneTrail, paneId);
      if (trail.user !== userId) { trail.user = userId; trail.seen = false; trail.prev = null; }
    }
    if (!countsUsage || !route || routeContractError || !menuPermissions(route.menu).every(can) || !enters(route.menu)) {
      // The main screen is not a menu now (board, contract error, no access): the next entry's `fromMenuId` is null.
      if (mode === 'main' && countsUsage) usageNav.current.prev = null;
      if (mode === 'pane' && countsUsage) paneTrail.current.trail.prev = null;
      return;
    }
    const admitKey = `${userId}\0${paneId ?? ''}\0${route.menu.id}\0${pathname}`;
    if (lastAdmitted.current === admitKey) return;
    lastAdmitted.current = admitKey;
    const fromMyMenus = mode === 'main' && usageNav.current.via === 'my-menus';
    const admitUser = userId;
    const menu = route.menu;
    const spaceId = registry.spaceOf(menu)?.id ?? null;
    const provenance = mode === 'pane' ? { source: 'board' as const, stayId: makeStayId() } : {};
    let enteredAt: number | null = null;
    // Fire-and-forget twice over: a rejected promise and a sync throw both die here — telemetry never
    // surfaces an unhandled rejection and never breaks the navigation that triggered it (docs/05).
    const record = (event: UsageEvent) => {
      try {
        void adapter.recordUsage([event]).catch(() => { /* silent */ });
      } catch { /* silent */ }
    };
    const sendDwell = () => {
      if (enteredAt === null) return;
      // Role switch mid-stay: the dwell would be stamped with the *new* session user at the server, so
      // the old stay is dropped rather than billed to the wrong user.
      if (userIdRef.current !== admitUser) return;
      record({ name: 'dwell', menuId: menu.id, spaceId, path: menu.path, at: Date.now(), sessionId: usageSessionId, dwellMs: Math.max(0, Date.now() - enteredAt), enteredAt, ...provenance });
    };
    const onHidden = () => { if (document.visibilityState === 'hidden') sendDwell(); };
    // setTimeout(0) keeps StrictMode's fake first mount silent: its cleanup clears the timer, so neither an
    // entry nor a dwell is emitted for a stay that never really started. If the session user changed before
    // it fired, the old user's stay never started either.
    const timer = setTimeout(() => {
      if (userIdRef.current !== admitUser) return;
      enteredAt = Date.now();
      record({ name: 'entry', menuId: menu.id, spaceId, path: menu.path, at: enteredAt, sessionId: usageSessionId, ...provenance, ...(mode === 'main' ? takeNavigation(usageNav.current, admitUser, menu.id) : takePaneNavigation(paneTrailFor(paneTrail, paneId), admitUser, menu.id)), ...(fromMyMenus ? { via: 'my-menus' as const } : {}) });
      document.addEventListener('visibilitychange', onHidden);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onHidden);
      lastAdmitted.current = null;
      sendDwell();
    };
  }, [countsUsage, route, routeContractError, pathname, userId, can, enters, registry, adapter, usageSessionId, userIdRef, usageNav, paneId, mode, myMenuVisit]);

  const pageParam = useCallback((key: string) => page.find(([k]) => k === key)?.[1] ?? null, [page]);
  const pageParams = useCallback((key: string) => page.filter(([k]) => k === key).map(([, v]) => v), [page]);
  const resolveReturnOrigin = useCallback((): ReturnOrigin => {
    const original = safeReturnTo(pageParam(RETURN_TO_KEY));
    const safe = original === null ? null : stripDetailExpansion(original);
    if (safe) {
      const q = safe.indexOf('?');
      const path = q === -1 ? safe : safe.slice(0, q);
      const search = q === -1 ? '' : safe.slice(q);
      const matched = matchRoute(path);
      if (matched && canOpen(matched.menu.id)) {
        const starting = parseQuery(search, matched.menu.pageKeys, { repeated: matched.menu.repeatedPageKeys }).global;
        const fields: Record<ReturnContextKey, (keyof GlobalContext)[]> = {
          scope: ['scopeId'],
          time: ['from', 'to'], roomNames: ['roomNames'], line: ['lineNames'], prcGroup: ['prcGroups', 'membershipBasis'], condition: ['condition', 'membershipBasis'], selection: ['selection'],
          lot: ['lotIds'], ppid: ['ppid'], recipe: ['recipeIds'], metric: ['metricId', 'metricVersion'],
        };
        const revertedContext = (Object.keys(fields) as ReturnContextKey[]).filter(key => {
          const pick = (context: GlobalContext): GlobalContext => ({ ...emptyGlobal, ...Object.fromEntries(fields[key].map(field => [field, context[field]])) });
          return !sameGlobal(pick(global), pick(starting));
        });
        const originSpace = registry.spaceOf(matched.menu);
        const destinationSpace = route ? registry.spaceOf(route.menu) : null;
        const recorded = origin?.returnTo === original && origin.sourceMenuId === matched.menu.id
          && origin.scopeId === scopeView.scopeId && (scopeView.status === 'valid' || scopeView.status === 'none')
          && routeContractError === null && roundTrips(registry, matched);
        return { href: safe, recorded, menuLabel: matched.menu.label, trail: consecutiveDrillTrail(matched.menu, search, lang), revertedContext, accepted: true,
          spaceLabel: originSpace?.label ?? null, sameSpace: originSpace?.id === destinationSpace?.id };
      }
    }
    if (route?.menu.parent && canOpen(route.menu.parent)) {
      return { href: linkTo(route.menu.parent), menuLabel: menuById(route.menu.parent).label, trail: [], revertedContext: [], accepted: false, spaceLabel: null };
    }
    const platformHome = registry.platformHome;
    const spaceHome = sidebarSpace ? menuById(sidebarSpace.homeMenuId) : null;
    const home = platformHome && canOpen(platformHome.id) ? platformHome
      : spaceHome && canOpen(spaceHome.id) ? spaceHome : null;
    if (home) return { href: linkTo(home.id), menuLabel: home.label, trail: [], revertedContext: [], accepted: false, spaceLabel: null };
    // Emergency exception-prevention fallback only; '/' is not guaranteed to be a valid or accessible home.
    return { href: '/', menuLabel: { ko: '홈', en: 'Home' }, trail: [], revertedContext: [], accepted: false, spaceLabel: null };
  }, [pageParam, safeReturnTo, matchRoute, route, linkTo, menuById, sidebarSpace, canOpen, global, registry, lang, origin, scopeView, routeContractError]);
  const returnTarget = useCallback(() => resolveReturnOrigin().href, [resolveReturnOrigin]);
  const returnOrigin = useCallback((): ReturnOrigin => resolveReturnOrigin(), [resolveReturnOrigin]);

  // One serialization for both reports; only the screen failure cancels the pending arrival (a shell region failing beside a healthy screen must not).
  const sendClientError = useCallback((error: unknown): string => {
    const correlationId = clientCorrelationId();
    if (!route) return correlationId;
    try {
      // Only an identifier-shaped Error.name leaves the client; the message is free text and stays out (see ClientErrorReport).
      const rawName = error instanceof Error ? error.name : '';
      const name = typeof rawName === 'string' && /^[A-Za-z_$][\w$]{0,79}$/.test(rawName) ? rawName : 'Error';
      void adapter.reportClientError({
        correlationId, menuId: route.menu.id, spaceId: registry.spaceOf(route.menu)?.id ?? null, path: route.menu.path, name,
      }).catch(() => { /* silent */ });
    } catch { /* silent */ }
    return correlationId;
  }, [adapter, registry, route]);
  const reportError = useCallback((error: unknown): string => {
    pageNavigation.cancel();
    return sendClientError(error);
  }, [sendClientError, pageNavigation]);
  const reportShellError = sendClientError;

  const queryPolicy = useStable({ ...appliedQueryPolicy(route?.menu ?? null, global, page, routeContractError !== null || metricInit.phase !== 'skip'),
    // The Kernel refuses a drill URL with a gap once (06 §6.4 «조회하지 않는다»), so no menu repeats the gate.
    drillGap: badDrillFormat,
    ready: rejectedLevel < 0 && (routeMenu?.query?.mode !== 'apply' || scopeReady), ...(autoApplyingDefault ? { autoApplyingDefault } : {}) }, sameQueryPolicy);
  const screen = useMemo((): ScreenState => ({ queryDraft, queryHistory, queryPolicy, rejectedBasis, explicitSavedViewEntry,
    detailExpanded, setDetailExpanded, url: visibleUrl, appliedUrl, pathname, route, platformScreen, arrivalNotice, pageNavigation, contractError: routeContractError, metricInit, global, page, extras, pageParam, pageParams, pageParamsNow, navigate, setGlobal, setPage, resetContext, linkTo, resolveLink, objectLinks, resolveSelectionLink, objectSelectionLinks, reportError, reportShellError, returnTarget, returnOrigin,
    currentSpace, scope: scopeView, scopeGeneration, scopeValidationId, retryScope, screenMode: mode, paneId, paneLabel, analysisSelectionAvailability, returnCarry: origin?.carried,
  }), [queryDraft, queryHistory, queryPolicy, rejectedBasis, explicitSavedViewEntry, detailExpanded, setDetailExpanded, visibleUrl, appliedUrl, pathname, route, platformScreen, arrivalNotice, pageNavigation, routeContractError, metricInit, global, page, extras, pageParam, pageParams, pageParamsNow, navigate, setGlobal, setPage, resetContext, linkTo, resolveLink, objectLinks, resolveSelectionLink, objectSelectionLinks, reportError, reportShellError, returnTarget, returnOrigin, currentSpace, scopeView, scopeGeneration, scopeValidationId, retryScope, mode, paneId, paneLabel, analysisSelectionAvailability, origin]);
  return { screen, sidebarSpace, resolveEntryLink, initialSavedView };
}
