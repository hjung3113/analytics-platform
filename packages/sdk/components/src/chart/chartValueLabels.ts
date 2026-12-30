import type { ThemeColorToken } from '@ap/ui/theme';
import type { ChartSeries } from './AnalysisChartFrame';
import { isNotApplicable } from './chartApplicability';
import { chartColorContrast } from './chartColorContrast';

/** Which stacked-bar labels the Frame draws (horizontal + stacked only). */
export type ValueLabels = 'segment' | 'total' | 'both';

/** A row's total: the number, whether a shown series had no measurement in it, and who. */
export type RowTotal = { value: number; partial: boolean; missing: string[] };

/**
 * The fills a segment label colour is guaranteed for: every bar fill the chart palette offers (`ChartSeries.color`), each with the text
 * token that reads on it at 4.5:1 or more against the real token values (`chartValueLabels.node.test.ts` reads the token CSS and pins every pair).
 * A fill outside this set (any other `ThemeColorToken` is accepted by the type) gets `text-primary` on a surface-colour chip.
 */
/* eslint-disable shadcn/no-raw-colors -- CSS variable names for token(), not classes */
const PRIMARY_TEXT = 'text-primary';
const ON_ACCENT_TEXT = 'text-on-accent';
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

/** Apply the segment text palette to a resolved fill, including a shade made by mixing tokens. */
export function segmentLabelInk(fill: string, token: ThemeColorToken, color: (name: ThemeColorToken) => string) {
  const { text } = segmentLabelStyle(token);
  const preferred = color(text);
  if (chartColorContrast(preferred, fill) >= 4.5) return preferred;
  const alternate = color(text === PRIMARY_TEXT ? ON_ACCENT_TEXT : PRIMARY_TEXT);
  if (chartColorContrast(alternate, fill) >= 4.5) return alternate;
  const dark = 'rgb(0,0,0)';
  return chartColorContrast(dark, fill) >= 4.5 ? dark : 'rgb(255,255,255)';
}
/** The text of a value that stands past the end of its bar: that of ordinary text. */
export const OUTSIDE_VALUE_TEXT: ThemeColorToken = 'text-primary';
/* eslint-enable shadcn/no-raw-colors */

/** ECharts label style of a value inside a bar piece: the resolved text colour, on a `surface` chip when `segmentLabelStyle` asks for one. */
export function insideLabelStyle(text: { color: string; chip: boolean }, surface: string) {
  return { color: text.color, ...(text.chip ? { backgroundColor: surface, borderRadius: 2, padding: 0 } : {}) };
}

/** Average glyph advance of a bold total plus its padding; sizes the grid room for the widest total. */
const GLYPH_PX = 6;
const LABEL_PAD = 4;
export function labelWidth(text: string): number {
  return text.length * GLYPH_PX + LABEL_PAD;
}

export type LabelRect = { x: number; y: number; width: number; height: number };

/**
 * Per category total of the shown series. `mayClientSum`: the client adds the shown segments. Otherwise only `serverTotals` count, and only while every
 * active series is shown (a server total includes hidden ones). Only unmeasured applicable segments make a total partial.
 * A row without any measured segments has no total (06 §16); a measured 0 is a value.
 */
export function resolveRowTotals(i: {
  displayed: readonly ChartSeries[]; categories: readonly string[]; mayClientSum: boolean; allShown: boolean; serverTotals?: ReadonlyMap<string, number | null>;
}): Map<string, RowTotal> {
  const out = new Map<string, RowTotal>();
  for (const x of i.categories) {
    let sum = 0; let measured = 0; const missing: string[] = [];
    for (const s of i.displayed) {
      const y = s.points.find(([label]) => label === x)?.[1] ?? null;
      if (isNotApplicable(s, x, y)) continue;
      if (y === null || !Number.isFinite(y)) missing.push(s.name); else { sum += y; measured++; }
    }
    if (measured === 0) continue;
    if (i.mayClientSum) { out.set(x, { value: sum, partial: missing.length > 0, missing }); continue; }
    const server = i.allShown ? i.serverTotals?.get(x) : undefined;
    if (server != null && Number.isFinite(server)) out.set(x, { value: server, partial: missing.length > 0, missing });
  }
  return out;
}

/** Row sum of the shown, measured segments: where the total label sits in a plain stacked bar. */
export function stackEnd(displayed: readonly ChartSeries[], x: string): number {
  let end = 0;
  for (const s of displayed) { const y = s.points.find(([label]) => label === x)?.[1]; if (typeof y === 'number' && y > 0) end += y; }
  return end;
}
