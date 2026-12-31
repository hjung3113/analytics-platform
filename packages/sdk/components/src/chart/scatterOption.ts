import { formatText, type Lang } from '@ap/kernel';
import type { ThemeColorToken } from '@ap/ui/theme';
import { CHART_MESSAGES } from './messages';
import { seriesColors as fills, brushOptions, legendColor, rowKey, writtenOnce, type KindProjection } from './analysisChartShared';
import { absentLabel } from './chartApplicability';
import { isDate, isTimeScatter, scatterTimeAxis, scatterTimeRange, type FitTime } from './scatterTimeAxis';
import type { ScatterSpec, TimeScatterSpec } from './AnalysisChart';
import { chartDiagnostic, unique, type ChartRow } from './chartRows';
import { chartPrecision, valueWriter } from './chartNumbers';
import { chartTheme, token } from './EChart';
import { selectionRing } from './chartMarks';
import { itemAt } from '../itemAt';
import { scatterExtras } from './scatterCategories';
import { QUIET_SCATTER } from './scatterDensity';
import { kindItemTooltip } from './kindItemTooltip';
import { referenceBandData, referenceLineOption, referenceValues, scatterReferenceMarks } from './referenceMarks';
import { centredAxisName, centredUnitAxis, columnHeader, labelledAxisName, LEAST_LABEL, valueWithUnit, withUnit, type UnitColumn } from './chartUnit';
import { valueAxisLabel } from './valueAxis';
import { exactTime } from './timeline/timelineTicks';
import { timelinePaletteRgb } from './timeline/timelinePalette';
import { storeOf } from './timeline/timelineView';

const GRID_LEFT = 48;
export const SCATTER_DEFAULT_GRID = { top: 32, bottom: 56, left: GRID_LEFT, right: 40, containLabel: true } as const;
/** The name is centred on the axis: from there it has the margin and the gap before the numbers on its left, and as much on its right. */
const AXIS_NAME_ROOM = 2 * (GRID_LEFT + 8);
const shapes = ['circle', 'rect', 'triangle', 'diamond'] as const;

