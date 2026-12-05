import { buildQuery, carriesReturnTo, RETURN_TO_KEY, type GlobalContext, type Pair } from '@ap/contracts';
import { analysisSelectionParam, parseAnalysisSelection } from '../context/analysisSelectionCodec';
import { NAVIGATION_URL_MAX_LENGTH } from '../context/shareLink';
import { withoutSiteBound } from '../context/siteBound';
import type { PlatformLocation } from '../context/location';
import { stripDetailExpansion } from '../links/detail-expansion';
import { queryMissingRequired } from '../query/draft-state';
import { menuAnalysisSelections, type LentSelectionWriter } from '../registry/analysis-selections';
import { pathFor, type MenuEntry, type Registry, type RouteMatch } from '../registry/registry';
import type { CarriedSelection } from './return-origin';
import type { DroppedSelection, HostPlatform, LinkOptions, SelectionLinkResolution } from './types';

export type LinkCarry = 'none' | 'page' | 'analysis';
export type OpeningOutput = { key: string; objectId: string };

function planSelectionCarry(source: MenuEntry | undefined, target: MenuEntry, page: readonly Pair[], explicit: LinkOptions['page'], { sameScope }: { sameScope: boolean }, lent: readonly LentSelectionWriter[], openingOutput?: OpeningOutput) {
  const inbound = target.analysisSelectionInbound ?? [];
  const candidates = new Map<string, Pair[][]>();
  const droppedSelections: DroppedSelection[] = [];
  // A key written only by a lent panel carries like the menu's own outputs (#2763 R C5).
  const channels = source ? menuAnalysisSelections(source, lent) : [];
  for (const [key, channel] of channels) {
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

type LinkSnapshot = {
  registry: Registry;
  route: RouteMatch | null;
  visibleUrl: string;
  global: GlobalContext;
  page: readonly Pair[];
  canOpen: HostPlatform['canOpen'];
  location: Pick<PlatformLocation, 'href'>;
};
type LinkPlan = { link: SelectionLinkResolution; selection?: { carried: CarriedSelection; scopeId: string | null } };

// Context Link helper (§22/§6.4): every registered global is preserved regardless of target support;
// page-owned state and unregistered extras are never copied implicitly — the one exception is a carry set's
// page keys between member menus of that same set, in any space (ADR-0081 decision 4 as replaced by #1099b). Changing the site applies the same
// site boundary as setGlobal (ADR-0153) to the values carried over from the current URL — values the caller
// passes explicitly are meant for the destination and stay. `allowed` is a display hint (permission, plus
// space entry for a space menu — a global utility menu is permission only, 06 §9.1); the server re-checks on arrival.
// An id this assembly does not register resolves to `none` (no href, never a permission reason, ADR-0158); `linkTo` keeps throwing for it.
export function resolveLink({ registry, route, visibleUrl, global, page, canOpen, location }: LinkSnapshot, menuId: string, options: LinkOptions, carry: LinkCarry, openingOutput?: OpeningOutput): LinkPlan {
  if (!registry.has(menuId)) return { link: { kind: 'none', href: null, allowed: false, droppedPageKeys: [] } };
  const target = registry.menuById(menuId);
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
  let plan: ReturnType<typeof planSelectionCarry> | undefined;
  if (carry === 'analysis') {
    const lent = route ? registry.lentPanels(route.menu.id) : [];
    plan = planSelectionCarry(route?.menu, target, page, options.page, { sameScope: g.scopeId === global.scopeId }, lent, openingOutput);
  }
  let finalPairs = basePairs.concat(plan?.selections.flatMap(selection => selection.pairs) ?? []);
  let href = path + buildQuery(g, finalPairs);
  if (plan) {
    while (true) {
      const deployed = new URL(location.href(href), 'http://app.invalid');
      if (deployed.pathname.length + deployed.search.length <= NAVIGATION_URL_MAX_LENGTH) break;
      const dropped = plan.selections.pop();
      if (!dropped) return { link: { kind: 'tooLong', href: null, allowed: false, droppedPageKeys: [], droppedSelections: plan.droppedSelections } };
      plan.droppedSelections.push({ dimension: dropped.dimension, reason: 'length' });
      finalPairs = finalPairs.slice(0, finalPairs.length - dropped.pairs.length);
      href = path + buildQuery(g, finalPairs);
    }
  }
  const carriedSelection = plan?.selections.length
    ? Object.fromEntries(plan.selections.map(({ pairs }) => {
        const head = pairs[0];
        if (head === undefined) throw new Error('A carried selection requires a pair');
        return [head[0], pairs.map(([, value]) => value)] as const;
      }))
    : undefined;
  const allowed = canOpen(menuId);
  const requiredPagePairs = plan ? finalPairs : pagePairs;
  const missingRequired = allowed ? queryMissingRequired(target, g, requiredPagePairs) : [];
  const link = {
    kind: 'link' as const,
    href,
    allowed,
    ...(plan && { droppedSelections: plan.droppedSelections }),
    ...(missingRequired.length > 0 && { missingRequired }),
    droppedPageKeys: requested.map(([k]) => k).filter(k => !target.pageKeys.includes(k)),
  };
  return carriedSelection ? { link, selection: { carried: carriedSelection, scopeId: g.scopeId } } : { link };
}
