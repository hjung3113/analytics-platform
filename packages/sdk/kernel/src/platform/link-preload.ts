import type { MenuEntry, RouteMatch } from '../registry/registry';

/**
 * How long the pointer rests on a link, or the link stays focused, before the menu's code downloads (#4380). A pointer passing over a list starts nothing.
 */
export const LINK_PRELOAD_DELAY_MS = 50;

/** The Host's `downloadAhead`: calls `start` at once and one time, and handles the failures of exactly the promises it returns. Without it a rest downloads nothing. */
export type DownloadAhead = (start: () => readonly Promise<unknown>[] | undefined) => void;
/** A timer handle in the browser and in Node (tests). */
export type Timeout = ReturnType<typeof setTimeout>;

/** Menus whose declared `preload` is downloading or has downloaded. The first failed file takes the menu out, so a later rest tries again. */
const downloaded = new WeakSet<MenuEntry>();

/** The menu whose code a rest on `href` downloads ahead (06 §5), or null: no menu at the address, none the person can open, the menu already open, or no declared `preload`. */
export function linkPreloadTarget(href: string, platform: { registry: { matchRoute: (pathname: string) => RouteMatch | null }; canOpen: (menuId: string) => boolean; pathname: string }): MenuEntry | null {
  const { registry, canOpen, pathname } = platform;
  const menu = registry.matchRoute(href.split(/[?#]/)[0] ?? '')?.menu;
  if (!menu?.preload || !canOpen(menu.id) || registry.matchRoute(pathname)?.menu === menu) return null;
  return menu;
}

/**
 * Starts the menu's declared `preload`, once per menu while it is downloading or has downloaded. The start screen and links share this, so
 * neither repeats the other. Call it inside the Host's `downloadAhead`: a runner that does not start it leaves the menu for a later rest.
 */
export function startMenuDownload(menu: MenuEntry | null | undefined): readonly Promise<unknown>[] | undefined {
  if (!menu?.preload || downloaded.has(menu)) return undefined;
  let downloads: readonly Promise<unknown>[];
  try { downloads = menu.preload(); } catch { return undefined; }
  downloaded.add(menu);
  // Settles on the first failure, without waiting for the other files.
  void Promise.all(downloads).catch(() => { downloaded.delete(menu); });
  return downloads;
}
