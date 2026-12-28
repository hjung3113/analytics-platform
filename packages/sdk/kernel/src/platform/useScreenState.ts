import { screenName } from './tab-memory';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createAnalysisSelectionAvailability } from '../context/analysisSelectionAvailability';
import { hiddenKeysOf } from '../context/hiddenState';
import { menuAnalysisSelections } from '../registry/analysis-selections';
import { classifyMetricInit, sameMetricInit } from '../registry/metric-init';
import { sameItems } from '../stable';
import { BOARD_PATH, BOARD_REPORT_ID, isBoardPath, isSharePath, pathFor, RegistryError, type MenuEntry } from '../registry/registry';
import { useI18n, type Lang } from '../i18n';
import { roundTrips } from './return-origin';
import { readReturnHidden, rememberReturnHidden, type ReturnHiddenOwner } from '../context/returnHidden';
import { DETAIL_EXPAND_KEY, PRESENTATION_KEYS, stripDetailExpansion, withDetailExpansion } from '../links/detail-expansion';
import { dropResetKeys } from '../context/paneContext';
import { composePagePatch, drillLevelChanged, drillLevelKeys, drillBasisRejected, firstDrillProblem } from '../context/drillReset';
import { drillValueLabel } from '../context/drillValueLabel';
import { offeredScreens, recentScreenOf, recentScreenPatch, type RecentOwner, type ScreenRecent } from '../context/recentScreens';
import { appliedQueryPolicy, createDraftStore, defaultQueryPeriod, deriveScreenDraft, useScreenDraftEffects } from '../query/draft-state';
import { SITE_BOUND_FIELDS, withoutSiteBound } from '../context/siteBound';
import { hasExplicitContext } from '../saved-view/restore';
import { createEntryRunner } from '../saved-view/entry-runner';
import { classifyArrival, entryKeyForStage, type ArrivalInput, type ArrivalState, type EntryCandidate, type EntryKey } from '../saved-view/entry-decision';
import { ADDRESS_STATE_KEY, buildQuery, clientCorrelationId, ContractError, CUSTOM_GROUP_AXIS, emptyGlobal, incompleteMetricPair, LOGIN_ATTEMPT_KEY, type GlobalContext, type Pair, type ParsedQuery, parseQuery, RETURN_TO_KEY, sameGlobal, type SpaceDef } from '@ap/contracts';
import type { FailurePlace, HostPlatform, LinkOptions, LinkResolution, ObjectLinkOptions, ReturnContextKey, ReturnOrigin, ScopeState, SelectionLinkResolution } from './types';
import { type AppValue, type CommitOptions, type PageWriteOptions, type MainBound, type ScreenAddress, type ScreenSource, type ScreenState } from './contexts';
import { resolveLink as resolveLinkPlan, type LinkCarry, type OpeningOutput } from './resolve-link';
import { useUsageTracking } from './useUsageTracking';
import { nextDerivation, type Derivation } from '../stable-derivation';
import { mergePlatform } from './mergePlatform';
import { useScreenSubscription, type ChartInput } from './subscriptions';
import { knownShortAddressGlobal } from './equipment-selection-notice';
import type { ScreenVisit } from './visit';

function samePairs(a: readonly Pair[], b: readonly Pair[]) {
  return a.length === b.length && a.every(([key, value], index) => key === b[index]?.[0] && value === b[index]?.[1]);
}

const EMPTY_PAIRS: Pair[] = [];
const noSelectionChannels = { panels: [] };
let lastScopeValidationId = 0;

// Hidden pairs are parsed with the public query, then split again by the main screen's commit (ADR-0105).
function fullAddress({ url, hidden }: ScreenAddress): string {
  if (!hidden?.length) return url;
  return url + (url.includes('?') ? '&' : '?') + new URLSearchParams([...hidden]).toString();
}

function appliedUrlOf(address: ScreenAddress): string {
  return stripDetailExpansion(fullAddress(address));
}

function hasDetailExpansion(url: string): boolean {
  return new URLSearchParams(url.split('?')[1] ?? '').get(DETAIL_EXPAND_KEY) === '1';
}

function hasSiteBound(g: GlobalContext): boolean { return SITE_BOUND_FIELDS.some(f => g[f] !== null); }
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

/** The path part of a screen address (`/` for an empty one). */
const pathOf = (address: string) => address.split('?')[0] || '/';

/** The same `RegistryError` `menuById` throws (`Unknown menu …`) when the id is not registered. */
function registered(link: SelectionLinkResolution, menuId: string): RegisteredLink {
  if (link.kind === 'link') return link;
  throw new RegistryError(`Unknown menu ${menuId}`);
}

type ScopeCheck = { adapter: HostPlatform['adapter']; generation: HostPlatform['scopeGeneration']; validationId: number; retry: number; scope: ScopeState };
type BasisNotice = { visit: ScreenVisit; url: string; notice: NonNullable<ScreenState['rejectedBasis']> };

type ScreenReducerState = {
  scopeRetry: number;
  basisNotice: BasisNotice | null;
  traversal: number;
  lastTraversal: symbol | undefined;
  arrived: ArrivalState | null;
  settling: EntryKey | null;
};
const initialState: ScreenReducerState = {
  scopeRetry: 0, basisNotice: null, traversal: 0, lastTraversal: undefined, arrived: null, settling: null,
};
const visitToken = Symbol('visit-event');
export type VisitEventBody =
  | { kind: 'retryScope' }
  | { kind: 'basisNotice'; url: string; notice: NonNullable<ScreenState['rejectedBasis']> };
type TaggedVisitEvent = VisitEventBody & { readonly visit: ScreenVisit; readonly [visitToken]: true };
export type ScreenEvent = TaggedVisitEvent;

function tagVisitEvent(body: VisitEventBody, visit: ScreenVisit): TaggedVisitEvent {
  return body.kind === 'retryScope'
    ? { kind: 'retryScope', visit, [visitToken]: true }
    : { kind: 'basisNotice', url: body.url, notice: body.notice, visit, [visitToken]: true };
}

