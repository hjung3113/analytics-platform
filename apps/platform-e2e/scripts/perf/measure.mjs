// Measures how long every user action takes in a built app (#4443). Plain Node + Playwright Chromium, no `@ap/*` import.
//
//   node scripts/perf/measure.mjs --site before=../../platform-web/dist-a --site after=../../platform-web/dist-b \
//        --rounds 5 --repeat 2 --profile 10 --out .perf-out
//
// Each `--site` is a directory of a production build (served here as static files) or an `http://` origin that already serves one.
// Rounds alternate the sites; every round runs every action once per site. Results: `results.json` (raw runs) and `results.md`
// (ranked table). An action that fails is reported with its reason and a screenshot and never stops the run.
import { chromium } from '@playwright/test';
import { loadavg } from 'node:os';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { serveStatic } from './serve.mjs';
import { foreignRequests } from '../../tests/origin-guard.ts';
import { installProbe, QUIET_MS } from './probe.mjs';
import { actions as actionList } from './actions.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const VIEWPORT = { width: 1440, height: 900 };
export const CPU_SLOWDOWN = 6;
const FIRST_VISIT_NETWORK = { latency: 40, bitsPerSecond: 10_000_000 };
const TRACE_CATEGORIES = 'devtools.timeline,v8.execute,disabled-by-default-devtools.timeline,disabled-by-default-v8.compile';
const PAINT_EVENTS = new Set(['Layout', 'UpdateLayoutTree', 'Paint', 'PrePaint', 'Layerize', 'CompositeLayers', 'ScrollLayer']);
const SCRIPT_START_EVENTS = new Set(['EvaluateScript', 'v8.compile', 'ParseHTML', 'v8.parseOnBackground']);
const CHART = /\/(EChart|echarts|zrender|chartDrawing|Chart|DockEngine)[A-Za-z]*-[A-Za-z0-9_-]{8}\.js/;
const union = intervals => {
  let total = 0, end = -Infinity;
  for (const [from, to] of intervals.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    total += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return total;
};
const quantile = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : null;
const median = values => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN; };
const round1 = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : value;

function parseSites(values) {
  return (values.site ?? []).map(site => {
    const at = site.indexOf('=');
    if (at < 1) throw new Error(`--site ${site}: expected name=url`);
    return { name: site.slice(0, at), target: site.slice(at + 1) };
  });
}

/** A CDP page session: CPU slowdown, optional first-visit network, the JS profiler and the timeline trace of one window. */
class Session {
  constructor(page, cdp, { cpu }) {
    this.page = page; this.cdp = cdp; this.cpu = cpu; this.offset = 0;
    this.events = [];
    cdp.on('Tracing.dataCollected', ({ value }) => this.events.push(...value));
  }
  async startTrace() {
    this.events = [];
    this.traced = new Promise(done => this.cdp.once('Tracing.tracingComplete', done));
    await this.cdp.send('Tracing.start', { categories: TRACE_CATEGORIES, transferMode: 'ReportEvents' });
  }
  async stopTrace() { await this.cdp.send('Tracing.end'); await this.traced; return this.events; }

  async init({ firstVisit }) {
    await this.cdp.send('Emulation.setCPUThrottlingRate', { rate: this.cpu });
    await this.cdp.send('Performance.enable');
    await this.cdp.send('Profiler.enable');
    await this.cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
    if (firstVisit) {
      await this.cdp.send('Network.enable');
      await this.cdp.send('Network.emulateNetworkConditions', { offline: false, latency: FIRST_VISIT_NETWORK.latency,
        downloadThroughput: FIRST_VISIT_NETWORK.bitsPerSecond / 8, uploadThroughput: FIRST_VISIT_NETWORK.bitsPerSecond / 8 });
    }
    await this.page.evaluate(() => performance.setResourceTimingBufferSize(2000));
  }

  /** Bounds the offset between the CDP monotonic clock (profiler, trace) and the page clock, in ms. */
  async calibrate() {
    let low = -Infinity, high = Infinity;
    for (let i = 0; i < 6; i++) {
      const stamp = async () => (await this.cdp.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'Timestamp').value * 1000;
      const before = await stamp();
      const page = await this.page.evaluate(() => performance.now());
      const after = await stamp();
      low = Math.max(low, before - page);
      high = Math.min(high, after - page);
    }
    this.offset = (low + high) / 2;
    this.offsetError = high - low;
    return this;
  }

  async startProfile() { await this.cdp.send('Profiler.start'); }
  async stopProfile() { const { profile } = await this.cdp.send('Profiler.stop'); return profile; }
}

