import { ContractError, parseQuery, sameGlobal, type GlobalContext, type Pair } from '@ap/contracts';
import { applyScreenConditions, canMountPaneScreen, type AppliedGlobal } from '../context/paneContext';
import { DETAIL_EXPAND_KEY, stripDetailExpansion, withDetailExpansion } from '../links/detail-expansion';
import type { MenuEntry, Registry } from '../registry/registry';
import type { ChartKeysReader } from './contexts';
import type { MainAddressEntry } from './main-address';
import type { ResolvedWrite } from './main-address-plan';
import type { CarriedPeriod, PaneScreen } from './PaneProviders';
import { keepCarried, routeKey, type Place, type SideEdit } from './tab-stamp';

/** State of the main screen's address and hidden page values for condition apply/restore. */
export type MainConditionState = { pathname: string; query: string; hidden: readonly Pair[]; first?: string };
/** One place written by `applyConditions`, carrying its state before and after (read after the write). */
export type WrittenCondition =
  | { place: 'main'; before: MainConditionState; after: MainConditionState }
  | { place: `side:${string}`; before: PaneScreen; after: PaneScreen };
/** The place that conditions were read from, as it was then: `url` is the first screen's `appliedUrl`. */
export type ConditionsSource = { place: 'main'; url: string; first: string | undefined } | { place: `side:${string}`; screen: PaneScreen };
/**
 * With `from`, nothing is written once that place shows another address, also one that is accepted and not drawn yet. It tells no tab or person apart: `act`
 * does, for the tab it was drawn with. So a host that writes later than it read keeps that `act`. Conditions a host made itself have no `from`.
 */
export type ApplyConditionsInput = { from?: ConditionsSource; to: readonly Place[]; global: Partial<GlobalContext> };
export type ApplyConditionsRefusalReason = 'same' | 'conflict' | 'refused';
export type ConditionTarget =
  | { place: 'main'; pathname: string; query: string; hidden?: readonly Pair[] }
  | { place: `side:${string}`; screen: PaneScreen };
export type PlannedConditionTarget =
  | { kind: 'edit'; place: Place; menuId: string; applied: AppliedGlobal; screen?: PaneScreen }
  | { kind: 'same'; place: Place; menuId: string }
  | { kind: 'conflict'; place: Place; menuId: string }
  | { kind: 'unreceivable'; place: Place; menuId: string | null; denied?: true };
export type SkippedConditionTarget = Extract<PlannedConditionTarget, { kind: 'conflict' | 'unreceivable' }>;
export type ConditionsPlan =
  | { kind: 'edit'; period: { from: string; to: string } | null; skipped: SkippedConditionTarget[]; planned: PlannedConditionTarget[] }
  | { kind: 'refused'; reason: ApplyConditionsRefusalReason; skipped: SkippedConditionTarget[]; planned: PlannedConditionTarget[] };
export type ApplyConditionsOptions = {
  /** Event-time admission check run on every attempt with the committed policy, including after leave confirmation and discard. Returning false refuses the write. */
  admit?: (policy: { readonly registry: Registry; readonly canOpen: (menuId: string) => boolean }) => boolean;
  onWritten?: (written: readonly WrittenCondition[]) => void;
  onRefused?: (reason: ApplyConditionsRefusalReason) => void;
  /** Targets skipped by the final plan (`conflict` or `unreceivable`), delivered with the write or its refusal. */
  onSkipped?: (skipped: readonly SkippedConditionTarget[]) => void;
};
export type RestoreConditionsOptions = { onWritten?: () => void; onRefused?: (reason: 'stale' | 'write') => void };

const readMainCondition = (entry: Pick<MainAddressEntry, 'arrival' | 'stamp'>): MainConditionState => {
  const clean = stripDetailExpansion(entry.arrival.url);
  const q = clean.indexOf('?');
  return {
    pathname: q === -1 ? clean : clean.slice(0, q),
    query: q === -1 ? '' : clean.slice(q),
    hidden: entry.arrival.hidden,
    ...(entry.stamp?.first !== undefined && { first: entry.stamp.first }),
  };
};

