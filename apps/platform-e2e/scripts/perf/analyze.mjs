// Pure trace analyzer for the action-speed benchmark (#4443). No Playwright import.
// Record once, then analyze: every reported number comes from `analyze(recording, action)` via the single `clip(window, item)`.
// All internal timestamps are trace microseconds (us); returned durations are rounded to 0.1 ms.

export const QUIET_MS = 300;
export const PRE_INPUT_MS = 350;
const US_PER_MS = 1000;
const CHART = /\/(EChart|echarts|zrender|chartDrawing|Chart|DockEngine)[A-Za-z]*-[A-Za-z0-9_-]{8}\.js/;

/** Thrown when a trace recording is missing required marks, commits, quiet margin, pre-input margin, or lost data. */
export class IncompleteRecording extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'IncompleteRecording';
    this.code = code;
  }
}

const round1 = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : value;
const quantile = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : null;
const median = values => {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};

const unionUs = intervals => {
  let total = 0;
  let end = -Infinity;
  for (const [from, to] of intervals.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    total += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return total;
};

const subtractUs = (spans, cuts) => {
  const out = [];
  for (const [start, end] of spans) {
    let pieces = [[start, end]];
    for (const [cutStart, cutEnd] of cuts) {
      pieces = pieces.flatMap(([a, b]) => (
        cutEnd <= a || cutStart >= b ? [[a, b]] : [[a, Math.max(a, cutStart)], [Math.min(b, cutEnd), b]]
      ));
    }
    out.push(...pieces);
  }
  return out;
};

/**
 * The single clipping rule for window `win = { start, end, recStart }` (all in trace microseconds).
 * - `instant`: `{ kind: 'instant', ts }` -> kept iff `start < ts <= end`.
 * - `span`: `{ kind: 'span', start, end }` -> intersection with `[start, end]`, kept iff `hi > lo`.
 * - `lifetime`: `{ kind: 'lifetime', start, end }` -> missing `start` is `unknownStart` (clipped from `recStart`);
 *   missing `end` or `end > win.end` is `pendingAtEnd` (clipped at `win.end`), guaranteeing tail invariance.
 */
export function clip(win, item) {
  if (item.kind === 'instant') {
    return item.ts > win.start && item.ts <= win.end ? { ts: item.ts } : null;
  }
  if (item.kind === 'span') {
    if (!Number.isFinite(item.start) || !Number.isFinite(item.end)) return null;
    const lo = Math.max(item.start, win.start);
    const hi = Math.min(item.end, win.end);
    return hi > lo ? { lo, hi, dur: hi - lo } : null;
  }
  if (item.kind === 'lifetime') {
    const unknownStart = item.start === null || !Number.isFinite(item.start);
    const pendingAtEnd = item.end === null || !Number.isFinite(item.end) || item.end > win.end;
    if (unknownStart && pendingAtEnd) return null;
    const effStart = unknownStart ? win.recStart : item.start;
    const effEnd = pendingAtEnd ? win.end : item.end;
    const lo = Math.max(effStart, win.start);
    const hi = Math.min(effEnd, win.end);
    return hi > lo ? { lo, hi, dur: hi - lo, unknownStart, pendingAtEnd } : null;
  }
  throw new Error(`unknown clip item kind: ${String(item?.kind)}`);
}

const kindOf = action => {
  if (action.nav) return 'nav';
  if (action.kind) return action.kind;
  if (action.download) return 'download';
  return 'discrete';
};

const USER_INPUT = new Set(['pointerdown', 'keydown', 'wheel', 'input', 'touchstart']);

/**
 * The drawings of each dock that were shown, in one walk over both ordered lists: a dock's drawing waits for the next main-thread
 * Commit. A drawing that replaces a waiting one takes over its `first`, one that repeats what was already shown is not another
 * drawing, and one still waiting at the end was not shown.
 */
function shownLayouts(layouts, commits) {
  const shown = [];
  const waiting = new Map();
  const lastOf = new Map();
  let next = 0;
  for (const commit of commits) {
    for (; next < layouts.length && layouts[next].ts <= commit.ts; next++) {
      const layout = layouts[next];
      waiting.set(layout.dock, { ...layout, first: layout.first || waiting.get(layout.dock)?.first === true });
    }
    for (const layout of waiting.values()) {
      const { ts: _ts, dock, first: _first, ...drawn } = layout;
      const text = JSON.stringify(drawn);
      if (lastOf.get(dock) === text) continue;
      lastOf.set(dock, text);
      shown.push(layout);
    }
    waiting.clear();
  }
  return shown;
}

/**
 * What the app stated about itself (`platform:` marks) from t0 to `ap:stop`, past the end of W: a gesture settles and a layout is corrected
 * after the input's own window. `null` = not stated: the build may not have the mark at all.
 */
function readObservations(events, { stopTs, ...measured }) {
  const win = { ...measured, end: stopTs };
  const inside = e => win.onMain(e) && clip(win, { kind: 'instant', ts: e.ts }) !== null;
  const byTime = (a, b) => a.ts - b.ts;
  // Chromium writes a mark's detail as JSON text.
  const detailOf = ({ args }) => (typeof args?.data?.detail === 'string' ? JSON.parse(args.data.detail) : args?.data?.detail);
  const stated = name => events.filter(e => e.name === `platform:${name}` && inside(e)).sort(byTime)
    .map(e => ({ ts: e.ts, ...detailOf(e) }));
  const orNull = (list, value) => (list.length ? value(list) : null);

  const layouts = shownLayouts(stated('dock-layout'), win.commits.filter(commit => inside({ ...commit, ts: commit.ts + commit.dur })));
  const inputs = events.filter(e => e.name === 'EventDispatch' && USER_INPUT.has(e.args?.data?.type) && inside(e));
  const corrected = first => {
    const next = layouts.find(layout => layout.dock === first.dock && layout.ts >= first.ts && !layout.first);
    return next !== undefined && !inputs.some(input => input.ts > first.ts && input.ts <= next.ts);
  };
  return {
    gesture: orNull(stated('dock-gesture'), list => list.map(gesture => gesture.outcome)),
    rangeDrawn: orNull(stated('chart-range'), list => round1((list.at(-1).ts - win.start) / US_PER_MS)),
    layouts: orNull(layouts, list => list.length),
    layoutCorrected: orNull(layouts.filter(layout => layout.first), firsts => firsts.some(corrected)),
  };
}

/**
 * Resolves the single measurement window `W = [start, end]` from a trace recording alone.
 * Throws `IncompleteRecording` if any required mark, commit, quiet margin, pre-input margin, or integrity check fails.
 */
export function resolveWindow(recording, action) {
  if (!recording || !Array.isArray(recording.events)) {
    throw new IncompleteRecording('INVALID_RECORDING', `missing events array for ${action.id}`);
  }
  if (recording.meta?.dataLossOccurred) {
    throw new IncompleteRecording('DATA_LOSS', `trace data loss occurred for ${action.id}`);
  }

  const events = recording.events;
  const kind = kindOf(action);
  const t0 = events.find(e => e.name === 'ap:t0');
  if (!t0) {
    throw new IncompleteRecording('MISSING_T0', `missing ap:t0 mark for ${action.id}`);
  }
  const onMain = e => e.pid === t0.pid && e.tid === t0.tid;
  const marks = events.filter(e => e.name.startsWith('ap:') && onMain(e)).sort((a, b) => a.ts - b.ts);
  const stop = marks.findLast(e => e.name === 'ap:stop');
  if (!stop) {
    throw new IncompleteRecording('MISSING_STOP', `missing ap:stop mark for ${action.id}`);
  }

  const start = t0.ts;
  const recMark = marks.find(e => e.name === 'ap:rec') ?? null;
  if (kind !== 'nav') {
    if (!recMark) {
      throw new IncompleteRecording('MISSING_REC', `missing ap:rec mark for ${action.id}`);
    }
    if (start - recMark.ts < PRE_INPUT_MS * US_PER_MS) {
      throw new IncompleteRecording(
        'SHORT_PRE_INPUT',
        `pre-input margin ${round1((start - recMark.ts) / US_PER_MS)} ms < ${PRE_INPUT_MS} ms for ${action.id}`,
      );
    }
  }

  const commits = events
    .filter(e => e.name === 'Commit' && e.ph === 'X' && onMain(e) && Number.isFinite(e.ts) && Number.isFinite(e.dur))
    .sort((a, b) => a.ts - b.ts);

  const painted = (mark, label) => {
    const commit = commits.find(c => c.ts >= mark.ts);
    if (!commit) {
      throw new IncompleteRecording('MISSING_COMMIT', `missing main-thread Commit after ${label} for ${action.id}`);
    }
    return commit.ts + commit.dur;
  };

  let recStart = Infinity;
  for (const e of events) {
    if (Number.isFinite(e.ts) && e.ts > 0 && e.ts < recStart) recStart = e.ts;
  }
  if (!Number.isFinite(recStart)) recStart = start;

  const firstMark = marks.find(e => e.name === 'ap:first' && e.ts > start) ?? null;
  const changeMarks = marks.filter(e => e.name === 'ap:change');
  const doneMark = marks.find(e => e.name === 'ap:done') ?? null;
  const closedMark = marks.findLast(e => e.name === 'ap:closed') ?? null;

  let end;
  let seenAt = null;
  let firstAt = null;

  if (kind === 'window') {
    if (!Number.isFinite(action.windowMs) || action.windowMs <= 0) {
      throw new IncompleteRecording('INVALID_WINDOW', `invalid windowMs (${action.windowMs}) for ${action.id}`);
    }
    end = start + action.windowMs * US_PER_MS;
    if (stop.ts < end) {
      throw new IncompleteRecording(
        'STOP_BEFORE_END',
        `ap:stop (${round1((stop.ts - start) / US_PER_MS)} ms) precedes window end (${action.windowMs} ms) for ${action.id}`,
      );
    }
    seenAt = end;
  } else if (kind === 'continuous' || kind === 'download') {
    if (!closedMark) {
      throw new IncompleteRecording('MISSING_CLOSED', `missing ap:closed mark for ${action.id}`);
    }
    end = closedMark.ts;
    if (stop.ts < end) {
      throw new IncompleteRecording(
        'STOP_BEFORE_END',
        `ap:stop precedes ap:closed for ${action.id}`,
      );
    }
    seenAt = kind === 'continuous' ? start : end;
  } else {
    // discrete or nav
    const settleMode = action.done === 'settle' || (kind === 'nav' && (!action.done || action.done === 'settle'));
    const lastChange = changeMarks.at(-1) ?? null;
    if (settleMode) {
      if (!lastChange && !doneMark) {
        throw new IncompleteRecording('MISSING_DONE', `missing ap:change/ap:done mark for settle action ${action.id}`);
      }
      const endMark = lastChange && doneMark ? (lastChange.ts >= doneMark.ts ? lastChange : doneMark) : (lastChange ?? doneMark);
      if (stop.ts - endMark.ts < QUIET_MS * US_PER_MS) {
        throw new IncompleteRecording(
          'SHORT_QUIET',
          `quiet margin after last change (${round1((stop.ts - endMark.ts) / US_PER_MS)} ms) < ${QUIET_MS} ms for ${action.id}`,
        );
      }
      const endCommitEnd = painted(endMark, endMark.name);
      if (endCommitEnd > stop.ts) {
        throw new IncompleteRecording('COMMIT_AFTER_STOP', `end Commit finishes after ap:stop for ${action.id}`);
      }
      end = endCommitEnd;
      seenAt = end;
    } else {
      if (!doneMark) {
        throw new IncompleteRecording('MISSING_DONE', `missing ap:done mark for ${action.id}`);
      }
      const endMark = lastChange && lastChange.ts > doneMark.ts ? lastChange : doneMark;
      if (stop.ts - endMark.ts < QUIET_MS * US_PER_MS) {
        throw new IncompleteRecording(
          'SHORT_QUIET',
          `quiet margin after last change (${round1((stop.ts - endMark.ts) / US_PER_MS)} ms) < ${QUIET_MS} ms for ${action.id}`,
        );
      }
      const doneCommitEnd = painted(doneMark, 'ap:done');
      const endCommitEnd = endMark === doneMark ? doneCommitEnd : painted(endMark, endMark.name);
      if (endCommitEnd > stop.ts) {
        throw new IncompleteRecording('COMMIT_AFTER_STOP', `end Commit finishes after ap:stop for ${action.id}`);
      }
      end = endCommitEnd;
      seenAt = doneCommitEnd;
    }
    if (firstMark) {
      if (firstMark.ts > end) {
        throw new IncompleteRecording(
          'FIRST_OUTSIDE_WINDOW',
          `ap:first (${round1((firstMark.ts - start) / US_PER_MS)} ms) falls after window end (${round1((end - start) / US_PER_MS)} ms) for ${action.id}`,
        );
      }
      firstAt = painted(firstMark, 'ap:first');
      if (!clip({ start, end, recStart }, { kind: 'instant', ts: firstAt })) {
        throw new IncompleteRecording(
          'FIRST_OUTSIDE_WINDOW',
          `ap:first paint (${round1((firstAt - start) / US_PER_MS)} ms) falls outside window [0, ${round1((end - start) / US_PER_MS)}] ms for ${action.id}`,
        );
      }
    }
  }

  if (end < start) {
    throw new IncompleteRecording('NEGATIVE_WINDOW', `window end precedes start for ${action.id}`);
  }

  return {
    start,
    end,
    recStart,
    stopTs: stop.ts,
    pid: t0.pid,
    tid: t0.tid,
    kind,
    seenAt,
    firstAt,
    onMain,
    marks,
    commits,
  };
}

function collectTimers(events, win) {
  const byId = new Map();
  for (const e of events) {
    if (!win.onMain(e)) continue;
    if (e.name !== 'TimerInstall' && e.name !== 'TimerFire' && e.name !== 'TimerRemove') continue;
    const id = e.args?.data?.timerId;
    if (id === undefined) continue;
    let entry = byId.get(id);
    if (!entry) {
      entry = { id, timeout: null, installTs: null, stopTs: null, stopKind: null };
      byId.set(id, entry);
    }
    if (e.name === 'TimerInstall') {
      entry.installTs = e.ts;
      entry.timeout = Number(e.args?.data?.timeout);
    } else if (e.name === 'TimerFire' || e.name === 'TimerRemove') {
      if (entry.stopTs === null || e.ts < entry.stopTs) {
        entry.stopTs = e.ts;
        entry.stopKind = e.name === 'TimerFire' ? 'fired' : 'removed';
      }
    }
  }
  return [...byId.values()];
}

function collectRequests(events, win) {
  const byId = new Map();
  for (const e of events) {
    if (e.pid !== win.pid) continue;
    if (e.name !== 'ResourceSendRequest' && e.name !== 'ResourceFinish') continue;
    const id = e.args?.data?.requestId;
    if (!id) continue;
    let entry = byId.get(id);
    if (!entry) {
      entry = { id, url: null, startTs: null, finishTs: null, bytes: 0 };
      byId.set(id, entry);
    }
    if (e.name === 'ResourceSendRequest') {
      entry.startTs = entry.startTs === null ? e.ts : Math.min(entry.startTs, e.ts);
      entry.url = e.args?.data?.url ?? entry.url;
    } else if (e.name === 'ResourceFinish') {
      entry.finishTs = entry.finishTs === null ? e.ts : Math.min(entry.finishTs, e.ts);
      entry.bytes = Number(e.args?.data?.encodedDataLength ?? 0);
    }
  }
  return [...byId.values()];
}

/**
 * Whether the page still had work on its way when the recording stopped: a request without its end, or a timer that is set and
 * due within `leftMs` of the stop (the mock answers on timers). Work set before the trace began is not in it, but that is not
 * the input's. True when the recording cannot tell. It decides how long to wait for an effect, never a number.
 */
export function hasOpenWork(events, leftMs) {
  const t0 = events.find(e => e.name === 'ap:t0');
  const stop = events.findLast(e => e.name === 'ap:stop');
  if (!t0 || !stop) return true;
  const latest = stop.ts + leftMs * US_PER_MS;
  const open = new Map();
  for (const e of events.filter(event => event.pid === t0.pid).sort((a, b) => a.ts - b.ts)) {
    const { timerId, timeout, singleShot, requestId } = e.args?.data ?? {};
    if (e.name === 'TimerInstall') open.set(timerId, { due: e.ts + timeout * US_PER_MS, singleShot });
    else if (e.name === 'TimerRemove' || (e.name === 'TimerFire' && open.get(timerId)?.singleShot)) open.delete(timerId);
    else if (e.name === 'ResourceSendRequest') open.set(requestId, { due: stop.ts });
    else if (e.name === 'ResourceFinish') open.delete(requestId);
  }
  return [...open.values()].some(({ due }) => due <= latest);
}

function analyzeProfile(events, win, reactRegion) {
  const profiles = events.filter(e => e.name === 'Profile' && win.onMain(e));
  if (!profiles.length) return null;
  const profile = profiles[0];
  // V8 emits ProfileChunk events from its sampler thread (same pid + profile id, different tid).
  const chunks = events.filter(e => e.name === 'ProfileChunk' && e.pid === win.pid && (profile.id === undefined || e.id === profile.id));
  if (!chunks.length) return null;

  const nodes = new Map();
  const parent = new Map();
  const sortedChunks = chunks.slice().sort((a, b) => a.ts - b.ts);
  let at = profile.args?.data?.startTime ?? sortedChunks[0]?.ts ?? 0;

  const registerNodes = list => {
    for (const node of list ?? []) {
      nodes.set(node.id, node);
      if (node.parent !== undefined) parent.set(node.id, node.parent);
    }
  };
  const mainRegion = reactRegion?.get('main');
  const lines = mainRegion ? mainRegion.lines : null;
  const columnOf = frame => lines && frame.lineNumber >= 0 ? (lines[frame.lineNumber] ?? 0) + (frame.columnNumber ?? 0) : -1;
  const bucketOf = id => {
    let chart = false;
    let react = false;
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
      const node = nodes.get(cur);
      if (!node) break;
      const frame = node.callFrame ?? {};
      const url = frame.url ?? '';
      if (CHART.test(url)) chart = true;
      const region = reactRegion?.get(url);
      if (region && columnOf(frame) >= region[0] && columnOf(frame) <= region[1]) react = true;
    }
    return chart ? 'chartEngine' : react ? 'react' : 'other';
  };

  const buckets = { react: 0, chartEngine: 0, other: 0 };
  const self = new Map();
  let samples = 0;
  let cpuUs = 0;

  for (const chunk of sortedChunks) {
    const data = chunk.args?.data;
    registerNodes(data?.cpuProfile?.nodes);
    const sampleIds = data?.cpuProfile?.samples ?? [];
    const deltas = data?.timeDeltas ?? [];
    for (let i = 0; i < sampleIds.length; i++) {
      const rawDelta = Number(deltas[i] ?? 0);
      const nextAt = at + rawDelta;
      const spanStart = nextAt - Math.min(Math.max(rawDelta, 0), 20 * US_PER_MS);
      at = nextAt;
      const clipped = clip(win, { kind: 'span', start: spanStart, end: nextAt });
      if (!clipped) continue;
      const id = sampleIds[i];
      const name = nodes.get(id)?.callFrame?.functionName;
      if (name === '(idle)') continue;
      samples += 1;
      cpuUs += clipped.dur;
      buckets[bucketOf(id)] += clipped.dur;
      self.set(id, (self.get(id) ?? 0) + clipped.dur);
    }
  }

  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([id, us]) => {
    const frame = nodes.get(id)?.callFrame ?? {};
    return {
      fn: frame.functionName || '(anonymous)',
      at: `${(frame.url ?? '').split('/').pop()}:${frame.lineNumber ?? 0}:${frame.columnNumber ?? 0}`,
      ms: round1(us / US_PER_MS),
      bucket: bucketOf(id),
    };
  });

  return {
    cpu: round1(cpuUs / US_PER_MS),
    react: round1(buckets.react / US_PER_MS),
    chartEngine: round1(buckets.chartEngine / US_PER_MS),
    otherScript: round1(buckets.other / US_PER_MS),
    samples,
    top,
  };
}