/** One built app: its origin and a reusable warm browser context per role. */
export class Site {
  constructor({ name, target }, browser, options) {
    this.name = name; this.target = target; this.browser = browser; this.options = options;
    this.contexts = new Map();
    this.server = null;
  }
  async open() {
    if (/^https?:\/\//.test(this.target)) { this.url = this.target.replace(/\/$/, ''); return; }
    this.server = await serveStatic(resolve(this.target));
    this.url = this.server.url;
  }
  /** `fresh` contexts (first visits: empty cache, slowed network) are made per action and closed after it. */
  async context({ role, fresh = false } = {}) {
    const key = `${role}:${fresh}`;
    if (!fresh && this.contexts.has(key)) return this.contexts.get(key);
    const context = await this.browser.newContext({ viewport: VIEWPORT, locale: 'ko-KR' });
    // Every request the context makes, from before its first page: an action fails when one of its own leaves the site's origin.
    const requests = [];
    context.on('request', request => { requests.push(request.url()); });
    await context.addInitScript(installProbe);
    await context.addInitScript(role => localStorage.setItem('platform:role', JSON.stringify(role)), role);
    // Every action starts from the same app state: Korean, and nothing an earlier action persisted (language, sidebar,
    // a hidden or moved panel, a saved view). An action's own setup builds what it needs in the page it starts in.
    await context.addInitScript(roleKey => {
      for (const key of Object.keys(localStorage)) if (key !== roleKey) localStorage.removeItem(key);
      for (const key of Object.keys(sessionStorage)) if (key !== 'ap-perf-nav') sessionStorage.removeItem(key);
      localStorage.setItem('platform:lang', 'ko');
    }, 'platform:role');
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const cdp = await context.newCDPSession(page);
    const session = new Session(page, cdp, this.options);
    await session.init({ firstVisit: fresh });
    const entry = { context, page, session, fresh, requests };
    if (!fresh) this.contexts.set(key, entry);
    return entry;
  }
  /**
   * Closes the warm contexts; resolves to the requests of them that left the origin after an action's last check. The lists are
   * read once every context has closed: a context still open while an earlier one closes can record a request during that time.
   */
  async close() {
    for (const { context } of this.contexts.values()) await context.close().catch(() => {});
    const foreign = [...this.contexts.values()].flatMap(({ requests }) => foreignRequests(requests, this.url));
    await this.server?.close();
    return { name: this.name, foreign };
  }
}

async function networkOff(session) {
  await session.cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
}

/** Waits until `predicate(snapshot)` holds: the page-side probe decides, this only reads. */
export async function until(page, predicate, { timeout = 60_000, label } = {}) {
  const start = Date.now();
  let last;
  do {
    last = await page.evaluate(() => window.__perfProbe?.snapshot() ?? null);
    if (last && predicate(last)) return last;
    await new Promise(done => setTimeout(done, 25));
  } while (Date.now() - start < timeout);
  throw new Error(`timeout (${Math.round(timeout / 1000)} s) waiting for ${label}${last ? `; input=${last.inputType} first=${round1(last.first)} done=${round1(last.done)} changes=${last.changes} lastInput=${JSON.stringify(last.lastInput)}` : ''}`);
}

const gapStats = (frames, baseline) => {
  const gaps = [];
  for (let i = 1; i < frames.length; i++) gaps.push(frames[i] - frames[i - 1]);
  const sorted = gaps.slice().sort((a, b) => a - b);
  return { n: frames.length, median: median(gaps), p95: quantile(sorted, .95), longest: Math.max(0, (sorted.at(-1) ?? baseline) - baseline) };
};

/** A synchronous predicate: `until` reads its Boolean, so a Promise here would end the poll on the first snapshot. */
export const windowReached = windowMs => state => state.t0 !== null && state.frames.at(-1) - state.t0 >= windowMs;

/**
 * The snapshot that ended a fixed window, cut at its end frame: the first frame on or after the window's end (the last frame
 * when the snapshot stops short). That frame is `done`, and it bounds everything the record reports: later frames, a DOM change
 * after it and timers started after it are dropped. A timer that starts while the end frame runs is before what the user sees of
 * that frame: timers are cut at the frame's painted time, like the other windows.
 */
export const endOfWindow = (snapshot, windowMs) => {
  const at = snapshot.frames.findIndex(frame => frame - snapshot.t0 >= windowMs);
  const last = at < 0 ? snapshot.frames.length - 1 : at;
  const done = snapshot.frames[last];
  return { ...snapshot, done,
    frames: snapshot.frames.slice(0, last + 1), paints: snapshot.paints.slice(0, last + 1),
    lastChange: snapshot.lastChange !== null && snapshot.lastChange <= done ? snapshot.lastChange : null,
    timers: (snapshot.timers ?? []).filter(timer => timer.start <= (snapshot.paints[last] ?? done)) };
};

/** Only an action that failed on a locator (a control not ready in time) gets a second attempt. A request to another origin is not retried. */
export const shouldRetry = record => record.status === 'failed' && !record.foreign && /^locator\./.test(record.reason);

/** Self-time of the sampled JS in `[from, to]` (page clock, ms), split by what the running code is. */
function splitScript(profile, session, from, to, reactRegion) {
  const main = reactRegion.get('main');
  const lines = main ? main.lines : null;
  const nodes = new Map(profile.nodes.map(node => [node.id, node]));
  const parent = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const columnOf = (frame, lines) => lines && frame.lineNumber >= 0 ? (lines[frame.lineNumber] ?? 0) + frame.columnNumber : -1;
  const bucketOf = id => {
    let chart = false, react = false;
    for (let at = id; at !== undefined; at = parent.get(at)) {
      const frame = nodes.get(at).callFrame;
      if (CHART.test(frame.url)) chart = true;
      const region = reactRegion.get(frame.url);
      if (region && columnOf(frame, lines) >= region[0] && columnOf(frame, lines) <= region[1]) react = true;
    }
    return chart ? 'chartEngine' : react ? 'react' : 'other';
  };
  const buckets = { react: 0, chartEngine: 0, other: 0 };
  const self = new Map();
  const lo = from + session.offset, hi = to + session.offset;
  let samples = 0, cpu = 0;
  let at = profile.startTime / 1000;
  const busySpans = [];
  profile.timeDeltas?.forEach((delta, i) => {
    at += delta / 1000;
    const id = profile.samples[i];
    if (at < lo || at > hi) return;
    // The sampler keeps ticking while the thread sleeps: those samples sit in V8's «(idle)» node and are not work.
    if (nodes.get(id).callFrame.functionName === '(idle)') return;
    // A working sample is worth the time since the previous sample of any kind: the sampler ticks evenly, and a busy
    // thread that could not answer the tick delivers its samples in a burst whose gaps add up to the busy time anyway.
    const ms = Math.min(delta / 1000, 20);
    busySpans.push([at - session.offset - ms, at - session.offset]);
    samples += 1;
    cpu += ms;
    buckets[bucketOf(id)] += ms;
    self.set(id, (self.get(id) ?? 0) + ms);
  });
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([id, ms]) => {
    const { functionName, url, lineNumber, columnNumber } = nodes.get(id).callFrame;
    return { fn: functionName || '(anonymous)', at: `${url.split('/').pop()}:${lineNumber}:${columnNumber}`, ms: round1(ms), bucket: bucketOf(id) };
  });
  // Busy stretches of the main thread (page clock): working samples whose gaps are not a real pause.
  const busy = [];
  for (const [start, end] of busySpans) {
    const last = busy.at(-1);
    if (last && start - last[1] <= 3) last[1] = Math.max(last[1], end); else busy.push([start, end]);
  }
  return { cpuMs: round1(cpu), react: round1(buckets.react), chartEngine: round1(buckets.chartEngine), other: round1(buckets.other), samples, busy, top };
}

