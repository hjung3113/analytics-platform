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

/**
 * Readable steps for aligned axes: extends `heatmapScale.ts` (`1, 2, 2.5, 3, 4, 5, 6, 8`) with `1.2` and `1.5`
 * so a fixed split count (such as Pareto's 5 steps) never jumps 2x between 1 and 2 and leaves half the plot empty.
 */
const ALIGNED_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;
const PLAIN_STEPS = new Set<number>([1, 2, 2.5, 5, 10]);
const DUAL_SPLITS = [4, 5, 6, 7] as const;
const NEAR_TIE_EMPTY = 0.05;
const ECHARTS_NICE_STEPS = [1, 2, 3, 5] as const;

function quantityExponent(val: number): number {
  if (val === 0) return 0;
  let exp = Math.floor(Math.log(val) / Math.LN10);
  if (val / 10 ** exp >= 10) exp++;
  return exp;
}

function roundToStep(value: number, step: number): number {
  if (value === 0 || !Number.isFinite(value)) return 0;
  const absStep = Math.abs(step);
  if (!(absStep > 0) || !Number.isFinite(absStep)) return value;
  if (Math.abs(value) < absStep * 1e-9) return 0;
  const stepExp = quantityExponent(absStep);
  const valExp = quantityExponent(Math.abs(value));
  const sig = Math.min(15, Math.max(1, valExp - stepExp + 3));
  const rounded = Number(value.toPrecision(sig));
  return rounded === 0 ? 0 : rounded;
}

function isPlainStep(step: number): boolean {
  const power = 10 ** quantityExponent(step);
  return PLAIN_STEPS.has(Number((step / power).toPrecision(6)));
}

function nextAlignedStep(raw: number, integer = false): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  if (integer && raw <= 1) return 1;
  const exp = quantityExponent(raw);
  const power = 10 ** exp;
  const unit = raw / power;
  const chosen = ALIGNED_STEPS.find(step => step >= unit - 1e-12 && (!integer || Number.isInteger(roundToStep(step * power, power)))) ?? 10;
  return roundToStep(chosen * power, power);
}

/** Smallest readable round step that spans `span` in at most `splits` intervals. */
export function niceAxisStep(span: number, splits = DEFAULT_TICKS, options?: { integer?: boolean }): number {
  if (!(span > 0) || !Number.isFinite(span)) return 1;
  return nextAlignedStep(span / Math.max(1, splits), options?.integer ?? false);
}

/** Fixed axis scale with exactly `splits` equal round intervals covering `[low, high]`, so two value axes share one grid. */
export function alignedAxisScale(
  low: number,
  high: number,
  splits = DEFAULT_TICKS,
  options?: { integer?: boolean },
): { min: number; max: number; interval: number } {
  const count = Math.max(1, splits);
  const lo = Number.isFinite(low) ? low : 0;
  const hi = Number.isFinite(high) ? high : 0;
  const integer = options?.integer ?? false;
  if (lo >= 0 && hi >= 0) {
    if (hi === 0) return { min: 0, max: count, interval: 1 };
    const interval = nextAlignedStep(hi / count, integer);
    return { min: 0, max: roundToStep(interval * count, interval), interval };
  }
  if (hi <= 0 && lo < 0) {
    const interval = nextAlignedStep(-lo / count, integer);
    return { min: roundToStep(-interval * count, interval), max: 0, interval };
  }
  let interval = nextAlignedStep((hi - lo) / count, integer);
  while (Math.ceil(hi / interval - 1e-12) - Math.floor(lo / interval + 1e-12) > count) {
    interval = nextAlignedStep(interval * (1 + 1e-9), integer);
  }
  const startStep = Math.floor(lo / interval + 1e-12);
  return {
    min: roundToStep(startStep * interval, interval),
    max: roundToStep((startStep + count) * interval, interval),
    interval,
  };
}

function axisEmptyShare(scale: { min: number; max: number }, low: number, high: number): number {
  const dataSpan = Math.max(0, high) - Math.min(0, low);
  const scaleSpan = scale.max - scale.min;
  return dataSpan > 0 && scaleSpan > 0 ? Math.max(0, (scaleSpan - dataSpan) / scaleSpan) : 0;
}

