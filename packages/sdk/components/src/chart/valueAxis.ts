import { DEFAULT_TICKS, stepAlignedEnds } from './valueAxisTicks';

/**
 * The `axisLabel` of a vertical value axis: the kind's own label settings, with the labels that overlap hidden (#3462).
 *
 * A plot can be too short for ECharts' ticks because the chart is short, or because a multi-line category label took the
 * grid's rows, so no chart height can tell the two apart. Hiding acts only on labels whose boxes really intersect: a tall
 * chart draws every label it drew before, with the same ticks and extent.
 */
export function valueAxisLabel(label: object): object {
  return { ...label, hideOverlap: true };
}

type Extent = { min: number; max: number };

/**
 * Rounds `[low, high]` outwards to a hundredth of the span's order of magnitude (#4448).
 * Used where ends stay at bin edges or a menu-fixed maximum rather than widening by a whole tick step.
 */
export function roundAxisEnds(low: number, high: number): { min: number; max: number } {
  const span = high - low;
  if (!(span > 0) || !Number.isFinite(span)) return { min: low, max: high };
  const decimals = Math.min(100, Math.max(0, 2 - Math.floor(Math.log10(span))));
  const end = (value: number, side: 1 | -1) => {
    const nearest = Number(value.toFixed(decimals));
    return (nearest - value) * side >= 0 ? nearest : Number((nearest + side * 10 ** -decimals).toFixed(decimals));
  };
  return { min: end(low, -1), max: end(high, 1) };
}

/**
 * The ends of a value axis that must also hold a reference band or limits (#4448, #4560).
 *
 * Moves each end outwards to an exact multiple of the step the engine will draw so the axis ends on a step
 * (never a raw limit like 32.4) and the limit stays inside the plot without being cut.
 */
export function axisEnds(
  low: (extent: Extent) => number,
  high: (extent: Extent) => number,
  options?: { splitNumber?: number; minInterval?: number },
): { min: (extent: Extent) => number; max: (extent: Extent) => number } {
  const splits = options?.splitNumber ?? DEFAULT_TICKS;
  const minInterval = options?.minInterval;
  return {
    min: extent => stepAlignedEnds(low(extent), high(extent), splits, minInterval).min ?? low(extent),
    max: extent => stepAlignedEnds(low(extent), high(extent), splits, minInterval).max ?? high(extent),
  };
}