function splitTrace(events, session, from, to) {
  const lo = from + session.offset, hi = to + session.offset;
  const sums = { layoutPaint: 0, scriptStart: 0 };
  const counts = { layoutPaint: 0, scriptStart: 0 };
  for (const event of events) {
    if (event.ph !== 'X') continue;
    const start = event.ts / 1000, end = start + (event.dur ?? 0) / 1000;
    if (end < lo || start > hi) continue;
    const key = PAINT_EVENTS.has(event.name) ? 'layoutPaint' : SCRIPT_START_EVENTS.has(event.name) ? 'scriptStart' : null;
    if (!key) continue;
    sums[key] += Math.min(end, hi) - Math.max(start, lo);
    counts[key] += 1;
  }
  return { layoutPaint: round1(sums.layoutPaint), scriptStart: round1(sums.scriptStart), counts };
}

function network(page, from, to) {
  return page.evaluate(([from, to]) => {
    const entries = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')];
    let bytes = 0, requests = 0;
    const spans = [];
    for (const entry of entries) {
      const start = entry.startTime, end = entry.responseEnd;
      if (end < from || start > to || !end) continue;
      requests += 1;
      bytes += entry.transferSize; // 0 for a file that came from the browser's cache
      spans.push([Math.max(entry.requestStart || start, from), Math.min(end, to)]);
    }
    return { bytes, requests, activeMs: 0, spans };
  }, [from, to]).then(result => ({ ...result, spans: undefined, activeMs: round1(union(result.spans)) }));
}

