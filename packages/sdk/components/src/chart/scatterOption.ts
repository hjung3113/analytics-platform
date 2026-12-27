import { formatText, type Lang } from '@ap/kernel';
import type { ThemeColorToken } from '@ap/ui/theme';
import { COMPONENTS_MESSAGES } from '../messages';
import { seriesColors as fills, brushOptions, legendColor, rowKey, writtenOnce, type KindProjection } from './analysisChartShared';
import { absentLabel } from './chartApplicability';
import type { ScatterSpec } from './AnalysisChart';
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

const GRID_LEFT = 48;
/** The name is centred on the axis: from there it has the margin and the gap before the numbers on its left, and as much on its right. */
const AXIS_NAME_ROOM = 2 * (GRID_LEFT + 8);
const shapes = ['circle', 'rect', 'triangle', 'diamond'] as const;

export function scatterData(spec: ScatterSpec, lang: Lang, unit: string): KindProjection {
  if (spec.xCategories || spec.points.some(point => point.status)) return scatterExtras(spec, lang, unit, plain => scatterData(plain, lang, unit));
  const unknown = absentLabel('null', lang);
  const defaultLabel = formatText(COMPONENTS_MESSAGES.chartDefaultGroup, lang);
  // JSON tags keep an ungrouped point separate from every caller-supplied string ID.
  const groupKey = (id?: string) => JSON.stringify(id === undefined ? ['default'] : ['group', id]);
  const groupByKey = new Map<string, { label: string; color?: ThemeColorToken; plotted: ScatterSpec['points'] }>(
    unique(spec.groups ?? []).map(g => [groupKey(g.id), { label: g.label, color: g.color, plotted: [] }]),
  );
  const points = unique(spec.points).filter(p => {
    const valid = (p.x === null || Number.isFinite(p.x)) && (p.y === null || Number.isFinite(p.y));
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
  if (groups.length > 4) chartDiagnostic('more than four scatter groups; overflow uses remainder and repeated symbols');
  const legend = groups.map((g, i) => ({ label: g.label, color: i > 3 ? 'chart-remainder' as const : g.color ?? itemAt(fills, i), symbol: spec.density === 'quiet' ? 'circle' : itemAt(shapes, i % 4) }));
  const xNumber = valueWriter(undefined, chartPrecision(points.map(({ point }) => point.x)), lang);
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
  const columns: UnitColumn[] = [{ name: 'ID' }, { name: formatText(COMPONENTS_MESSAGES.chartHeaderName, lang) }, { name: formatText(COMPONENTS_MESSAGES.chartGroup, lang) },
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
  return {
    rows, total: 0, empty: !plotted.some(g => g.length),
    summary: formatText(COMPONENTS_MESSAGES.chartScatterSummary, lang, {
      total: points.length,
      unknown: points.filter(({ point }) => point.x === null || point.y === null).length,
      legend: legend.map(g => g.label).join(', '),
      xLabel: withUnit(spec.xLabel, spec.xUnit),
      yLabel: withUnit(spec.yLabel, unit),
    }),
    csvValues: points.map(({ point: p, group }) => [p.id, p.label ?? p.id, group.label, p.x ?? unknown, p.y ?? unknown]),
    csvHeaders: headers, headers, columns, rowTexts, legend,
    get tableValues() { return tableValues(); },
    seriesKeys,
    unitAxes: () => [{ unit, label: spec.yLabel, room: AXIS_NAME_ROOM - LEAST_LABEL }, centredUnitAxis(spec.xLabel, spec.xUnit)],
    option: (active, _split, [yName = spec.yLabel, xName] = []) => {
      const theme = chartTheme();
      const chosen = new Set(active);
      const bands = referenceBandData(theme, marks);
      return {
        tooltip: kindItemTooltip<{ seriesIndex: number; dataIndex: number }>(p => {
          const point = plotted[p.seriesIndex]?.[p.dataIndex];
          return point && [point.label ?? point.id, `${itemAt(groups, p.seriesIndex).label}: ${spec.xLabel} ${xText(point.x)}`, `${spec.yLabel} ${yText(point.y)}`];
        }),
        grid: { top: 32, bottom: 56, left: GRID_LEFT, right: 40, containLabel: true },
        xAxis: { type: 'value', ...axisRange('x'), ...centredAxisName(spec.xLabel, spec.xUnit, xName), axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, showMinLabel: false, showMaxLabel: false }, splitLine: theme.splitLine },
        yAxis: { type: 'value', ...axisRange('y'), ...labelledAxisName(spec.yLabel, unit, yName), axisLine: theme.axisLine, axisLabel: valueAxisLabel({ ...theme.axisLabel, showMinLabel: false, showMaxLabel: false }), splitLine: theme.splitLine },
        ...brushOptions(),
        series: plotted.map((group, i) => ({ type: 'scatter', symbol: itemAt(legend, i).symbol, emphasis: { focus: 'none' },
          ...(spec.density === 'quiet' ? { symbolSize: QUIET_SCATTER.normalSize } : {}),
          markLine: i === 0 ? referenceLineOption(theme, marks, { scatterX: true }) : undefined,
          ...(i === 0 && bands.length ? { markArea: { silent: true, data: bands } } : {}),
          data: group.map((p, j) => ({ value: [p.x, p.y], itemStyle: { ...(spec.density === 'quiet' ? { opacity: QUIET_SCATTER.normalOpacity } : {}), color: legendColor(itemAt(legend, i).color), borderColor: token('chart-selection-outline'), borderWidth: selectionRing(chosen.has(itemAt(itemAt(seriesKeys, i), j))) } })),
        })),
      };
    },
  };
}
