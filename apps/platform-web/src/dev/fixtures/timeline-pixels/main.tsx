/**
 * One LaneTimeline per address, `?case=<name>`, for `apps/platform-e2e/scripts/timeline-pixels.mjs` (#4934). Each case reaches a drawing
 * path the three menus together do not: exact bars with every decoration, grouped bars, one colour per pixel column, and rows that mix them.
 */
import { createRoot } from 'react-dom/client';
import { LaneTimeline, type LaneTimelineProps, type TimelineLane, type TimelineSegment } from '@ap/components';
import { I18nProvider } from '@ap/kernel';
import './style.css';

const T0 = Date.UTC(2026, 10, 16), MINUTE = 60_000, SPAN = 120 * MINUTE;
const COLORS = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-blue', 'chart-green'] as const;
/** mulberry32: the same numbers on every run. */
function random(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Rows of `counts[row]` bars over two hours, each `stretch` times as long as its share, with depth, ranks, open and orphan ends, neutral bars and bars of no length mixed in. */
function rows(counts: number[], seed: number, stretch = 1): TimelineLane[] {
  const r = random(seed);
  return counts.map((count, row) => {
    const pitch = SPAN / count;
    return { id: `row-${row}`, label: row % 7 === 3 ? `긴 이름을 가진 행 번호 ${row}` : `행 ${row}`, segments: Array.from({ length: count }, (_, i): TimelineSegment => {
      const start = Math.round(T0 + i * pitch + r() * pitch * 0.2), kind = Math.floor(r() * COLORS.length);
      const length = r() < 0.04 ? 0 : r() < 0.05 ? pitch * (2 + r() * 6) : pitch * (r() < 0.3 ? 1 : 0.3 + r() * 0.6);
      return {
        id: `${row}-${i}`, start, end: Math.round(start + length * stretch), depth: r() < 0.25 ? 1 + Math.floor(r() * 3) : 0,
        ...(r() < 0.7 && { colorToken: COLORS[kind] }), ...(r() < 0.1 && { neutral: true }), ...(r() < 0.4 && { rank: ['높음', '보통', '낮음'][kind % 3] }),
        ...(r() < 0.08 && { startBoundary: 'orphan' as const }), ...(r() < 0.08 && { endBoundary: 'open' as const }),
      };
    }) };
  });
}
const few = rows([1, 3, 6, 10, 16, 24, 30, 40, 12, 8], 1), some = rows(Array<number>(40).fill(0).map((_, i) => 4 + i * 5), 2);
const packed = rows([400, 900, 1800, 2600, 300, 1200], 3), dense = rows([20_000, 40, 9_000, 3, 60_000, 700], 4);
// Wide enough not to be grouped, yet more of them than pixels: these rows take the one colour per pixel column path.
const piled = rows([2500, 4000, 2000, 3000], 5, 40);
const legend = COLORS.map((colorToken, i) => ({ label: `상태 ${i + 1}`, colorToken })), ranks = { 높음: 3, 보통: 2, 낮음: 1.5 };
const marks: LaneTimelineProps['overlays'] = [
  { kind: 'instant', id: 'all', time: T0 + 31 * MINUTE, label: '모든 행' }, { kind: 'instant', id: 'one', time: T0 + 70 * MINUTE, laneId: 'row-2', dash: true, colorToken: 'chart-green' },
  { kind: 'range', id: 'band', start: T0 + 40 * MINUTE, end: T0 + 55 * MINUTE, label: '띠' }, { kind: 'range', id: 'row', start: T0 + 80 * MINUTE, end: T0 + 95 * MINUTE, laneId: 'row-4' },
  { kind: 'segments', id: 'outline', segmentIds: ['3-2', '5-9'], style: 'outline' }, { kind: 'segments', id: 'fill', segmentIds: ['6-12', '2-1'], style: 'fill' },
];
const instants = Array.from({ length: 90 }, (_, i) => T0 + ((i * 37) % 120) * MINUTE);
const CASES: Record<string, Omit<LaneTimelineProps, 'ariaLabel'>> = {
  plain: { lanes: few },
  decorated: { lanes: few, outlineWidthsByRank: ranks, legend, densityInstants: instants, overlays: marks, selectedId: '4-7' },
  weak: { lanes: few, outlineWidthsByRank: ranks, outlineMode: 'weak', paletteTokens: ['chart-blue', 'chart-green'], neutralColorToken: 'chart-remainder' },
  apart: { lanes: some, separateRows: true, quiet: true, tickSpacing: 80, height: 260 },
  range: { lanes: some, rangeBrush: { value: [T0 + 20 * MINUTE, T0 + 47 * MINUTE], onChange: () => {} } },
  packed: { lanes: packed, legend, outlineWidthsByRank: ranks, overlays: marks, selectedId: '1-300' },
  dense: { lanes: dense, outlineWidthsByRank: ranks },
  piled: { lanes: piled, outlineWidthsByRank: ranks, selectedId: '0-900' },
  piledPlain: { lanes: piled, separateRows: true, outlineMode: 'off' },
  empty: { lanes: [{ id: 'none', label: '막대 없음', segments: [] }] },
};
const query = new URLSearchParams(location.search), root = document.getElementById('root'), props = CASES[query.get('case') ?? ''];
if (query.has('violet')) document.documentElement.dataset.theme = 'violet';
if (props && root) createRoot(root).render(<I18nProvider><div className="p-4"><LaneTimeline ariaLabel="시간선" {...props} /></div></I18nProvider>);
else Object.assign(window, { cases: Object.keys(CASES) });