/** `spans` minus `cuts`: the pieces of each span that no cut covers. */
function subtract(spans, cuts) {
  const out = [];
  for (const [start, end] of spans) {
    let pieces = [[start, end]];
    for (const [cutStart, cutEnd] of cuts) {
      pieces = pieces.flatMap(([a, b]) => cutEnd <= a || cutStart >= b ? [[a, b]] : [[a, Math.max(a, cutStart)], [Math.min(b, cutEnd), b]]);
    }
    out.push(...pieces);
  }
  return out;
}

/**
 * The mock adapter's own waits inside the window: the union of the timers shaped like its defaults, less the part of each
 * during which the main thread was busy anyway (`busy`, from the profiler). A timer that fires while the thread works delays nothing.
 */
function mockWait(timers, from, to, busy) {
  const isMock = ms => ms === 80 || ms === 350 || (ms >= 120 && ms < 180);
  const spans = [], delays = [];
  for (const timer of timers) {
    if (!isMock(timer.ms)) continue;
    delays.push(timer.ms);
    if (timer.fire !== null) spans.push([Math.max(timer.start, from), Math.min(timer.fire, to)]);
  }
  const idleSpans = subtract(spans, busy);
  const others = timers.filter(timer => !isMock(timer.ms)).map(timer => timer.ms);
  return { ms: round1(union(idleSpans)), timerMs: round1(union(spans)), delays: delays.slice().sort((a, b) => a - b), otherTimers: others };
}

/**
 * Runs one action once and returns its record. `action.start` is loaded and settled outside the window; the window opens at `arm`,
 * closes when the page-side probe reports `done`, and the record is cut when the screen has been quiet for `QUIET_MS`.
 */
