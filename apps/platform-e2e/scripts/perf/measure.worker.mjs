// Worker process for the action-speed benchmark (#4443, design §7).
// Holds Playwright browser, Sites, static servers, `recordAction`, and `analyze`.
// Plain `await` and `try/finally` only; no deadline-race wrappers.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { actions as actionList } from './actions.mjs';
import { analyze } from './analyze.mjs';
import { Site, guardedLaunchOptions, recordAction } from './record.mjs';
import { serve, serializeError } from './worker-host.mjs';

const firstLine = error => String(error?.message ?? error).split('\n')[0].slice(0, 400);

async function defaultFetchReactRegion(site) {
  const nothing = new Map();
  try {
    const html = await (await fetch(`${site.url}/`)).text();
    const source = html.match(/src="([^"]*\/index-[^"/]+\.js)"/)?.[1];
    if (!source) return nothing;
    const url = new URL(source, site.url).href;
    const text = await (await fetch(url)).text();
    const from = text.indexOf('react.transitional.element');
    const to = text.lastIndexOf('createRoot');
    if (from < 0 || to <= from) return nothing;
    const lines = [0];
    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) lines.push(at + 1);
    return new Map([['main', { lines }], [url, [Math.max(0, from - 200_000), to + 40_000]]]);
  } catch {
    return nothing;
  }
}

/**
 * Creates the `{ open, attempt, close }` handlers served over Node IPC.
 * Ledger entries are buffered and travel only inside replies (L5).
 */
export function createHandlers(deps = {}) {
  const {
    launch = () => chromium.launch(guardedLaunchOptions(chromium)),
    actions: providedActions = actionList,
    runRecord = recordAction,
    createSite = (site, browser, options, onRequest) => new Site(site, browser, options, onRequest),
    fetchReactRegion = defaultFetchReactRegion,
  } = deps;

  const actionsById = new Map(providedActions.map(action => [action.id, action]));
  let browser = null;
  let options = null;
  const sites = new Map();
  let entries = [];
  let activeAttempt = null;

  const onRequest = entry => {
    entries.push({
      site: entry.site,
      contextId: entry.contextId,
      url: entry.url,
      baseURL: entry.baseURL,
      attempt: activeAttempt,
    });
  };

  const drainEntries = () => {
    const out = entries;
    entries = [];
    return out;
  };

  return {
    async open({ options: openOptions, sites: siteSpecs }) {
      options = openOptions;
      browser = await launch();
      const opened = [];
      for (const spec of siteSpecs) {
        const site = createSite(spec, browser, options, onRequest);
        sites.set(spec.name, site);
        await site.open();
        if (options.profile) site.reactRegion = await fetchReactRegion(site);
        opened.push({ name: site.name, target: site.target, url: site.url });
      }
      return { browser: browser.version(), sites: opened };
    },

    async attempt({ attemptId, site: siteName, actionId, round, repeat }, { emitPhase }) {
      const site = sites.get(siteName);
      if (!site) throw new Error(`unknown site in worker: ${siteName}`);
      const action = actionsById.get(actionId);
      if (!action) throw new Error(`unknown action in worker: ${actionId}`);
      activeAttempt = attemptId;
      try {
        const captured = await runRecord(site, action, { round, repeat, attemptId, emitPhase });
        let outcome;
        if (captured.error) {
          outcome = {
            ok: false,
            reason: firstLine(captured.error),
            absentBefore: captured.absentBefore ?? null,
            errors: captured.errors ?? [],
            screenshot: captured.screenshot ?? null,
            pageText: captured.pageText ?? null,
            meta: null,
          };
        } else {
          try {
            const metrics = analyze(captured.recording, action, { reactRegion: site.reactRegion });
            outcome = {
              ok: true,
              metrics,
              absentBefore: captured.absentBefore ?? null,
              errors: [],
              screenshot: null,
              pageText: null,
              meta: {
                traceEndMs: captured.recording?.meta?.traceEndMs,
                eventCount: captured.recording?.meta?.eventCount,
              },
            };
          } catch (error) {
            outcome = {
              ok: false,
              reason: firstLine(error),
              absentBefore: captured.absentBefore ?? null,
              errors: captured.errors ?? [],
              screenshot: captured.screenshot ?? null,
              pageText: captured.pageText ?? null,
              meta: null,
            };
          }
        }
        return {
          contextId: captured.contextId ?? null,
          entries: drainEntries(),
          outcome,
        };
      } finally {
        activeAttempt = null;
      }
    },

    async close() {
      let firstError = null;
      for (const site of sites.values()) {
        try {
          await site.close();
        } catch (error) {
          firstError ??= error;
        }
      }
      sites.clear();
      if (browser) {
        const target = browser;
        browser = null;
        try {
          await target.close();
        } catch (error) {
          firstError ??= error;
        }
      }
      const replyEntries = drainEntries();
      if (firstError) {
        return { entries: replyEntries, error: serializeError(firstError) };
      }
      return { entries: replyEntries, error: null };
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  serve(createHandlers());
}
