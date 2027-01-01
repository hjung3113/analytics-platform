import { pathFor, routeParamNames, withPagePreset, type MenuSuccessor, type Registry } from '../registry/registry';
import type { PaneScreen } from './PaneProviders';
import type { TabStamp } from './tab-stamp';
import type { Recent } from './types';

/**
 * Stored menu references that name a retired id (`createRegistry({ retiredMenus })`, #2330) now name its successor. Both normalizers
 * keep the first entry per menu id and return the same list when nothing changed, so the stable identities of #1671 hold.
 */
export function favoritesWithSuccessors(registry: Registry, list: string[]): string[] {
  if (!list.some(id => registry.successorOf(id) !== null)) return list;
  const out: string[] = [];
  for (const id of list) {
    const next = registry.successorOf(id)?.menu.id ?? id;
    if (!out.includes(next)) out.push(next);
  }
  return out;
}

/**
 * A recent visit of a retired id opens its successor: the stored address through `canonicalHref` (the id's old addresses are aliases of
 * the successor), else the successor's own path with the stored search. A successor that needs route params it cannot get is dropped.
 */
export function recentWithSuccessors(registry: Registry, list: Recent[]): Recent[] {
  if (!list.some(r => registry.successorOf(r.menuId) !== null)) return list;
  const out: Recent[] = [];
  for (const r of list) {
    const successor = registry.successorOf(r.menuId);
    let next: Recent | null = r;
    if (successor !== null) {
      const href = registry.canonicalHref(r.url);
      const q = href.indexOf('?');
      const search = q === -1 ? '' : href.slice(q);
      if (registry.matchRoute(q === -1 ? href : href.slice(0, q))?.menu.id === successor.menu.id) next = { ...r, menuId: successor.menu.id, url: href };
      else if (routeParamNames(successor.menu.path).length === 0) next = { ...r, menuId: successor.menu.id, url: pathFor(successor.menu) + withPagePreset(search, successor.page) };
      else next = null;
    }
    if (next !== null && !out.some(o => o.menuId === next.menuId)) out.push(next);
  }
  return out;
}

/**
 * Stored params of a retired id in the successor's parameter names: the old address whose parameters are exactly the stored keys is built
 * and matched, as a visit to that address would be. Params the successor already names, or that no old address fits, are kept as they
 * are (a pane that cannot be admitted then shows the removed-menu state).
 */
function successorParams(registry: Registry, successor: MenuSuccessor, params: Record<string, string>): Record<string, string> {
  const keys = Object.keys(params);
  const fits = (names: string[]) => names.length === keys.length && names.every(name => typeof params[name] === 'string' && params[name] !== '');
  if (fits(routeParamNames(successor.menu.path))) return params;
  for (const template of successor.paths) {
    if (!fits(routeParamNames(template))) continue;
    let path: string;
    // A stored value no address can carry (a lone surrogate) fits no template; it must not stop the rest of the board (#2330).
    try { path = template.split('/').map(segment => (segment.startsWith(':') ? encodeURIComponent(params[segment.slice(1)] ?? '') : segment)).join('/'); } catch { continue; }
    const matched = registry.matchRoute(path);
    if (matched?.menu.id === successor.menu.id) return matched.params;
  }
  return params;
}

/**
 * A stored screen of a retired menu id as its successor's screen (`createRegistry({ retiredMenus })`, #2330): the successor's id, the
 * successor's param names, and the retired id's page preset added where the query does not hold the key. Returns the same screen object
 * when its menu is not retired.
 */
export function successorScreen(registry: Registry, screen: PaneScreen): PaneScreen {
  const successor = registry.successorOf(screen.menuId);
  if (successor === null) return screen;
  return {
    menuId: successor.menu.id,
    params: successorParams(registry, successor, screen.params),
    query: withPagePreset(screen.query, successor.page),
    ...(screen.carried && { carried: screen.carried }),
  };
}

/** A history tab stamp with every retired side screen moved to its successor; the same stamp object when none is retired. */
export function tabStampWithSuccessors(registry: Registry, stamp: TabStamp | undefined): TabStamp | undefined {
  if (!stamp) return stamp;
  let changed = false;
  const side = stamp.side.map(item => {
    const screen = successorScreen(registry, item.screen);
    if (screen === item.screen) return item;
    changed = true;
    return { ...item, screen };
  });
  return changed ? { ...stamp, side } : stamp;
}
