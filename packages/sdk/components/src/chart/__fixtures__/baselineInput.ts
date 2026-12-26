import type { ChartOptionInput } from '../buildChartOption';
import type { ChartPoint, ChartSeries } from '../AnalysisChartFrame';
import { pointStatuses, type ChartStatus } from '../chartStatus';
import { seriesExtremes } from '../chartLanes';
import { itemAt } from '../../itemAt';

const ROWS = ['R1', 'R2', 'R3', 'R4'];
const bar = (id: string, values: (number | null)[]): ChartSeries => ({ id, name: id.toUpperCase(), color: 'chart-blue', kind: 'bar', points: ROWS.map((x, n) => [x, itemAt(values, n)]) });
const displayed = [bar('a', [800, 20, null, 600]), bar('b', [100, 0, 200, 400])];
/** A stacked horizontal chart with an active row, Min/Max and a reference line: the input whose option main's `buildChartOption` produced (`buildChartOption.main.json`). */
export type BaselineOverrides = Partial<ChartOptionInput> & { pointStatus?: (point: ChartPoint) => ChartStatus | undefined };
export const baselineInput = (extra: BaselineOverrides = {}): ChartOptionInput => {
  const { pointStatus, ...options } = extra;
  return ({
  displayed, previousIds: new Set(), xType: 'category', horizontal: true, categories: ROWS, zoom: [0, 100], brushMode: false, selection: null, annotations: [], noteSpans: [], noteLevels: [], timeExtent: 0,
  chartWidth: 600, markLines: [{ y: 300, label: '목표' }], unit: 's', lang: 'ko', stacked: true, valueFormat: v => `${v}`, rowPitch: 26, activeCategory: 'R2', extremes: seriesExtremes(displayed),
  palette: {
    theme: { axisLine: { lineStyle: { color: 'axisLine' } }, separator: 'separator', splitLine: { lineStyle: { color: 'splitLine' } }, axisLabel: { color: 'axisLabel' }, tooltip: { backgroundColor: 'b', borderColor: 'c', textStyle: { color: 't' } }, referenceLine: { silent: true, symbol: 'none', lineStyle: { color: 'ref', type: 'dashed' }, label: { formatter: '{b}', fontSize: 12, color: 'ref', position: 'insideEndTop' } } },
    selection: 'sel', annotation: 'ann', annotationLabel: 'annL', brushFill: 'bf', brushBorder: 'bb', minMax: { min: 'min', max: 'max', neutral: 'neutral' }, labelSurface: 'surface',
    series: [{ stroke: 'aStroke', fill: 'aFill' }, { stroke: 'bStroke', fill: 'bFill' }],
    // fields of this branch, absent from main's palette and unused while valueLabels is unset
    segmentText: [{ color: 'x', chip: false }, { color: 'y', chip: false }], totalText: 'tt',
  },
  ...options,
  statuses: options.statuses ?? pointStatuses(options.displayed ?? displayed, pointStatus),
}) as ChartOptionInput;
};

/** Ignore the historical min/max chip room, labels and outline pattern, and the entry animation a rowPitch chart no longer has, when comparing to the baseline. */
export function legacyBaselineShape(option: unknown): unknown {
  const shape = JSON.parse(JSON.stringify(option)) as { animationDuration?: number; grid: { right?: number; outerBoundsContain?: unknown }; xAxis: Record<string, unknown>; yAxis: { axisLabel: Record<string, unknown> }; series: { type: string; stack?: string; markLine?: { precision?: unknown; fitText?: unknown }; markArea?: { fitText?: unknown }; itemStyle?: { borderRadius?: unknown }; data: unknown[] }[] };
  delete shape.grid.right;
  delete shape.animationDuration;
  // Row names go through the one fitting rule in place of the engine's own cut and thinning (#4604).
  for (const rule of ['interval', 'overflow', 'ellipsis', 'fitNames']) delete shape.yAxis.axisLabel[rule];
  // The unit of a horizontal axis stands before its first tick, and no name of an axis moves the plot (#4605).
  delete shape.grid.outerBoundsContain;
  for (const place of ['fitTitle', 'nameLocation', 'nameGap', 'nameMoveOverlap', 'nameTextStyle']) delete shape.xAxis[place];
  for (const series of shape.series) {
    // Reference lines stand at their exact value (#4604).
    if (series.markLine) delete series.markLine.precision;
    // The SDK marks the labels it may shorten (#4604).
    for (const marks of [series.markLine, series.markArea]) if (marks) delete marks.fitText;
    if (series.type !== 'bar') continue;
    if (series.stack === 'total' && series.itemStyle) series.itemStyle.borderRadius = 0;
    delete (series as { sdkMark?: unknown }).sdkMark;
    for (const [index, datum] of series.data.entries()) {
      if (!datum || typeof datum !== 'object') continue;
      type BarDatum = { value: number; label?: unknown; itemStyle?: { borderType?: unknown; borderRadius?: unknown }; emphasis?: { itemStyle?: { borderType?: unknown } } };
      const { itemStyle, emphasis } = datum as BarDatum;
      delete (datum as BarDatum).label;
      if (itemStyle) {
        delete itemStyle.borderType;
        // The old option represented undecorated points by number, before exposed ends acquired an explicit shape.
        if (itemStyle.borderRadius !== undefined) {
          delete itemStyle.borderRadius;
          if (!Object.keys(itemStyle).length && !emphasis && Object.keys(datum).length === 2) series.data[index] = (datum as BarDatum).value;
        }
      }
      if (emphasis?.itemStyle) delete emphasis.itemStyle.borderType;
    }
  }
  return shape;
}

type StatusRingSeries = { type: string; z?: number; data: unknown[][]; renderItem: (params: unknown, api: unknown) => { children: { ignore?: boolean; style: { stroke: string; lineWidth: number } }[] } };
/** The strokes the inset bar status layer draws for one piece (#2351): `[backing?, border]`, read from a 20×18px piece. */
export function barStatusRing(option: unknown, slot = 0, piece = 0) {
  const series = (option as { series: StatusRingSeries[] }).series.filter(s => s.type === 'custom' && s.z === 3)[slot];
  if (!series) return undefined;
  const row = series.data[piece];
  const api = { value: (d: number) => row?.[d], coord: ([a, b]: (number | undefined)[]) => [(a ?? NaN) * 20, (b ?? NaN) * 20], barLayout: () => [{ width: 18, offset: -9 }], size: () => [20, 20] };
  return series.renderItem({}, api).children.map(c => c.style);
}
