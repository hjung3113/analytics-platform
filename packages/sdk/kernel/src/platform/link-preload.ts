import { screenModuleFor } from './screen-module';
import type { MenuEntry, RouteMatch } from '../registry/registry';

/**
 * How long the pointer rests on a link, or the link stays focused, before the menu's code downloads (#4380). A pointer passing over a list starts nothing.
 */
export const LINK_PRELOAD_DELAY_MS = 50;

/** The Host's `downloadAhead`: calls `start` at once and one time, and handles the failures of exactly the promises it returns. Without it a rest downloads nothing. */
export type DownloadAhead = (start: () => readonly Promise<unknown>[] | undefined) => void;
/** A timer handle in the browser and in Node (tests). */
export type Timeout = ReturnType<typeof setTimeout>;

/** The shell chunks a menu's route draws. `@ap/app-host` puts it on its `downloadAhead` under this key: a kernel-Host link inside one release, not SDK API. */
type ShellDownloads = (menu: MenuEntry) => readonly Promise<unknown>[];
const LINK_SHELL_DOWNLOADS = Symbol.for('platform:link-shell-downloads');
export const linkShellDownloads = (run: DownloadAhead): ShellDownloads | undefined => (run as { [LINK_SHELL_DOWNLOADS]?: ShellDownloads })[LINK_SHELL_DOWNLOADS];

/** Menus whose declared `preload` is downloading or has downloaded. The first failed file takes the menu out, so a later rest tries again. */
const downloaded = new WeakSet<MenuEntry>();

/** The menu whose code a rest on `href` downloads ahead (06 §5), or null: no menu at the address, none the person can open, the menu already open, or nothing to download (no shell list, managed loader or preload callback). */
export function linkPreloadTarget(href: string, platform: { registry: { matchRoute: (pathname: string) => RouteMatch | null }; canOpen: (menuId: string) => boolean; pathname: string }, shellList: boolean): MenuEntry | null {
  const { registry, canOpen, pathname } = platform;
  const menu = registry.matchRoute(href.split(/[?#]/)[0] ?? '')?.menu;
  if (!menu || (!shellList && !menu.preload && !screenModuleFor(menu)) || !canOpen(menu.id) || registry.matchRoute(pathname)?.menu === menu) return null;
  return menu;
}

/**
 * Starts a managed screen import and any supplemental preload. Use it only for a permitted menu, inside the Host's
 * `downloadAhead`. The outlet and startup reuse the managed attempt and can load it again after a speculative failure.
 */
export function startMenuDownload(menu: MenuEntry | null | undefined): readonly Promise<unknown>[] | undefined {
  const screen = screenModuleFor(menu);
  const download = screen?.status().status === 'idle' ? screen.load(true) : undefined;
  const extra = startMenuPreload(menu);
  return download ? [download, ...(extra ?? [])] : extra;
}

/** Compatibility path for existing preload callbacks and supplemental imports. */
export function startMenuPreload(menu: MenuEntry | null | undefined): readonly Promise<unknown>[] | undefined {
  if (!menu?.preload || downloaded.has(menu)) return undefined;
  let downloads: readonly Promise<unknown>[];
  try { downloads = menu.preload(); } catch { return undefined; }
  downloaded.add(menu);
  // Settles on the first failure, without waiting for the other files.
  void Promise.all(downloads).catch(() => { downloaded.delete(menu); });
  return downloads;
}