export async function runAction(site, action, { round, repeat, trace }) {
  const { context, page, session, requests } = await site.context({ role: action.role ?? 'admin', fresh: action.fresh === true });
  const requestsFrom = requests.length;
  // Same-origin rule as the E2E specs (#2897): the assembled app makes no request beyond its own server.
  const unchecked = () => {
    const foreign = foreignRequests(requests.slice(requestsFrom), site.url);
    return foreign.length ? `requests to another origin (#2897): ${foreign.slice(0, 3).join(' ')}` : null;
  };
  const record = { site: site.name, id: action.id, area: action.area, role: action.role ?? 'admin', kind: action.kind ?? 'discrete', round, repeat, loadavg: loadavg().map(round1) };
  const failures = `${site.options.out}/failures`;
  let armed = false;
  // Page errors and console errors inside this action travel with its record: a failed action says why the page broke.
  const errors = [];
  const onError = error => errors.push(String(error).slice(0, 200));
  const onConsole = message => { if (message.type() === 'error') errors.push(message.text().slice(0, 200)); };
  page.on('pageerror', onError);
  page.on('console', onConsole);
  try {
    let reason;
    let spec;
    if (action.nav) {
      // A document load is the input: the probe arms itself at the start of the new document and measures from navigation start.
      spec = { done: 'settle', first: action.first, nav: true };
      // The mark is written from an empty same-origin page, so the first visit stays cold: no app file was requested yet.
      const blank = '**/__perf-blank';
      await page.route(blank, route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>blank</title>' }));
      await page.goto(`${site.url}/__perf-blank`);
      await page.unroute(blank);
      if (action.warm) {
        // A repeat visit: the same address was loaded once in this browser, so its files are cached.
        await page.goto(site.url + action.start, { waitUntil: 'load', timeout: 120_000 });
        await page.getByRole('main').getByRole('heading', { level: 1 }).first().waitFor({ timeout: 30_000 });
        await settle(page);
        await networkOff(session);
      }
      await page.evaluate(spec => { sessionStorage.setItem('ap-perf-nav', JSON.stringify(spec)); window.name = 'ap-perf-nav'; }, spec);
    } else {
      await page.goto(site.url + (action.start ?? '/home'), { waitUntil: 'load', timeout: 120_000 });
      await page.getByRole('main').getByRole('heading', { level: 1 }).first().waitFor({ timeout: 30_000 });
      await page.evaluate(() => document.fonts.ready);
      await settle(page);
      if (action.setup) await action.setup(page, action);
      spec = { done: action.done ?? null, first: action.first ?? undefined, nav: false, anywhere: action.anywhere === true, hover: action.kind === 'continuous' };
      // The done observable must be off screen before the input. A `gone` observable is a thing that must be on screen and leave.
      record.absentBefore = !action.done || action.done === 'settle' ? null
        : action.done.gone ? await page.evaluate(done => window.__perfProbe.present(done.gone), action.done)
        : !(await page.evaluate(done => window.__perfProbe.present(done), action.done));
      await page.evaluate(spec => window.__perfProbe.arm(spec), spec);
    }
    armed = true;
    await session.startProfile();
    if (site.options.trace) await session.startTrace();
    if (action.nav) await page.goto(site.url + action.start, { waitUntil: 'commit', timeout: 120_000 });
    else {
      // An action whose result leaves the page (a download) ends on the browser's event instead of a page observable.
      const downloaded = action.download ? page.waitForEvent('download', { timeout: 60_000 }).then(() => page.evaluate(() => window.__perfProbe.markDone())).catch(() => {}) : null;
      await action.input(page, action);
      if (downloaded) await downloaded;
    }
    // A `window` action has no painted observable of its own (a theme flip repaints canvases without touching the DOM):
    // its window is the `windowMs` after the input, and what it reports is the work inside that time.
    let snapshot = action.kind === 'window'
      ? await until(page, windowReached(action.windowMs), { label: `${action.id} window`, timeout: action.windowMs + 10_000 })
      : await until(page, state => state.done !== null, { label: `${action.id} done`, timeout: site.options.timeout });
    if (action.kind === 'window') snapshot = endOfWindow(snapshot, action.windowMs);
    // The observable is up; the final state is the last painted change before a quiet spell.
    let quiet = snapshot;
    if (action.kind !== 'continuous' && action.kind !== 'window') {
      quiet = await until(page, state => state.lastChange !== null && state.frames.at(-1) - state.lastChange >= QUIET_MS, { timeout: 30_000, label: `${action.id} quiet` }).catch(() => snapshot);
    }
    reason = unchecked();
    if (reason) throw new Error(reason);
    const profile = await session.stopProfile();
    // The page is idle here: the clock offset between CDP and the page is read when nothing delays either side.
    await session.calibrate();
    // The probe marks the frame that shows a change; the user sees it once that frame is painted.
    const paintedAt = frame => { if (frame === null) return null; const index = quiet.frames.indexOf(frame); return index < 0 ? frame : quiet.paints[index] ?? frame; };
    // The final state cannot predate the observable: it is the last painted change, but not before the observable was seen.
    const end = action.kind === 'continuous' ? snapshot.closed : Math.max(paintedAt(quiet.lastChange) ?? 0, paintedAt(snapshot.done) ?? 0);
    // The frame that carried the input starts before the input: a browser dispatches input, then runs that frame's rAF
    // callbacks, under the frame's own start time. Work done in the input handler shows as the gap from that frame to the next.
    const { t0 } = snapshot;
    let firstFrame = snapshot.frames.findLastIndex(frame => frame <= t0);
    if (firstFrame < 0) firstFrame = 0;
    let lastFrame = snapshot.frames.findIndex((frame, index) => index > firstFrame && frame >= end);
    if (lastFrame < 0) lastFrame = snapshot.frames.length - 1;
    const frames = snapshot.frames.slice(firstFrame, lastFrame + 1);
    const gaps = gapStats(frames, await page.evaluate(() => window.__perfProbe.idleGap ?? 16.7));
    const span = await network(page, snapshot.t0, end);
    const script = splitScript(profile, session, snapshot.t0, end, site.reactRegion);
    const wait = mockWait(snapshot.timers, snapshot.t0, end, script.busy);
    Object.assign(record, { status: 'ok',
      t0: round1(t0), input: snapshot.inputType, first: snapshot.first === null || action.kind === 'window' ? null : round1(paintedAt(snapshot.first) - t0), seen: snapshot.done === null ? null : round1(paintedAt(snapshot.done) - t0),
      done: round1(end - snapshot.t0), changes: snapshot.changes, longest: round1(gaps.longest), frameMedian: round1(gaps.median), frameP95: round1(gaps.p95), frames: gaps.n,
      cpu: script.cpuMs, react: script.react, chartEngine: script.chartEngine, otherScript: script.other,
      mockWait: wait.ms, mockTimerMs: wait.timerMs, mockTimers: wait.delays, otherTimers: wait.otherTimers, doneNet: round1(end - snapshot.t0 - wait.ms),
      kb: round1(span.bytes / 1024), requests: span.requests, download: span.activeMs, top: script.top, clockErrorMs: round1(session.offsetError) });
    if (site.options.trace) {
      const events = await session.stopTrace();
      Object.assign(record, splitTrace(events, session, snapshot.t0, end));
    }
    // The reads after the window (profiler stop, clock calibration, resource timings, the trace) are the page running too.
    reason = unchecked();
    if (reason) throw new Error(reason);
  } catch (error) {
    record.status = 'failed';
    record.reason = String(error?.message ?? error).split('\n')[0].slice(0, 400);
    record.pageErrors = errors.slice(0, 5);
    record.pageText = await page.evaluate(() => document.body?.innerText.slice(0, 200)).catch(() => null);
    if (site.options.trace) await session.stopTrace().catch(() => {});
    await mkdir(failures, { recursive: true });
    const file = `${failures}/${site.name}--${action.id}--r${round}.${repeat}.png`;
    await page.screenshot({ path: file, timeout: 15_000 }).catch(() => {});
    record.screenshot = file;
    if (armed) await session.stopProfile().catch(() => {});
  } finally {
    if (action.fresh) {
      // The context goes away with the action: what it requested after the last check is judged with the action.
      await context.close().catch(() => {});
      const left = unchecked();
      if (left) Object.assign(record, { foreign: true, status: 'failed', pageErrors: errors.slice(0, 5) },
        record.status === 'ok' ? { reason: left } : { reason: `${left} (${record.reason})` });
    }
    page.off('pageerror', onError);
    page.off('console', onConsole);
  }
  return record;
}

/** The page has stopped painting: no change in `main` for `QUIET_MS`. Reads only. */
async function settle(page) {
  const start = Date.now();
  let previous = await page.evaluate(() => document.querySelector('main')?.innerHTML.length ?? 0);
  let stableSince = Date.now();
  while (Date.now() - start < 30_000) {
    await page.waitForTimeout(100);
    const now = await page.evaluate(() => document.querySelector('main')?.innerHTML.length ?? 0);
    if (now !== previous) { previous = now; stableSince = Date.now(); }
    else if (Date.now() - stableSince >= QUIET_MS + 200) return;
  }
}

async function reactRegionOf(site) {
  // The production bundle minifies React's function names, so React is found by where it sits in the main chunk: from the
  // jsx-runtime marker to the end of `react-dom`. A call frame of that chunk whose character offset lies in the range is React work.
  const nothing = new Map();
  const html = await (await fetch(site.url + '/')).text();
  const source = html.match(/src="([^"]*\/index-[^"/]+\.js)"/)?.[1];
  if (!source) return nothing;
  const url = new URL(source, site.url).href;
  const text = await (await fetch(url)).text();
  const from = text.indexOf('react.transitional.element'), to = text.lastIndexOf('createRoot');
  if (from < 0 || to <= from) return nothing;
  const lines = [0];
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) lines.push(at + 1);
  return new Map([['main', { lines }], [url, [Math.max(0, from - 200_000), to + 40_000]]]);
}

