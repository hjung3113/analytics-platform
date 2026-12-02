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
