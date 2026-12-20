import type { MenuEntry } from '@ap/kernel';

/**
 * Shell chunks the initial route can draw (the page frame, the condition bar), downloaded while the session is still being asked for, so
 * the open gains no round trip (#4380). Only the Host starts them, through its own runner: a failed download made ahead of need must not show the
 * new-version notice, and the screen that needs the chunk loads it again and reports its own failure. `@ap/app-host` (`start.tsx`) reads the
 * function from `RouteOutlet` under this key. It is a Host-shell link inside one release, not SDK API, so no declaration names it.
 */
const START_DOWNLOADS = Symbol.for('platform:shell-start-downloads');

/** Puts `start` on `outlet` for the Host. Each call of `start` returns one promise per chunk. */
export function declareStartDownloads(outlet: object, start: (menu?: MenuEntry) => readonly Promise<unknown>[]): void {
  Object.defineProperty(outlet, START_DOWNLOADS, { value: start });
}
