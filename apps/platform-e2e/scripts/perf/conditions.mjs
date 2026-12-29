// The conditions one run measures under, stated once for both page kinds, the supervisor and the report (#4443).
// Dependency-free: the supervisor imports it, so it must never reach Playwright.

export const VIEWPORT = { width: 1440, height: 900 };
export const LOCALE = 'ko-KR';

/** The named lines of a first visit; `null` sets no limit. */
export const NET_PROFILES = {
  '10mbit': { latencyMs: 40, bitsPerSecond: 10_000_000 },
  lan: { latencyMs: 5, bitsPerSecond: 100_000_000 },
  none: null,
};
export const DEFAULT_NET = '10mbit';

/** First and repeat opens: a document load in a new browser context. They run on a page without the DevTools `Runtime` domain. */
export const isDocumentOpen = action => action.nav === true && action.fresh === true;

/** The line name of an action in a new context: only a first visit (empty cache) has one. */
export const lineOf = (action, net = DEFAULT_NET) => (action.fresh && !action.warm ? net : 'none');

const describeLine = name => ({ name, ...NET_PROFILES[name] });

/** What `results.json` and the header of `results.md` state for the run. */
export const runConditions = ({ sites, browser = null, net = DEFAULT_NET, serverMs = 0, cpu }) => ({
  /** The Chromium version the run launched; `null` when no browser opened. */
  browser,
  builds: Object.fromEntries(sites.map(site => [site.name, site.build ?? 'mock'])),
  firstVisitLine: describeLine(net),
  repeatOpenLine: describeLine('none'),
  serverMs,
  cpu,
  toolShare: { firstOpen: 'excluded', repeatOpen: 'excluded', inAppOpen: 'included', otherAction: 'included' },
});
