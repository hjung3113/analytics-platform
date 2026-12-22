/** A measurement tool sets this before the app loads (`apps/platform-e2e/scripts/perf/probe.mjs`); a page that did not pays one read per call. */
type ObservedPage = { __platformObserve?: boolean };

export const observing = () => (globalThis as ObservedPage).__platformObserve === true;

/** States a fact its owner knows as a `platform:` performance mark, on the clock of the Chromium trace. Internal: not a package export. */
export function observe(name: string, detail: () => object): void {
  if (!observing()) return;
  performance.mark(`platform:${name}`, { detail: detail() });
}
