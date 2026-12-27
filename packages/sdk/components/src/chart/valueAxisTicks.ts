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

export type FixedAxisScale = { min: number; max: number; interval: number };

/** True when `scale` has two finite ordered ends that bracket `[low, high]` and a valid positive interval (#4560 AC6). */
export function isValidFixedScale(
  scale: { min?: number; max?: number; interval?: number } | undefined,
  low: number,
  high: number,
): scale is { min: number; max: number; interval?: number } {
  if (!scale || scale.min === undefined || scale.max === undefined) return false;
  if (!Number.isFinite(scale.min) || !Number.isFinite(scale.max) || !(scale.max > scale.min)) return false;
  if (scale.min > low || scale.max < high) return false;
  if (scale.interval !== undefined && (!Number.isFinite(scale.interval) || !(scale.interval > 0))) return false;
  return true;
}

/** Fixed axis scale with exactly `splits` equal round intervals covering `[low, high]`, or `undefined` if no finite bracketing scale exists (#4560 AC6). */
export function alignedAxisScale(
  low: number,
  high: number,
  splits = DEFAULT_TICKS,
  options?: { integer?: boolean },
): FixedAxisScale | undefined {
  if (!Number.isFinite(low) || !Number.isFinite(high)) return undefined;
  const count = Math.max(1, splits);
  const lo = Math.min(low, high);
  const hi = Math.max(low, high);
  const integer = options?.integer ?? false;
  const finish = (min: number, max: number, interval: number): FixedAxisScale | undefined =>
    isValidFixedScale({ min, max, interval }, lo, hi) ? { min, max, interval } : undefined;
  if (lo >= 0 && hi >= 0) {
    if (hi === 0) return { min: 0, max: count, interval: 1 };
    const interval = nextAlignedStep(hi / count, integer);
    const rawMax = interval * count;
    if (!Number.isFinite(rawMax)) return undefined;
    return finish(0, roundToStep(rawMax, interval), interval);
  }
  if (hi <= 0 && lo < 0) {
    const interval = nextAlignedStep(-lo / count, integer);
    const rawMin = -interval * count;
    if (!Number.isFinite(rawMin)) return undefined;
    return finish(roundToStep(rawMin, interval), 0, interval);
  }
  let interval = nextAlignedStep((hi - lo) / count, integer);
  while (Number.isFinite(interval) && Math.ceil(hi / interval - 1e-12) - Math.floor(lo / interval + 1e-12) > count) {
    const next = nextAlignedStep(interval * (1 + 1e-9), integer);
    if (!(next > interval)) return undefined;
    interval = next;
  }
  if (!Number.isFinite(interval) || !(interval > 0)) return undefined;
  const startStep = Math.floor(lo / interval + 1e-12);
  const rawMin = startStep * interval;
  const rawMax = (startStep + count) * interval;
  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) return undefined;
  return finish(roundToStep(rawMin, interval), roundToStep(rawMax, interval), interval);
}

function axisEmptyShare(scale: { min: number; max: number }, low: number, high: number): number {
  const dataSpan = Math.max(0, high) - Math.min(0, low);
  const scaleSpan = scale.max - scale.min;
  return dataSpan > 0 && scaleSpan > 0 ? Math.max(0, (scaleSpan - dataSpan) / scaleSpan) : 0;
}

/**
 * Pair of value-axis scales sharing one split count (4..7) so right ticks stand on left grid lines with minimal empty room.
 * When both axes cross zero, chooses split count and zero index together so zero stands at the exact same height (#4560 AC3).
 * Returns `undefined` if no finite bracketing pair exists, leaving the axes to the engine (#4560 AC6).
 */