export function useScreenRuntime(app: AppValue, paneDraft?: ReturnType<typeof createDraftStore>) {
  const i18n = useI18n();
  const [scopeCheck, setScopeCheckState] = useState<ScopeCheck | null>(null);
  const [scopeInput] = useState(() => {
    let current: ScopeCheck | null = null;
    const captureListeners = new Set<() => void>();
    const notifyListeners = new Set<() => void>();
    return {
      get: () => current,
      subscribe(listener: () => void, captureOnly?: () => void) {
        if (captureOnly) captureListeners.add(captureOnly);
        notifyListeners.add(listener);
        return () => {
          if (captureOnly) captureListeners.delete(captureOnly);
          notifyListeners.delete(listener);
        };
      },
      set(next: ScopeCheck | null) {
        if (current === next) return;
        current = next;
        for (const listener of captureListeners) listener();
      },
      notify() {
        for (const listener of notifyListeners) listener();
      },
    };
  });
  const setScopeCheck = useCallback((next: ScopeCheck | null) => {
    scopeInput.set(next);
    setScopeCheckState(next);
  }, [scopeInput]);
  useLayoutEffect(() => { scopeInput.notify(); }, [scopeInput, scopeCheck]);
  const [entry] = useState(() => createEntryRunner(app.internal.currentRevision));
  const [localDraft] = useState(createDraftStore);
  const active = useRef(true);
  const draftStore = paneDraft ?? localDraft;
  const inputs = useMemo(() => [draftStore, draftStore.history, { get: entry.settled, subscribe: entry.subscribe }, scopeInput] as const, [draftStore, entry, scopeInput]);
  return useMemo(() => ({
    i18n, setScopeCheck, entry, draftStore, active, inputs,
  }), [i18n, setScopeCheck, entry, draftStore, active, inputs]);
}

type ScreenRuntime = ReturnType<typeof useScreenRuntime>;
type RuntimeInputs = [ReturnType<ScreenRuntime['draftStore']['get']>,
  ReturnType<ScreenRuntime['draftStore']['history']['get']>, ReturnType<ScreenRuntime['entry']['settled']>, ScopeCheck | null];

