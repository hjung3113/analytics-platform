import { formatText, type Lang } from '@ap/kernel';
import type { CustomSeriesOption } from 'echarts/charts';
import type { ChartSeries } from './AnalysisChartFrame';
import { CHART_BAND_OPACITY, chartSegmentedBoundsTheme } from './EChart';
import { toMs } from './analysisChartShared';
import { COMPONENTS_MESSAGES } from '../messages';
import { chartDiagnostic } from './analysisChartData';
import { helperSeriesId } from './helperSeriesId';
import { itemAt } from '../itemAt';

export type ChartBounds = ReadonlyMap<string, { lower?: number; upper?: number }>;
export type ChartBoundLabels = { upper?: string; lower?: string; band?: string };
export type Bound = ChartBounds extends ReadonlyMap<string, infer V> ? V : never;
type BoundPart = 'upper' | 'lower' | 'band';
export const BOUND_DASH = { upper: [8, 4], lower: [2, 4] };
export type BoundSegment = Bound & { from: string; to: string; start: number; end: number };
export type BoundProjection = {
  segments: BoundSegment[];
  at: (x: string) => Bound;
  extent?: { min: number; max: number };
  parts: BoundPart[];
  labels: Required<ChartBoundLabels>;
};
type BoundInput = {
  bounds?: ChartBounds; boundLabels?: ChartBoundLabels; lang: Lang;
  horizontal: boolean; xType: 'time' | 'category'; categories: readonly string[];
  displayed: readonly ChartSeries[]; previousIds: ReadonlySet<string>;
};

export function normalizeBound(bound: Bound): Bound {
  if ((bound.lower !== undefined && !Number.isFinite(bound.lower)) || (bound.upper !== undefined && !Number.isFinite(bound.upper))) chartDiagnostic('non-finite chart bound ignored');
  const finite: Bound = {
    ...(Number.isFinite(bound.lower) ? { lower: bound.lower } : {}),
    ...(Number.isFinite(bound.upper) ? { upper: bound.upper } : {}),
  };
  if (finite.lower !== undefined && finite.upper !== undefined && finite.lower > finite.upper) {
    chartDiagnostic('reversed chart bounds ignored'); return {};
  }
  return finite;
}

export const boundLabelsOf = (labels: ChartBoundLabels | undefined, lang: Lang): Required<ChartBoundLabels> => ({
  upper: labels?.upper ?? formatText(COMPONENTS_MESSAGES.chartUpperBound, lang),
  lower: labels?.lower ?? formatText(COMPONENTS_MESSAGES.chartLowerBound, lang),
  band: labels?.band ?? formatText(COMPONENTS_MESSAGES.chartBoundRange, lang),
});

function projectBoundDomain(i: BoundInput) {
  const order = new Map(i.categories.map((x, n) => [x, n]));
  const position = (x: string) => i.xType === 'time' ? toMs(x) : order.get(x) ?? NaN;
  let xs = [...i.categories];
  if (i.xType === 'time') {
    const currentSeries = i.displayed.filter(s => !i.previousIds.has(s.id));
    const pointXs = currentSeries.flatMap(s => s.points.map(([x]) => x));
    xs = [...new Set(pointXs)].sort((a, b) => position(a) - position(b));
  }
  const first = xs[0];
  const last = xs.at(-1);
  const start = first === undefined ? NaN : position(first);
  const end = last === undefined ? NaN : position(last);
  return { position, first, last, start, end };
}
type BoundDomain = ReturnType<typeof projectBoundDomain>;
type BoundEntry = { x: string; pos: number; bound: Bound };

function clipBoundSegment(entry: BoundEntry, next: BoundEntry | undefined, domain: BoundDomain): BoundSegment | undefined {
  if (domain.first === undefined || domain.last === undefined) return undefined;
  const start = Math.max(entry.pos, domain.start);
  const end = Math.min(next?.pos ?? domain.end, domain.end);
  if (end < start) return undefined;
  // Keep a zero-length step only when its entry is the final plotted x.
  if (end === start && entry.pos !== domain.end) return undefined;
  const from = start === entry.pos ? entry.x : domain.first;
  const to = next && end === next.pos ? next.x : domain.last;
  return { ...entry.bound, from, to, start, end };
}
function hasBoundPart(segment: BoundSegment, part: BoundPart) {
  if (part === 'band') return segment.lower !== undefined && segment.upper !== undefined;
  return segment[part] !== undefined;
}

