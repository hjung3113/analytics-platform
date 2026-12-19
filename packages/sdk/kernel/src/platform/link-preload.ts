import type { MenuEntry, RouteMatch } from '../registry/registry';

/**
 * How long the pointer rests on a link, or the link stays focused, before the menu's code downloads (#4380). A pointer passing over a list starts nothing.
 */
export const LINK_PRELOAD_DELAY_MS = 50;

/** The Host's `downloadAhead`: runs downloads made ahead of need and keeps quiet about exactly the errors they reject with. Without it a rest downloads nothing. */
export type DownloadAhead = (start: () => readonly Promise<unknown>[] | undefined) => void;
/** A timer handle in the browser and in Node (tests). */
export type Timeout = ReturnType<typeof setTimeout>;

/** Menus whose declared `preload` is downloading or has downloaded. A failed download leaves the map, so a later rest tries again. */
const downloaded = new WeakMap<MenuEntry, true>();

/** The menu whose code a rest on `href` downloads ahead (06 §5), or null: no menu at the address, none the person can open, the menu already open, or no declared `preload`. */
export function linkPreloadTarget(href: string, platform: { registry: { matchRoute: (pathname: string) => RouteMatch | null }; canOpen: (menuId: string) => boolean; pathname: string }): MenuEntry | null {
  const { registry, canOpen, pathname } = platform;
  const menu = registry.matchRoute(href.split(/[?#]/)[0] ?? '')?.menu;
  if (!menu?.preload || !canOpen(menu.id) || registry.matchRoute(pathname)?.menu === menu) return null;
  return menu;
}

/** Runs the menu's declared `preload` through the Host, once per menu while the download is pending or has succeeded. */
export function preloadMenu(menu: MenuEntry, downloadAhead: DownloadAhead): void {
  const { preload } = menu;
  if (!preload || downloaded.has(menu)) return;
  downloaded.set(menu, true);
  downloadAhead(() => {
    try {
      const downloads = preload();
      void Promise.allSettled(downloads).then(results => {
        if (results.some(result => result.status === 'rejected')) downloaded.delete(menu);
      });
      return downloads;
    } catch {
      downloaded.delete(menu);
      return undefined;
    }
  });
}
