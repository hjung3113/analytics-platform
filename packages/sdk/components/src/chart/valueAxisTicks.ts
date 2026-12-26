/** Minimum spacing between horizontal value-axis labels, in px. */
export const MIN_TICK_PITCH = 64;
/** The tick count below which a plot is treated as narrow; ECharts' own default is about this many. */
export const DEFAULT_TICKS = 5;

/** The tick count a fitted axis gets; `null` leaves the count to ECharts. */
export type FittedSplit = number | null;

/** How many value-axis ticks fit `gridPlotWidth` px: fewer than `DEFAULT_TICKS` labels at `MIN_TICK_PITCH`, else ECharts' own count (`null`). */
export function fittedSplit(gridPlotWidth: number): FittedSplit {
  const tickCount = Math.floor(gridPlotWidth / MIN_TICK_PITCH);
  return tickCount < DEFAULT_TICKS ? Math.max(1, tickCount) : null;
}

/**
 * Tick settings for a horizontal value axis with a fitted tick count (the Frame's rule, #3467): labels that still touch are hidden.
 */
export function ticksForSplit(split: Exclude<FittedSplit, null>): { splitNumber: number; axisLabel: { hideOverlap: true } } {
  return { splitNumber: split, axisLabel: { hideOverlap: true } };
}

/** Tick settings for a horizontal value axis whose plot is `gridPlotWidth` px wide, the Frame's rule (#3467). */
export function fittedValueAxisTicks(gridPlotWidth: number): Partial<ReturnType<typeof ticksForSplit>> {
  const split = fittedSplit(gridPlotWidth);
  return split === null ? {} : ticksForSplit(split);
}

const NICE_STEPS = [1, 2, 2.5, 4, 5, 10] as const;

function cleanStepValue(value: number): number {
  return value === 0 ? 0 : Number(value.toPrecision(12));
}

/** Smallest readable round step that spans `span` in at most `splits` intervals. */
export function niceAxisStep(span: number, splits = DEFAULT_TICKS): number {
  if (!(span > 0) || !Number.isFinite(span)) return 1;
  const raw = span / Math.max(1, splits);
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  const chosen = NICE_STEPS.find(step => step >= unit - 1e-12) ?? 10;
  return cleanStepValue(chosen * power);
}

/** Fixed axis scale with exactly `splits` equal round intervals covering `[low, high]`, so two value axes share one grid. */
export function alignedAxisScale(low: number, high: number, splits = DEFAULT_TICKS): { min: number; max: number; interval: number } {
  const count = Math.max(1, splits);
  const lo = Number.isFinite(low) ? low : 0;
  const hi = Number.isFinite(high) ? high : 0;
  if (lo >= 0 && hi >= 0) {
    if (hi === 0) return { min: 0, max: count, interval: 1 };
    const interval = niceAxisStep(hi, count);
    return { min: 0, max: cleanStepValue(interval * count), interval };
  }
  if (hi <= 0 && lo < 0) {
    const interval = niceAxisStep(-lo, count);
    return { min: cleanStepValue(-interval * count), max: 0, interval };
  }
  let interval = niceAxisStep(hi - lo, count);
  while (Math.ceil(hi / interval - 1e-12) - Math.floor(lo / interval + 1e-12) > count) {
    interval = niceAxisStep(interval * count * 1.0001, count);
  }
  const startStep = Math.floor(lo / interval + 1e-12);
  return {
    min: cleanStepValue(startStep * interval),
    max: cleanStepValue((startStep + count) * interval),
    interval,
  };
}

/** Pair of value-axis scales sharing the same split count so right ticks stand on left grid lines. */
export function alignedAxisPair(
  left: { low: number; high: number },
  right: { low: number; high: number },
  splits = DEFAULT_TICKS,
): { left: ReturnType<typeof alignedAxisScale>; right: ReturnType<typeof alignedAxisScale> } {
  return {
    left: alignedAxisScale(left.low, left.high, splits),
    right: alignedAxisScale(right.low, right.high, splits),
  };
}

/** Moves `[low, high]` outwards to even multiples of a readable step so a limit-widened axis ends on a step. */
export function stepAlignedEnds(low: number, high: number, splits = DEFAULT_TICKS): { min: number; max: number } {
  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) return { min: low, max: high };
  const step = niceAxisStep(high - low, splits);
  return {
    min: cleanStepValue(Math.floor(low / step + 1e-12) * step),
    max: cleanStepValue(Math.ceil(high / step - 1e-12) * step),
  };
}
