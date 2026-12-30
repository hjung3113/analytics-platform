import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnalysisChart, Timeline, useTimelineView, type AxisRange, type TimeScatterSpec, type TimelineData, type TimelinePaint, type TimelineRows } from '@ap/components';
import { I18nProvider } from '@ap/kernel';
import { DAY, HOUR, makeBars, makeEvenBars, MOTIONS, mulberry32, T0 } from './data';
import './style.css';

const query = new URLSearchParams(location.search);
const dataset = query.get('data') === 'fab' ? 'fab' : 'even';
const pointCount = Number(query.get('points') ?? '5000');
const hoursRaw = query.get('hours');
const hours = hoursRaw !== null && Number.isFinite(Number(hoursRaw)) && Number(hoursRaw) > 0 ? Number(hoursRaw) : 24;
const heightRaw = query.get('height');
const chartHeight = heightRaw !== null && Number.isFinite(Number(heightRaw)) && Number(heightRaw) > 0 ? Math.round(Number(heightRaw)) : 320;
const allRows = query.get('rows') === 'all';
const showScatter = query.get('scatter') !== '0';

function buildDataset(kind: 'even' | 'fab', spanHours: number): { data: TimelineData; rows: TimelineRows; paint: TimelinePaint; domain: readonly [number, number]; barCount: number } {
  if (kind === 'fab') {
    const spanMs = spanHours * HOUR;
    const bars = makeBars(spanHours), start = new Float64Array(bars.count), end = new Float64Array(bars.count);
    for (let i = 0; i < bars.count; i++) { start[i] = T0 + (bars.start[i] ?? 0); end[i] = T0 + (bars.end[i] ?? 0); }
    const tokens = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-series-5', 'chart-status-warn', 'chart-status-critical'] as const;
    return {
      domain: [T0, T0 + spanMs] as const,
      barCount: bars.count,
      data: {
        revision: `pair-fab-${spanHours}`, domain: [T0, T0 + spanMs],
        chunks: [{ key: 'day', from: T0, to: T0 + spanMs, carried: 0, start, end, barId: i => `f${i}` }],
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
    domain: [T0, T0 + DAY] as const,
    barCount: bars.count,
    data: { revision: 'pair-even', domain: [T0, T0 + DAY], chunks: [{ key: 'day', from: T0, to: T0 + DAY, carried: 0, start: bars.start, end: bars.end, barId: i => `e${i}` }] },
    rows: { rows: Array.from({ length: bars.rowCount }, (_, i) => ({ id: `row-${i}`, label: `Unit ${String(i + 1).padStart(2, '0')}` })), placements: new Map([['day', { row: bars.row }]]) },
    paint: { palette: labels.map((label, i) => ({ colorToken: tokens[i] ?? 'chart-series-1', label, emphasis: i === 4 })), colorOf: new Map([['day', bars.color]]) },
  };
}

const fixture = buildDataset(dataset, hours);
const scatterPoints = showScatter
  ? (() => {
      const r = mulberry32(9991 + pointCount);
      return Array.from({ length: pointCount }, (_, i) => ({
        id: `pt-${i}`, x: T0 + Math.round((i / Math.max(1, pointCount - 1)) * DAY), y: Math.round((20 + r() * 80) * 10) / 10, group: i % 2 === 0 ? 'a' : 'b',
      }));
    })()
  : [];

function App() {
  const view = useTimelineView(allRows ? { initial: { rowHeight: 'all' } } : undefined);
  const [range, setRange] = useState<AxisRange | null>(null);
  const rangeRef = useRef<AxisRange | null>(null);
  const onRangeChange = useCallback((next: AxisRange | null) => { rangeRef.current = next; setRange(next); }, []);

  useEffect(() => {
    Object.assign(window, {
      timelinePair: {
        domain: fixture.domain,
        barCount: fixture.barCount,
        state() { return { time: view.get().time, range: rangeRef.current }; },
        setView(time: [number, number] | null) { view.set({ time }); },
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
        <Timeline ariaLabel={`timeline-${dataset}`} data={fixture.data} rows={fixture.rows} paint={fixture.paint} view={view} range={range} onRangeChange={onRangeChange} height={chartHeight} />
        {showScatter && <AnalysisChart chartId="pair-scatter" title={`Scatter (${pointCount})`} unit="ms" height={240} spec={spec} />}
      </div>
    </I18nProvider>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
