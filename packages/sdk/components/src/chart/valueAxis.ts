import { stepAlignedEnds } from './valueAxisTicks';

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
 * The ends of a value axis that must also hold a reference band or limits (#4448, #4560).
 *
 * Moves each end outwards to an even multiple of a readable step so the axis ends on a step (never a raw limit like 32.4)
 * and the limit stays inside the plot without being cut.
 */
export function axisEnds(low: (extent: Extent) => number, high: (extent: Extent) => number): { min: (extent: Extent) => number; max: (extent: Extent) => number } {
  return {
    min: extent => stepAlignedEnds(low(extent), high(extent)).min,
    max: extent => stepAlignedEnds(low(extent), high(extent)).max,
  };
}
