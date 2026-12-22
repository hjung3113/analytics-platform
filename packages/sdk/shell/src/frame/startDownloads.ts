import type { MenuEntry } from '@ap/kernel';

/**
 * Shell chunks the opened screen draws (the module/planned page frame, the condition bar), downloaded while the session is still being asked for,
 * so routes that need them gain no round trip while ordinary screens skip them (#4380, #4443). Only the Host starts them, through its own runner:
 * a failed download made ahead of need must not show the new-version notice, and the screen that needs the chunk loads it again and reports its
 * own failure. `@ap/app-host` (`shell-downloads.ts`, for the start screen and link rests) reads the function from `RouteOutlet` under this key. It is a Host-shell link inside one release, not
 * SDK API, so no declaration names it.
 */
const START_DOWNLOADS = Symbol.for('platform:shell-start-downloads');

/** Puts `start` on `outlet` for the Host. Calling `start()` with no menu keeps both chunks for older callers; with a menu it returns only what that route draws, and with `idleOnly` only the parts nothing has started. */
export function declareStartDownloads(outlet: object, start: (menu?: MenuEntry, idleOnly?: boolean) => readonly Promise<unknown>[]): void {
  Object.defineProperty(outlet, START_DOWNLOADS, { value: start });
}
