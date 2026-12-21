// Browser recording layer for the trace-based benchmark (#4443).
// Record once, then analyze: polls decide only when to stop recording and never supply numbers.
import { resolve } from 'node:path';
import { serveStatic } from './serve.mjs';
import { installProbe, QUIET_MS } from './probe.mjs';
import { PRE_INPUT_MS } from './analyze.mjs';

export const VIEWPORT = { width: 1440, height: 900 };
export const FIRST_VISIT_NETWORK = { latency: 40, bitsPerSecond: 10_000_000 };
export const STOP_MARGIN_MS = 80;
export const TRACE_START_TIMEOUT_MS = 15_000;
export const TRACE_END_TIMEOUT_MS = 15_000;
export const CLEANUP_TIMEOUT_MS = 5_000;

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

/** Thrown when `awaitStop` exhausts its deadline; carries phase and last observed status. Never caught to substitute a snapshot. */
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

export const raceWithDeadline = (promise, remainingMs, onTimeout) => {
  if (remainingMs <= 0) return Promise.reject(onTimeout());
  let timer;
  return new Promise((resolvePromise, rejectPromise) => {
    timer = setTimeout(() => rejectPromise(onTimeout()), remainingMs);
    promise.then(
      value => { clearTimeout(timer); resolvePromise(value); },
      error => { clearTimeout(timer); rejectPromise(error); },
    );
  });
};

const stepBounded = (promise, deadline, phase, timeoutMs) => raceWithDeadline(
  Promise.resolve().then(() => promise),
  deadline - Date.now(),
  () => new StopTimeout({ phase, timeoutMs, lastStatus: null }),
);

export const closeBounded = (target, timeoutMs = CLEANUP_TIMEOUT_MS, phase = 'context-close') => raceWithDeadline(
  Promise.resolve().then(() => target.close()),
  timeoutMs,
  () => new StopTimeout({ phase, timeoutMs, lastStatus: null }),
);

const evalBounded = (page, fn, arg, deadline, phase, timeoutMs) => stepBounded(
  arg === undefined ? page.evaluate(fn) : page.evaluate(fn, arg),
  deadline,
  phase,
  timeoutMs,
);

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
 * Every single read is raced against the remaining deadline. Throws `StopTimeout` on expiry.
 */
export async function awaitStop(page, rule, deadline, { timeoutMs = 60_000, pollMs = 25, nowFn = () => Date.now() } = {}) {
  let lastStatus = null;
  let phase = 'waiting-t0';
  while (true) {
    const remaining = deadline - nowFn();
    if (remaining <= 0) {
      throw new StopTimeout({ phase, timeoutMs, lastStatus });
    }
    let obs;
    try {
      obs = await raceWithDeadline(
        page.evaluate(() => ({ status: window.__perfProbe?.status() ?? null, now: performance.now() })),
        remaining,
        () => new StopTimeout({ phase, timeoutMs, lastStatus }),
      );
    } catch (error) {
      if (error instanceof StopTimeout) throw error;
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

  async init({ firstVisit }, timeoutMs = TRACE_START_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    await stepBounded(
      this.cdp.send('Emulation.setCPUThrottlingRate', { rate: this.cpu }),
      deadline,
      'session-init',
      timeoutMs,
    );
    if (firstVisit) {
      await stepBounded(this.cdp.send('Network.enable'), deadline, 'session-init', timeoutMs);
      await stepBounded(
        this.cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: FIRST_VISIT_NETWORK.latency,
          downloadThroughput: FIRST_VISIT_NETWORK.bitsPerSecond / 8,
          uploadThroughput: FIRST_VISIT_NETWORK.bitsPerSecond / 8,
        }),
        deadline,
        'session-init',
        timeoutMs,
      );
    }
  }

  async startTrace(timeoutMs = TRACE_START_TIMEOUT_MS) {
    this.events = [];
    this.completePromise = new Promise(done => this.cdp.once('Tracing.tracingComplete', done));
    const categories = this.profile ? PROFILE_CATEGORIES : TRACE_CATEGORIES;
    await raceWithDeadline(
      Promise.resolve().then(() => this.cdp.send('Tracing.start', { categories, transferMode: 'ReportEvents' })),
      timeoutMs,
      () => new StopTimeout({ phase: 'tracing-start', timeoutMs, lastStatus: null }),
    );
  }

  async stopTrace(timeoutMs = TRACE_END_TIMEOUT_MS) {
    const endStart = performance.now();
    const deadline = endStart + timeoutMs;
    const remaining = () => Math.max(0, deadline - performance.now());
    const timeoutError = phase => new StopTimeout({ phase, timeoutMs, lastStatus: null });
    await raceWithDeadline(
      this.cdp.send('Tracing.end'),
      remaining(),
      () => timeoutError('tracing-end'),
    );
    const meta = await raceWithDeadline(
      this.completePromise,
      remaining(),
      () => timeoutError('tracing-complete'),
    );
    const traceEndMs = Math.round((performance.now() - endStart) * 10) / 10;
    return {
      events: this.events,
      dataLossOccurred: Boolean(meta?.dataLossOccurred),
      traceEndMs,
      eventCount: this.events.length,
    };
  }
}

