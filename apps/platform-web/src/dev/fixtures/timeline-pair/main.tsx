import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnalysisChart, Timeline, useTimelineView, type AxisRange, type TimeScatterSpec, type TimelineData, type TimelinePaint, type TimelineRows } from '@ap/components';
import { I18nProvider } from '@ap/kernel';
import { DAY, makeBars, makeEvenBars, MOTIONS, mulberry32, T0 } from './data';
import './style.css';

// Track every animation frame and timer scheduled by the page before React mounts so idle() and longest-frame metrics see all work.
const frameTotals = new Map<number, number>();
const pendingRafs = new Set<number>(), pendingTimers = new Set<number>();
const idleWaiters: (() => void)[] = [];
let recording = false, drawFrames = 0, lastDrawTs = -1, idleFrameScheduled = false;

const origRaf = window.requestAnimationFrame.bind(window);
const origCancelRaf = window.cancelAnimationFrame.bind(window);
const origSetTimeout = window.setTimeout.bind(window);
const origClearTimeout = window.clearTimeout.bind(window);

const checkIdle = () => {
  if (!idleWaiters.length || idleFrameScheduled || pendingRafs.size > 0 || pendingTimers.size > 0) return;
  idleFrameScheduled = true;
  origRaf(() => {
    idleFrameScheduled = false;
    if (pendingRafs.size === 0 && pendingTimers.size === 0) {
      for (const resolve of idleWaiters.splice(0)) resolve();
    } else {
      checkIdle();
    }
  });
};

window.requestAnimationFrame = (cb: FrameRequestCallback) => {
  const id = origRaf(ts => {
    pendingRafs.delete(id);
    if (ts !== lastDrawTs) { lastDrawTs = ts; drawFrames++; }
    if (!recording) {
      try { cb(ts); } finally { checkIdle(); }
      return;
    }
    const t0 = performance.now();
    try { cb(ts); } finally {
      frameTotals.set(ts, (frameTotals.get(ts) ?? 0) + (performance.now() - t0));
      checkIdle();
    }
  });
  pendingRafs.add(id);
  return id;
};
window.cancelAnimationFrame = (id: number) => {
  pendingRafs.delete(id);
  origCancelRaf(id);
  checkIdle();
};
window.setTimeout = ((cb: TimerHandler, ms?: number, ...args: unknown[]) => {
  const id = origSetTimeout(() => {
    pendingTimers.delete(id);
    try {
      if (typeof cb === 'function') (cb as (...a: unknown[]) => void)(...args);
      else origSetTimeout(cb, 0);
    } finally {
      checkIdle();
    }
  }, ms);
  pendingTimers.add(id);
  return id;
}) as typeof window.setTimeout;
window.clearTimeout = ((id?: number) => {
  if (id !== undefined) pendingTimers.delete(id);
  origClearTimeout(id);
  checkIdle();
}) as typeof window.clearTimeout;

const query = new URLSearchParams(location.search);
const dataset = query.get('data') === 'fab' ? 'fab' : 'even';
const pointCount = Number(query.get('points') ?? '5000');

function buildDataset(kind: 'even' | 'fab'): { data: TimelineData; rows: TimelineRows; paint: TimelinePaint } {
  if (kind === 'fab') {
    const bars = makeBars(24), start = new Float64Array(bars.count), end = new Float64Array(bars.count);
    for (let i = 0; i < bars.count; i++) { start[i] = T0 + (bars.start[i] ?? 0); end[i] = T0 + (bars.end[i] ?? 0); }
    const tokens = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-series-5', 'chart-status-warn', 'chart-status-critical'] as const;
    return {
      data: {
        revision: 'pair-fab', domain: [T0, T0 + DAY],
        chunks: [{ key: 'day', from: T0, to: T0 + DAY, carried: 0, start, end, barId: i => `f${i}` }],
        gaps: bars.gaps.map(g => ({ from: T0 + g.from, to: T0 + g.to, ...(g.module ? { rowIds: bars.rows.filter(r => r.module === g.module).map(r => r.id) } : {}) })),
      },
      rows: { rows: bars.rows.map(r => ({ id: r.id, label: r.id })), placements: new Map([['day', { row: Uint32Array.from(bars.row) }]]) },
      paint: { palette: MOTIONS.map((label, i) => ({ colorToken: tokens[i] ?? 'chart-series-1', label, emphasis: i === 6 })), colorOf: new Map([['day', bars.motion]]) },
    };
  }
  const bars = makeEvenBars();
  const labels = ['Run', 'Wait', 'Prep', 'Clean', 'Alert'] as const;
  const tokens = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-series-5'] as const;
  return {
    data: { revision: 'pair-even', domain: [T0, T0 + DAY], chunks: [{ key: 'day', from: T0, to: T0 + DAY, carried: 0, start: bars.start, end: bars.end, barId: i => `e${i}` }] },
    rows: { rows: Array.from({ length: bars.rowCount }, (_, i) => ({ id: `row-${i}`, label: `Unit ${String(i + 1).padStart(2, '0')}` })), placements: new Map([['day', { row: bars.row }]]) },
    paint: { palette: labels.map((label, i) => ({ colorToken: tokens[i] ?? 'chart-series-1', label, emphasis: i === 4 })), colorOf: new Map([['day', bars.color]]) },
  };
}

const fixture = buildDataset(dataset);
const r = mulberry32(9991 + pointCount);
const scatterPoints = Array.from({ length: pointCount }, (_, i) => ({
  id: `pt-${i}`, x: T0 + Math.round((i / Math.max(1, pointCount - 1)) * DAY), y: Math.round((20 + r() * 80) * 10) / 10, group: i % 2 === 0 ? 'a' : 'b',
}));

function App() {
  const view = useTimelineView();
  const [range, setRange] = useState<AxisRange | null>(null);
  const rangeRef = useRef<AxisRange | null>(null);
  const onRangeChange = useCallback((next: AxisRange | null) => { rangeRef.current = next; setRange(next); }, []);

  useEffect(() => {
    Object.assign(window, {
      timelinePair: {
        domain: [T0, T0 + DAY] as const,
        start() { frameTotals.clear(); recording = true; return { time: view.get().time, range: rangeRef.current }; },
        stop() { recording = false; return { frames: [...frameTotals.values()], state: { time: view.get().time, range: rangeRef.current } }; },
        setView(time: [number, number] | null) { view.set({ time }); },
        waitFrame() { return new Promise<number>(resolve => { origRaf(() => resolve(drawFrames)); }); },
        idle() { return new Promise<void>(resolve => { idleWaiters.push(resolve); checkIdle(); }); },
      },
    });
  }, [view]);

  const spec: TimeScatterSpec = useMemo(() => ({
    kind: 'scatter', xType: 'time', xLabel: 'Time', yLabel: 'Metric', points: scatterPoints,
    groups: [{ id: 'a', label: 'Group A' }, { id: 'b', label: 'Group B' }], timeView: view,
  }), [view]);

  return (
    <I18nProvider>
      <div className="mx-auto flex max-w-[1360px] flex-col gap-4 p-4">
        <Timeline ariaLabel={`timeline-${dataset}`} data={fixture.data} rows={fixture.rows} paint={fixture.paint} view={view} range={range} onRangeChange={onRangeChange} height={320} />
        <AnalysisChart chartId="pair-scatter" title={`Scatter (${pointCount})`} unit="ms" height={240} spec={spec} />
      </div>
    </I18nProvider>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