function summarize(records, { repeat }) {
  const keys = [...new Set(records.map(record => `${record.site}\u0000${record.id}`))];
  return keys.map(key => {
    const runs = records.filter(record => `${record.site}\u0000${record.id}` === key);
    const ok = runs.filter(record => record.status === 'ok');
    const first = runs[0];
    const byRepeat = n => ok.filter(record => record.repeat === n);
    const metric = record => first.kind === 'continuous' ? record.frameP95 : record.done;
    const values = ok.map(metric);
    const medians = Array.from({ length: repeat }, (_, i) => median(byRepeat(i + 1).map(metric)));
    const spread = medians.every(Number.isFinite) ? Math.abs(medians[0] - medians[1]) / Math.max(medians[0], medians[1], 1e-9) : null;
    const pick = field => median(ok.map(record => record[field]).filter(Number.isFinite));
    return { site: first.site, id: first.id, area: first.area, role: first.role, kind: first.kind, runs: runs.length, failed: runs.length - ok.length,
      reasons: [...new Set(runs.filter(record => record.status !== 'ok').map(record => record.reason))],
      absent: ok.some(record => record.absentBefore === false), retried: runs.filter(record => record.retried).length,
      median: round1(median(values)), min: round1(Math.min(...values)), max: round1(Math.max(...values)),
      unstable: spread === null ? null : spread > 0.15, medians: medians.map(round1),
      first: round1(pick('first')), longest: round1(pick('longest')), frameMedian: round1(pick('frameMedian')), cpu: round1(pick('cpu')),
      mockWait: round1(pick('mockWait')), doneNet: round1(pick('doneNet')), kb: round1(pick('kb')), requests: pick('requests'), download: round1(pick('download')),
      load: round1(median(ok.map(record => record.loadavg[0]))), timers: [...new Set(ok.flatMap(record => record.mockTimers ?? []))].sort((a, b) => a - b) };
  });
}