/**
 * Pair of value-axis scales sharing one split count (4..7) so right ticks stand on left grid lines with minimal empty room.
 * When both axes cross zero, chooses split count and zero index together so zero stands at the exact same height (#4560 AC3).
 * On a near tie (within 5 pp of the worst empty share), prefers plain steps (1, 2, 2.5, 5) and then a count near 5.
 */
export function alignedAxisPair(
  left: { low: number; high: number; integer?: boolean },
  right: { low: number; high: number; integer?: boolean },
): { left: ReturnType<typeof alignedAxisScale>; right: ReturnType<typeof alignedAxisScale> } {
  const bothSigned = left.low < 0 && left.high > 0 && right.low < 0 && right.high > 0;
  const scaleWithZeroAt = (
    axis: { low: number; high: number; integer?: boolean },
    splits: number,
    negSteps: number,
  ): ReturnType<typeof alignedAxisScale> => {
    const posSteps = splits - negSteps;
    const interval = Math.max(
      nextAlignedStep(-axis.low / negSteps, axis.integer),
      nextAlignedStep(axis.high / posSteps, axis.integer),
    );
    return {
      min: roundToStep(-negSteps * interval, interval),
      max: roundToStep(posSteps * interval, interval),
      interval,
    };
  };
  type Candidate = {
    splits: number;
    left: ReturnType<typeof alignedAxisScale>;
    right: ReturnType<typeof alignedAxisScale>;
    worstEmpty: number;
    totalEmpty: number;
    plainCount: number;
    nearDefault: number;
  };
  const score = (splits: number, leftScale: ReturnType<typeof alignedAxisScale>, rightScale: ReturnType<typeof alignedAxisScale>): Candidate => {
    const leftEmpty = axisEmptyShare(leftScale, left.low, left.high);
    const rightEmpty = axisEmptyShare(rightScale, right.low, right.high);
    return {
      splits,
      left: leftScale,
      right: rightScale,
      worstEmpty: Math.max(leftEmpty, rightEmpty),
      totalEmpty: leftEmpty + rightEmpty,
      plainCount: (isPlainStep(leftScale.interval) ? 1 : 0) + (isPlainStep(rightScale.interval) ? 1 : 0),
      nearDefault: Math.abs(splits - DEFAULT_TICKS),
    };
  };
  const candidates: Candidate[] = bothSigned
    ? DUAL_SPLITS.flatMap(splits =>
      Array.from({ length: splits - 1 }, (_, i) => i + 1).map(negSteps =>
        score(splits, scaleWithZeroAt(left, splits, negSteps), scaleWithZeroAt(right, splits, negSteps)),
      ),
    )
    : DUAL_SPLITS.map(splits => score(
      splits,
      alignedAxisScale(left.low, left.high, splits, { integer: left.integer }),
      alignedAxisScale(right.low, right.high, splits, { integer: right.integer }),
    ));
  const minWorst = Math.min(...candidates.map(c => c.worstEmpty));
  const sorted = candidates
    .filter(c => c.worstEmpty <= minWorst + NEAR_TIE_EMPTY + 1e-12)
    .sort((a, b) =>
      b.plainCount - a.plainCount
      || a.nearDefault - b.nearDefault
      || a.worstEmpty - b.worstEmpty
      || a.totalEmpty - b.totalEmpty,
    );
  const best = sorted[0] ?? candidates[0];
  if (!best) return { left: alignedAxisScale(left.low, left.high), right: alignedAxisScale(right.low, right.high) };
  return { left: best.left, right: best.right };
}

/** Matches ECharts' `intervalScaleCalcNiceTicks` (`nice(span / splitNumber, true)` with optional `minInterval`). */
function echartsInterval(span: number, splits: number, minInterval?: number): number {
  const val = span / Math.max(1, Math.round(splits));
  const exp = quantityExponent(val);
  const exp10 = 10 ** exp;
  const f = val / exp10;
  const nf = f < 1.5 ? 1 : f < 2.5 ? 2 : f < 4 ? 3 : f < 7 ? 5 : 10;
  const interval = roundToStep(nf * exp10, exp10);
  return minInterval !== undefined && interval < minInterval ? minInterval : interval;
}

/**
 * Moves `[low, high]` outwards to exact multiples of a readable step so every drawn tick is evenly spaced and the last tick is the axis end.
 * For narrow horizontal axes (`splits` 1..4), chooses step and ends together with <= 25% empty room and returns `interval` when ECharts would pick another step (#4560 AC6).
 */