async function networkOff(session, deadline, timeoutMs) {
  await stepBounded(
    session.cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    }),
    deadline,
    'network-off',
    timeoutMs,
  );
}

async function settle(page, deadline, timeoutMs = 30_000) {
  const settleDeadline = Math.min(deadline, Date.now() + 30_000);
  let previous = await evalBounded(page, () => document.querySelector('main')?.innerHTML.length ?? 0, undefined, settleDeadline, 'settle', timeoutMs);
  let stableSince = Date.now();
  while (Date.now() < settleDeadline) {
    const waitMs = Math.min(100, Math.max(0, settleDeadline - Date.now()));
    if (waitMs <= 0) break;
    await stepBounded(page.waitForTimeout(waitMs), settleDeadline, 'settle', timeoutMs);
    const now = await evalBounded(page, () => document.querySelector('main')?.innerHTML.length ?? 0, undefined, settleDeadline, 'settle', timeoutMs);
    if (now !== previous) { previous = now; stableSince = Date.now(); }
    else if (Date.now() - stableSince >= QUIET_MS + 200) return;
  }
  if (Date.now() >= deadline) {
    throw new StopTimeout({ phase: 'settle', timeoutMs, lastStatus: null });
  }
}

/** One built app: its origin and reusable warm browser contexts, reporting every request into the shared OriginLedger. */
export class Site {
  constructor({ name, target }, browser, options, ledger) {
    this.name = name;
    this.target = target;
    this.browser = browser;
    this.options = options;
    this.ledger = ledger;
    this.contexts = new Map();
    this.server = null;
    this.reactRegion = null;
  }

  async open() {
    if (/^https?:\/\//.test(this.target)) {
      this.url = this.target.replace(/\/$/, '');
      return;
    }
    this.server = await serveStatic(resolve(this.target));
    this.url = this.server.url;
  }

