import { baseTextStyle } from './EChart';
import { chartAxisFontSize } from './chartMarks';

/** Width of one text in px, as the browser draws it. */
export type TextMeasurer = (text: string) => number;

const AXIS_LABEL_FONT_WEIGHT = 400;
const GLYPH_WIDTH = 7;
const WIDE_GLYPH_WIDTH = 12;

/** The per-glyph estimate (7px Latin, 12px wide): the width where nothing measures, so SSR and jsdom layouts stay as they were. */
export const estimatedTextWidth: TextMeasurer = text => [...text].reduce((width, ch) => width + (ch.codePointAt(0)! > 255 ? WIDE_GLYPH_WIDTH : GLYPH_WIDTH), 0);

let injected: TextMeasurer | undefined;
let context: CanvasRenderingContext2D | null | undefined;
const cache = new Map<string, number>();

/** Tests only: the widths to measure with, or `undefined` for the browser's own. Clears what was measured before. */
export function setChartTextMeasurer(measurer: TextMeasurer | undefined): void {
  injected = measurer;
  cache.clear();
}

/** The measurer of the chart's axis labels, or undefined where nothing measures (SSR, a DOM without canvas 2D). */
export function chartAxisLabelMeasurer(): TextMeasurer | undefined {
  if (injected) return injected;
  if (typeof document === 'undefined') return undefined;
  // A context that failed once (jsdom has no canvas 2D) is not asked for again.
  const ctx = context === undefined ? (context = document.createElement('canvas').getContext('2d')) : context;
  if (!ctx) return undefined;
  const font = `${AXIS_LABEL_FONT_WEIGHT} ${chartAxisFontSize()}px ${baseTextStyle.fontFamily}`;
  ctx.font = font;
  // A width taken while web fonts still load is the fallback font's: use it for this layout but do not keep it, so the next option build
  // after the fonts arrive measures the real face (the first draw may use the fallback, as `baseTextStyle` accepts).
  const settled = document.fonts?.status !== 'loading';
  return text => {
    const key = `${font}\u0000${text}`;
    const kept = cache.get(key);
    if (kept !== undefined) return kept;
    const width = Math.ceil(ctx.measureText(text).width);
    if (settled) cache.set(key, width);
    return width;
  };
}

/**
 * Width of axis label text for one layout (#3638): measured at the axis label font where the browser can, else the estimate. Take one per
 * layout, so every label of that layout is measured the same way.
 */
export function axisLabelWidth(): TextMeasurer {
  return chartAxisLabelMeasurer() ?? estimatedTextWidth;
}
