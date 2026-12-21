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

class OriginViolationError extends Error {
  constructor(foreign) {
    super(formatOriginReason(foreign));
    this.name = 'OriginViolationError';
    this.foreign = foreign;
  }
}

const formatOriginReason = foreign => `requests to another origin (#2897): ${foreign.slice(0, 3).join(' ')}`;

const unique = urls => [...new Set(urls)];

/** Writes the attempt's origin verdict independently of any non-origin failure reason; never duplicates an origin diagnostic. */
function finalizeOrigin(record, actionReason, foreignUrls) {
  const foreign = unique(foreignUrls);
  record.origin = { ok: foreign.length === 0, foreign };
  if (foreign.length === 0) return;
  const originReason = formatOriginReason(foreign);
  record.status = 'failed';
  record.reason = actionReason ? `${originReason} (${actionReason})` : originReason;
}

/**
 * Waits until `predicate(snapshot)` holds: the page-side probe decides, this only reads.
 * Optional `detail(last)` appends why the last polled snapshot was not ready yet (for example, a missing paint timestamp).
 */
export async function until(page, predicate, { timeout = 60_000, label, detail } = {}) {
  const start = Date.now();
  let last;
  do {
    last = await page.evaluate(() => window.__perfProbe?.snapshot() ?? null);
    if (last && predicate(last)) return last;
    await new Promise(done => setTimeout(done, 25));
  } while (Date.now() - start < timeout);
  const extra = detail && last ? `; ${detail(last)}` : '';
  throw new Error(`timeout (${Math.round(timeout / 1000)} s) waiting for ${label}${extra}${last ? `; input=${last.inputType} first=${round1(last.first)} done=${round1(last.done)} changes=${last.changes} lastInput=${JSON.stringify(last.lastInput)}` : ''}`);
}

const gapStats = (frames, baseline) => {
  const gaps = [];
  for (let i = 1; i < frames.length; i++) gaps.push(frames[i] - frames[i - 1]);
  const sorted = gaps.slice().sort((a, b) => a - b);
  return { n: frames.length, median: median(gaps), p95: quantile(sorted, .95), longest: Math.max(0, (sorted.at(-1) ?? baseline) - baseline) };
};

const hasPaint = obs => obs != null && Number.isFinite(obs.at) && Number.isFinite(obs.paint);

const missingPaintAt = (observations, index, role) => {
  if (!Number.isInteger(index) || index < 0 || index >= observations.length) return `missing ${role} frame observation (${index})`;
  const obs = observations[index];
  if (!Number.isFinite(obs?.at) || !Number.isFinite(obs?.paint)) return `missing paint timestamp for ${role} frame ${index} (rAF=${round1(obs?.at)})`;
  return null;
};

/**
 * Synchronous Boolean predicate for a fixed window: `until` waits until a frame observation reaches `windowMs`
 * AND that selected frame's paint timestamp has been observed. Never completes on a frame-only observation.
 */
export const windowReached = windowMs => state => {
  if (!state || !Number.isFinite(state.t0) || !Array.isArray(state.observations)) return false;
  const endIndex = state.observations.findIndex(obs => obs.at - state.t0 >= windowMs);
  return endIndex >= 0 && hasPaint(state.observations[endIndex]);
};

const missingWindowPaintDetail = windowMs => state => {
  if (!state || !Number.isFinite(state.t0) || !Array.isArray(state.observations)) return 'missing snapshot observations';
  const endIndex = state.observations.findIndex(obs => obs.at - state.t0 >= windowMs);
  if (endIndex < 0) return `no frame observation reached ${windowMs} ms`;
  return missingPaintAt(state.observations, endIndex, 'window end') ?? '';
};

/** Synchronous Boolean predicate for the initial done/closed signal; discrete actions also require painted frame observations. */
export const doneReached = action => state => {
  if (!state || !Number.isFinite(state.t0) || !Array.isArray(state.observations)) return false;
  if (action.kind === 'continuous') return Number.isFinite(state.closed);
  if (action.download && Number.isFinite(state.closed)) return true;
  if (!Number.isInteger(state.doneFrame) || !hasPaint(state.observations[state.doneFrame])) return false;
  if (state.firstFrame != null && !hasPaint(state.observations[state.firstFrame])) return false;
  return true;
};