  async context({ role = 'admin', fresh = false, timeoutMs } = {}) {
    const key = `${role}:${fresh}`;
    if (!fresh && this.contexts.has(key)) return this.contexts.get(key);
    const budgetMs = timeoutMs ?? this.options.timeout ?? 60_000;
    const cleanupTimeoutMs = this.options.cleanupTimeoutMs ?? CLEANUP_TIMEOUT_MS;
    const deadline = Date.now() + budgetMs;
    const context = await stepBounded(
      this.browser.newContext({ viewport: VIEWPORT, locale: 'ko-KR' }),
      deadline,
      'context-create',
      budgetMs,
    );
    try {
      context.on('request', request => {
        this.ledger?.record(this.name, context, request.url(), this.url);
      });
      await stepBounded(context.addInitScript(installProbe), deadline, 'context-init', budgetMs);
      await stepBounded(
        context.addInitScript(roleValue => localStorage.setItem('platform:role', JSON.stringify(roleValue)), role),
        deadline,
        'context-init',
        budgetMs,
      );
      await stepBounded(
        context.addInitScript(roleKey => {
          for (const k of Object.keys(localStorage)) if (k !== roleKey) localStorage.removeItem(k);
          for (const k of Object.keys(sessionStorage)) if (k !== 'ap-perf-nav') sessionStorage.removeItem(k);
          localStorage.setItem('platform:lang', 'ko');
        }, 'platform:role'),
        deadline,
        'context-init',
        budgetMs,
      );
      const page = await stepBounded(context.newPage(), deadline, 'page-create', budgetMs);
      page.setDefaultTimeout(Math.min(12_000, Math.max(budgetMs, 1)));
      const cdp = await stepBounded(context.newCDPSession(page), deadline, 'cdp-session', budgetMs);
      const session = new TraceSession(page, cdp, this.options);
      await session.init({ firstVisit: fresh }, Math.max(1, deadline - Date.now()));
      const entry = { context, page, session, fresh };
      if (!fresh) this.contexts.set(key, entry);
      return entry;
    } catch (error) {
      await closeBounded(context, cleanupTimeoutMs, 'context-close').catch(() => {});
      throw error;
    }
  }

  evictContext(context) {
    for (const [key, entry] of this.contexts.entries()) {
      if (entry.context === context) this.contexts.delete(key);
    }
  }

  async close() {
    const cleanupTimeoutMs = this.options.cleanupTimeoutMs ?? CLEANUP_TIMEOUT_MS;
    const entries = [...this.contexts.entries()];
    let firstError = null;
    for (const [key, { context }] of entries) {
      this.contexts.delete(key);
      try {
        await closeBounded(context, cleanupTimeoutMs, 'context-close');
      } catch (err) {
        firstError ??= err;
      }
    }
    if (this.server) {
      try {
        await closeBounded(this.server, cleanupTimeoutMs, 'server-close');
      } catch (err) {
        firstError ??= err;
      }
    }
    if (firstError) throw firstError;
  }
}

export const ruleOf = action => ({
  kind: action.nav ? 'nav' : (action.kind ?? (action.download ? 'download' : 'discrete')),
  done: action.done ?? null,
  windowMs: action.windowMs ?? null,
});

/**
 * Records one action into an immutable `{ events, meta }` recording on the Chromium trace clock.
 * Polls decide only when to stop tracing. No timing numbers are computed here.
 */
