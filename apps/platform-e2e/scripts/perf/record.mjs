// Browser recording layer for the trace-based benchmark (#4443, design §7).
// Runs inside an isolated worker process: plain `await` and `try/finally`, NO deadline-race wrappers.
// The supervisor owns every hard deadline and kills the worker + browser process group on hang/exit.
import { readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCALE, NET_PROFILES, VIEWPORT, isDocumentOpen, lineOf } from './conditions.mjs';
import { BOOTSTRAP_PATH, serveStatic } from './serve.mjs';
import { installErrorLog, installProbe, QUIET_MS } from './probe.mjs';
import { PRE_INPUT_MS } from './analyze.mjs';
import { RawPage } from './raw-page.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const LAUNCH_WRAPPER_PATH = join(here, 'launch-browser.sh');

/**
 * The executable Playwright's default `chromium.launch()` (headless, no channel) runs: the
 * `chromium-headless-shell` registry entry (FINAL27 C15). `browserType.executablePath()` names the
 * full Chromium instead, which is the headed default. The shell lives in the registry directory
 * beside the full build of the same revision; `launch.live.mjs` proves this against a real launch
 * (it runs in the Playwright image job of CI; `record.test.mjs` covers the path lookup without a browser).
 */
export function defaultChromiumExecutable(browserType) {
  const executable = browserType.executablePath();
  // The revision directory is the nearest matching ancestor of the executable: the cache root itself may
  // sit under a `chromium-<number>` directory (C18), so the first match from the path start can be the wrong one.
  const chromiumDir = nearestRevisionDir(executable);
  const shellDir = join(dirname(chromiumDir), basename(chromiumDir).replace(/^chromium-/, 'chromium_headless_shell-'));
  const shell = readdirSync(shellDir, { recursive: true, encoding: 'utf8' })
    .find(entry => /^chrome-headless-shell(\.exe)?$/.test(entry.split(/[\\/]/).pop()));
  if (!shell) throw new Error(`chromium-headless-shell is not installed under ${shellDir}; run playwright install chromium`);
  return join(shellDir, shell);
}

/** The nearest ancestor directory of `path` that is a Playwright Chromium revision directory (`chromium-<rev>`). */
function nearestRevisionDir(path) {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    if (/^chromium-\d+$/.test(basename(dir))) return dir;
    if (dirname(dir) === dir) throw new Error(`cannot locate the Playwright registry directory from ${path}`);
  }
}

/**
 * Returns Playwright `chromium.launch()` options that route launch through `launch-browser.sh`
 * so the supervisor owns the detached browser process group from creation (design §7, C2),
 * while running the same binary the unguarded default launch runs (C15).
 */
export function guardedLaunchOptions(browserType) {
  const pgidDir = process.env.AP_BENCH_PGID_DIR;
  const stopFlag = process.env.AP_BENCH_STOP_FLAG;
  if (!pgidDir || !stopFlag) return {};
  return {
    executablePath: LAUNCH_WRAPPER_PATH,
    env: {
      ...process.env,
      AP_BENCH_REAL_CHROME: defaultChromiumExecutable(browserType),
      AP_BENCH_PGID_DIR: pgidDir,
      AP_BENCH_STOP_FLAG: stopFlag,
    },
  };
}

export const STOP_MARGIN_MS = 80;
const DIAG_TIMEOUT_MS = 5_000;
const PARK_TIMEOUT_MS = 3_000;
/** The bound of the reads before the input. */
const EFFECT_TIMEOUT_MS = 5_000;
const EFFECT_POLL_MS = 100;

export const TRACE_CATEGORIES = [
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'disabled-by-default-devtools.timeline.frame',
  'blink.user_timing',
  'loading',
].join(',');

export const PROFILE_CATEGORIES = [
  TRACE_CATEGORIES,
  'v8.execute',
  'disabled-by-default-v8.cpu_profiler',
].join(',');