const hasExpand = (url: string) => new URLSearchParams(url.split('?')[1] ?? '').get(DETAIL_EXPAND_KEY) === '1';
const scopeOf = (query: string) => new URLSearchParams(query).get('scopeId');
const joinHidden = (query: string, hidden: readonly Pair[]) => {
  if (hidden.length === 0) return query;
  const tail = new URLSearchParams([...hidden]).toString();
  return query ? `${query}&${tail}` : `?${tail}`;
};
const sameCarried = (a: CarriedPeriod | undefined, b: CarriedPeriod | undefined) =>
  a === b || (!!a && !!b && a.menuId === b.menuId && a.before.from === b.before.from && a.before.to === b.before.to);

function sameKeyedPairs(a: readonly Pair[], b: readonly Pair[]): boolean {
  if (a.length !== b.length) return false;
  const byKey = (pairs: readonly Pair[]) => {
    const map = new Map<string, string[]>();
    for (const [k, v] of pairs) {
      const list = map.get(k);
      if (list) list.push(v); else map.set(k, [v]);
    }
    return map;
  };
  const mapA = byKey(a);
  const mapB = byKey(b);
  if (mapA.size !== mapB.size) return false;
  for (const [k, valsA] of mapA) {
    const valsB = mapB.get(k);
    if (!valsB || valsA.length !== valsB.length || !valsA.every((v, i) => v === valsB[i])) return false;
  }
  return true;
}

/** Compares two screens' queries (plus hidden pairs) by their parsed values rather than raw query-string key order. */
function sameParsedQuery(
  menu: Pick<MenuEntry, 'pageKeys' | 'repeatedPageKeys'> | null | undefined,
  queryA: string,
  hiddenA: readonly Pair[],
  queryB: string,
  hiddenB: readonly Pair[],
): boolean {
  const fullA = joinHidden(queryA, hiddenA);
  const fullB = joinHidden(queryB, hiddenB);
  try {
    const a = parseQuery(fullA, menu?.pageKeys ?? [], { repeated: menu?.repeatedPageKeys });
    const b = parseQuery(fullB, menu?.pageKeys ?? [], { repeated: menu?.repeatedPageKeys });
    return sameGlobal(a.global, b.global) && sameKeyedPairs(a.page, b.page) && sameKeyedPairs(a.extras, b.extras);
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    return sameKeyedPairs([...new URLSearchParams(fullA).entries()], [...new URLSearchParams(fullB).entries()]);
  }
}

function tryApply(
  menu: Parameters<typeof applyScreenConditions>[0],
  query: string,
  global: Partial<GlobalContext>,
  readChartKeys: ChartKeysReader | undefined,
) {
  const info = readChartKeys?.();
  const keys = info && info.scopeId === scopeOf(query) ? info.keys : undefined;
  try { return applyScreenConditions(menu, query, global, keys); } catch (error) {
    if (error instanceof ContractError) return undefined;
    throw error;
  }
}

/** Whether `from` still shows the address that its conditions were read from. */
export function isLiveSource(live: MainAddressEntry, from: ConditionsSource): boolean {
  if (from.place === 'main') {
    if (from.first !== live.stamp?.first) return false;
    const { pathname, query, hidden } = readMainCondition(live);
    return pathname + joinHidden(query, hidden) === from.url;
  }
  const id = from.place.slice(5);
  const screen = live.stamp?.side.find(side => side.id === id)?.screen;
  return !!screen && routeKey(screen) === routeKey(from.screen) && screen.query === from.screen.query;
}