const cell = value => Number.isFinite(value) ? String(value) : '–';
function markdown(summary, records, { rounds, repeat, cpu, sites }) {
  const sorted = summary.slice().sort((a, b) => (a.runs === a.failed) - (b.runs === b.failed) || (b.median ?? -1) - (a.median ?? -1));
  const lines = ['# Action timing', '', `Sites: ${sites.map(site => `${site.name} = ${site.target}`).join(', ')}. ${rounds} round(s) per site, whole set ${repeat}×; rounds alternate the sites. Chromium ${VIEWPORT.width}×${VIEWPORT.height}, ko-KR, CPU ${cpu}×; first visits also 40 ms latency and 10 Mbit/s.`, '',
    '- `done` (ms): input → painted final state, the last painted change before 300 ms of quiet, anchored on a page observable that was absent before the input and is present after it. `first`: input → first painted change that answers. Continuous gestures (drag, scroll, hover, zoom) show the 95th percentile frame time instead of `done`.',
    '- `longest`: the longest main-thread stop between input and done (largest gap between two frames minus the idle frame interval). `cpu`: main-thread script time in the window (JS profiler samples).',
    '- `mock`: the artificial wait of the mock adapter inside `done`: the part of its timers (80, 120–180 and 350 ms) during which the main thread was idle, so it really delayed the screen. It is included in `first` and `done` and absent from `longest` and `cpu`. `net` = done − mock, the time without the artificial wait (an estimate). A row with a `mock` value contains an artificial wait; `results.json` also has `mockTimerMs`, the full length of those timers.',
    '- `unstable`: the medians of the two whole-set repeats differ by more than 15 %.',
    '', '## Ranked table', '',
    '| # | action | area | role | ok | done med (min–max) | first | longest | cpu | mock | net | kb / req | load | unstable | notes |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  sorted.forEach((row, i) => {
    const numbers = row.runs === row.failed ? `**failed ${row.failed}/${row.runs}**: ${row.reasons.join('; ').slice(0, 200)}` : `${cell(row.median)} (${cell(row.min)}–${cell(row.max)})`;
    const kind = row.kind === 'continuous' ? ' (p95 frame)' : row.kind === 'window' ? ' (fixed window)' : '';
    const notes = [row.absent ? '!absent (observable already on screen before the input)' : '', row.retried ? `${row.retried} retried` : ''].filter(Boolean).join('; ');
    lines.push(`| ${i + 1} | \`${row.site}/${row.id}\` | ${row.area} | ${row.role} | ${row.runs - row.failed}/${row.runs} | ${numbers}${kind} | ${cell(row.first)} | ${cell(row.longest)} | ${cell(row.cpu)} | ${cell(row.mockWait)} | ${row.kind === 'continuous' ? '–' : cell(row.doneNet)} | ${cell(row.kb)} / ${cell(row.requests)} | ${cell(row.load)} | ${row.unstable ? '**unstable**' : ''} | ${notes} |`);
  });
  const perArea = {};
  for (const row of summary) perArea[row.area] = (perArea[row.area] ?? 0) + 1;
  lines.push('', '## Actions per area', '', Object.entries(perArea).map(([area, count]) => `- ${area}: ${count}`).join('\n'), '');
  // The load average of the machine at the start and the end of every round.
  const roundLoads = new Map();
  for (const record of records) {
    const key = `${record.repeat}.${record.round} ${record.site}`;
    const entry = roundLoads.get(key) ?? { start: record.loadavg, end: record.loadEnd, runs: 0 };
    entry.end = record.loadEnd ?? entry.end;
    entry.runs += 1;
    roundLoads.set(key, entry);
  }
  lines.push('## Load average per round (1 min, start → end of the round)', '', '| set.round site | runs | load start | load end |', '|---|---|---|---|');
  for (const [key, entry] of roundLoads) lines.push(`| ${key} | ${entry.runs} | ${entry.start.join(' ')} | ${entry.end.join(' ')} |`);
  return lines.join('\n');
}

