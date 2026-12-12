import type { MenuEntry } from '@ap/kernel';

export function isSidebarMenu(menu: Pick<MenuEntry, 'navHidden' | 'sidebarHidden'>): boolean {
  return !menu.navHidden && !menu.sidebarHidden;
}
