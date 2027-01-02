import { buildQuery, CONTEXT_FIELDS, emptyGlobal, parseQuery, sameGlobal, serializeGlobal, type ContextKey, type GlobalContext, type Pair, type ParsedQuery } from '@ap/contracts';
import { pathFor, routeParamNames, type MenuEntry, type Registry } from '../registry/registry';
import { enterPane } from '../links/detail-expansion';
import { withoutSiteBound } from './siteBound';
import type { ReturnContextKey } from '../platform/types';
import type { PaneScreen } from '../platform/platform';
import { hasDotSegment } from './location';

type ResetRule = Pick<MenuEntry, 'contextResetKeys'>;
type ScreenQueryMenu = Pick<MenuEntry, 'pageKeys' | 'contextResetKeys' | 'repeatedPageKeys'>;

export type AppliedGlobal = { global: GlobalContext; query: string; scopeChanged: boolean; changed: boolean; periodChanged: boolean };

/**
 * The one rule for a deliberate global-Context change (06 §6.4): the menu's `contextResetKeys` (e.g. the result-set page index) leave
 * the page pairs when `next` differs from `current`, and stay when it does not. `setGlobal` and `withPaneContext` both use it.
 * Kernel-internal (no longer a public export since #660); outside the kernel use `withPaneContext`.
 */
export function dropResetKeys(menu: ResetRule | null | undefined, pairs: Pair[], current: GlobalContext, next: GlobalContext): Pair[] {
  const keys = menu?.contextResetKeys;
  if (!keys || keys.length === 0 || sameGlobal(current, next)) return pairs;
  return pairs.filter(([k]) => !keys.includes(k));
}

/**
 * The one rule for what a new global Context does to a parsed screen (06 §6.4): a Scope change clears site-bound fields unless the patch
 * itself supplies them; any Context change drops `resetKeys` (the menu's `contextResetKeys` plus any person-made chart channels), while
 * keeping other page keys (including hidden ones) and extras. Used by both `setGlobal` and `applyConditions`.
 */
export function applyGlobalPatch(
  current: Pick<ParsedQuery, 'global' | 'page' | 'extras'>,
  patch: Partial<GlobalContext>,
  resetKeys?: readonly string[],
): AppliedGlobal {
  const scopeChanged = 'scopeId' in patch && patch.scopeId !== current.global.scopeId;
  const global: GlobalContext = scopeChanged ? { ...withoutSiteBound(current.global), ...patch } : { ...current.global, ...patch };
  if (global.condition === null && global.prcGroups === null) global.membershipBasis = null;
  const changed = !sameGlobal(current.global, global);
  const periodChanged = current.global.from !== global.from || current.global.to !== global.to;
  const page = resetKeys && resetKeys.length > 0 && changed
    ? current.page.filter(([k]) => !resetKeys.includes(k))
    : current.page;
  return { global, query: buildQuery(global, page, current.extras), scopeChanged, changed, periodChanged };
}

/** Parses `query` with `menu` and any person-made `chartKeys`, then applies `patch` with the one global-Context rule. */
export function applyScreenGlobal(
  menu: ScreenQueryMenu | null | undefined,
  query: string,
  patch: Partial<GlobalContext>,
  chartKeys?: readonly string[],
): AppliedGlobal {
  const { parsed, resetKeys } = readScreenGlobal(menu, query, chartKeys);
  return applyGlobalPatch(parsed, patch, resetKeys);
}

function readScreenGlobal(menu: ScreenQueryMenu | null | undefined, query: string, chartKeys?: readonly string[]) {
  const allPageKeys = chartKeys?.length ? [...menu?.pageKeys ?? [], ...chartKeys] : menu?.pageKeys ?? [];
  const repeated = chartKeys?.length ? [...menu?.repeatedPageKeys ?? [], ...chartKeys] : menu?.repeatedPageKeys;
  const resetKeys = chartKeys?.length ? [...menu?.contextResetKeys ?? [], ...chartKeys] : menu?.contextResetKeys;
  const parsed = parseQuery(query, allPageKeys, { repeated });
  return { parsed, resetKeys };
}

