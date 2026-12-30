import { buildQuery, parseQuery, sameGlobal, type GlobalContext, type Pair } from '@ap/contracts';
import { pathFor, routeParamNames, type MenuEntry, type Registry } from '../registry/registry';
import { enterPane } from '../links/detail-expansion';
import type { PaneScreen } from '../platform/platform';
import { hasDotSegment } from './location';

type ResetRule = Pick<MenuEntry, 'contextResetKeys'>;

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
 * `query` (a screen's saved address, leading `?` or empty) with its analysis Context replaced by `global`: the screen keeps its own
 * page keys and extras except the menu's `contextResetKeys`, exactly as a Context write on that screen would leave them. Pure; throws
 * `ContractError` when `query` does not parse for this menu, so callers decide what an unreadable address means.
 */
export function withPaneContext(menu: Pick<MenuEntry, 'pageKeys' | 'contextResetKeys' | 'repeatedPageKeys'>, query: string, global: GlobalContext): string {
  const parsed = parseQuery(query, menu.pageKeys, { repeated: menu.repeatedPageKeys });
  return buildQuery(global, dropResetKeys(menu, parsed.page, parsed.global, global), parsed.extras);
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
