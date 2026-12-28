import { useMemo } from 'react';
import { useHostPlatformSelector, useMainTab, type PaneScreen } from '@ap/kernel/host';
import type { ShownTab } from './liveTabs';

/** What the history entry shows, as the tab list sees it. */
export function useShownTab(): ShownTab {
  const { tab, sides } = useMainTab();
  const { route, platformScreen, appliedUrl } = useHostPlatformSelector(({ route, platformScreen, appliedUrl }) => ({ route, platformScreen, appliedUrl }), 'shallow');
  return useMemo(() => {
    // An alias address is replaced by its canonical one right after this render.
    if (!route || route.viaAlias || platformScreen !== null) return { tab, screens: [] };
    const at = appliedUrl.indexOf('?');
    const first: PaneScreen = { menuId: route.menu.id, params: { ...route.params }, query: at === -1 ? '' : appliedUrl.slice(at) };
    return sides.length > 0
      ? { tab, screens: [first, ...sides.map(s => s.screen)], sideIds: sides.map(s => s.id) }
      : { tab, screens: [first] };
  }, [tab, sides, route, platformScreen, appliedUrl]);
}