export function alignedAxisPair(
  left: { low: number; high: number; integer?: boolean },
  right: { low: number; high: number; integer?: boolean },
): { left: FixedAxisScale; right: FixedAxisScale } | undefined {
  const bothSigned = left.low < 0 && left.high > 0 && right.low < 0 && right.high > 0;
  const scaleWithZeroAt = (
    axis: { low: number; high: number; integer?: boolean },
    splits: number,
    negSteps: number,
  ): FixedAxisScale | undefined => {
    const posSteps = splits - negSteps;
    const interval = Math.max(
      nextAlignedStep(-axis.low / negSteps, axis.integer),
      nextAlignedStep(axis.high / posSteps, axis.integer),
    );
    const rawMin = -negSteps * interval;
    const rawMax = posSteps * interval;
    if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) return undefined;
    const scale = { min: roundToStep(rawMin, interval), max: roundToStep(rawMax, interval), interval };
    return isValidFixedScale(scale, axis.low, axis.high) ? scale : undefined;
  };
  type Candidate = {
    splits: number;
    left: FixedAxisScale;
    right: FixedAxisScale;
    worstEmpty: number;
    totalEmpty: number;
    plainCount: number;
    nearDefault: number;
  };
  const score = (splits: number, leftScale: FixedAxisScale | undefined, rightScale: FixedAxisScale | undefined): Candidate[] => {
    if (!leftScale || !rightScale) return [];
    const leftEmpty = axisEmptyShare(leftScale, left.low, left.high);
    const rightEmpty = axisEmptyShare(rightScale, right.low, right.high);
    return [{
      splits,
      left: leftScale,
      right: rightScale,
      worstEmpty: Math.max(leftEmpty, rightEmpty),
      totalEmpty: leftEmpty + rightEmpty,
      plainCount: (isPlainStep(leftScale.interval) ? 1 : 0) + (isPlainStep(rightScale.interval) ? 1 : 0),
      nearDefault: Math.abs(splits - DEFAULT_TICKS),
    }];
  };
  const candidates: Candidate[] = bothSigned
    ? DUAL_SPLITS.flatMap(splits =>
      Array.from({ length: splits - 1 }, (_, i) => i + 1).flatMap(negSteps =>
        score(splits, scaleWithZeroAt(left, splits, negSteps), scaleWithZeroAt(right, splits, negSteps)),
      ),
    )
    : DUAL_SPLITS.flatMap(splits => score(
      splits,
      alignedAxisScale(left.low, left.high, splits, { integer: left.integer }),
      alignedAxisScale(right.low, right.high, splits, { integer: right.integer }),
    ));
  if (!candidates.length) return undefined;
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
  return best ? { left: best.left, right: best.right } : undefined;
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
 * For narrow horizontal axes (`splits` 1..4), chooses step and ends together with <= 25% empty room (taking finer steps if needed so labels thin out)
 * and returns `interval` when ECharts would pick another step. Returns `{}` if no finite bracketing ends exist (#4560 AC6).
 */
export function stepAlignedEnds(
  low: number,
  high: number,
  splits = DEFAULT_TICKS,
  minInterval?: number,
): { min?: number; max?: number; interval?: number } {
  if (!Number.isFinite(low) || !Number.isFinite(high) || high < low) return {};
  if (high === low) return { min: low, max: high };
  const count = Math.max(1, Math.round(splits));
  const dataSpan = high - low;
  if (!Number.isFinite(dataSpan) || !(dataSpan > 0)) return {};
  const baseExp = quantityExponent(dataSpan / count);
  if (count < DEFAULT_TICKS) {
    const searchNarrow = (minExpOffset: number, maxTicks: number) => {
      const steps: number[] = [];
      if (minInterval !== undefined && minInterval > 0) steps.push(minInterval);
      for (let exp = baseExp + minExpOffset; exp <= baseExp + 2; exp++) {
        const power = 10 ** exp;
        for (const unit of ALIGNED_STEPS) {
          const step = roundToStep(unit * power, power);
          if (step > 0 && Number.isFinite(step) && (minInterval === undefined || step >= minInterval - 1e-12)) steps.push(step);
        }
      }
      type NarrowBest = { min: number; max: number; step: number; span: number; empty: number; splitDiff: number; engineMatch: boolean; plain: boolean };
      let best: NarrowBest | undefined;
      for (const step of steps) {
        let min = roundToStep(Math.floor(low / step + 1e-12) * step, step);
        if (min > low) min = roundToStep(min - step, step);
        let max = roundToStep(Math.ceil(high / step - 1e-12) * step, step);
        if (max < high) max = roundToStep(max + step, step);
        if (!isValidFixedScale({ min, max, interval: step }, low, high)) continue;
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
      return best;
    };
    const maxTicks = Math.max(count + 2, 4);
    let best = searchNarrow(-1, maxTicks);
    // If no coarse choice stays within 25% empty room, take finer steps and let axisLabel.hideOverlap thin labels (#4560 AC6).
    if (!best || best.empty > 0.25 + 1e-9) {
      const finer = searchNarrow(-2, 20);
      if (finer && (!best || finer.empty < best.empty)) best = finer;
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
    if (!isValidFixedScale({ min, max }, low, high)) continue;
    const span = max - min;
    if (!(span > 0) || !Number.isFinite(span)) continue;
    const actual = echartsInterval(span, count, minInterval);
    if (Math.abs(actual - step) > step * 1e-9) continue;
    const splitDiff = Math.abs(span / step - count);
    if (!best || span < best.span - step * 1e-9 || (Math.abs(span - best.span) <= step * 1e-9 && splitDiff < best.splitDiff)) {
      best = { min, max, span, splitDiff };
    }
  }
  if (best) return { min: best.min, max: best.max };
  const fallback = echartsInterval(dataSpan, count, minInterval);
  const fMin = roundToStep(Math.floor(low / fallback + 1e-12) * fallback, fallback);
  const fMax = roundToStep(Math.ceil(high / fallback - 1e-12) * fallback, fallback);
  return isValidFixedScale({ min: fMin, max: fMax }, low, high) ? { min: fMin, max: fMax } : {};
}

/**
 * Tick indices to keep when an upright value axis thins its labels by `stride` (#4560 B2-1):
 * anchors at 0 (when 0 is among the ticks, else at index 0) and keeps every `stride`-th tick from there.
 */
export function thinValueTickIndices(values: readonly number[], stride: number): Set<number> {
  const n = Math.max(1, Math.round(stride));
  if (n <= 1 || values.length <= 1) return new Set(values.map((_, i) => i));
  let minGap = Infinity;
  for (let i = 1; i < values.length; i++) {
    const gap = Math.abs((values[i] ?? 0) - (values[i - 1] ?? 0));
    if (gap > 0 && gap < minGap) minGap = gap;
  }
  const zeroTol = Number.isFinite(minGap) ? minGap * 1e-6 : 1e-9;
  const zeroIdx = values.findIndex(v => Math.abs(v) <= zeroTol);
  const anchor = zeroIdx >= 0 ? zeroIdx : 0;
  const kept = new Set<number>();
  for (let i = 0; i < values.length; i++) {
    if (((i - anchor) % n + n) % n === 0) kept.add(i);
  }
  return kept;
}

/** True when a tick of the carrying axis already writes this exact value (within 1/1000 of the axis step) and label text (#4560 AC4). */
export function referenceLabelMatchesTick(
  label: string,
  value: number,
  ticks: readonly { formattedLabel: string; tick: { value: number } }[],
  axisStep?: number,
): boolean {
  const trimmed = label.trim();
  if (!trimmed || !Number.isFinite(value)) return false;
  let step = axisStep !== undefined && Number.isFinite(axisStep) && axisStep > 0 ? axisStep : 0;
  if (!(step > 0)) {
    const vals = [...new Set(ticks.map(t => t.tick.value).filter(Number.isFinite))].sort((a, b) => a - b);
    let minGap = Infinity;
    for (let i = 1; i < vals.length; i++) {
      const gap = (vals[i] ?? 0) - (vals[i - 1] ?? 0);
      if (gap > 0 && gap < minGap) minGap = gap;
    }
    if (Number.isFinite(minGap)) step = minGap;
  }
  const tol = step > 0 ? step / 1000 : 0;
  return ticks.some(({ formattedLabel, tick }) =>
    formattedLabel.trim() === trimmed && (tol > 0 ? Math.abs(tick.value - value) < tol : tick.value === value),
  );
}