export function stepAlignedEnds(
  low: number,
  high: number,
  splits = DEFAULT_TICKS,
  minInterval?: number,
): { min: number; max: number; interval?: number } {
  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) return { min: low, max: high };
  const count = Math.max(1, Math.round(splits));
  const dataSpan = high - low;
  const baseExp = quantityExponent(dataSpan / count);
  if (count < DEFAULT_TICKS) {
    const steps: number[] = [];
    if (minInterval !== undefined && minInterval > 0) steps.push(minInterval);
    for (let exp = baseExp - 1; exp <= baseExp + 2; exp++) {
      const power = 10 ** exp;
      for (const unit of ALIGNED_STEPS) {
        const step = roundToStep(unit * power, power);
        if (step > 0 && Number.isFinite(step) && (minInterval === undefined || step >= minInterval - 1e-12)) steps.push(step);
      }
    }
    type NarrowBest = { min: number; max: number; step: number; span: number; empty: number; splitDiff: number; engineMatch: boolean; plain: boolean };
    let best: NarrowBest | undefined;
    const maxTicks = Math.max(count + 2, 4);
    for (const step of steps) {
      let min = roundToStep(Math.floor(low / step + 1e-12) * step, step);
      if (min > low) min = roundToStep(min - step, step);
      let max = roundToStep(Math.ceil(high / step - 1e-12) * step, step);
      if (max < high) max = roundToStep(max + step, step);
      const span = max - min;
      if (!(span > 0) || !Number.isFinite(span)) continue;
      const ticks = Math.round(span / step);
      if (ticks < 1 || ticks > maxTicks) continue;
      const empty = (span - dataSpan) / span;
      const actual = echartsInterval(span, count, minInterval);
      const engineMatch = Math.abs(actual - step) <= step * 1e-9;
      const cand: NarrowBest = { min, max, step, span, empty, splitDiff: Math.abs(ticks - count), engineMatch, plain: isPlainStep(step) };
      if (!best) { best = cand; continue; }
      const candOk = cand.empty <= 0.25 + 1e-9;
      const bestOk = best.empty <= 0.25 + 1e-9;
      if (candOk !== bestOk) { if (candOk) best = cand; continue; }
      if (candOk) {
        if (cand.splitDiff !== best.splitDiff) { if (cand.splitDiff < best.splitDiff) best = cand; continue; }
        if (cand.engineMatch !== best.engineMatch) { if (cand.engineMatch) best = cand; continue; }
        if (cand.plain !== best.plain) { if (cand.plain) best = cand; continue; }
      }
      if (cand.span < best.span - step * 1e-9) best = cand;
    }
    if (best) return best.engineMatch ? { min: best.min, max: best.max } : { min: best.min, max: best.max, interval: best.step };
  }
  const steps: number[] = [];
  if (minInterval !== undefined && minInterval > 0) steps.push(minInterval);
  for (let exp = baseExp - 1; exp <= baseExp + 2; exp++) {
    const power = 10 ** exp;
    for (const unit of ECHARTS_NICE_STEPS) {
      const step = roundToStep(unit * power, power);
      if (step > 0 && Number.isFinite(step) && (minInterval === undefined || step >= minInterval - 1e-12)) steps.push(step);
    }
  }
  let best: { min: number; max: number; span: number; splitDiff: number } | undefined;
  for (const step of steps) {
    let min = roundToStep(Math.floor(low / step + 1e-12) * step, step);
    if (min > low) min = roundToStep(min - step, step);
    let max = roundToStep(Math.ceil(high / step - 1e-12) * step, step);
    if (max < high) max = roundToStep(max + step, step);
    const span = max - min;
    if (!(span > 0)) continue;
    const actual = echartsInterval(span, count, minInterval);
    if (Math.abs(actual - step) > step * 1e-9) continue;
    const splitDiff = Math.abs(span / step - count);
    if (!best || span < best.span - step * 1e-9 || (Math.abs(span - best.span) <= step * 1e-9 && splitDiff < best.splitDiff)) {
      best = { min, max, span, splitDiff };
    }
  }
  if (best) return { min: best.min, max: best.max };
  const fallback = echartsInterval(dataSpan, count, minInterval);
  return {
    min: roundToStep(Math.floor(low / fallback + 1e-12) * fallback, fallback),
    max: roundToStep(Math.ceil(high / fallback - 1e-12) * fallback, fallback),
  };
}