const missingDonePaintDetail = action => state => {
  if (!state || !Number.isFinite(state.t0) || !Array.isArray(state.observations)) return 'missing snapshot observations';
  if (action.kind === 'continuous' || action.download) return Number.isFinite(state.closed) ? '' : 'missing closing timestamp';
  if (!Number.isInteger(state.doneFrame)) return '';
  return missingPaintAt(state.observations, state.doneFrame, 'done')
    ?? (state.firstFrame != null ? missingPaintAt(state.observations, state.firstFrame, 'first') : null)
    ?? '';
};

/** Synchronous Boolean predicate for the quiet period after `done`; waits for the selected settle frame's paint. */
export const quietReached = doneFrame => state => {
  if (!state || !Number.isFinite(state.t0) || !Array.isArray(state.observations) || !state.observations.length) return false;
  if (!Number.isInteger(state.lastChangeFrame)) return false;
  const lastChangeObs = state.observations[state.lastChangeFrame];
  const lastObs = state.observations.at(-1);
  if (!lastChangeObs || !lastObs || lastObs.at - lastChangeObs.at < QUIET_MS) return false;
  const settleIndex = Number.isInteger(doneFrame) && doneFrame > state.lastChangeFrame ? doneFrame : state.lastChangeFrame;
  if (!hasPaint(state.observations[settleIndex])) return false;
  if (state.firstFrame != null && !hasPaint(state.observations[state.firstFrame])) return false;
  return true;
};

const missingSettlePaintDetail = doneFrame => state => {
  if (!state || !Array.isArray(state.observations)) return 'missing snapshot observations';
  const settleIndex = Number.isInteger(state.lastChangeFrame)
    ? (Number.isInteger(doneFrame) && doneFrame > state.lastChangeFrame ? doneFrame : state.lastChangeFrame)
    : doneFrame;
  return (Number.isInteger(settleIndex) ? missingPaintAt(state.observations, settleIndex, 'settle') : null)
    ?? (state.firstFrame != null ? missingPaintAt(state.observations, state.firstFrame, 'first') : null)
    ?? '';
};

/**
 * Computes the single action window from a probe snapshot's explicit frame observations.
 * Every per-action metric (duration, frames, CPU, network, trace, timers) cuts at this one `{ start, end }`.
 * Missing paint timestamps fail explicitly instead of falling back to an rAF timestamp or elapsed time.
 */
