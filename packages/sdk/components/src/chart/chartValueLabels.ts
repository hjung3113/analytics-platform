import { formatNumber } from '@ap/contracts';
import type { Lang } from '@ap/kernel';
import type { ThemeColorToken } from '@ap/ui/theme';
import type { ChartSeries } from './AnalysisChartFrame';

/** Which stacked-bar labels the Frame draws (horizontal + stacked only). */
export type ValueLabels = 'segment' | 'total' | 'both';

/** A row's total: the number, whether a shown series had no measurement in it, and who. */
export type RowTotal = { value: number; partial: boolean; missing: string[] };

/**
 * The fills a segment label colour is guaranteed for: every bar fill the chart palette offers (`ChartSeries.color`), each with the text
 * token that reads on it at 4.5:1 or more against the real token values (`chartValueLabels.test.ts` reads the token CSS and pins every pair).
 * A fill outside this set (any other `ThemeColorToken` is accepted by the type) gets `text-primary` on a surface-colour chip, like the 최소/최대 chips.
 */
/* eslint-disable shadcn/no-raw-colors -- CSS variable names for token(), not classes */
// #2724 (v3 palette): orange (cat-amber, chart-series-3) takes dark text (4.63:1; white is 3.83:1).
const SEGMENT_TEXT = {
  'cat-amber': 'text-primary', 'chart-series-3': 'text-primary',
  'chart-status-good': 'text-primary', 'chart-remainder': 'text-primary',
  'chart-blue': 'text-on-accent', 'chart-teal': 'text-on-accent', 'chart-green': 'text-on-accent', 'cat-teal': 'text-on-accent',
  'chart-series-1': 'text-on-accent', 'chart-series-2': 'text-on-accent', 'chart-series-4': 'text-on-accent',
  'chart-series-5': 'text-on-accent',
  'cat-purple': 'text-on-accent', 'chart-status-warn': 'text-on-accent', 'chart-status-critical': 'text-on-accent',
} as const satisfies Partial<Record<ThemeColorToken, 'text-primary' | 'text-on-accent'>>;
export const SEGMENT_LABEL_FILLS = Object.keys(SEGMENT_TEXT) as ThemeColorToken[];
/** Text token for a segment label on `fill`, and whether it needs a surface chip because the fill is outside the supported set. */
export function segmentLabelStyle(fill: ThemeColorToken): { text: 'text-primary' | 'text-on-accent'; chip: boolean } {
  const text = (SEGMENT_TEXT as Partial<Record<ThemeColorToken, 'text-primary' | 'text-on-accent'>>)[fill];
  return text ? { text, chip: false } : { text: 'text-primary', chip: true };
}
/* eslint-enable shadcn/no-raw-colors */

/** ECharts label style of a value inside a bar piece: the resolved text colour, on a `surface` chip when `segmentLabelStyle` asks for one. */
export function insideLabelStyle(text: { color: string; chip: boolean }, surface: string) {
  return { color: text.color, ...(text.chip ? { backgroundColor: surface, borderRadius: 2, padding: 0 } : {}) };
}

/** Segment label: grouped digits, no compact notation (1,234 / 12.3), so it reads like the uncompacted numbers beside it; the exact value stays in the tooltip. */
export function shortNumber(v: number, lang: Lang): string {
  return formatNumber(v, lang, { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 1 });
}

/** Average glyph advance of a bold total plus its padding; sizes the grid room for the widest total. */
const GLYPH_PX = 6;
const LABEL_PAD = 4;
export function labelWidth(text: string, options?: { fontSize: number }): number {
  if (!options) return text.length * GLYPH_PX + LABEL_PAD;
  // Segment text scales with its mark font. Budget one full em for Hangul and other wide glyphs.
  const { fontSize } = options;
  const glyphs = [...text].reduce((width, glyph) => width + (/[^\x00-\x7f]/.test(glyph) ? fontSize : fontSize / 2), 0);
  return glyphs + LABEL_PAD;
}