/** Thrown when `awaitStop` exhausts its deadline between polls; carries phase and last observed status. */
export class StopTimeout extends Error {
  constructor({ phase, timeoutMs, lastStatus, cause }) {
    const suffix = cause ? `: ${cause.message}` : '';
    super(`stop timeout (${Math.round(timeoutMs / 1000)} s) in phase=${phase}${suffix}; lastStatus=${JSON.stringify(lastStatus)}`);
    this.name = 'StopTimeout';
    this.phase = phase;
    this.timeoutMs = timeoutMs;
    this.lastStatus = lastStatus;
  }
}

const isReadyToStop = (obs, rule) => {
  if (!obs?.status || obs.status.t0 === null) return false;
  const { status, now } = obs;
  if (rule.kind === 'window') {
    return now - status.t0 >= rule.windowMs + STOP_MARGIN_MS;
  }
  if (rule.kind === 'continuous' || rule.kind === 'download') {
    return status.closed !== null && now - status.closed >= STOP_MARGIN_MS;
  }
  // discrete or nav
  if (rule.done === 'settle' || (rule.kind === 'nav' && (!rule.done || rule.done === 'settle'))) {
    return status.first !== null && status.lastChange !== null && now - status.lastChange >= QUIET_MS + STOP_MARGIN_MS;
  }
  if (status.done === null) return false;
  const anchor = status.lastChange !== null && status.lastChange > status.done ? status.lastChange : status.done;
  return now - anchor >= QUIET_MS + STOP_MARGIN_MS;
};

/**
 * Polls the five-number probe status purely to decide when to emit `ap:stop` and end tracing.
 * Deadline is checked between polls (soft timeout). A hung read is killed by the supervisor (L2, L8).
 */
export async function awaitStop(page, rule, deadline, { timeoutMs = 60_000, pollMs = 25, nowFn = () => Date.now(), onPhase = null } = {}) {
  let lastStatus = null;
  let phase = 'waiting-t0';
  while (true) {
    if (deadline - nowFn() <= 0) {
      throw new StopTimeout({ phase, timeoutMs, lastStatus });
    }
    let obs;
    try {
      obs = await page.evaluate(() => ({ status: window.__perfProbe?.status() ?? null, now: performance.now() }));
    } catch (error) {
      throw new StopTimeout({ phase, timeoutMs, lastStatus, cause: error });
    }
    if (deadline - nowFn() <= 0) {
      throw new StopTimeout({ phase, timeoutMs, lastStatus });
    }
    if (obs?.status) {
      lastStatus = obs.status;
      if (obs.status.t0 === null) phase = 'waiting-t0';
      else if (rule.kind === 'window') phase = 'waiting-window';
      else if (rule.kind === 'continuous' || rule.kind === 'download') phase = 'waiting-closed';
      else if (obs.status.done === null && rule.done !== 'settle' && rule.kind !== 'nav') phase = 'waiting-done';
      else phase = 'waiting-quiet';
      onPhase?.(phase, lastStatus);
    }
    if (isReadyToStop(obs, rule)) return obs.status;
    const waitRemaining = deadline - nowFn();
    if (waitRemaining <= 0) {
      throw new StopTimeout({ phase, timeoutMs, lastStatus });
    }
    await new Promise(done => setTimeout(done, Math.min(pollMs, waitRemaining)));
  }
}

export class TraceSession {
  constructor(page, cdp, { cpu, profile }) {
    this.page = page;
    this.cdp = cdp;
    this.cpu = cpu;
    this.profile = profile;
    this.events = [];
    this.onData = ({ value }) => this.events.push(...value);
    cdp.on('Tracing.dataCollected', this.onData);
  }

  /** Sets the run's CPU rate; in force until `park`. */
  async throttle() {
    await this.cdp.send('Emulation.setCPUThrottlingRate', { rate: this.cpu });
  }

  /** Lifts the throttle: a throttled renderer keeps a core busy even while its page is idle. */
  async park() {
    await this.cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }

