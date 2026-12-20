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
 * The ends of a value axis that must also hold a reference band or limits (#4448).
 *
 * ECharts labels a fixed end as it is given, so a raw data value such as 4.3374999999999995 would be printed in full. Each end moves
 * outwards to a hundredth of the range's order of magnitude, at most to a whole number: nothing is cut off and the plot changes by under 1 %.
 */
export function axisEnds(low: (extent: Extent) => number, high: (extent: Extent) => number): { min: (extent: Extent) => number; max: (extent: Extent) => number } {
  const digits = (extent: Extent) => {
    const span = high(extent) - low(extent);
    return span > 0 && Number.isFinite(span) ? Math.min(100, Math.max(0, 2 - Math.floor(Math.log10(span)))) : undefined;
  };
  const end = (value: number, decimals: number | undefined, side: 1 | -1) => {
    if (decimals === undefined) return value;
    const nearest = Number(value.toFixed(decimals));
    // A value that only carries binary noise stays on its own step.
    if (Math.abs(nearest - value) <= Math.abs(value) * 1e-12) return nearest;
    return (nearest - value) * side > 0 ? nearest : Number((nearest + side * 10 ** -decimals).toFixed(decimals));
  };
  return {
    min: extent => end(low(extent), digits(extent), -1),
    max: extent => end(high(extent), digits(extent), 1),
  };
}