/** Evaluates each candidate recipient once with the same mount, parse and membership rules for both pre-checks and the live write. */
export function planConditionsTargets(
  targets: readonly ConditionTarget[],
  global: Partial<GlobalContext>,
  registry: Registry,
  canOpen: (menuId: string) => boolean,
  chartKeysOf?: (place: Place) => ChartKeysReader | undefined,
): PlannedConditionTarget[] {
  const results: PlannedConditionTarget[] = [];
  for (const target of targets) {
    if (target.place === 'main') {
      const route = registry.matchRoute(target.pathname);
      if (!route) {
        results.push({ kind: 'unreceivable', place: 'main', menuId: null });
        continue;
      }
      if (!canOpen(route.menu.id)) {
        results.push({ kind: 'unreceivable', place: 'main', menuId: null, denied: true });
        continue;
      }
      const applied = tryApply(route.menu, joinHidden(target.query, target.hidden ?? []), global, chartKeysOf?.('main'));
      if (applied === undefined) results.push({ kind: 'unreceivable', place: 'main', menuId: route.menu.id });
      else if (applied === null) results.push({ kind: 'conflict', place: 'main', menuId: route.menu.id });
      else if (!applied.changed) results.push({ kind: 'same', place: 'main', menuId: route.menu.id });
      else results.push({ kind: 'edit', place: 'main', menuId: route.menu.id, applied });
    } else {
      const { screen } = target;
      if (!registry.has(screen.menuId)) {
        results.push({ kind: 'unreceivable', place: target.place, menuId: screen.menuId });
        continue;
      }
      if (!canOpen(screen.menuId)) {
        results.push({ kind: 'unreceivable', place: target.place, menuId: null, denied: true });
        continue;
      }
      if (!canMountPaneScreen(registry, canOpen, screen)) {
        results.push({ kind: 'unreceivable', place: target.place, menuId: screen.menuId });
        continue;
      }
      const applied = tryApply(registry.menuById(screen.menuId), screen.query, global, chartKeysOf?.(target.place));
      if (applied === undefined) results.push({ kind: 'unreceivable', place: target.place, menuId: screen.menuId });
      else if (applied === null) results.push({ kind: 'conflict', place: target.place, menuId: screen.menuId });
      else if (!applied.changed) results.push({ kind: 'same', place: target.place, menuId: screen.menuId });
      else results.push({ kind: 'edit', place: target.place, menuId: screen.menuId, applied, screen });
    }
  }
  return results;
}

/**
 * Pure plan shared by the open preview row and the live press: evaluates targets once and reports the changed period and skipped items.
 * Chart keys only change the written query's reset pairs and never change what the preview row shows (enabled state, reason, or period).
 */
export function planConditions(
  targets: readonly ConditionTarget[],
  global: Partial<GlobalContext>,
  registry: Registry,
  canOpen: (menuId: string) => boolean,
  chartKeysOf?: (place: Place) => ChartKeysReader | undefined,
): ConditionsPlan {
  const planned = planConditionsTargets(targets, global, registry, canOpen, chartKeysOf);
  const skipped: SkippedConditionTarget[] = [];
  let editCount = 0;
  let periodChanged = false;
  let sameCount = 0;
  for (const result of planned) {
    if (result.kind === 'conflict' || result.kind === 'unreceivable') skipped.push(result);
    else if (result.kind === 'same') sameCount += 1;
    else {
      editCount += 1;
      if (result.applied.periodChanged) periodChanged = true;
    }
  }
  if (editCount === 0) {
    const hasConflict = skipped.some(item => item.kind === 'conflict');
    return { kind: 'refused', reason: sameCount > 0 ? 'same' : hasConflict ? 'conflict' : 'refused', skipped, planned };
  }
  const period = periodChanged && global.from && global.to ? { from: global.from, to: global.to } : null;
  return { kind: 'edit', period, skipped, planned };
}