  /** Sets the CPU rate and the line, a name of `NET_PROFILES`. */
  async init({ line }) {
    await this.throttle();
    const profile = NET_PROFILES[line];
    if (profile) {
      await this.cdp.send('Network.enable');
      await this.cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: profile.latencyMs,
        downloadThroughput: profile.bitsPerSecond / 8,
        uploadThroughput: profile.bitsPerSecond / 8,
      });
    }
  }

  async startTrace() {
    this.events = [];
    this.completePromise = new Promise((done, fail) => {
      this.cdp.once('Tracing.tracingComplete', done);
      this.cdp.onLost?.(fail); // only the raw page reports its loss; a silent live transport stays with the supervisor
    });
    this.completePromise.catch(() => { /* a loss before `stopTrace` waits here also rejects its command */ });
    const categories = this.profile ? PROFILE_CATEGORIES : TRACE_CATEGORIES;
    await this.cdp.send('Tracing.start', { categories, transferMode: 'ReportEvents' });
  }

  async stopTrace() {
    const endStart = performance.now();
    await this.cdp.send('Tracing.end');
    const meta = await this.completePromise;
    const traceEndMs = Math.round((performance.now() - endStart) * 10) / 10;
    return {
      events: this.events,
      dataLossOccurred: Boolean(meta?.dataLossOccurred),
      traceEndMs,
      eventCount: this.events.length,
    };
  }
}

async function settle(page, maxWaitMs = 30_000) {
  const settleDeadline = Date.now() + maxWaitMs;
  let previous = await page.evaluate(() => document.querySelector('main')?.innerHTML.length ?? 0);
  let stableSince = Date.now();
  while (Date.now() < settleDeadline) {
    const waitMs = Math.min(100, Math.max(0, settleDeadline - Date.now()));
    if (waitMs <= 0) break;
    await page.waitForTimeout(waitMs);
    const now = await page.evaluate(() => document.querySelector('main')?.innerHTML.length ?? 0);
    if (now !== previous) { previous = now; stableSince = Date.now(); }
    else if (Date.now() - stableSince >= QUIET_MS + 200) return;
  }
}

/**
 * Parks a warm page; `false` when the reset fails or does not reply within `timeoutMs`, so the caller does
 * not keep a throttled context. The race also takes the late rejection that closing the context causes.
 */