/** Raw value extent of a stack: ECharts builds positive and negative stacks independently. */
export function stackValueExtent(displayed: readonly ChartSeries[], extraValues: readonly number[]): { min: number; max: number } {
  const rows = new Map<string, { min: number; max: number }>();
  for (const series of displayed) {
    for (const [x, y] of series.points) {
      if (y === null || !Number.isFinite(y)) continue;
      const extent = rows.get(x) ?? { min: 0, max: 0 };
      if (y < 0) extent.min += y;
      else extent.max += y;
      rows.set(x, extent);
    }
  }
  let min = Math.min(0, ...extraValues);
  let max = Math.max(0, ...extraValues);
  for (const row of rows.values()) {
    min = Math.min(min, row.min);
    max = Math.max(max, row.max);
  }
  return { min, max };
}

// ECharts 6's value axis rounds an automatic bound outward to a tick. Estimate its step without loading the chart engine eagerly.
const TICK_STEP_COEFFICIENTS = [1, 2, 3, 5, 10];
const TICK_STEP_MIDPOINTS = [1.5, 2.5, 4, 7];
export function roundedValueSpan(min: number, max: number, splitNumber: number, options: { fixedMin: boolean }): number {
  const step = (max - min) / splitNumber;
  if (!(step > 0) || !Number.isFinite(step)) return 0;
  const magnitude = 10 ** Math.floor(Math.log10(step));
  if (magnitude === 0) return max - min;
  const coefficient = step / magnitude;
  const index = TICK_STEP_MIDPOINTS.findIndex(midpoint => coefficient < midpoint);
  const tick = (index === -1 ? 10 : TICK_STEP_COEFFICIENTS[index]) * magnitude;
  const roundedMin = options.fixedMin ? min : Math.floor(min / tick) * tick;
  return Math.ceil(max / tick) * tick - roundedMin;
}

export type LabelRect = { x: number; y: number; width: number; height: number };
/** A segment label stays when ECharts' own resolved label box fits the resolved bar box in both directions (the padding keeps it off the edges). */
export function labelFitsSegment(label: LabelRect, segment: LabelRect): boolean {
  return label.width + LABEL_PAD <= segment.width && label.height <= segment.height;
}

/**
 * Per category total of the shown series. `mayClientSum`: the client adds the shown segments. Otherwise only `serverTotals` count, and only while every
 * active series is shown (a server total includes hidden ones). Either way a row with a `null` among its shown segments is partial and names them,
 * and a row with only `null`s has no total (06 §16); a measured 0 is a value.
 */
export function resolveRowTotals(i: {
  displayed: readonly ChartSeries[]; categories: readonly string[]; mayClientSum: boolean; allShown: boolean; serverTotals?: ReadonlyMap<string, number | null>;
}): Map<string, RowTotal> {
  const out = new Map<string, RowTotal>();
  for (const x of i.categories) {
    let sum = 0; let measured = 0; const missing: string[] = [];
    for (const s of i.displayed) {
      const y = s.points.find(([label]) => label === x)?.[1] ?? null;
      if (y === null) missing.push(s.name); else { sum += y; measured++; }
    }
    if (measured === 0) continue;
    if (i.mayClientSum) { out.set(x, { value: sum, partial: missing.length > 0, missing }); continue; }
    const server = i.allShown ? i.serverTotals?.get(x) : undefined;
    if (server !== undefined && server !== null) out.set(x, { value: server, partial: missing.length > 0, missing });
  }
  return out;
}

/** Row sum of the shown, measured segments: where the total label sits in a plain stacked bar. */
export function stackEnd(displayed: readonly ChartSeries[], x: string): number {
  let end = 0;
  for (const s of displayed) { const y = s.points.find(([label]) => label === x)?.[1]; if (typeof y === 'number' && y > 0) end += y; }
  return end;
}