export function deriveScreenState(app: AppValue, source: ScreenSource, runtime: ScreenRuntime,
  [draftInput, historyInput, settledKey, scopeCheck]: readonly [...RuntimeInputs],
  previous: { cells: Derivation; reducer: ScreenReducerState } | undefined,
  event: ScreenEvent | undefined, dispatch: (event: ScreenEvent) => void, committedEntry: EntryKey | undefined, chart: ChartInput,
  published: () => ScreenVisit | null, traversed?: symbol,
) {
  const memo = nextDerivation(previous?.cells);
  const { derive, retain } = memo;
  const { registry, location, adapter, session, user, can, canOpen, toast, accessibleSpaces, defaultRangeTo, equipmentAxes, isCurrentGeneration, addressStateMode } = app.pub;
  const visit = derive<ScreenVisit>('visit', [source.visitKey, source.readVisitKey, source.readAccepted, isCurrentGeneration, registry, published], () => {
    const current: ScreenVisit = {
      isCurrent: () => published() === current && isCurrentGeneration() && source.readVisitKey() === source.visitKey,
      isCurrentAt: (applied: string) => {
        if (!current.isCurrent()) return false;
        const accepted = source.readAccepted();
        return accepted !== null && appliedUrlOf(accepted) === applied;
      },
    };
    return current;
  });
  let reducer = previous?.reducer ?? initialState;
  if (event && 'visit' in event && event.visit !== visit) {
    // Floor for an event reduced after the inputs moved; authoritative admission runs in `post`.
  } else {
    switch (event?.kind) {
      case 'basisNotice':
        reducer = { ...reducer, basisNotice: { visit: event.visit, url: event.url, notice: event.notice } };
        break;
      case 'retryScope':
        reducer = { ...reducer, scopeRetry: reducer.scopeRetry + 1 };
        break;
      case undefined: break;
    }
  }
  const post = derive('post', [dispatch, visit], () => (body: VisitEventBody) => {
    if (visit.isCurrent()) dispatch(tagVisitEvent(body, visit));
  });
  if (traversed !== undefined && traversed !== reducer.lastTraversal) {
    reducer = { ...reducer, lastTraversal: traversed, traversal: reducer.traversal + 1 };
  }
  const { matchRoute, menuById, safeReturnTo } = registry;
  const { url: visibleUrl, hidden, readAddress, navigation: pageNavigation, mode, paneId, origin, mintCarry } = source;
  // Single generation gate covering writers, draft live setters, Apply commit and lent outputs.
  const commit = derive<ScreenSource['commit']>('commit', [source.commit, isCurrentGeneration],
    () => (...args) => isCurrentGeneration() && source.commit(...args));
  const go = derive<ScreenSource['go']>('go', [source.go, isCurrentGeneration],
    () => (...args) => isCurrentGeneration() && source.go(...args));
  const url = fullAddress({ url: visibleUrl, hidden });
  const paneLabel = source.paneLabel ?? null;
  const { t, lang } = runtime.i18n;
  const userId = user.id;

  const pathname = pathOf(url);
  /** The live address while it is still this screen; null once the screen has moved on, so a late writer does nothing (#2870 Q5). */
  const readSameScreen = derive('readSameScreen', [readAddress, pathname], () => () => {
    const current = readAddress();
    return current && pathOf(current.url) === pathname ? current : null;
  });
  const appliedUrl = stripDetailExpansion(url);
  const search = appliedUrl.includes('?') ? appliedUrl.slice(appliedUrl.indexOf('?')) : '';
  const outsideDeployment = url === '';

  let platformScreen: ScreenState['platformScreen'] = null;
  if (mode === 'main' && !outsideDeployment) {
    if (isBoardPath(pathname)) platformScreen = 'board';
    else if (source.pendingAddressState || isSharePath(pathname)) platformScreen = 'share';
  }
  const arrivalNotice = source.arrivalNotice ?? null;
  const detailExpanded = mode === 'main' && platformScreen === null && hasDetailExpansion(url);
  const setDetailExpanded = derive('setDetailExpanded', [mode, platformScreen, readSameScreen, commit], () => (on: boolean) => {
    if (mode !== 'main' || platformScreen !== null) return;
    const current = readSameScreen();
    if (!current) return;
    commit(withDetailExpansion(fullAddress(current), on), 'replace');
  });
  const hasSettings = mode === 'main' && platformScreen !== 'share' && !outsideDeployment;
  const settingsOpen = hasSettings && source.settingsOpen === true;
  const setSettingsOpen = derive('setSettingsOpen', [hasSettings, readSameScreen, source.setSettingsOpen], () => (on: boolean) => {
    if (hasSettings && readSameScreen()) source.setSettingsOpen?.(on);
  });
  // All same-screen writers (including Apply and materialization) retain presentation state.
  const commitState = derive<typeof commit>('commitState', [commit, mode, platformScreen, readSameScreen], () => (next, how, options) => {
    const current = readSameScreen();
    if (!current) return false;
    return commit(withDetailExpansion(next, mode === 'main' && platformScreen === null && hasDetailExpansion(current.url)), how, { ...options, amends: true });
  });
  const route = derive('route', [matchRoute, pathname, outsideDeployment, platformScreen, registry], () => {
    if (outsideDeployment || platformScreen !== null) return null;
    const matched = matchRoute(pathname);
    return matched && roundTrips(registry, matched) ? matched : null;
  });
  const routeMenu = route?.menu ?? null;
  const revision = app.pub.revision;
  const parseScreenQuery = derive('parseScreenQuery', [routeMenu, platformScreen, equipmentAxes], () => (search: string, chartKeys?: { all: string[]; repeated: string[] }): { parsed: ParsedQuery | null; contractError: ContractError | null } => {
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
  });
  const declared = derive('declared', [parseScreenQuery, search], () => parseScreenQuery(search));
  const scopeId = declared.parsed?.global.scopeId ?? null;
  const localAvailability = derive('localAvailability', [routeMenu, pathname, paneId, session, revision, scopeId], createAnalysisSelectionAvailability);
  const analysisSelectionAvailability = source.availability ?? localAvailability;
  const readChartChannels = derive('readChartChannels', [analysisSelectionAvailability], () => () => {
    const channels = analysisSelectionAvailability.graph()?.chartChannels;
    return channels?.size ? channels : undefined;
  });
  const chartChannels = chart.owner === analysisSelectionAvailability ? chart.channels : readChartChannels();
  const chartKeys = derive('chartKeys', [routeMenu, chartChannels], () => routeMenu && chartChannels ? {
    all: [...routeMenu.pageKeys, ...chartChannels.keys()],
    // Runtime instance keys are user-made: parse all of them as repeated so a duplicate range key is rejected by parseAnalysisSelection rather than triggering a ContractError unmount loop.
    repeated: [...routeMenu.repeatedPageKeys ?? [], ...chartChannels.keys()],
    contextResetKeys: [...routeMenu.contextResetKeys ?? [], ...chartChannels.keys()],
  } : undefined);
  const { parsed, contractError } = derive('parsed', [declared, search, chartKeys, chartChannels, parseScreenQuery], () => chartKeys && declared.parsed?.extras.some(([key]) => chartChannels?.has(key))
    ? parseScreenQuery(search, chartKeys) : declared);
  const global = retain('global', parsed?.global ?? emptyGlobal, sameGlobal);
  const routeContractError = derive('routeContractError', [contractError, routeMenu, global.metricId, global.metricVersion],
    () => contractError ?? incompleteMetricPair(routeMenu, global.metricId, global.metricVersion));
  const metricInit = retain('metricInit', classifyMetricInit(adapter.publishedMetrics(), route?.menu.initializesMetric === true, global.metricId, global.metricVersion), sameMetricInit);
  const rawPage = parsed?.page ?? EMPTY_PAIRS;
  const extras = parsed?.extras ?? EMPTY_PAIRS;
  const drill = routeMenu?.drill;
  const drillProblem = derive('drillProblem', [drill, rawPage, global, can], () => firstDrillProblem(drill, rawPage, global, can));
  const badDrillFormat = drillProblem?.kind === 'format';
  const rejectedLevel = drillProblem?.kind === 'basis' ? drillProblem.index : -1;
  const rejectedLevelKey = drill?.levels[rejectedLevel]?.key;
  // Expose the parent path immediately, before the history entry is replaced.
  const page = retain('page', derive('pageValues', [drill, rejectedLevel, rawPage], () => {
    if (!drill || rejectedLevel < 0) return rawPage;
    const removed = new Set([...drill.levels.slice(rejectedLevel).flatMap(drillLevelKeys), ...drill.resetKeys ?? []]);
    return rawPage.filter(([key]) => !removed.has(key));
  }), samePairs);
  const { basisNotice } = reducer;
  const settledNotice = basisNotice?.visit === visit && basisNotice.url === url ? basisNotice.notice : null;
  if (basisNotice && !settledNotice && rejectedLevelKey === undefined) reducer = { ...reducer, basisNotice: null };
  const setBasisNotice = derive('setBasisNotice', [post], () => (targetUrl: string, notice: NonNullable<ScreenState['rejectedBasis']>) => post({ kind: 'basisNotice', url: targetUrl, notice }));
  const rejectedBasis = derive('rejectedBasis', [rejectedLevelKey, settledNotice], () => rejectedLevelKey === undefined ? settledNotice : { levelKey: rejectedLevelKey });
  const readWriteBase = derive('readWriteBase', [readSameScreen, appliedUrl, parsed, parseScreenQuery, rejectedLevel, chartKeys, scopeId], () => () => {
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
  });
  const pageParamsNow = derive('pageParamsNow', [readWriteBase], () => (key: string) => {
    const current = readWriteBase();
    return current && current.page.filter(([k]) => k === key).map(([, v]) => v);
  });

  // Only the main screen's navigation marks how the next entry was reached; a pane that leaves hands over to the main one (onLeave).
  const returnOwner = derive('returnOwner', [matchRoute, userId, app.pub.location], () => (address: string): ReturnHiddenOwner | null => {
    const menu = matchRoute(pathOf(address))?.menu.id;
    return menu === undefined ? null : { user: userId, deployment: app.pub.location.absoluteUrl('/'), menu };
  });
  /** What a link that leaves this screen for `next` writes, and what is kept for the way back once it is written. */
  const departBy = derive('departBy', [mode, visibleUrl, hidden, safeReturnTo, page, returnOwner, readAddress, addressStateMode], () => (next: string): { next: string; restoreHidden?: readonly Pair[]; onWritten?: () => void } => {
    let restoreHidden: readonly Pair[] | undefined;
    let onWritten: (() => void) | undefined;
    if (mode === 'main' && !addressStateMode) {
      // The return link names only the visible address (ADR-0105): leaving with this screen as the origin parks its hidden pairs in the session, following the return link takes them back.
      const q = next.indexOf('?');
      if (q !== -1 && new URLSearchParams(next.slice(q + 1)).get(RETURN_TO_KEY) === stripDetailExpansion(visibleUrl)) {
        const owner = returnOwner(visibleUrl);
        if (owner !== null) {
          const slotUrl = stripDetailExpansion(visibleUrl);
          const slotHidden = hidden ?? [];
          onWritten = () => rememberReturnHidden(slotUrl, slotHidden, owner);
        }
      }
      const origin = safeReturnTo(page.find(([k]) => k === RETURN_TO_KEY)?.[1] ?? null);
      if (origin !== null && origin === next) { const owner = returnOwner(origin); if (owner !== null) restoreHidden = readReturnHidden(origin, owner); }
    }
    if (next.split('?')[0] !== readAddress()?.url.split('?')[0]) next = stripDetailExpansion(next);
    return { next, ...(restoreHidden && restoreHidden.length > 0 ? { restoreHidden } : {}), ...(onWritten ? { onWritten } : {}) };
  });
  const { recentStore } = source;
  // Only a screen of a menu takes the place: the full-screen board, or a share address on its way to a screen, leaves the record as it is.
  const place = route && JSON.stringify([route.menu.id, Object.entries(route.params).sort(), global.scopeId]);
  const recentOwner = derive<RecentOwner | null>('recentOwner', [session, place], () => (place === null ? null : { session, place }));
  /** What a deliberate move adds to «최근 본 화면» once it is written: the screen it left, if the address that was accepted shows another step or view under the same conditions. A replace corrects the shown screen. */
  const leaving = derive('leaving', [recentStore, recentOwner, routeMenu, routeContractError, readWriteBase], () => (options: { replace?: boolean } | undefined, onWritten: (() => void) | undefined) => {
    if (!recentStore || !recentOwner || options?.replace || routeContractError) return onWritten;
    const screenNow = () => { const now = readWriteBase(); return now && recentScreenOf(routeMenu, now.global, now.page); };
    const left = screenNow();
    if (!left) return onWritten;
    return () => {
      const now = screenNow();
      if (now && now.step !== left.step && now.conditions === left.conditions) recentStore.leave(recentOwner, left);
      onWritten?.();
    };
  });
  const navigate = derive<HostPlatform['navigate']>('navigate', [go, mode, departBy, leaving], () => (href, options) => {
    const { next, onWritten, ...departure } = departBy(href);
    return go(next, { ...options, ...(mode === 'main' ? { via: options?.via ?? null } : {}), ...departure, onWritten: leaving(options, onWritten) });
  });

  // A deliberate global-Context change drops the manifest's contextResetKeys (e.g. the result-set page index)
  // from the page pairs in the SAME navigation — one history entry, so Back returns to the pre-change URL
  // exactly (06 §6.4). History traversal (popstate, navigate) and no-op setGlobal calls never drop anything.
  // Writers commit this screen's own address; they are not cross-menu navigation (a pane keeps writing to itself
  // even after its menu lost permission or board support).
  const write = derive('write', [commitState], () => (next: string, options?: PageWriteOptions & Pick<CommitOptions, 'kind' | 'analysisSelection' | 'keepsScroll'>) => {
    const canWrite = options?.canWrite;
    const innerRun = options?.run;
    const run = canWrite
      ? (address: Parameters<NonNullable<CommitOptions['run']>>[0]) => canWrite() && (innerRun ? innerRun(address) : true)
      : innerRun;
    commitState(next, options?.replace ? 'replace' : 'push', { focus: options?.focus, kind: options?.kind, run, analysisSelection: options?.analysisSelection, preserveSelectionUndo: options?.preserveSelectionUndo, keepsScroll: options?.keepsScroll, onWritten: options?.onWritten });
  });

  const setGlobal = derive('setGlobal', [readWriteBase, pathname, write, toast, t, routeMenu, chartKeys], () => (patch: Partial<GlobalContext>, options?: { replace?: boolean; silent?: boolean }) => {
    const current = readWriteBase();
    if (!current) return;
    const { global, page, extras } = current;
    let next: GlobalContext = { ...global, ...patch };
    let onWritten: (() => void) | undefined;
    if ('scopeId' in patch && patch.scopeId !== global.scopeId) {
      // Site is a Scope grant boundary (ADR-0153): the carried site-bound sets are cleared explicitly, never re-mapped. Values the same patch passes stay: the caller meant them for the new Scope (as in `resolveLink`).
      const had = hasSiteBound(global);
      next = { ...withoutSiteBound(global), ...patch };
      // Say so when the same change supplied some of those values: they stay (the toast would otherwise contradict the filter the user just set).
      const kept = SITE_BOUND_FIELDS.some(f => f in patch && patch[f] != null);
      if (had && !options?.silent) onWritten = () => { toast(kept ? `${t('scopeChangedSiteReset')}${t('scopeChangedSiteKept')}` : t('scopeChangedSiteReset'), { tone: 'warning' }); };
    }
    // A Scope change is never held by the unsaved-edit guard, even for a guard that leaves on address change (ADR-0115 decision 4).
    write(pathname + buildQuery(next, dropResetKeys(chartKeys ?? routeMenu, page, global, next), extras), 'scopeId' in patch && patch.scopeId !== global.scopeId ? { ...options, kind: 'scope-change', onWritten } : options);
  });

  const selectionChannels = derive('selectionChannels', [route?.menu], () => menuAnalysisSelections(route?.menu ?? noSelectionChannels));
  // A patch that changes a drill level value also drops the menu's `drill.resetKeys` in the same write (one history entry, 06 §6.4).
  // `keeps`: the unread pairs of the address that stay in it, all of them unless a caller knows better.
  const writePage = derive('writePage', [readWriteBase, readSameScreen, pathname, write, route, drill, can, revision, paneId, mode, selectionChannels, chartChannels, scopeId, isCurrentGeneration, readChartChannels, setBasisNotice, leaving], () => (input: Parameters<ScreenState['setPage']>[0], options: Parameters<ScreenState['setPage']>[1], keeps: (pair: Pair) => boolean = () => true) => {
    const current = readWriteBase();
    if (!current) return;
    const { global, page, extras } = current;
    for (const key of [...PRESENTATION_KEYS, ADDRESS_STATE_KEY, LOGIN_ATTEMPT_KEY]) {
      if (Object.hasOwn(input, key)) throw new RangeError(`${key} is a reserved platform key`);
    }
    // One enumerable snapshot decides resets, the written pairs and Undo.
    const requested: typeof input = Object.assign(Object.create(null) as typeof input, input);
    for (const [key, value] of Object.entries(requested)) {
      if (chartChannels?.has(key) && (scopeId !== global.scopeId || !isCurrentGeneration() || readChartChannels()?.get(key) !== chartChannels.get(key))) return;
      if (typeof value === 'object' && value !== null && value.filter(v => v !== '').length > 1
        && !route?.menu.repeatedPageKeys?.includes(key) && chartChannels?.get(key)?.shape !== 'set') throw new RangeError(`setPage: "${key}" is not a repeated page key`);
    }
    const { keys, kept, added } = composePagePatch(route?.menu, page, requested);
    // Refuse a basis this patch asks for before it reaches the address, whatever an inherited basis does. A rejected address that arrives otherwise is recovered below.
    const refused = drill?.levels.find(level => level.basisKey !== undefined && requested[level.basisKey] && drillBasisRejected(drill, level, [...kept, ...added], global, can));
    if (refused) {
      const here = readSameScreen();
      if (here) setBasisNotice(fullAddress(here), { levelKey: refused.key, addressKept: true });
      return;
    }
    const isSelection = (key: string) => selectionChannels.has(key) || chartChannels?.has(key);
    const changed = keys.filter(key => !sameItems(page.filter(([k]) => k === key).map(([, v]) => v), added.filter(([k]) => k === key).map(([, v]) => v)));
    const analysisSelection = mode === 'main' && changed.length > 0 && keys.every(isSelection);
    const preserveSelectionUndo = options?.preserveSelectionUndo && keys.every(key => !isSelection(key))
      && !drillLevelChanged(route?.menu, page, requested);
    const keepsScroll = changed.length > 0 && changed.every(key => drill?.viewKeys?.includes(key));
    write(pathname + buildQuery(global, [...kept, ...added], extras.filter(keeps)), { ...options, analysisSelection, preserveSelectionUndo, keepsScroll, onWritten: leaving(options, options?.onWritten) });
  });
  const setPage = derive<ScreenState['setPage']>('setPage', [writePage], () => (input, options) => { writePage(input, options); });
  const recent = derive<ScreenRecent | null>('recent', [recentStore, recentOwner, routeMenu, routeContractError, global, page, can, readChartChannels, readWriteBase, writePage], () => {
    if (!recentStore || !recentOwner) return null;
    const reads = (key: string) => routeMenu?.pageKeys.includes(key) === true || readChartChannels()?.has(key) === true;
    const refuses = (patch: ReturnType<typeof recentScreenPatch>) => {
      const { kept, added } = composePagePatch(routeMenu ?? undefined, page, patch);
      return firstDrillProblem(drill, [...kept, ...added], global, can)?.kind === 'basis';
    };
    /** The row `id` names now and the write that opens it, or null when there is nothing to open. */
    const opening = (id: string) => {
      const current = readWriteBase();
      const here = current && recentScreenOf(routeMenu, current.global, current.page);
      const screen = here && offeredScreens(here, recentStore.read(recentOwner)).find(row => row.id === id);
      return current && screen && screen !== here && screen.conditions === here.conditions ? recentScreenPatch(screen, current.page, reads) : null;
    };
    return {
      store: recentStore, owner: recentOwner, shown: routeContractError ? null : recentScreenOf(routeMenu, global, page),
      basisRejected: screen => refuses(recentScreenPatch(screen, page, reads)),
      open: (id, options) => {
        const patch = opening(id);
        if (!patch) return;
        // The question about unsaved input can hold the write. It goes on only if the row would open by the same write now.
        const same = () => { const now = opening(id); return now !== null && !refuses(now) && JSON.stringify(now) === JSON.stringify(patch); };
        // A key this record had as the menu's and nothing reads any more is of a chart that is gone.
        writePage(patch, { focus: 'drill', onWritten: options?.onWritten, canWrite: same }, ([key]) => !recentStore.hadKey(key));
      },
    };
  });

  // Reset clears analysis Context but keeps the requested Scope (a separate header control).
  const resetContext = derive('resetContext', [pathname, write, readWriteBase, routeMenu, chartKeys], () => () => {
    const current = readWriteBase();
    if (!current) return;
    const { global, page, extras } = current;
    const next: GlobalContext = { ...emptyGlobal, scopeId: global.scopeId };
    write(pathname + buildQuery(next, dropResetKeys(chartKeys ?? routeMenu, page, global, next), extras));
  });

  const resolveWith = derive('resolveWith', [global, visibleUrl, canOpen, page, route, registry, location, mintCarry], () => (menuId: string, options: LinkOptions, carry: LinkCarry, openingOutput?: OpeningOutput): SelectionLinkResolution => {
    const { link, selection } = resolveLinkPlan({ registry, route, visibleUrl, global, page, canOpen, location }, menuId, options, carry, openingOutput);
    if (link.kind !== 'link' || !selection || !mintCarry) return link;
    return { ...link, proof: mintCarry(link.href, selection.carried, selection.scopeId) };
  });
  const { resolveLink, objectLinks, resolveSelectionLink, objectSelectionLinks } = derive('resolveLink', [registry, resolveWith, route?.menu.id], () => {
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
  });
  // Kernel entries (space entry/resume) resolve only registered, openable menus; `linkTo` is for destinations the assembly guarantees (06 §22).
  const resolveEntryLink = derive('resolveEntryLink', [resolveWith], () => (menuId: string, options: LinkOptions = {}): RegisteredLink => registered(resolveWith(menuId, options, 'none'), menuId));
  const linkTo = derive('linkTo', [resolveWith], () => (menuId: string, options: LinkOptions = {}): string => registered(resolveWith(menuId, options, 'page'), menuId).href);

  const currentSpace = route ? registry.spaceOf(route.menu) : null;
  const ownSidebarSpace = source.sidebarSpace;
  const sidebarSpace = ((): SpaceDef | null => {
    if (ownSidebarSpace !== undefined) return ownSidebarSpace;
    if (registry.spaces.length === 0) throw new Error('registry declares no spaces');
    if (currentSpace !== null && accessibleSpaces.some(s => s.id === currentSpace.id)) return currentSpace;
    return accessibleSpaces[0] ?? null;
  })();

  const { scopeRetry, traversal } = reducer;
  const retryScope = derive('retryScope', [post], () => () => { post({ kind: 'retryScope' }); });
  // A Scope, session, adapter change or explicit retry masks the old verdict before the validation effect runs.
  const currentCheck = scopeCheck?.adapter === adapter && scopeCheck.scope.validatedFor === session
    && scopeCheck.scope.scopeId === global.scopeId && scopeCheck.retry === scopeRetry ? scopeCheck : null;
  const scopeGeneration = currentCheck?.generation ?? isCurrentGeneration;
  const scopeValidationId = currentCheck?.scope.status === 'valid' ? currentCheck.validationId : null;
  const maskedScope: ScopeState = currentCheck
    ? currentCheck.scope
    : { scopeId: global.scopeId, status: global.scopeId === null ? 'none' : 'validating', validatedFor: session, grantedRooms: [] };
  const scopeView = retain('scopeView', maskedScope, sameScopeState);
  const scopeReady = !routeMenu?.requiresScope || scopeView.status === 'valid';

  // Closing first entry on a complete or invalid address also keeps a later Reset or Back exact.
  const query = route?.menu.query;
  const autoApplyRoute = query?.mode === 'apply' && query.autoApplyDefault === true ? route : null;
  // Recovery keeps the original entry explicit even when its corrected address has no page keys.
  const explicitSavedViewEntry = settledNotice !== null || hasExplicitContext({ global, page: rawPage }, { includeReturnTo: autoApplyRoute !== null });
  let candidate: EntryCandidate = 'explicit';
  if (autoApplyRoute !== null && routeContractError === null && global.from === null && global.to === null) {
    if (!explicitSavedViewEntry) candidate = 'bare';
    else if (query?.mode === 'apply' && query.applyPeriodOnLegacyEntry === true) candidate = 'legacy';
  }
  const { entry } = runtime;
  const arrival = derive('arrival', [autoApplyRoute, appliedUrl, session], () => ({ autoApplyRoute, appliedUrl, session }));
  const savedViewStore = app.pub.savedViewStore;
  const key = derive<EntryKey>('key', [pathname, autoApplyRoute, paneId, appliedUrl, session, revision, scopeView, savedViewStore], () => ({ path: pathname, route: autoApplyRoute, pane: paneId, address: appliedUrl, session, revision, scope: scopeView, store: savedViewStore }));
  const admission = autoApplyRoute !== null && canOpen(autoApplyRoute.menu.id) ? 'allowed' : 'denied';
  const scopeFailed = scopeView.status !== 'valid' && scopeView.status !== 'validating' && scopeView.status !== 'none';
  let verdict: ArrivalInput['scope'] = 'checking';
  if (scopeFailed) verdict = 'failed';
  else if (scopeReady && scopeView.status !== 'validating') verdict = 'ready';
  const savedViews = routeMenu?.features.savedView === true && savedViewStore !== undefined && !source.myMenuArrival ? 'requested' : 'bypassed';
  const pathStatus = route?.viaAlias ? 'alias' : 'canonical';
  const input: ArrivalInput = {
    route: autoApplyRoute, pane: paneId, arrival, candidate, mode, admission, scope: verdict,
    savedViews, pathStatus, traversal, settled: settledKey === key,
  };
  const priorArrival = reducer.arrived;
  const arrived = priorArrival && reducer.settling !== null && reducer.settling === committedEntry
    ? { ...priorArrival, waited: false } : priorArrival ?? {
    route: autoApplyRoute, pane: paneId, kind: candidate, waited: false, traversal, failed: null,
  };
  const { state: arrivalState, stage } = classifyArrival(arrived, input);

  // A legacy edit accepted while the bare entry is settling may still apply its
  // period. The window ends when readers commit the settled entry or the address moves.
  const settling = stage === 'settled' && arrived.waited ? key : null;
  reducer = { ...reducer, settling, arrived: settling ? { ...arrivalState, waited: true } : arrivalState };

  const waitingForSavedView = stage === 'held' || stage === 'deciding';
  const defaultPeriod = defaultQueryPeriod(route?.menu ?? null, defaultRangeTo);
  const autoApplyingDefault = stage !== 'closed' && stage !== 'pane' && (defaultPeriod !== null || waitingForSavedView);
  const canAutoApply = stage === 'pane' || stage === 'settled' || stage === 'period';
  const entryKey = entryKeyForStage(stage, key);
  // Chart selections are applied immediately. Keep them out of the editable Apply draft and its history.
  const applyMode = routeMenu?.query?.mode === 'apply';
  const draftPage = derive('draftPage', [applyMode, page, chartChannels], () => applyMode && chartChannels ? page.filter(([key]) => !chartChannels.has(key)) : page);
  const draftExtras = applyMode ? declared.parsed?.extras ?? extras : extras;
  const hiddenKeys = hiddenKeysOf(routeMenu, { mode, addressStateMode });
  const record = route && source.draftStore
    ? derive('draftRecord', [route, global.scopeId], () => ({ screen: screenName(route.menu.id, route.params), scopeId: global.scopeId })) : undefined;
  const draftAuthority = source.adoptDraft === undefined ? undefined
    : derive('draftAuthority', [readAddress, isCurrentGeneration, visibleUrl], () => () => readAddress()?.url === visibleUrl && isCurrentGeneration());
  const draft = deriveScreenDraft(memo, {
    hiddenKeys, store: source.draftStore, adopt: source.adoptDraft, record, authority: draftAuthority, menu: routeMenu,
    identity: `${routeMenu?.id ?? ''}\0${pathname}`, session, url: hidden && hidden.length > 0 && parsed ? pathname + buildQuery(global, draftPage, draftExtras) : appliedUrl,
    global, page: draftPage, extras: draftExtras, extraContextReset: chartKeys, defaultRangeTo, scope: scopeView, adapter, axes: equipmentAxes, can, invalid: routeContractError !== null || rejectedLevel >= 0, badDrillFormat,
    commit: commitState, setGlobal, setPage, history: app.pub.queryHistoryStore, revision: app.pub.revision, currentRevision: app.internal.currentRevision, allowed: route !== null && app.pub.canOpen(route.menu.id) }, runtime.draftStore, runtime.active, draftInput, historyInput);
  const { queryDraft, queryHistory } = draft;
  const materializeDefault = derive('materializeDefault', [commitState], () => (href: string) => commitState(href, 'replace', { kind: 'materialize' }));

  const pageParam = derive('pageParam', [page], () => (key: string) => page.find(([k]) => k === key)?.[1] ?? null);
  const pageParams = derive('pageParams', [page], () => (key: string) => page.filter(([k]) => k === key).map(([, v]) => v));
  const resolveReturnOrigin = derive('resolveReturnOrigin', [pageParam, safeReturnTo, matchRoute, route, linkTo, menuById, sidebarSpace, canOpen, global, registry, lang, origin, scopeView, routeContractError, app], () => (): ReturnOrigin => {
    const original = safeReturnTo(pageParam(RETURN_TO_KEY));
    const safe = original === null ? null : stripDetailExpansion(original);
    if (safe) {
      const q = safe.indexOf('?');
      const path = q === -1 ? safe : safe.slice(0, q);
      const search = q === -1 ? '' : safe.slice(q);
      const matched = matchRoute(path);
      if (matched && canOpen(matched.menu.id)) {
        const parsed = parseQuery(search, matched.menu.pageKeys, { repeated: matched.menu.repeatedPageKeys });
        const starting = parsed.extras.some(([key]) => key === ADDRESS_STATE_KEY)
          ? knownShortAddressGlobal(safe, app, scopeView) : parsed.global;
        const fields: Record<ReturnContextKey, (keyof GlobalContext)[]> = {
          scope: ['scopeId'],
          time: ['from', 'to'], roomNames: ['roomNames'], line: ['lineNames'], prcGroup: ['prcGroups', 'membershipBasis'], condition: ['condition', 'membershipBasis'], selection: ['selection'],
          lot: ['lotIds'], ppid: ['ppid'], recipe: ['recipeIds'], metric: ['metricId', 'metricVersion'],
        };
        const revertedContext = (Object.keys(fields) as ReturnContextKey[]).filter(key => {
          if (starting === null) return false;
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
  });
  const returnTarget = derive('returnTarget', [resolveReturnOrigin], () => () => resolveReturnOrigin().href);
  const returnOrigin = derive('returnOrigin', [resolveReturnOrigin], () => (): ReturnOrigin => resolveReturnOrigin());

  // One serialization for both reports; only the screen failure cancels the pending arrival (a shell region failing beside a healthy screen must not).
  // The board has no menu, so what it marks as its own goes out under its reserved id. The address never stands in for that mark; without a menu nothing is sent.
  const sendClientError = derive('sendClientError', [adapter, registry, route], () => (error: unknown, place?: FailurePlace): string => {
    const correlationId = clientCorrelationId();
    const failed = place === 'board' ? { menuId: BOARD_REPORT_ID, spaceId: null, path: BOARD_PATH }
      : route ? { menuId: route.menu.id, spaceId: registry.spaceOf(route.menu)?.id ?? null, path: route.menu.path } : null;
    if (failed === null) return correlationId;
    try {
      // Only an identifier-shaped Error.name leaves the client; the message is free text and stays out (see ClientErrorReport).
      const rawName = error instanceof Error ? error.name : '';
      const name = typeof rawName === 'string' && /^[A-Za-z_$][\w$]{0,79}$/.test(rawName) ? rawName : 'Error';
      void adapter.reportClientError({ correlationId, ...failed, name }).catch(() => { /* silent */ });
    } catch { /* silent */ }
    return correlationId;
  });
  const reportError = derive('reportError', [sendClientError, pageNavigation], () => (error: unknown): string => {
    pageNavigation.cancel();
    return sendClientError(error);
  });
  const reportShellError = sendClientError;

  const queryPolicy = retain('queryPolicy', { ...appliedQueryPolicy(route?.menu ?? null, global, page, routeContractError !== null || metricInit.phase !== 'skip'),
    // The Kernel refuses a drill URL with a gap once (06 §6.4 «조회하지 않는다»), so no menu repeats the gate.
    drillGap: badDrillFormat,
    ready: rejectedLevel < 0 && (routeMenu?.query?.mode !== 'apply' || scopeReady), ...(autoApplyingDefault ? { autoApplyingDefault } : {}) }, sameQueryPolicy);
  const screen = derive('screen', [visit, queryDraft, queryHistory, queryPolicy, rejectedBasis, explicitSavedViewEntry, detailExpanded, setDetailExpanded, settingsOpen, setSettingsOpen, visibleUrl, appliedUrl, pathname, route, platformScreen, arrivalNotice, pageNavigation, routeContractError, metricInit, global, page, extras, pageParam, pageParams, pageParamsNow, readWriteBase, navigate, setGlobal, setPage, resetContext, linkTo, resolveLink, objectLinks, resolveSelectionLink, objectSelectionLinks, reportError, reportShellError, returnTarget, returnOrigin, currentSpace, scopeView, scopeGeneration, scopeValidationId, retryScope, mode, paneId, paneLabel, analysisSelectionAvailability, origin, recent], (): ScreenState => ({ visit, queryDraft, queryHistory, queryPolicy, rejectedBasis, explicitSavedViewEntry,
    detailExpanded, setDetailExpanded, settingsOpen, setSettingsOpen, url: visibleUrl, appliedUrl, pathname, route, platformScreen, arrivalNotice, pageNavigation, contractError: routeContractError, metricInit, global, page, extras, pageParam, pageParams, pageParamsNow, appliedNow: readWriteBase, navigate, setGlobal, setPage, resetContext, linkTo, resolveLink, objectLinks, resolveSelectionLink, objectSelectionLinks, reportError, reportShellError, returnTarget, returnOrigin,
    currentSpace, scope: scopeView, scopeGeneration, scopeValidationId, retryScope, screenMode: mode, paneId, paneLabel, analysisSelectionAvailability, returnCarry: origin?.carried, recent,
  }));
  return { cells: memo.cells, reducer, screen, departBy, sidebarSpace, resolveEntryLink, entry, entryKey, materializeDefault, draft,
    reconciliation: { setBasisNotice, source, commit, chartChannels, readChartChannels, readSameScreen, parsed, extras, rawPage,
      url, search, rejectedLevelKey, rejectedBasis, canAutoApply, write } };
}

export function useScreenEffects(app: AppValue, runtime: ScreenRuntime, state: ReturnType<typeof deriveScreenState>) {
  const { screen, reconciliation, draft, materializeDefault } = state;
  const { setBasisNotice, source, commit, chartChannels, readChartChannels, readSameScreen, parsed, extras, rawPage,
    url, search, rejectedLevelKey, rejectedBasis, canAutoApply, write } = reconciliation;
  const { analysisSelectionAvailability, appliedUrl, pathname, global, route, contractError: routeContractError, page, metricInit, platformScreen } = screen;
  const { mode, paneId, myMenuVisit, navigation: pageNavigation } = source;
  const { registry, adapter, session, user, canOpen, isCurrentGeneration, defaultRangeTo } = app.pub;
  const { usageSessionId, userIdRef, usageNav } = app.internal;
  const { scopeRetry } = state.reducer;
  const { active, setScopeCheck } = runtime;
  const userId = user.id;
  // The screen validates its own requested Scope. Capture the board copy generation at request start
  // without making a same-session adapter notice restart the screen's check.
  const copyGeneration = useRef(isCurrentGeneration);
  useLayoutEffect(() => { copyGeneration.current = isCurrentGeneration; }, [isCurrentGeneration]);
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
  }, [global.scopeId, session, adapter, scopeRetry, setScopeCheck]);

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

  useScreenDraftEffects(draft, active);
  const recentStore = screen.recent?.store;
  const recentOwner = screen.recent?.owner;
  useLayoutEffect(() => { if (recentOwner) recentStore?.own(recentOwner); }, [recentStore, recentOwner]);

  // Materialize the default period for time-applying menus (§6.3/§6.4: absolute from/to written into the address)
  // and the server-confirmed metric version in ONE replace computed from the same parsed snapshot. A pane's `onChange` is a
  // controlled callback that may not echo at once, so the same input/output proposal is made only once; a changed
  // input (or nothing left to do) re-arms it.
  const proposed = useRef<string | null>(null);
  useEffect(() => {
    // Alias entry (ADR-0093): one replace of the path — the search is the current address's, byte for byte, plus a retired menu's page
    // preset for the keys it does not hold (#2330). A default period or metric version is materialized afterwards on the canonical
    // address, as for any visit, so no query runs on the alias.
    if (mode === 'main' && route?.viaAlias) { commit(pathFor(route.menu, route.params) + search, 'replace', { kind: 'redirect', redirectPage: route.aliasPage }); return; }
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
    if (landed && rejectedBasis) setBasisNotice(fullAddress(landed), rejectedBasis);
  }, [mode, paneId, search, route, routeContractError, global, metricInit, page, extras, pathname, url, commit, defaultRangeTo, canAutoApply, materializeDefault, rejectedLevelKey, rejectedBasis, readSameScreen, setBasisNotice]);

  useLayoutEffect(() => {
    // A platform screen owns its arrival; an alias keeps the same request until its canonical screen mounts (ADR-0093).
    if (platformScreen !== null || route?.viaAlias) return;
    // A mounted blocked main screen subscribes for page arrival too; a dialog may still be holding its focus gate (#1893).
    if (!route || routeContractError || !canOpen(route.menu.id)) pageNavigation.cancel(mode === 'main');
    else if (metricInit.phase === 'blocked') pageNavigation.cancel();
  }, [route, routeContractError, canOpen, metricInit.phase, pageNavigation, platformScreen, mode]);

  useUsageTracking({ countsUsage: source.countsUsage !== false, route, routeContractError, pathname, userId, canOpen,
    registry, adapter, usageSessionId, userIdRef, usageNav, paneId, mode, myMenuVisit });
}

export function useControlledScreen(app: AppValue, source: ScreenSource, main: MainBound, onCommit?: () => void) {
  const runtime = useScreenRuntime(app, source.draftStore);
  const definition = useMemo(() => ({
    inputs: runtime.inputs,
    chart: (publication: { state: ReturnType<typeof deriveScreenState> }) => publication.state.screen.analysisSelectionAvailability,
    derive(values: readonly [...RuntimeInputs], previous: { state: ReturnType<typeof deriveScreenState>; screen: ScreenState; snapshot: ReturnType<typeof mergePlatform> } | undefined, event: ScreenEvent | undefined, dispatch: (event: ScreenEvent) => void, committedEntry: EntryKey | undefined, chart: ChartInput, published: () => ScreenVisit | null) {
      const state = deriveScreenState(app, source, runtime, values, previous?.state, event, dispatch, committedEntry, chart, published);
      const { screen } = state;
      return { snapshot: mergePlatform(app.pub, main, screen), screen, state, dispatch, onCommit, settledEntry: state.reducer.settling ?? undefined };
    },
  }), [app, source, main, onCommit, runtime]);
  const subscription = useScreenSubscription(definition);
  const { state } = useSyncExternalStore(subscription.store.subscribe, subscription.readDerived, subscription.readDerived);
  useScreenEffects(app, runtime, state);
  return { subscription, screen: state.screen };
}