/** Computes the combined write for `applyConditions` from the live entry, registry, and chart-key readers. */
export function planApplyConditions(
  live: MainAddressEntry,
  places: readonly Place[],
  global: Partial<GlobalContext>,
  registry: Registry,
  canOpen: (menuId: string) => boolean,
  chartKeysOf: (place: Place) => ChartKeysReader | undefined,
  onWritten: ((written: readonly WrittenCondition[]) => void) | undefined,
  readAfter: () => MainAddressEntry,
  skipped: SkippedConditionTarget[],
): { write: ResolvedWrite } | { write: null; reason: ApplyConditionsRefusalReason } {
  const mainBefore = places.includes('main') ? readMainCondition(live) : undefined;
  const targets: ConditionTarget[] = [];
  for (const place of places) {
    if (place === 'main' && mainBefore) {
      targets.push({ place: 'main', pathname: mainBefore.pathname, query: mainBefore.query, hidden: mainBefore.hidden });
    } else if (place !== 'main') {
      const id = place.slice(5);
      const item = live.stamp?.side.find(s => s.id === id);
      if (item) targets.push({ place, screen: item.screen });
    }
  }
  const plan = planConditions(targets, global, registry, canOpen, chartKeysOf);
  skipped.push(...plan.skipped);
  if (plan.kind === 'refused') return { write: null, reason: plan.reason };
  let mainNext: string | undefined;
  let anyScopeChanged = false;
  const sideEdits: SideEdit[] = [];
  const sideBefores = new Map<string, PaneScreen>();
  const order: Place[] = [];

  for (const result of plan.planned) {
    if (result.kind !== 'edit') continue;
    if (result.applied.scopeChanged) anyScopeChanged = true;
    if (result.place === 'main' && mainBefore) {
      mainNext = withDetailExpansion(mainBefore.pathname + result.applied.query, hasExpand(live.arrival.url));
      order.push('main');
    } else if (result.place !== 'main' && result.screen) {
      const id = result.place.slice(5);
      sideEdits.push({ do: 'edit', id, screen: keepCarried({ menuId: result.screen.menuId, params: result.screen.params, query: result.applied.query }, result.screen) });
      sideBefores.set(id, result.screen);
      order.push(result.place);
    }
  }
  return {
    write: {
      next: mainNext ?? live.arrival.url,
      options: {
        kind: anyScopeChanged ? 'scope-change' : 'navigate',
        sideOnly: mainNext === undefined,
        ...(sideEdits.length > 0 && { sideEdits }),
        onWritten: onWritten && (() => {
          const afterEntry = readAfter();
          const written: WrittenCondition[] = [];
          for (const place of order) {
            if (place === 'main' && mainBefore) {
              written.push({ place: 'main', before: mainBefore, after: readMainCondition(afterEntry) });
            } else if (place !== 'main') {
              const id = place.slice(5);
              const before = sideBefores.get(id);
              const after = afterEntry.stamp?.side.find(entry => entry.id === id)?.screen;
              if (before && after) written.push({ place, before, after });
            }
          }
          onWritten(written);
        }),
      },
    },
  };
}

/** Computes the combined write for `restoreConditions`, returning null if any place no longer shows its `after`. */
export function planRestoreConditions(
  live: MainAddressEntry,
  written: readonly WrittenCondition[],
  registry: Registry,
  onWritten: (() => void) | undefined,
): ResolvedWrite | null {
  let mainNext: string | undefined;
  let restoreHidden: readonly Pair[] | undefined;
  let anyScopeChanged = false;
  const sideEdits: SideEdit[] = [];

  for (const item of written) {
    if (item.place === 'main') {
      const current = readMainCondition(live);
      if (current.first !== item.after.first || current.pathname !== item.after.pathname) return null;
      const menu = registry.matchRoute(current.pathname)?.menu;
      if (!sameParsedQuery(menu, current.query, current.hidden, item.after.query, item.after.hidden)) return null;
      if (scopeOf(joinHidden(current.query, current.hidden)) !== scopeOf(joinHidden(item.before.query, item.before.hidden))) anyScopeChanged = true;
      mainNext = withDetailExpansion(item.before.pathname + item.before.query, hasExpand(live.arrival.url));
      restoreHidden = item.before.hidden;
    } else {
      const id = item.place.slice(5);
      const current = live.stamp?.side.find(s => s.id === id)?.screen;
      if (!current || routeKey(current) !== routeKey(item.after) || !sameCarried(current.carried, item.after.carried)) return null;
      const menu = registry.has(current.menuId) ? registry.menuById(current.menuId) : null;
      if (!sameParsedQuery(menu, current.query, [], item.after.query, [])) return null;
      if (scopeOf(current.query) !== scopeOf(item.before.query)) anyScopeChanged = true;
      sideEdits.push({ do: 'edit', id, screen: item.before });
    }
  }
  return {
    next: mainNext ?? live.arrival.url,
    options: {
      kind: anyScopeChanged ? 'scope-change' : 'navigate',
      sideOnly: mainNext === undefined,
      ...(restoreHidden && restoreHidden.length > 0 && { restoreHidden }),
      ...(sideEdits.length > 0 && { sideEdits }),
      onWritten,
    },
  };
}
