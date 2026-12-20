import { useCallback } from 'react';
import { type GroupDef, type MenuEntry, useI18n } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { isSidebarMenu } from './sidebarVisibility';

export type PlatformMenuSection = { group: GroupDef; items: MenuEntry[] };

/**
 * Platform destinations (ADR-0070): the openable menus of every global group (`space: null`), in group order.
 * Judged only by each menu's own permission; they are never spaces. The platform home menu is shown as `홈`.
 */
export function usePlatformMenu(): { sections: PlatformMenuSection[]; labelOf: (menu: MenuEntry) => string } {
  const { t, tx } = useI18n();
  const homeId = useHostPlatformSelector(platform => platform.registry.platformHome?.id);
  const sections = useHostPlatformSelector(({ registry, globalMenus, resolveLink }) => registry.groups.filter(group => group.space === null)
    .map(group => ({ group, items: globalMenus.filter(menu => menu.group === group.id && isSidebarMenu(menu) && resolveLink(menu.id).allowed) }))
    .filter(section => section.items.length > 0), sameSections);
  const labelOf = useCallback((menu: MenuEntry) => menu.id === homeId ? t('home') : tx(menu.label), [homeId, t, tx]);
  return { sections, labelOf };
}

function sameSections(a: PlatformMenuSection[], b: PlatformMenuSection[]): boolean {
  return a.length === b.length && a.every((section, index) => {
    const next = b[index];
    return next !== undefined && next.group === section.group && next.items.length === section.items.length &&
      section.items.every((menu, item) => menu === next.items[item]);
  });
}