/** Conditions from another screen must share one basis with any retained membership filter. */
export function applyConditionsPatch(
  current: Parameters<typeof applyGlobalPatch>[0],
  patch: Partial<GlobalContext>,
  resetKeys?: readonly string[],
): AppliedGlobal | null {
  const scopeChanged = 'scopeId' in patch && patch.scopeId !== current.global.scopeId;
  const { prcGroups, condition, membershipBasis } = current.global;
  const givesMembership = !!patch.prcGroups?.length || Object.keys(patch.condition ?? {}).length > 0;
  const keepsMembership = !scopeChanged && ((patch.prcGroups === undefined && !!prcGroups?.length)
    || (patch.condition === undefined && condition !== null));
  const incomingBasis = patch.membershipBasis ?? null;
  if (givesMembership && keepsMembership && incomingBasis !== membershipBasis) return null;
  return applyGlobalPatch(current, {
    ...patch,
    membershipBasis: givesMembership ? incomingBasis : keepsMembership ? membershipBasis : null,
  }, resetKeys);
}

export function applyScreenConditions(menu: ScreenQueryMenu | null | undefined, query: string, patch: Partial<GlobalContext>, chartKeys?: readonly string[]) {
  const { parsed, resetKeys } = readScreenGlobal(menu, query, chartKeys);
  return applyConditionsPatch(parsed, patch, resetKeys);
}

const hasMembership = (key: ContextKey) => key === 'prcGroup' || key === 'condition';

/** The canonical address value for a single condition, including its membership basis if it has one. */
export function contextKeyValue(global: GlobalContext, key: ReturnContextKey): string | null {
  if (key === 'scope') return global.scopeId;
  const part = Object.fromEntries(CONTEXT_FIELDS[key].map(field => [field, global[field]]));
  const pairs = serializeGlobal({ ...emptyGlobal, ...part, membershipBasis: hasMembership(key) ? global.membershipBasis : null }).slice(1);
  return pairs.length ? JSON.stringify(pairs) : null;
}

/** The conditions a source screen gives to a recipient that already has its own Context. */
export function conditionsPatch({ context }: Pick<MenuEntry, 'context'>, global: GlobalContext): Partial<GlobalContext> {
  const patch: Partial<GlobalContext> = {};
  if (global.scopeId) patch.scopeId = global.scopeId;
  for (const key of Object.keys(CONTEXT_FIELDS) as ContextKey[]) {
    const capability = context[key];
    if (capability === 'unsupported') continue;
    const fields = CONTEXT_FIELDS[key];
    const present = fields.every(field => global[field] !== null && global[field] !== '');
    if (!present && (capability === 'reference' || key === 'time' || key === 'metric')) continue;
    Object.assign(patch, Object.fromEntries(fields.map(field => [field, global[field]])));
    if (present && hasMembership(key)) patch.membershipBasis = global.membershipBasis;
  }
  return patch;
}

/**
 * `query` (a screen's saved address, leading `?` or empty) with its analysis Context replaced by `global`: the screen keeps its own
 * page keys and extras except the menu's `contextResetKeys`, exactly as a Context write on that screen would leave them. Pure; throws
 * `ContractError` when `query` does not parse for this menu, so callers decide what an unreadable address means.
 */
export function withPaneContext(menu: ScreenQueryMenu, query: string, global: GlobalContext): string {
  return applyScreenGlobal(menu, query, global).query;
}

/** The virtual address of a pane, using the same query prefix as its screen provider. */
export function paneHref(registry: Registry, screen: PaneScreen): string {
  const query = screen.query === '' || screen.query.startsWith('?') ? screen.query : `?${screen.query}`;
  return pathFor(registry.menuById(screen.menuId), screen.params) + enterPane(query);
}

/** Whether a stored screen still resolves to its own menu and route parameters. */
export function hasPaneAddress(registry: Registry, screen: PaneScreen): boolean {
  const menu = registry.menus.find(item => item.id === screen.menuId);
  if (!menu) return false;
  const names = routeParamNames(menu.path);
  if (Object.keys(screen.params).length !== names.length
    || !names.every(name => Object.hasOwn(screen.params, name) && typeof screen.params[name] === 'string' && screen.params[name] !== '')) return false;
  let path: string;
  try { path = pathFor(menu, screen.params); } catch { return false; }
  if (hasDotSegment(path)) return false;
  const matched = registry.matchRoute(path);
  return matched?.menu.id === menu.id && names.every(name => matched.params[name] === screen.params[name]);
}

/** A pane can show this address. An admitted menu can still show a permission denial. */
export function admitPaneScreen(registry: Registry, screen: PaneScreen): boolean {
  return hasPaneAddress(registry, screen) && registry.menuById(screen.menuId).features.board === true;
}

/** A pane can mount the menu itself, after both space-entry and menu permission checks. */
export function canMountPaneScreen(registry: Registry, canOpen: (menuId: string) => boolean, screen: PaneScreen): boolean {
  return admitPaneScreen(registry, screen) && canOpen(screen.menuId);
}