const isMockDelay = ms => ms === 80 || ms === 350 || (ms >= 120 && ms < 180);

/**
 * Pure function: computes every decision-grade and diagnostic metric from `recording` for `action`.
 * Throws `IncompleteRecording` when the recording is insufficient; never falls back.
 */
export function analyze(recording, action, { reactRegion = null } = {}) {
  const win = resolveWindow(recording, action);
  const events = recording.events;

  // 1. Main-thread RunTask spans -> busy & longestTask (non-nested on main, verified by trace-contract).
  const busySpans = [];
  let busyUs = 0;
  let longestUs = 0;
  for (const e of events) {
    if (e.name !== 'RunTask' || e.ph !== 'X' || !win.onMain(e)) continue;
    const clipped = clip(win, { kind: 'span', start: e.ts, end: e.ts + (e.dur ?? 0) });
    if (!clipped) continue;
    busySpans.push([clipped.lo, clipped.hi]);
    busyUs += clipped.dur;
    if (clipped.dur > longestUs) longestUs = clipped.dur;
  }

  // 2. Main-thread frames inside W (Commit end times) -> frames, frameMedian, frameP95.
  const frameEnds = [];
  for (const c of win.commits) {
    const kept = clip(win, { kind: 'instant', ts: c.ts + c.dur });
    if (kept) frameEnds.push(kept.ts);
  }
  const gapsMs = [];
  for (let i = 1; i < frameEnds.length; i++) gapsMs.push((frameEnds[i] - frameEnds[i - 1]) / US_PER_MS);
  if (win.kind === 'continuous' && gapsMs.length === 0) {
    throw new IncompleteRecording(
      'NO_FRAME_GAPS',
      `continuous recording has ${frameEnds.length} in-window Commit(s) (need >= 2 for frame gaps) for ${action.id}`,
    );
  }
  const sortedGaps = gapsMs.slice().sort((a, b) => a - b);

  // 3. DOM/size changes marked in W.
  let changes = 0;
  for (const m of win.marks) {
    if (m.name !== 'ap:change') continue;
    if (clip(win, { kind: 'instant', ts: m.ts })) changes += 1;
  }

  // 4. Layout shifts inside W (`shift` with all shifts is decision-grade; `shiftNoRecentInput` is diagnostic).
  let shift = 0;
  let shiftNoRecentInput = 0;
  for (const e of events) {
    if (e.name !== 'LayoutShift' || !win.onMain(e)) continue;
    const score = Number(e.args?.data?.score ?? 0);
    if (!Number.isFinite(score) || score <= 0) continue;
    if (!clip(win, { kind: 'instant', ts: e.ts })) continue;
    shift += score;
    if (!e.args?.data?.had_recent_input) shiftNoRecentInput += score;
  }

  // 5. Timers (diagnostic ≈): exact lifetimes clipped to W.
  const mockSpans = [];
  const mockDelays = [];
  const otherTimers = [];
  let timerUnknownStart = 0;
  let timerPendingAtEnd = 0;
  for (const timer of collectTimers(events, win)) {
    const clipped = clip(win, { kind: 'lifetime', start: timer.installTs, end: timer.stopTs });
    if (!clipped) continue;
    if (clipped.unknownStart) timerUnknownStart += 1;
    if (clipped.pendingAtEnd) timerPendingAtEnd += 1;
    if (isMockDelay(timer.timeout)) {
      mockSpans.push([clipped.lo, clipped.hi]);
      mockDelays.push(timer.timeout);
    } else if (Number.isFinite(timer.timeout)) {
      otherTimers.push(timer.timeout);
    }
  }
  const mockTimerUs = unionUs(mockSpans);
  const mockIdleUs = unionUs(subtractUs(mockSpans, busySpans));

  // 6. Network requests (diagnostic ≈): exact ResourceSendRequest/ResourceFinish clipped to W.
  const requestSpans = [];
  let requests = 0;
  let bytes = 0;
  let requestUnknownStart = 0;
  let requestPendingAtEnd = 0;
  for (const req of collectRequests(events, win)) {
    const clipped = clip(win, { kind: 'lifetime', start: req.startTs, end: req.finishTs });
    if (!clipped) continue;
    requests += 1;
    if (clipped.unknownStart) requestUnknownStart += 1;
    if (clipped.pendingAtEnd) requestPendingAtEnd += 1;
    else bytes += req.bytes;
    requestSpans.push([clipped.lo, clipped.hi]);
  }
  const downloadUs = unionUs(requestSpans);

  const doneMs = (win.end - win.start) / US_PER_MS;
  const mockWaitMs = mockIdleUs / US_PER_MS;

  const result = {
    t0: round1(win.start / US_PER_MS),
    first: win.firstAt === null ? null : round1((win.firstAt - win.start) / US_PER_MS),
    seen: win.seenAt === null ? null : round1((win.seenAt - win.start) / US_PER_MS),
    done: round1(doneMs),
    busy: round1(busyUs / US_PER_MS),
    longestTask: round1(longestUs / US_PER_MS),
    frameMedian: round1(median(gapsMs)),
    frameP95: round1(quantile(sortedGaps, 0.95)),
    frames: frameEnds.length,
    changes,
    shift: Math.round(shift * 10000) / 10000,
    shiftNoRecentInput: Math.round(shiftNoRecentInput * 10000) / 10000,
    unknownStart: { timers: timerUnknownStart, requests: requestUnknownStart },
    pendingAtEnd: { timers: timerPendingAtEnd, requests: requestPendingAtEnd },
    // Diagnostics (labelled `≈` in results.md, never read by decision rules).
    mockWait: round1(mockWaitMs),
    mockTimerMs: round1(mockTimerUs / US_PER_MS),
    mockTimers: mockDelays.sort((a, b) => a - b),
    otherTimers: otherTimers.sort((a, b) => a - b),
    doneNet: round1(doneMs - mockWaitMs),
    requests,
    kb: round1(bytes / 1024),
    download: round1(downloadUs / US_PER_MS),
    ...readObservations(events, win),
  };

  // Optional sampled profile split (only when `--profile` enabled).
  const profile = analyzeProfile(events, win, reactRegion);
  if (profile) Object.assign(result, profile);

  return result;
}
