/** A measurement tool sets this before the app loads (`apps/platform-e2e/scripts/perf/probe.mjs`); a page that did not pays one read per call. */
type ObservedPage = { __platformObserve?: boolean };

export const observing = () => (globalThis as ObservedPage).__platformObserve === true;

/**
 * States a fact its owner knows as a `platform:` performance mark, on the clock of the Chromium trace. Internal: not a package export.
 * `at` dates a fact that could only be stated later than it happened.
 */
export function observe(name: string, detail: () => object, at?: number): void {
  if (!observing()) return;
  performance.mark(`platform:${name}`, at === undefined ? { detail: detail() } : { detail: detail(), startTime: at });
}