/** One sorted projection for plot, tooltip, keyboard, table and export. Missing sides clear the preceding step. */
export function projectChartBounds(i: BoundInput): BoundProjection | undefined {
  if (!i.bounds || i.horizontal) return undefined;
  const domain = projectBoundDomain(i);
  const entries = [...i.bounds].map(([x, bound]) => ({ x, pos: domain.position(x), bound: normalizeBound(bound) })).filter(e => Number.isFinite(e.pos)).sort((a, b) => a.pos - b.pos);
  const segments: BoundSegment[] = [];
  for (let n = 0; n < entries.length; n++) {
    const segment = clipBoundSegment(itemAt(entries, n), entries[n + 1], domain);
    if (segment) segments.push(segment);
  }
  const values = segments.flatMap(s => [s.lower, s.upper].filter((v): v is number => v !== undefined));
  const at = (x: string): Bound => {
    const pos = domain.position(x);
    if (!Number.isFinite(pos) || domain.first === undefined || domain.last === undefined || pos < domain.start || pos > domain.end) return {};
    let lo = 0; let hi = entries.length;
    while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (itemAt(entries, mid).pos <= pos) lo = mid + 1; else hi = mid; }
    return entries[lo - 1]?.bound ?? {};
  };
  const parts: BoundPart[] = (['upper', 'lower', 'band'] as const).filter(part => segments.some(s => hasBoundPart(s, part)));
  return { segments, at, parts, extent: values.length ? { min: Math.min(...values), max: Math.max(...values) } : undefined,
    labels: boundLabelsOf(i.boundLabels, i.lang),
  };
}

/** No data dimensions: these overlays must neither extend x nor get discarded by Zoom when a step crosses its window. */
export function boundSeries(p: BoundProjection, takenSeriesIds: Set<string>): CustomSeriesOption[] {
  const { lineStyle: { color } } = chartSegmentedBoundsTheme();
  return p.parts.map(part => {
    const spans = p.segments.filter(s => hasBoundPart(s, part));
    return {
      id: helperSeriesId(`__bounds-${part}`, takenSeriesIds), name: p.labels[part], type: 'custom', silent: true, animation: false, clip: true, z: part === 'band' ? 0 : 3,
      tooltip: { show: false }, encode: { x: -1, y: -1 }, data: spans.map((_, n) => n),
      renderItem: (params, api) => {
        const s = itemAt(spans, params.dataIndex);
        const lower = part === 'band' ? s.lower : s[part];
        const upper = part === 'band' ? s.upper : lower;
        if (lower === undefined || upper === undefined) return;
        const [ax, ay] = api.coord([s.start, lower]); const [bx, by] = api.coord([s.end, upper]);
        if (part === 'band') return { type: 'rect', shape: { x: ax, y: Math.min(ay ?? NaN, by ?? NaN), width: (bx ?? NaN) - (ax ?? NaN), height: Math.abs((by ?? NaN) - (ay ?? NaN)) }, style: { fill: color, opacity: CHART_BAND_OPACITY }, blur: { style: { opacity: CHART_BAND_OPACITY } } };
        return { type: 'line', shape: { x1: ax, y1: ay, x2: bx, y2: by }, style: { stroke: color, lineWidth: 1, lineDash: BOUND_DASH[part] }, blur: { style: { opacity: 1 } } };
      },
    };
  });
}

/** `label: value` for each bound side that has a value, ` · `-joined; a missing side is omitted (#2426, #3500). */
export function boundItemsText(bound: Bound, labels: Record<'lower' | 'upper', string>, format: (v: number) => string) {
  return (['lower', 'upper'] as const).flatMap(part => {
    const value = bound[part];
    return value === undefined ? [] : [`${labels[part]}: ${format(value)}`];
  }).join(' · ');
}

export function boundText(p: BoundProjection, x: string, format: (v: number) => string) {
  return boundItemsText(p.at(x), p.labels, format);
}