export function resolveWindow(snapshot, action) {
  if (!snapshot || !Number.isFinite(snapshot.t0)) {
    throw new Error(`missing input timestamp (t0) for ${action.id}`);
  }
  const observations = snapshot.observations;
  if (!Array.isArray(observations)) {
    throw new Error(`missing frame observations for ${action.id}`);
  }
  const start = snapshot.t0;
  const requirePaint = (index, role) => {
    const missing = missingPaintAt(observations, index, role);
    if (missing) throw new Error(`${missing} for ${action.id}`);
    return { index, obs: observations[index] };
  };

  // The frame that carried the input starts before the input: a browser dispatches input, then runs that frame's rAF
  // callbacks, under the frame's own start time. Work done in the input handler shows as the gap from that frame to the next.
  let startIndex = observations.findLastIndex(obs => obs.at <= start);
  if (startIndex < 0) startIndex = 0;

  if (action.kind === 'continuous' || (action.download && snapshot.doneFrame == null && Number.isFinite(snapshot.closed))) {
    if (!Number.isFinite(snapshot.closed)) {
      throw new Error(`missing closing timestamp for ${action.id}`);
    }
    const end = snapshot.closed;
    let endIndex = observations.findIndex((obs, index) => index > startIndex && obs.at >= end);
    if (endIndex < 0) endIndex = observations.length - 1;
    const frames = observations.slice(startIndex, Math.max(startIndex, endIndex) + 1);
    const changes = frames.some(obs => typeof obs.changed === 'boolean')
      ? observations.slice(0, Math.max(0, endIndex) + 1).filter(obs => obs.changed).length
      : (snapshot.changes ?? 0);
    return { start, end, startIndex, endIndex, endFrame: null, seenAt: action.kind === 'continuous' ? start : end, firstAt: null, frames, timers: snapshot.timers ?? [], changes };
  }

  if (action.kind === 'window') {
    const endIndex = observations.findIndex(obs => obs.at - start >= action.windowMs);
    if (endIndex < 0) {
      throw new Error(`window did not reach ${action.windowMs} ms for ${action.id}`);
    }
    const { obs: endObs } = requirePaint(endIndex, 'window end');
    const end = endObs.paint;
    const frames = observations.slice(startIndex, endIndex + 1);
    const changes = frames.some(obs => typeof obs.changed === 'boolean')
      ? observations.slice(0, endIndex + 1).filter(obs => obs.changed).length
      : (snapshot.changes ?? 0);
    return { start, end, startIndex, endIndex, endFrame: endObs, seenAt: end, firstAt: null, frames, timers: snapshot.timers ?? [], changes };
  }

  // Discrete / nav action: settle frame is the later of `doneFrame` and `lastChangeFrame`.
  const done = requirePaint(snapshot.doneFrame, 'done');
  const settleIndex = Number.isInteger(snapshot.lastChangeFrame) && snapshot.lastChangeFrame > done.index
    ? snapshot.lastChangeFrame
    : done.index;
  const settle = settleIndex === done.index ? done : requirePaint(settleIndex, 'settle');
  const first = snapshot.firstFrame != null ? requirePaint(snapshot.firstFrame, 'first') : null;
  const end = settle.obs.paint;
  const frames = observations.slice(startIndex, settle.index + 1);
  const changes = frames.some(obs => typeof obs.changed === 'boolean')
    ? observations.slice(0, settle.index + 1).filter(obs => obs.changed).length
    : (snapshot.changes ?? 0);
  return { start, end, startIndex, endIndex: settle.index, endFrame: settle.obs, seenAt: done.obs.paint, firstAt: first ? first.obs.paint : null, frames, timers: snapshot.timers ?? [], changes };
}

/** Only an action that failed on a locator with no origin violation gets a second attempt. */
export const shouldRetry = record => {
  const originOk = record.origin ? record.origin.ok : !record.foreign;
  return record.status === 'failed' && originOk && /^locator\./.test(record.reason ?? '');
};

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
 * The mock adapter's own waits inside `[from, to]`: the union of the timers shaped like its defaults whose `[start, fire]`
 * (or `[start, to]` while still pending at cutoff) overlaps the window, less the part of each during which the main thread
 * was busy anyway (`busy`, from the profiler). A timer that fires while the thread works delays nothing.
 */
export function mockWait(timers, from, to, busy) {
  const isMock = ms => ms === 80 || ms === 350 || (ms >= 120 && ms < 180);
  const spans = [], delays = [], others = [];
  for (const timer of timers ?? []) {
    if (timer.cancelled) continue;
    const start = timer.start;
    const end = timer.fire !== null && Number.isFinite(timer.fire) ? timer.fire : to;
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const lo = Math.max(start, from);
    const hi = Math.min(end, to);
    if (hi <= lo) continue;
    if (isMock(timer.ms)) {
      delays.push(timer.ms);
      spans.push([lo, hi]);
    } else {
      others.push(timer.ms);
    }
  }
  const idleSpans = subtract(spans, busy);
  return { ms: round1(union(idleSpans)), timerMs: round1(union(spans)), delays: delays.slice().sort((a, b) => a - b), otherTimers: others };
}

/**
 * Runs one action once and returns its record. `action.start` is loaded and settled outside the window; the window opens at `arm`,
 * closes when the page-side probe reports `done` and the selected settle frame's paint is observed, and every metric is cut by
 * that single window value.
 */