export async function recordAction(site, action, { round, repeat, ledger, attemptId }) {
  const actionTimeoutMs = site.options.timeout ?? 60_000;
  const diagTimeoutMs = site.options.diagTimeoutMs ?? Math.min(CLEANUP_TIMEOUT_MS, Math.max(actionTimeoutMs, 1));
  const cleanupTimeoutMs = site.options.cleanupTimeoutMs ?? Math.min(CLEANUP_TIMEOUT_MS, Math.max(actionTimeoutMs, 1));
  const traceStartTimeoutMs = site.options.traceStartTimeoutMs ?? Math.min(TRACE_START_TIMEOUT_MS, Math.max(actionTimeoutMs, 1));
  const traceEndTimeoutMs = site.options.traceEndTimeoutMs ?? Math.min(TRACE_END_TIMEOUT_MS, Math.max(actionTimeoutMs, 1));
  const { context, page, session } = await site.context({
    role: action.role ?? 'admin',
    fresh: action.fresh === true,
    timeoutMs: actionTimeoutMs,
  });
  const claimCursor = ledger.cursor();
  const errors = [];
  const onError = error => errors.push(String(error).slice(0, 200));
  const onConsole = message => { if (message.type() === 'error') errors.push(message.text().slice(0, 200)); };
  page.on('pageerror', onError);
  page.on('console', onConsole);

  let startTraceAttempted = false;
  let tracing = false;
  let contextPoisoned = false;
  let teardownError = null;
  let absentBefore = null;
  let recording = null;
  let error = null;
  let screenshot = null;
  let pageText = null;
  const failuresDir = `${site.options.out}/failures`;
  const prepDeadline = Date.now() + actionTimeoutMs;

  try {
    let spec;
    if (action.nav) {
      spec = { done: 'settle', first: action.first, nav: true };
      const blank = '**/__perf-blank';
      await stepBounded(
        page.route(blank, route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>blank</title>' })),
        prepDeadline,
        'prep-route',
        actionTimeoutMs,
      );
      await stepBounded(page.goto(`${site.url}/__perf-blank`), prepDeadline, 'prep-blank', actionTimeoutMs);
      await stepBounded(page.unroute(blank), prepDeadline, 'prep-unroute', actionTimeoutMs);
      if (action.warm) {
        await stepBounded(
          page.goto(site.url + action.start, { waitUntil: 'load', timeout: Math.min(120_000, actionTimeoutMs) }),
          prepDeadline,
          'prep-goto',
          actionTimeoutMs,
        );
        await stepBounded(
          page.getByRole('main').getByRole('heading', { level: 1 }).first().waitFor({ timeout: Math.min(30_000, actionTimeoutMs) }),
          prepDeadline,
          'prep-heading',
          actionTimeoutMs,
        );
        await settle(page, prepDeadline, actionTimeoutMs);
        await networkOff(session, prepDeadline, actionTimeoutMs);
      }
      await evalBounded(
        page,
        s => { sessionStorage.setItem('ap-perf-nav', JSON.stringify(s)); window.name = 'ap-perf-nav'; },
        spec,
        prepDeadline,
        'prep-nav',
        actionTimeoutMs,
      );
    } else {
      await stepBounded(
        page.goto(site.url + (action.start ?? '/home'), { waitUntil: 'load', timeout: Math.min(120_000, actionTimeoutMs) }),
        prepDeadline,
        'prep-goto',
        actionTimeoutMs,
      );
      await stepBounded(
        page.getByRole('main').getByRole('heading', { level: 1 }).first().waitFor({ timeout: Math.min(30_000, actionTimeoutMs) }),
        prepDeadline,
        'prep-heading',
        actionTimeoutMs,
      );
      await evalBounded(page, () => document.fonts.ready, undefined, prepDeadline, 'prep-fonts', actionTimeoutMs);
      await settle(page, prepDeadline, actionTimeoutMs);
      if (action.setup) {
        const setupAction = { ...action, deadline: prepDeadline, timeout: actionTimeoutMs };
        await stepBounded(
          Promise.resolve().then(() => action.setup(page, setupAction)),
          prepDeadline,
          'action-setup',
          actionTimeoutMs,
        );
      }
      spec = { done: action.done ?? null, first: action.first ?? undefined, nav: false, anywhere: action.anywhere === true, hover: action.kind === 'continuous' };
      absentBefore = !action.done || action.done === 'settle'
        ? null
        : action.done.gone
          ? await evalBounded(page, done => window.__perfProbe.present(done.gone), action.done, prepDeadline, 'prep-absent', actionTimeoutMs)
          : !(await evalBounded(page, done => window.__perfProbe.present(done), action.done, prepDeadline, 'prep-absent', actionTimeoutMs));
    }

    // Start trace before pre-input settle on non-nav so every mock timer alive at input has its TimerInstall recorded.
    startTraceAttempted = true;
    await session.startTrace(traceStartTimeoutMs);
    tracing = true;
    if (!action.nav) {
      await evalBounded(page, () => performance.mark('ap:rec'), undefined, Date.now() + diagTimeoutMs, 'rec-mark', diagTimeoutMs);
      const preInputWaitMs = PRE_INPUT_MS + 30;
      await stepBounded(
        page.waitForTimeout(preInputWaitMs),
        Date.now() + preInputWaitMs + diagTimeoutMs,
        'pre-input-wait',
        preInputWaitMs + diagTimeoutMs,
      );
      await evalBounded(page, s => window.__perfProbe.arm(s), spec, Date.now() + diagTimeoutMs, 'arm-probe', diagTimeoutMs);
    }

    const inputDeadline = Date.now() + actionTimeoutMs;
    if (action.nav) {
      await stepBounded(
        page.goto(site.url + action.start, { waitUntil: 'commit', timeout: Math.min(120_000, actionTimeoutMs) }),
        inputDeadline,
        'nav-goto',
        actionTimeoutMs,
      );
    } else {
      const downloaded = action.download
        ? stepBounded(
          page.waitForEvent('download', { timeout: actionTimeoutMs })
            .then(() => evalBounded(page, () => window.__perfProbe.markDone(), undefined, Date.now() + diagTimeoutMs, 'download-mark', diagTimeoutMs)),
          inputDeadline,
          'download-wait',
          actionTimeoutMs,
        ).catch(() => {})
        : null;
      const inputAction = { ...action, deadline: inputDeadline, timeout: actionTimeoutMs };
      await stepBounded(
        Promise.resolve().then(() => action.input(page, inputAction)),
        inputDeadline,
        'action-input',
        actionTimeoutMs,
      );
      if (downloaded) await downloaded;
    }

    const rule = ruleOf(action);
    const timeoutMs = rule.kind === 'window'
      ? Math.min(actionTimeoutMs, (action.windowMs ?? 0) + 10_000)
      : actionTimeoutMs;
    await awaitStop(page, rule, Date.now() + timeoutMs, { timeoutMs });
    const postStopDeadline = Date.now() + diagTimeoutMs;
    await evalBounded(page, () => performance.mark('ap:stop'), undefined, postStopDeadline, 'stop-mark', diagTimeoutMs);
    await evalBounded(page, () => window.__perfProbe?.disarm?.(), undefined, postStopDeadline, 'disarm', diagTimeoutMs);
    const traced = await session.stopTrace(traceEndTimeoutMs);
    tracing = false;
    startTraceAttempted = false;
    recording = {
      events: traced.events,
      meta: {
        actionId: action.id,
        url: page.url(),
        dataLossOccurred: traced.dataLossOccurred,
        traceEndMs: traced.traceEndMs,
        eventCount: traced.eventCount,
      },
    };
  } catch (err) {
    error = err;
    if (err instanceof StopTimeout) contextPoisoned = true;
    pageText = await evalBounded(
      page,
      () => document.body?.innerText.slice(0, 200),
      undefined,
      Date.now() + diagTimeoutMs,
      'error-diagnostics',
      diagTimeoutMs,
    ).catch(() => null);
    if (tracing || startTraceAttempted) {
      const stopBudget = !tracing && err instanceof StopTimeout && err.phase === 'tracing-start'
        ? Math.min(diagTimeoutMs, traceEndTimeoutMs)
        : traceEndTimeoutMs;
      await session.stopTrace(stopBudget).then(
        () => { tracing = false; startTraceAttempted = false; },
        () => { contextPoisoned = true; },
      );
    }
    try {
      const { mkdir } = await import('node:fs/promises');
      await mkdir(failuresDir, { recursive: true });
      screenshot = `${failuresDir}/${site.name}--${action.id}--r${round}.${repeat}.png`;
      await raceWithDeadline(
        page.screenshot({ path: screenshot, timeout: diagTimeoutMs }),
        diagTimeoutMs,
        () => new StopTimeout({ phase: 'error-screenshot', timeoutMs: diagTimeoutMs, lastStatus: null }),
      );
    } catch {
      screenshot = null;
    }
  } finally {
    if (action.fresh) {
      // Fresh context closes before claiming so teardown requests belong to this attempt.
      try {
        await closeBounded(context, cleanupTimeoutMs, 'context-close');
      } catch (closeErr) {
        teardownError = closeErr;
        error ??= closeErr;
      }
    } else if (contextPoisoned) {
      site.evictContext?.(context);
      try {
        await closeBounded(context, cleanupTimeoutMs, 'context-close');
      } catch (closeErr) {
        teardownError = closeErr;
        error ??= closeErr;
      }
    }
    page.off('pageerror', onError);
    page.off('console', onConsole);
  }

  const origin = ledger.claim(site.name, context, claimCursor, attemptId);
  return { recording, absentBefore, origin, error, teardownError, errors: errors.slice(0, 5), screenshot, pageText };
}
