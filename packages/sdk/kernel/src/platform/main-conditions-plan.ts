import { ContractError, parseQuery, sameGlobal, type GlobalContext, type Pair } from '@ap/contracts';
import { applyScreenConditions, canMountPaneScreen } from '../context/paneContext';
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
export type MembershipConflict = { place: Place; menuId: string };
export type ApplyConditionsOptions = {
  /** Event-time admission check run on every attempt with the committed policy, including after leave confirmation and discard. Returning false refuses the write. */
  admit?: (policy: { readonly registry: Registry; readonly canOpen: (menuId: string) => boolean }) => boolean;
  onWritten?: (written: readonly WrittenCondition[]) => void;
  onRefused?: () => void;
  /** Membership conflicts from the final plan, delivered with the write or its refusal. */
  onMembershipConflicts?: (conflicts: readonly MembershipConflict[]) => void;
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
  conflicts: MembershipConflict[],
): ResolvedWrite | null {
  let mainNext: string | undefined;
  let mainBefore: MainConditionState | undefined;
  let anyScopeChanged = false;
  const sideEdits: SideEdit[] = [];
  const sideBefores = new Map<string, PaneScreen>();
  const order: Place[] = [];

  for (const place of places) {
    if (place === 'main') {
      const before = readMainCondition(live);
      const route = registry.matchRoute(before.pathname);
      if (!route || !canOpen(route.menu.id)) continue;
      const applied = tryApply(route.menu, joinHidden(before.query, before.hidden), global, chartKeysOf('main'));
      if (applied === null) conflicts.push({ place, menuId: route.menu.id });
      if (!applied?.changed) continue;
      if (applied.scopeChanged) anyScopeChanged = true;
      mainBefore = before;
      mainNext = withDetailExpansion(before.pathname + applied.query, hasExpand(live.arrival.url));
      order.push('main');
    } else {
      const id = place.slice(5);
      const item = live.stamp?.side.find(s => s.id === id);
      if (!item || !canMountPaneScreen(registry, canOpen, item.screen)) continue;
      const applied = tryApply(registry.menuById(item.screen.menuId), item.screen.query, global, chartKeysOf(place));
      if (applied === null) conflicts.push({ place, menuId: item.screen.menuId });
      if (!applied?.changed) continue;
      if (applied.scopeChanged) anyScopeChanged = true;
      sideEdits.push({ do: 'edit', id, screen: keepCarried({ menuId: item.screen.menuId, params: item.screen.params, query: applied.query }, item.screen) });
      sideBefores.set(id, item.screen);
      order.push(place);
    }
  }
  if (order.length === 0) return null;
  return {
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
