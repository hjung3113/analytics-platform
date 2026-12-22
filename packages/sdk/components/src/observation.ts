/** A measurement tool sets this before the app loads (`apps/platform-e2e/scripts/perf/probe.mjs`); a page that did not pays one read. */
type ObservedPage = { __platformObserve?: boolean };

export const observing = () => (globalThis as ObservedPage).__platformObserve === true;

/**
 * States a fact its owner knows as a `platform:` performance mark, on the clock of the Chromium trace. Internal: not a package export.
 * Ask `observing` before building anything for it, `detail` included.
 */
export function observe(name: string, detail: object): void {
  if (observing()) performance.mark(`platform:${name}`, { detail });
}
