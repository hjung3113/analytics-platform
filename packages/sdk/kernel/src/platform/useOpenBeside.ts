import { useContext, useMemo, useSyncExternalStore } from 'react';
import { periodFromTimeRange, type GlobalContext } from '@ap/contracts';
import { placeableMenus, type MenuEntry } from '../registry/registry';
import { MainTabContext, SideScreenContext } from './contexts';
import { useHostPlatformOptional, useScreenPlace } from './platform';
import { useTabKey } from './useMainTab';

const noSubscribe = () => () => {};
/** At most seven side screens beside the first one (eight screens in a tab). */
const MAX_SIDE_SCREENS = 7;

type Period = { [K in 'from' | 'to']: NonNullable<GlobalContext[K]> };
export type OpenBeside = {
  /**
   * Every menu a pane can hold that the person can open. `usesPeriod`: the menu applies a period, so a range opened with it takes effect.
   * `full`: the tab is at its screen cap (`maxScreens`) and this menu has no side pane to replace, so `open` would refuse it.
   */
  menus: readonly { menu: MenuEntry; usesPeriod: boolean; full?: boolean }[];
  /** The most screens a tab may hold (the first screen plus its side screens). */
  maxScreens?: number;
  /**
   * Opens a menu of the list beside the first screen, or in place of the one already there, as one Back step. It gets the first screen's
   * conditions, with `period` in place of theirs where the menu uses one (`useCarriedPeriod`); it must lie inside the period applied there.
   * False when nothing was written, as for `useMainTab().setSide`.
   */
  open: (menuId: string, period: Period | null) => boolean;
};

/** Opening another menu beside the main screen («옆에 열기», #4523). Null inside a pane or a preview and in a host without `mainTabs`. */
export function useOpenBeside(): OpenBeside | null {
  const tabs = useContext(MainTabContext);
  const screenKey = useTabKey();
  const { registry, canOpen, paneId, resolveLink, route, global } = useHostPlatformOptional() ?? {};
  // Only changes at the screen cap, so opening/closing side panes below the cap does not churn `useOpenBeside()` identity.
  const capKey = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, () => {
    const current = tabs?.sides();
    if (!current || current.length < MAX_SIDE_SCREENS) return '';
    return [...new Set(current.map(item => item.screen.menuId))].sort().join('\n');
  });
  const [menuId, from, to] = [route?.menu.id, global?.from ?? null, global?.to ?? null];
  return useMemo(() => {
    if (!tabs || !registry || !canOpen || !resolveLink || paneId !== null || menuId === undefined) return null;
    const openMenuIds = capKey === '' ? null : new Set(capKey.split('\n'));
    const menus = placeableMenus(registry, canOpen).map(menu => ({
      menu,
      usesPeriod: menu.context.time === 'apply',
      ...(openMenuIds && !openMenuIds.has(menu.id) ? { full: true } : {}),
    }));
    return {
      menus,
      maxScreens: MAX_SIDE_SCREENS + 1,
      open: (targetId, period) => {
        const target = menus.find(({ menu }) => menu.id === targetId);
        const applied = target?.usesPeriod ? period : null;
        if (applied && !periodFromTimeRange(applied, { from, to })) return false;
        const link = target && resolveLink(targetId, applied ? { global: applied } : {});
        if (link?.kind !== 'link') return false;
        const current = tabs.sides();
        const over = current.length <= 1
          ? current[0]?.id ?? null
          : current.find(item => item.screen.menuId === targetId)?.id ?? null;
        if (over === null && current.length >= MAX_SIDE_SCREENS) return false;
        const at = link.href.indexOf('?');
        return tabs.writeSide(screenKey, {
          do: 'open',
          over,
          screen: {
            menuId: targetId, params: {}, query: at === -1 ? '' : link.href.slice(at),
            ...(applied && (applied.from !== from || applied.to !== to) && { carried: { menuId, before: { from, to } } }),
          },
        }, { kind: 'navigate', opens: true });
      },
    };
  }, [tabs, screenKey, registry, canOpen, paneId, resolveLink, menuId, from, to, capKey]);
}

/**
 * Whether this screen shares the window with another («옆에 열기»): the first screen while one is beside it, and the one beside it. For a
 * layout that needs the room of a whole window. A width alone does not tell, since a docked drawer narrows a screen too. False in a pane.
 */
export function useSideBySide(): boolean {
  const place = useScreenPlace();
  const tabs = useContext(MainTabContext);
  const hasSide = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, () => (tabs ? tabs.sides().length > 0 : false));
  return place === 'side' || (place === 'main' && hasSide);
}

/**
 * On a screen beside the first one, while its period is still the range it was opened with: the menu the range was selected in, and
 * `clear`, which puts back the period the first screen had then. Null anywhere else and once the period was changed.
 */
export function useCarriedPeriod(): { source: MenuEntry | undefined; clear: () => void } | null {
  const sideId = useContext(SideScreenContext);
  const tabs = useContext(MainTabContext);
  const carried = useSyncExternalStore(
    tabs?.subscribe ?? noSubscribe,
    () => (sideId !== null && tabs ? tabs.sides().find(item => item.id === sideId)?.screen.carried ?? null : null),
  );
  const { registry, setGlobal } = useHostPlatformOptional() ?? {};
  return useMemo(() => (sideId !== null && carried && registry && setGlobal
    ? { source: registry.has(carried.menuId) ? registry.menuById(carried.menuId) : undefined, clear: () => { setGlobal(carried.before); } } : null), [sideId, carried, registry, setGlobal]);
}