export async function runAction(site, action, { round, repeat, trace }) {
  const { context, page, session, requests } = await site.context({ role: action.role ?? 'admin', fresh: action.fresh === true });
  const requestsFrom = requests.length;
  // Same-origin rule as the E2E specs (#2897): the assembled app makes no request beyond its own server.
  const foreignSinceStart = () => foreignRequests(requests.slice(requestsFrom), site.url);
  const checkOrigin = () => {
    const foreign = unique(foreignSinceStart());
    if (foreign.length) throw new OriginViolationError(foreign);
  };
  const record = {
    site: site.name, id: action.id, area: action.area, role: action.role ?? 'admin', kind: action.kind ?? 'discrete',
    round, repeat, loadavg: loadavg().map(round1), origin: { ok: true, foreign: [] },
  };
  const failures = `${site.options.out}/failures`;
  let armed = false;
  let actionReason = null;
  // Page errors and console errors inside this action travel with its record: a failed action says why the page broke.
  const errors = [];
  const onError = error => errors.push(String(error).slice(0, 200));
  const onConsole = message => { if (message.type() === 'error') errors.push(message.text().slice(0, 200)); };
  page.on('pageerror', onError);
  page.on('console', onConsole);
  try {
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
    // its window ends at the painted time of the first frame observation reaching `windowMs`.
    let snapshot = action.kind === 'window'
      ? await until(page, windowReached(action.windowMs), {
        label: `${action.id} window`,
        timeout: Math.min(site.options.timeout ?? Infinity, action.windowMs + 10_000),
        detail: missingWindowPaintDetail(action.windowMs),
      })
      : await until(page, doneReached(action), {
        label: `${action.id} done`,
        timeout: site.options.timeout,
        detail: missingDonePaintDetail(action),
      });
    // The observable is up; wait for a quiet spell and the painted time of the selected settle frame.
    let finalSnapshot = snapshot;
    if (action.kind !== 'continuous' && action.kind !== 'window' && !(action.download && snapshot.doneFrame == null)) {
      finalSnapshot = await until(page, quietReached(snapshot.doneFrame), {
        timeout: Math.min(site.options.timeout ?? Infinity, 30_000),
        label: `${action.id} quiet`,
        detail: missingSettlePaintDetail(snapshot.doneFrame),
      }).catch(error => {
        if (/missing paint timestamp|missing settle frame/.test(error.message)) throw error;
        return snapshot;
      });
    }
    const win = resolveWindow(finalSnapshot, action);
    checkOrigin();
    const profile = await session.stopProfile();
    // The page is idle here: the clock offset between CDP and the page is read when nothing delays either side.
    await session.calibrate();
    const gaps = gapStats(win.frames.map(obs => obs.at), await page.evaluate(() => window.__perfProbe.idleGap ?? 16.7));
    const span = await network(page, win.start, win.end);
    const script = splitScript(profile, session, win.start, win.end, site.reactRegion);
    const wait = mockWait(win.timers, win.start, win.end, script.busy);
    Object.assign(record, { status: 'ok',
      t0: round1(win.start), input: finalSnapshot.inputType,
      first: win.firstAt === null ? null : round1(win.firstAt - win.start),
      seen: win.seenAt === null ? null : round1(win.seenAt - win.start),
      done: round1(win.end - win.start), changes: win.changes, longest: round1(gaps.longest), frameMedian: round1(gaps.median), frameP95: round1(gaps.p95), frames: gaps.n,
      cpu: script.cpuMs, react: script.react, chartEngine: script.chartEngine, otherScript: script.other,
      mockWait: wait.ms, mockTimerMs: wait.timerMs, mockTimers: wait.delays, otherTimers: wait.otherTimers, doneNet: round1(win.end - win.start - wait.ms),
      kb: round1(span.bytes / 1024), requests: span.requests, download: span.activeMs, top: script.top, clockErrorMs: round1(session.offsetError) });
    if (site.options.trace) {
      const events = await session.stopTrace();
      Object.assign(record, splitTrace(events, session, win.start, win.end));
    }
    // The reads after the window (profiler stop, clock calibration, resource timings, the trace) are the page running too.
    checkOrigin();
  } catch (error) {
    record.status = 'failed';
    if (!(error instanceof OriginViolationError)) {
      actionReason = String(error?.message ?? error).split('\n')[0].slice(0, 400);
      record.reason = actionReason;
    }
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
      // The context goes away with the action: await close before finalizing the attempt's origin verdict.
      await context.close().catch(() => {});
    }
    const left = foreignSinceStart();
    if (left.length && record.pageErrors === undefined) record.pageErrors = errors.slice(0, 5);
    finalizeOrigin(record, actionReason, left);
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