export function scatterData(spec: ScatterSpec | TimeScatterSpec, lang: Lang, unit: string): KindProjection {
  if (isTimeScatter(spec)) {
    const raw: { xUnit?: unknown; xCategories?: unknown } = spec;
    if (raw.xUnit !== undefined || raw.xCategories !== undefined) {
      chartDiagnostic('time scatter ignores xUnit and xCategories');
      spec = { ...spec, xUnit: undefined, xCategories: undefined };
    }
  }
  if (spec.xCategories || spec.points.some(point => point.status)) return scatterExtras(spec, lang, unit, plain => scatterData(plain, lang, unit));
  const unknown = absentLabel('null', lang), timed = isTimeScatter(spec);
  const defaultLabel = formatText(CHART_MESSAGES.chartDefaultGroup, lang);
  // JSON tags keep an ungrouped point separate from every caller-supplied string ID.
  const groupKey = (id?: string) => JSON.stringify(id === undefined ? ['default'] : ['group', id]);
  const groupByKey = new Map<string, { label: string; color?: ThemeColorToken; soft?: boolean; plotted: ScatterSpec['points'] }>(
    unique(spec.groups ?? []).map(g => [groupKey(g.id), { label: g.label, color: g.color, soft: g.soft, plotted: [] }]),
  );
  const points = unique(spec.points).filter(p => {
    const valid = (p.x === null || (timed ? isDate(p.x) : Number.isFinite(p.x))) && (p.y === null || Number.isFinite(p.y));
    if (!valid) chartDiagnostic('non-finite scatter coordinates dropped');
    return valid;
  }).map(point => {
    const key = groupKey(point.group);
    let group = groupByKey.get(key);
    if (!group) {
      if (spec.groups) chartDiagnostic('undeclared scatter group appended');
      group = { label: point.group ?? defaultLabel, plotted: [] };
      groupByKey.set(key, group);
    }
    if (point.x !== null && point.y !== null) group.plotted.push(point);
    return { point, group };
  });
  const groups = [...groupByKey.values()];
  const timeView = isTimeScatter(spec) ? spec.timeView : undefined;
  // A scatter under a Timeline keeps every colour the Timeline draws. Any other scatter tells at most four groups apart.
  const declared = (g: { color?: ThemeColorToken }, i: number) => i > 3 && !timeView ? undefined : g.color;
  if (groups.some((g, i) => i > 3 && !declared(g, i))) chartDiagnostic('more than four scatter groups; overflow uses remainder and repeated symbols');
  const legend = groups.map((g, i) => ({ label: g.label, color: declared(g, i) ?? (i > 3 ? 'chart-remainder' as const : itemAt(fills, i)), ...(g.soft && { soft: true }), symbol: spec.density === 'quiet' ? 'circle' : itemAt(shapes, i % 4) }));
  const xNumber = timed ? exactTime : valueWriter(undefined, chartPrecision(points.map(({ point }) => point.x)), lang);
  const yNumber = valueWriter(spec.valueFormat, chartPrecision(points.map(({ point }) => point.y)), lang);
  const xText = (v: number | null) => v === null ? unknown : valueWithUnit(xNumber(v), spec.xUnit);
  const yText = (v: number | null) => v === null ? unknown : valueWithUnit(yNumber(v), unit);
  const rows: ChartRow[] = points.map(({ point: p }) => ({
    key: rowKey('scatter', p.id),
    // Selection names must still identify a point when its display label is shared.
    label: p.label && p.label !== p.id ? `${p.id} · ${p.label}` : p.id,
    value: p.y,
    drill: spec.onPointClick ? () => spec.onPointClick?.(p.id) : undefined,
  }));
  const rowTexts = (index: number, as: 'cells' | 'reading') => {
    const { point: p, group } = itemAt(points, index);
    const [x, y] = as === 'reading' ? [xText(p.x), yText(p.y)] : [p.x === null ? unknown : xNumber(p.x), p.y === null ? unknown : yNumber(p.y)];
    return [p.id, p.label ?? p.id, group.label, x, y];
  };
  const tableValues = writtenOnce(() => points.map((_, i) => rowTexts(i, 'cells')));
  const columns: UnitColumn[] = [{ name: 'ID' }, { name: formatText(CHART_MESSAGES.chartHeaderName, lang) }, { name: formatText(CHART_MESSAGES.chartGroup, lang) },
    { name: spec.xLabel, unit: spec.xUnit }, { name: spec.yLabel, unit }];
  const headers = columns.map(columnHeader);
  const plotted = groups.map(g => g.plotted);
  const marks = scatterReferenceMarks(spec);
  const bounds = (axis: 'x' | 'y', extent: { min: number; max: number }) => {
    const references = referenceValues(marks, axis);
    const min = Math.min(extent.min, ...references); const max = Math.max(extent.max, ...references);
    const padding = (max - min || Math.abs(min) || 1) * 0.05;
    return { min: min - padding, max: max + padding };
  };
  // One key per point, shared by the brush lookup and the selection ring (#2812).
  const seriesKeys = plotted.map(g => g.map(p => rowKey('scatter', p.id)));
  const axisRange = (axis: 'x' | 'y') => ({ scale: true, min: (extent: { min: number; max: number }) => bounds(axis, extent).min, max: (extent: { min: number; max: number }) => bounds(axis, extent).max });
  const drawnTimes = writtenOnce(() => [...plotted.flatMap(group => group.flatMap(({ x }) => x ?? [])), ...referenceValues(marks, 'x')]);
  const fixedY = writtenOnce(() => {
    let min = Infinity, max = -Infinity;
    for (const group of plotted) for (const { y } of group) if (y !== null) { min = Math.min(min, y); max = Math.max(max, y); }
    return min <= max ? bounds('y', { min, max }) : undefined;
  });
  const plottedCount = plotted.reduce((sum, group) => sum + group.length, 0);
  return {
    rows, total: 0, empty: !plotted.some(g => g.length),
    summary: formatText(CHART_MESSAGES.chartScatterSummary, lang, {
      total: points.length,
      unknown: points.filter(({ point }) => point.x === null || point.y === null).length,
      legend: legend.map(g => g.label).join(', '),
      xLabel: withUnit(spec.xLabel, spec.xUnit),
      yLabel: withUnit(spec.yLabel, unit),
    }),
    csvValues: points.map(({ point: p, group }) => [p.id, p.label ?? p.id, group.label, p.x === null ? unknown : timed ? exactTime(p.x) : p.x, p.y ?? unknown]),
    csvHeaders: headers, headers, columns, rowTexts, legend,
    get tableValues() { return tableValues(); },
    seriesKeys,
    timeScatter: timed ? { times: drawnTimes, count: plottedCount } : undefined,
    unitAxes: () => spec.xTitle === false
      ? [{ unit, label: spec.yLabel, room: AXIS_NAME_ROOM - LEAST_LABEL }]
      : [{ unit, label: spec.yLabel, room: AXIS_NAME_ROOM - LEAST_LABEL }, centredUnitAxis(spec.xLabel, spec.xUnit)],
    option: (active, _split, [yName = spec.yLabel, xName] = [], plotWidth = undefined) => {
      const theme = chartTheme(), store = timeView && storeOf(timeView), time = timed && !store ? scatterTimeAxis(drawnTimes(), plotWidth) : undefined;
      const range = () => scatterTimeRange(drawnTimes(), store?.settledTime);
      const fitTime: FitTime | undefined = store && { time: () => store.settledTime, place: () => store.plot, grid: { left: SCATTER_DEFAULT_GRID.left, right: SCATTER_DEFAULT_GRID.right, containLabel: true } };
      const chosen = new Set(active);
      const bands = referenceBandData(theme, marks);
      const yRange = timed ? { scale: true, ...fixedY() } : axisRange('y');
      return {
        tooltip: kindItemTooltip<{ seriesIndex: number; dataIndex: number }>(p => {
          const point = plotted[p.seriesIndex]?.[p.dataIndex];
          return point && [point.label ?? point.id, `${itemAt(groups, p.seriesIndex).label}: ${spec.xLabel} ${xText(point.x)}`, `${spec.yLabel} ${yText(point.y)}`];
        }),
        grid: { ...SCATTER_DEFAULT_GRID, ...(spec.xTitle === false && { top: 24, bottom: 24 }) },
        xAxis: { type: 'value', ...axisRange('x'), ...centredAxisName(spec.xLabel, spec.xUnit, spec.xTitle === false ? '' : xName), axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, showMinLabel: false, showMaxLabel: false, ...time?.axisLabel, ...(fitTime && { fitTime, hideOverlap: true, showMinLabel: undefined, showMaxLabel: undefined }) }, splitLine: theme.splitLine, ...(store && { min: () => range()?.[0], max: () => range()?.[1] }), ...(time && { min: time.min, max: time.max, axisTick: time.axisTick }) },
        yAxis: { type: 'value', ...yRange, ...labelledAxisName(spec.yLabel, unit, yName), axisLine: theme.axisLine, axisLabel: valueAxisLabel({ ...theme.axisLabel, showMinLabel: false, showMaxLabel: false }), splitLine: theme.splitLine },
        ...brushOptions(),
        series: plotted.map((group, i) => {
          const entry = itemAt(legend, i);
          const color = entry.soft && typeof entry.color === 'string'
            ? timelinePaletteRgb({ colorToken: entry.color, soft: true }, token)
            : legendColor(entry.color);
          return {
            type: 'scatter', symbol: entry.symbol, emphasis: { focus: 'none' },
            ...(spec.density === 'quiet' ? { symbolSize: QUIET_SCATTER.normalSize } : {}),
            markLine: i === 0 ? referenceLineOption(theme, marks, { scatterX: true }) : undefined,
            ...(i === 0 && bands.length ? { markArea: { silent: true, data: bands } } : {}),
            data: group.map((p, j) => ({ value: [p.x, p.y], itemStyle: { ...(spec.density === 'quiet' ? { opacity: QUIET_SCATTER.normalOpacity } : {}), color, borderColor: token('chart-selection-outline'), borderWidth: selectionRing(chosen.has(itemAt(itemAt(seriesKeys, i), j))) } })),
          };
        }),
      };
    },
  };
}