async function parkWarm(session, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      session.park().then(() => true),
      new Promise(done => { timer = setTimeout(done, timeoutMs, false); }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** `[function, argument]` of every script that runs before a page's own scripts, for both page kinds. */
const initScripts = role => [
  [installProbe],
  [roleValue => localStorage.setItem('platform:role', JSON.stringify(roleValue)), role],
  [roleKey => {
    for (const k of Object.keys(localStorage)) if (k !== roleKey) localStorage.removeItem(k);
    for (const k of Object.keys(sessionStorage)) if (k !== 'ap-perf-nav') sessionStorage.removeItem(k);
    localStorage.setItem('platform:lang', 'ko');
  }, 'platform:role'],
];

/**
 * The steps of one action through Playwright's own locators, routes and events; `RawPage` has the same ones. `release`
 * ends the error listeners, because a warm page outlives its action.
 */
function playwrightSteps(page) {
  const errors = [];
  const onError = error => errors.push(String(error).slice(0, 200));
  const onConsole = message => { if (message.type() === 'error') errors.push(message.text().slice(0, 200)); };
  page.on('pageerror', onError);
  page.on('console', onConsole);
  return {
    release() {
      page.off('pageerror', onError);
      page.off('console', onConsole);
    },
    async openBlank(url, body) {
      await page.route(url, route => route.fulfill({ status: 200, contentType: 'text/html', body }));
      await page.goto(url);
      await page.unroute(url);
    },
    waitForHeading: timeout => page.getByRole('main').getByRole('heading', { level: 1 }).first().waitFor({ timeout }),
    bodyText: timeout => page.locator('body').innerText({ timeout }),
    pageErrors: async () => errors,
  };
}

/** One built app: its origin and reusable warm browser contexts, reporting requests via `onRequest`. */
export class Site {
  constructor({ name, target, build = 'mock' }, browser, options, onRequest = null) {
    this.name = name;
    this.target = target;
    this.build = build;
    this.browser = browser;
    this.options = options;
    this.onRequest = onRequest;
    this.contexts = new Map();
    this.contextSeq = 0;
    this.server = null;
    this.reactRegion = null;
  }

  async open() {
    if (/^https?:\/\//.test(this.target)) {
      this.url = this.target.replace(/\/$/, '');
      return;
    }
    this.server = await serveStatic(resolve(this.target), { build: this.build, serverMs: this.options.serverMs });
    this.url = this.server.url;
  }

  /** Hands one request to the ledger and keeps, for the life of the context, whether its app asked for the server session. */
  #sawRequest(entry, url) {
    if (URL.parse(url)?.pathname === BOOTSTRAP_PATH) entry.askedBootstrap = true;
    this.onRequest?.({ site: this.name, contextId: entry.contextId, url, baseURL: this.url });
  }

  /** The page of a first or repeat open, in a context of its own that Playwright does not own. */
  async documentPage({ role, line }) {
    const contextId = `${this.name}:ctx-${++this.contextSeq}`;
    const entry = { contextId, fresh: true, askedBootstrap: false };
    const page = await RawPage.open(this.browser, {
      initScripts: [...initScripts(role), [installErrorLog]],
      onRequest: url => this.#sawRequest(entry, url),
    });
    try {
      const session = new TraceSession(page, page, this.options);
      await session.init({ line });
      return Object.assign(entry, { context: page, page, session });
    } catch (error) {
      await page.close();
      throw error;
    }
  }

  async context({ role = 'admin', fresh = false, line = 'none' } = {}) {
    const key = `${role}:${fresh}`;
    if (!fresh && this.contexts.has(key)) return this.contexts.get(key);
    const budgetMs = this.options.timeout ?? 60_000;
    const context = await this.browser.newContext({ viewport: VIEWPORT, locale: LOCALE });
    const contextId = `${this.name}:ctx-${++this.contextSeq}`;
    const entry = { context, contextId, fresh, askedBootstrap: false };
    try {
      context.on('request', request => this.#sawRequest(entry, request.url()));
      for (const [fn, arg] of initScripts(role)) await context.addInitScript(fn, arg);
      const page = await context.newPage();
      page.setDefaultTimeout(Math.min(12_000, Math.max(budgetMs, 1)));
      const cdp = await context.newCDPSession(page);
      const session = new TraceSession(page, cdp, this.options);
      await session.init({ line });
      Object.assign(entry, { page, session });
      if (!fresh) this.contexts.set(key, entry);
      return entry;
    } catch (error) {
      await context.close();
      throw error;
    }
  }

  evictContext(context) {
    for (const [key, entry] of this.contexts.entries()) {
      if (entry.context === context) this.contexts.delete(key);
    }
  }

  async close() {
    const entries = [...this.contexts.entries()];
    let firstError = null;
    for (const [key, { context }] of entries) {
      this.contexts.delete(key);
      try {
        await context.close();
      } catch (err) {
        firstError ??= err;
      }
    }
    if (this.server) {
      try {
        await this.server.close();
      } catch (err) {
        firstError ??= err;
      }
    }
    if (firstError) throw firstError;
  }
}

/** Reads until `accept(value, previous, reads)` holds; `null` when `deadline` passes first. Reads at least once. */
async function readUntil(page, read, accept, deadline) {
  let previous;
  for (let reads = 0; ; reads++) {
    const value = await read();
    if (accept(value, previous, reads)) return { value };
    if (Date.now() >= deadline) return null;
    previous = value;
    // The last read is at the deadline, not up to one poll after it.
    await page.waitForTimeout(Math.max(0, Math.min(EFFECT_POLL_MS, deadline - Date.now())));
  }
}

const isPresent = (page, spec) => page.evaluate(s => window.__perfProbe.present(s), spec);

/** What the action waits for, in words: its stated effect, or the observable that ends it. */
const expectedOf = action => action.effect?.expected
  ?? (action.download ? 'a file download' : JSON.stringify(action.done && action.done !== 'settle' ? action.done : action.first ?? action.done));

/**
 * Before the trace: nothing the action is to bring about may be there yet, or an input that does nothing would pass.
 * A setup may still be finishing, so the reads repeat up to `timeoutMs`. Returns the start value of `effect.changes`.
 */
async function assertNotYet(page, action, timeoutMs) {
  const { done, first, effect } = action;
  for (const spec of [done === 'settle' ? null : done, first, effect?.shows]) {
    if (spec && !await readUntil(page, () => isPresent(page, spec), present => !present, Date.now() + timeoutMs)) {
      throw new Error(`${action.id}: already true before the input: ${spec === effect?.shows ? effect.expected : JSON.stringify(spec)}`);
    }
  }
  if (!effect?.changes) return undefined;
  const still = await readUntil(page, () => effect.changes(page), (value, previous, reads) => reads > 0 && value === previous, Date.now() + timeoutMs);
  if (!still) throw new Error(`${action.id}: still changing before the input, so its effect cannot be told: ${effect.expected}`);
  return still.value;
}

/**
 * After the trace ended: the input did what the action is named for, and no data region of the screen it leaves is empty, unless the
 * action says so (`endsEmpty`). The reads go on until the attempt's deadline, because a slow answer is still one.
 */
async function assertEnd(page, { id, effect, endsEmpty }, before, deadline) {
  let happened = !effect;
  let empty = null;
  let cause = '';
  const ended = await readUntil(page, async () => {
    empty = null;
    if (effect) happened = await (effect.shows ? isPresent(page, effect.shows) : effect.changes(page).then(value => value !== before));
    if (happened && !endsEmpty) empty = await page.evaluate(() => window.__perfProbe.emptyRegion());
    return happened && !empty;
  }, Boolean, deadline).catch(error => { cause = ` (${error.message})`; });
  if (ended) return;
  // The id comes first: a reason that starts with `locator.` would be tried again.
  if (!happened) throw new Error(`${id}: the input had no effect, expected ${effect.expected}${cause}`);
  throw new Error(`${id}: the screen it leaves has no data: ${empty ?? 'it could not be read'}${cause}`);
}

export const ruleOf = action => ({
  kind: action.nav ? 'nav' : (action.kind ?? (action.download ? 'download' : 'discrete')),
  done: action.done ?? null,
  windowMs: action.windowMs ?? null,
});

/**
 * Records one action into an immutable `{ events, meta }` recording on the Chromium trace clock.
 * Uses plain `await` and Playwright native timeouts; supervisor enforces the hard attempt deadline.
 *
 * A warm context is throttled only while an action runs (N = the run's CPU rate):
 *
 * | state   | event                                                    | next    |
 * |---------|----------------------------------------------------------|---------|
 * | -       | created by `Site.context` (rate N)                       | created |
 * | created | action start (set rate N)                                | running |
 * | parked  | action start (set rate N, before navigation or setup)    | running |
 * | running | action done or failed, trace stopped (set rate 1)        | parked  |
 * | running | trace stop and its retry failed (eviction)               | closed  |
 * | running | action failed and the page no longer answers (eviction)  | closed  |
 * | running | the rate 1 reset fails (eviction)                        | closed  |
 * | running | no reply to the rate 1 reset in time (eviction)          | closed  |
 * | parked  | `Site.close`                                             | closed  |
 *
 * The rate command waits for the page's main thread, while closing the context still works. So a page whose
 * body or screenshot read failed is not parked, and a park is bounded (`PARK_TIMEOUT_MS`): a hang would run
 * into the supervisor's deadline and lose the captured result.
 * A fresh context is never parked: it closes when its action ends. The page of a first or repeat open has its own table
 * in `raw-page.mjs`.
 */
export async function recordAction(site, action, { round, repeat, attemptId, emitPhase = null }) {
  const reportPhase = (phase, lastStatus = null) => emitPhase?.({ attemptId, phase, lastStatus });
  const actionTimeoutMs = site.options.timeout ?? 60_000;
  const diagTimeoutMs = Math.min(DIAG_TIMEOUT_MS, Math.max(actionTimeoutMs, 1));
  const parkTimeoutMs = Math.min(PARK_TIMEOUT_MS, Math.max(actionTimeoutMs, 1));

  reportPhase('context-open');
  const role = action.role ?? 'admin';
  const line = lineOf(action, site.options.net);
  const entry = isDocumentOpen(action)
    ? await site.documentPage({ role, line })
    : await site.context({ role, fresh: action.fresh === true, line });
  const { context, contextId, page, session } = entry;
  const steps = isDocumentOpen(action) ? page : playwrightSteps(page);
  // What the loaded app asks for is the evidence of its build. Asking is wrong for a mock build at any time; never having
  // asked is wrong for a production build only once its document has opened.
  const assertBuild = ({ opened = false } = {}) => {
    if (site.build === 'mock' && entry.askedBootstrap) {
      throw new Error(`site ${site.name} was taken for a mock build but asked for ${BOOTSTRAP_PATH}: it is a production build`);
    }
    if (opened && site.build === 'production' && !entry.askedBootstrap) {
      throw new Error(`site ${site.name} was taken for a production build but never asked for ${BOOTSTRAP_PATH}: it is a mock build`);
    }
  };

  const effectTimeoutMs = Math.min(EFFECT_TIMEOUT_MS, actionTimeoutMs);
  let effectBefore;
  let tracing = false;
  let answers = true;
  let absentBefore = null;
  let recording = null;
  let error = null;
  let errors = [];
  let screenshot = null;
  let pageText = null;
  const failuresDir = `${site.options.out}/failures`;

  try {
    reportPhase('prep');
    await session.throttle();
    let spec;
    if (action.nav) {
      spec = { done: 'settle', first: action.first, nav: true };
      await steps.openBlank(`${site.url}/__perf-blank`, '<!doctype html><title>blank</title>');
      if (action.warm) {
        await page.goto(site.url + action.start, { waitUntil: 'load', timeout: Math.min(120_000, actionTimeoutMs) });
        await steps.waitForHeading(Math.min(30_000, actionTimeoutMs));
        await settle(page, actionTimeoutMs);
      }
      await page.evaluate(
        s => { sessionStorage.setItem('ap-perf-nav', JSON.stringify(s)); window.name = 'ap-perf-nav'; },
        spec,
      );
    } else {
      await page.goto(site.url + (action.start ?? '/home'), { waitUntil: 'load', timeout: Math.min(120_000, actionTimeoutMs) });
      await steps.waitForHeading(Math.min(30_000, actionTimeoutMs));
      await page.evaluate(() => document.fonts.ready);
      await settle(page, actionTimeoutMs);
      // The shell downloads the code of its tab list 2 s after it is drawn; an input before that has the download inside its window.
      await page.waitForTimeout(2_500);
      if (action.setup) {
        reportPhase('action-setup');
        await action.setup(page, action);
      }
      spec = { done: action.done ?? null, first: action.first ?? undefined, nav: false, anywhere: action.anywhere === true, hover: action.kind === 'continuous' };
      effectBefore = await assertNotYet(page, action, effectTimeoutMs);
      if (action.done && action.done !== 'settle') absentBefore = true;
    }

    // Start trace before pre-input settle on non-nav so every mock timer alive at input has its TimerInstall recorded.
    reportPhase('tracing-start');
    await session.startTrace();
    tracing = true;
    if (!action.nav) {
      await page.evaluate(() => performance.mark('ap:rec'));
      await page.waitForTimeout(PRE_INPUT_MS + 30);
      await page.evaluate(s => window.__perfProbe.arm(s), spec);
    }

    reportPhase('action-input');
    if (action.nav) {
      await page.goto(site.url + action.start, { waitUntil: 'commit', timeout: Math.min(120_000, actionTimeoutMs) });
    } else {
      const downloaded = action.download
        ? page.waitForEvent('download', { timeout: actionTimeoutMs })
          .then(() => page.evaluate(() => window.__perfProbe.markDone()))
          .catch(() => {})
        : null;
      await action.input(page, action);
      if (downloaded) await downloaded;
    }

    const rule = ruleOf(action);
    const timeoutMs = rule.kind === 'window'
      ? Math.min(actionTimeoutMs, (action.windowMs ?? 0) + 10_000)
      : actionTimeoutMs;
    reportPhase('waiting-t0');
    const endsAt = Date.now() + timeoutMs;
    await awaitStop(page, rule, endsAt, {
      timeoutMs,
      onPhase: (phase, lastStatus) => { assertBuild(); reportPhase(phase, lastStatus); },
    }).catch(err => {
      if (err instanceof StopTimeout) err.message = `${action.id}: expected ${expectedOf(action)}: ${err.message}`;
      throw err;
    });
    assertBuild({ opened: true });
    await page.evaluate(() => performance.mark('ap:stop'));
    await page.evaluate(() => window.__perfProbe?.disarm?.());
    reportPhase('tracing-end');
    const traced = await session.stopTrace();
    tracing = false;
    // Read only here: a read between `ap:t0` and `ap:stop` would be part of what is measured.
    // An action that ends on `first` times arriving at a screen, whatever that screen has to show.
    if (!action.first) await assertEnd(page, action, effectBefore, endsAt);
    recording = {
      events: traced.events,
      meta: {
        actionId: action.id,
        url: await page.url(),
        dataLossOccurred: traced.dataLossOccurred,
        traceEndMs: traced.traceEndMs,
        eventCount: traced.eventCount,
      },
    };
    errors = await steps.pageErrors(diagTimeoutMs);
  } catch (err) {
    error = err;
    // The wrong build is the cause of whatever wait failed first.
    try { assertBuild(); } catch (wrongBuild) { error = wrongBuild; }
    reportPhase('error-diagnostics');
    try {
      // L8: Read failure page text with the page's own bounded read.
      const text = await steps.bodyText(diagTimeoutMs);
      pageText = text.slice(0, 200);
    } catch {
      pageText = null;
      answers = false;
    }
    errors = await steps.pageErrors(diagTimeoutMs);
    if (tracing) {
      reportPhase('tracing-end');
      try {
        await session.stopTrace();
        tracing = false;
      } catch {
        // Keep `tracing = true` so the warm context is evicted and closed in finally.
      }
    }
    try {
      const { mkdir } = await import('node:fs/promises');
      await mkdir(failuresDir, { recursive: true });
      screenshot = `${failuresDir}/${site.name}--${action.id}--r${round}.${repeat}.png`;
      await page.screenshot({ path: screenshot, timeout: diagTimeoutMs }).catch(err => {
        answers = false;
        throw err;
      });
    } catch {
      screenshot = null;
    }
  } finally {
    steps.release?.();
    // A warm context is kept only when its trace stopped cleanly, its page answers and it is parked.
    const keep = !action.fresh && !tracing && answers && await parkWarm(session, parkTimeoutMs);
    if (!keep) {
      reportPhase('context-close');
      if (!action.fresh) site.evictContext?.(context);
      // Fresh context closes before returning so teardown requests are included in the reply.
      await context.close();
    }
  }

  return { recording, contextId, absentBefore, error, errors: errors.slice(0, 5), screenshot, pageText };
}