async function main() {
  const { values } = parseArgs({ options: {
    site: { type: 'string', multiple: true }, only: { type: 'string' }, rounds: { type: 'string' }, repeat: { type: 'string' },
    out: { type: 'string' }, profile: { type: 'string' }, cpu: { type: 'string' }, list: { type: 'boolean' }, timeout: { type: 'string' },
  } });
  const actions = actionList.filter(action => !values.only || new RegExp(values.only).test(`${action.id} ${action.area}`));
  if (values.list) {
    for (const action of actions) console.log(`${action.id}\t${action.area}\t${action.role ?? 'admin'}\t${action.kind ?? 'discrete'}\t${action.note ?? ''}`);
    console.log(`${actions.length} actions`);
    return;
  }
  const sites = parseSites(values);
  if (!sites.length) throw new Error('Pass --site name=<dist dir or http origin> (repeatable)');
  const options = { cpu: Number(values.cpu ?? CPU_SLOWDOWN), trace: Number(values.profile ?? 0) > 0, out: resolve(values.out ?? `${here}/../../.perf-out`), timeout: Number(values.timeout ?? 60_000) };
  const rounds = Math.max(1, Number(values.rounds ?? 5)), repeat = Math.max(1, Number(values.repeat ?? 1));
  const profileN = Number(values.profile ?? 0);
  await mkdir(options.out, { recursive: true });
  await mkdir(`${options.out}/failures`, { recursive: true });
  const browser = await chromium.launch();
  const opened = sites.map(site => new Site(site, browser, options));
  const records = [];
  try {
    for (const site of opened) {
      await site.open();
      site.reactRegion = await reactRegionOf(site);
    }
    for (let iteration = 1; iteration <= repeat; iteration++) {
      for (let round = 1; round <= rounds; round++) {
        for (const site of opened) {
          const loadStart = loadavg();
          for (const action of actions) {
            let record = await runAction(site, action, { round, repeat: iteration, trace: options.trace });
            // A control that was not ready in time (a chart still laying out under slowdown) gets one second attempt;
            // the record says so. A missing observable or a request to another origin is a real failure and is not retried.
            if (shouldRetry(record)) record = { ...await runAction(site, action, { round, repeat: iteration, trace: options.trace }), retried: true };
            record.loadEnd = loadavg().map(round1);
            records.push(record);
            console.error(`[${iteration}.${round}] ${site.name} ${action.id}: ${record.status === 'ok' ? `done ${record.done} first ${record.first} longest ${record.longest} cpu ${record.cpu} mock ${record.mockWait}` : `FAILED ${record.reason}`}`);
            await writeFile(`${options.out}/results.json`, JSON.stringify({ options, records }, null, 1));
          }
          console.error(`[${iteration}.${round}] ${site.name} round done, load ${loadStart.map(round1)} → ${loadavg().map(round1)}`);
        }
      }
    }
  } finally {
    const summary = summarize(records, { repeat });
    const report = markdown(summary, records, { rounds, repeat, cpu: options.cpu, sites: opened.map(site => ({ name: site.name, target: site.target })) });
    await writeFile(`${options.out}/results.json`, JSON.stringify({ options, summary, records }, null, 1));
    await writeFile(`${options.out}/results.md`, report);
    if (profileN > 0) {
      await mkdir(`${options.out}/profiles`, { recursive: true });
      const lines = [];
      const slowest = summary.filter(row => row.runs > row.failed).sort((a, b) => b.median - a.median).slice(0, profileN);
      for (const row of slowest) {
        const run = records.filter(record => record.site === row.site && record.id === row.id && record.status === 'ok').sort((a, b) => Math.abs(metricOf(a, row) - row.median) - Math.abs(metricOf(b, row) - row.median))[0];
        const split = {
          window: round1(run.done), download: run.download, scriptStart: run.scriptStart,
          dataWait: { mockAdapter: run.mockWait, otherTimers: run.otherTimers?.length ?? 0 },
          script: { react: run.react, chartEngine: run.chartEngine, other: run.otherScript, total: run.cpu },
          layoutAndPaint: run.layoutPaint, idle: round1(run.done - run.cpu - run.mockWait), longestStop: run.longest,
        };
        await writeFile(`${options.out}/profiles/${row.site}--${row.id}.json`, JSON.stringify({ action: `${row.site}/${row.id}`, split, topSelfTime: run.top, run }, null, 1));
        lines.push(`| ${row.site}/${row.id} | ${split.window} | ${split.download} | ${split.scriptStart} | ${split.dataWait.mockAdapter} | ${split.script.react} | ${split.script.chartEngine} | ${split.script.other} | ${split.layoutAndPaint} | ${split.idle} |`);
      }
      if (slowest.length) await writeFile(`${options.out}/profiles.md`, ['# CPU profile split of the slowest actions (ms, the run closest to its median)', '',
        'Columns overlap: script time runs inside the window while the mock wait and a download are idle time for the main thread. `dataWait` is the mock adapter\'s own timer. Trace events exist only when `--profile` was given.', '',
        '| action | window | download | script start | data wait (mock) | React | chart engine | other script | layout + paint | idle |', '|---|---|---|---|---|---|---|---|---|---|', ...lines, ''].join('\n'));
    }
    const left = [];
    for (const site of opened) left.push(...(await site.close()).foreign);
    await browser.close();
    if (left.length) throw new Error(`requests to another origin after the last action (#2897): ${[...new Set(left)].slice(0, 3).join(' ')}`);
    console.log(report.split('\n').slice(0, 6).join('\n'));
    console.log(`\n${records.filter(record => record.status === 'ok').length}/${records.length} runs ok → ${options.out}/results.md`);
  }
}
const metricOf = (record, row) => row.kind === 'continuous' ? record.frameP95 : record.done;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
