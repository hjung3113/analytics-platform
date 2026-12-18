import { formatText, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { seriesColors as fills, percent as pct, unknownLabel, brushOptions, rowKey } from './analysisChartShared';
import { cn } from '@ap/ui';
import type { EChartsCoreOption } from 'echarts/core';
import type { ThemeColorToken } from '@ap/ui/theme';
import type { BoxPlotSpec, BoxStats, ParetoSpec, ScatterSpec } from './AnalysisChart';
import { chartDiagnostic, readCategoryTopN, type ChartRow } from './analysisChartData';
import { otherGroupLabel, otherLabel, rankCategories, REMAINDER_COLOR, splitCategories, sumCategoryValues } from './categoryTopN';
import { chartTheme, strokeToken, token } from './EChart';
import { CHART_MARKS, lineSymbolShown, selectionRing } from './chartMarks';
import { itemAt } from '../itemAt';
import { scatterExtras } from './scatterCategories';
import { QUIET_SCATTER } from './scatterDensity';
import type { ChartStatus } from './chartStatus';
import { ChartStatusLegend } from './ChartStatusLegend';
import { tooltipValueSegments } from './chartLabelData';
import { kindItemTooltip } from './kindItemTooltip';
import { ChartLegendLabel } from './analysisChartFrameParts';
import { isFiniteReferenceMark, referenceBandData, referenceLineOption, referenceMarkOptions, referenceValues, scatterReferenceMarks, type ChartReferenceMark } from './referenceMarks';
import { valueAxisLabel } from './valueAxis';
import type { FittedSplit } from './valueAxisTicks';

export const legendColor = (color: KindProjection['legend'][number]['color']) => typeof color === 'string' ? token(color) : color.resolved;

const shapes = ['circle', 'rect', 'triangle', 'diamond'] as const;
export type KindProjection = {
  rows: ChartRow[]; total: number; empty: boolean; summary: string; headers: string[]; tableValues: string[][]; csvHeaders: string[]; csvValues: (string | number)[][];
  numericColumns?: readonly number[];
  /** Columns of unbounded free text (outlier lists, status reasons): the table view lets them wrap instead of widening the table. */
  wrapColumns?: readonly number[];
  legend: { label: string; color: ThemeColorToken | { resolved: string }; symbol: string; stroke?: ThemeColorToken; unknown?: boolean; dash?: string; opacity?: number; status?: ChartStatus }[];
  seriesKeys: (string | undefined)[][];
  /** `fittedSplit` is the tick count fitted to the drawn plot (undefined or null: ECharts' own count); a kind that fits its axes uses it, the others ignore it. */
  option: (active: string[], fittedSplit?: FittedSplit) => EChartsCoreOption;
  /** topNBar: every valid, de-duplicated input item's label by id, drawn or not (the outside-top-N selection summary). */
  labels?: ReadonlyMap<string, string>;
};
function unique<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter(item => {
    if (seen.has(item.id)) { chartDiagnostic('duplicate ID dropped'); return false; }
    seen.add(item.id); return true;
  });
}

export function scatterData(spec: ScatterSpec, lang: Lang, unit: string): KindProjection {
  if (spec.xCategories || spec.points.some(point => point.status)) return scatterExtras(spec, lang, unit, plain => scatterData(plain, lang, unit));
  const unknown = unknownLabel(lang);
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
  const xText = (v: number | null) => v === null ? unknown : `${v} ${spec.xUnit}`;
  const yText = (v: number | null) => v === null ? unknown : `${spec.valueFormat?.(v) ?? v} ${unit}`;
  const rows: ChartRow[] = points.map(({ point: p }) => ({
    key: rowKey('scatter', p.id),
    // Selection names must still identify a point when its display label is shared.
    label: p.label && p.label !== p.id ? `${p.id} · ${p.label}` : p.id,
    value: p.y,
    drill: spec.onPointClick ? () => spec.onPointClick?.(p.id) : undefined,
  }));
  const tableValues = points.map(({ point: p, group }) => [p.id, p.label ?? p.id, group.label, xText(p.x), yText(p.y)]);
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
      xLabel: spec.xLabel,
      xUnit: spec.xUnit,
      yLabel: spec.yLabel,
      unit,
    }),
    csvValues: points.map(({ point: p, group }) => [p.id, p.label ?? p.id, group.label, p.x ?? unknown, p.y ?? unknown]),
    csvHeaders: ['ID', formatText(COMPONENTS_MESSAGES.chartHeaderName, lang), formatText(COMPONENTS_MESSAGES.chartGroup, lang), `${spec.xLabel} (${spec.xUnit})`, `${spec.yLabel} (${unit})`],
    headers: ['ID', formatText(COMPONENTS_MESSAGES.chartHeaderName, lang), formatText(COMPONENTS_MESSAGES.chartGroup, lang), `${spec.xLabel} (${spec.xUnit})`, `${spec.yLabel} (${unit})`], tableValues, legend,
    seriesKeys,
    option: active => {
      const theme = chartTheme();
      const chosen = new Set(active);
      const bands = referenceBandData(theme, marks);
      return {
        tooltip: kindItemTooltip<{ seriesIndex: number; dataIndex: number }>(p => {
          const point = plotted[p.seriesIndex]?.[p.dataIndex];
          return point && [point.label ?? point.id, `${itemAt(groups, p.seriesIndex).label}: ${spec.xLabel} ${xText(point.x)}`, `${spec.yLabel} ${yText(point.y)}`];
        }),
        grid: { top: 32, bottom: 56, left: 48, right: 40, containLabel: true },
        xAxis: { type: 'value', ...axisRange('x'), name: `${spec.xLabel} (${spec.xUnit})`, nameLocation: 'middle', nameGap: 32, axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, showMinLabel: false, showMaxLabel: false }, splitLine: theme.splitLine },
        yAxis: { type: 'value', ...axisRange('y'), name: `${spec.yLabel} (${unit})`, axisLine: theme.axisLine, axisLabel: valueAxisLabel({ ...theme.axisLabel, showMinLabel: false, showMaxLabel: false }), splitLine: theme.splitLine },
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

/** Accessible legends use the same geometry and token as the canvas marks. */
export function KindLegend({ items, label, compact = false, singleLine = false }: { singleLine?: boolean; compact?: boolean; items: KindProjection['legend']; label?: string }) {
  return <ul aria-label={label} className={cn(singleLine ? 'contents' : 'flex flex-wrap gap-3 px-4 py-2 text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>{items.map((item, i) => <li key={i} className={cn('flex items-center gap-1', singleLine && 'min-w-0 max-w-full shrink-0')}>
    {item.status ? <ChartStatusLegend statuses={[item.status]} singleLine={singleLine} /> : <><svg aria-hidden width="14" height="14" viewBox="0 0 14 14" opacity={item.opacity} className={singleLine ? 'shrink-0' : undefined}>
      {item.symbol === 'circle' ? <circle cx="7" cy="7" r="5" fill={legendColor(item.color)} /> : item.symbol === 'rect' ? <rect x="2" y="2" width="10" height="10" rx={CHART_MARKS.legendSwatchRadius} fill={legendColor(item.color)} stroke={item.stroke ? token(item.stroke) : undefined} strokeDasharray={item.unknown ? '2 2' : undefined} /> : item.symbol === 'triangle' ? <path d="M7 1 L13 13 L1 13 Z" fill={legendColor(item.color)} /> : item.symbol === 'line' ? <path d="M1 7 H13" stroke={legendColor(item.color)} strokeWidth="2" strokeDasharray={item.dash} /> : <path d="M7 1 L13 7 L7 13 L1 7 Z" fill={legendColor(item.color)} />}
    </svg>{singleLine ? <ChartLegendLabel name={item.label} /> : item.label}</>}
  </li>)}</ul>;
}

function validStats(stats: BoxStats, mode: BoxPlotSpec['whisker']) {
  const { min, q1, median, q3, max, outliers = [], n } = stats;
  const iqr = q3 - q1;
  return [min, q1, median, q3, max, ...outliers].every(Number.isFinite)
    && min <= q1 && q1 <= median && median <= q3 && q3 <= max
    && (n === undefined || (Number.isInteger(n) && n >= 0))
    && (mode !== 'tukey' || (q1 - 1.5 * iqr <= min && max <= q3 + 1.5 * iqr));
}

export function boxPlotData(spec: BoxPlotSpec, lang: Lang, unit: string): KindProjection {
  const unknown = unknownLabel(lang);
  const groups = unique(spec.groups).map(g => {
    if (g.stats && !validStats(g.stats, spec.whisker)) { chartDiagnostic('invalid box statistics; using Unknown'); return { ...g, stats: null }; }
    return g;
  });
  const rows = groups.map(g => ({ key: rowKey('boxPlot', g.id), label: g.label, value: g.stats?.median ?? null, drill: spec.onGroupClick ? () => spec.onGroupClick?.(g.id) : undefined }));
  const text = (v?: number) => v === undefined ? unknown : `${v} ${unit}`;
  const noneLabel = formatText(COMPONENTS_MESSAGES.chartNone, lang);
  const tableValues = groups.map(g => [g.label, ...[g.stats?.min, g.stats?.q1, g.stats?.median, g.stats?.q3, g.stats?.max].map(text), g.stats?.n === undefined ? unknown : String(g.stats.n), g.stats ? (g.stats.outliers ?? []).map(text).join('; ') || noneLabel : unknown]);
  const headers = [formatText(COMPONENTS_MESSAGES.chartGroup, lang), 'Min', 'Q1', formatText(COMPONENTS_MESSAGES.chartMedian, lang), 'Q3', 'Max', 'n', formatText(COMPONENTS_MESSAGES.chartOutliers, lang)];
  const outliers = groups.flatMap((g, i) => (g.stats?.outliers ?? []).map(value => ({ group: i, value })));
  const medians = groups.flatMap((g, group) => g.stats ? [{ group, value: g.stats.median }] : []);
  const unknownGroups = groups.flatMap((g, i) => g.stats ? [] : [i]);
  const marks = (spec.referenceMarks ?? spec.referenceLines?.map<ChartReferenceMark>(line => ({ ...line, type: 'line', axis: 'y' })))?.filter(isFiniteReferenceMark);
  const yReferences = referenceValues(marks, 'y', { bandExtent: 'required' });
  return {
    rows, total: 0, empty: !groups.some(g => g.stats),
    headers, tableValues, wrapColumns: [7],
    csvHeaders: headers.map((header, i) => i > 0 && i !== 6 ? `${header} (${unit})` : header),
    csvValues: groups.map(g => [g.label, ...[g.stats?.min, g.stats?.q1, g.stats?.median, g.stats?.q3, g.stats?.max].map(value => value ?? unknown), g.stats?.n ?? unknown, g.stats ? JSON.stringify(g.stats.outliers ?? []) : unknown]),
    summary: formatText(spec.whisker === 'tukey' ? COMPONENTS_MESSAGES.chartBoxSummaryTukey : COMPONENTS_MESSAGES.chartBoxSummaryMinMax, lang, {
      groups: groups.length,
      unknown: groups.filter(g => !g.stats).length,
      unit,
    }),
    legend: groups.map((g, i) => { const fill = itemAt(fills, i % 4); return { label: g.label, color: g.stats ? fill : 'chart-no-data', stroke: g.stats ? strokeToken(fill) : 'chart-no-data-pattern', unknown: !g.stats, symbol: 'rect' }; }),
    seriesKeys: [rows.map((r, i) => itemAt(groups, i).stats ? r.key : undefined), outliers.map(o => itemAt(rows, o.group).key), medians.map(m => itemAt(rows, m.group).key)],
    option: active => {
      const theme = chartTheme();
      const chosen = new Set(active);
      const bands = referenceBandData(theme, marks);
      return {
        grid: { top: 24, bottom: 24, left: 24, right: 24, containLabel: true },
        tooltip: kindItemTooltip<{ seriesIndex: number; dataIndex: number }>(p => {
          let index: number | undefined = p.dataIndex;
          if (p.seriesIndex === 1) index = outliers[p.dataIndex]?.group;
          else if (p.seriesIndex === 2) index = medians[p.dataIndex]?.group;
          const values = index === undefined ? undefined : tableValues[index];
          return values && tooltipValueSegments(headers, values);
        }),
        xAxis: { type: 'category', data: groups.map(g => g.label), axisLine: theme.axisLine, axisLabel: theme.axisLabel },
        yAxis: [{ type: 'value', name: unit, axisLine: theme.axisLine, axisLabel: valueAxisLabel(theme.axisLabel), splitLine: theme.splitLine,
          ...(yReferences.length ? {
            min: (extent: { min: number }) => Math.min(0, extent.min, ...yReferences),
            max: (extent: { max: number }) => Math.max(0, extent.max, ...yReferences),
          } : {}),
        }, { type: 'value', show: false, min: 0, max: 1 }],
        series: [
          { type: 'boxplot', boxWidth: [24, 24], itemStyle: { borderColor: token(strokeToken(itemAt(fills, 0))) },
            markLine: referenceLineOption(theme, marks),
            ...(bands.length ? { markArea: { silent: true, data: bands } } : {}),
            data: groups.map((g, i) => ({ value: g.stats ? [g.stats.min, g.stats.q1, g.stats.median, g.stats.q3, g.stats.max] : ['-', '-', '-', '-', '-'], itemStyle: { color: token(itemAt(fills, i % 4)), borderColor: token(strokeToken(itemAt(fills, i % 4))), borderWidth: chosen.has(itemAt(rows, i).key) ? 3 : 1.5 } })), // A box is drawn by its outline, so selection thickens it instead of a ring that would hide its colour (#2736).
          },
          { type: 'scatter', symbolSize: 5, data: outliers.map(o => ({ value: [o.group, o.value], itemStyle: { color: token(strokeToken(itemAt(fills, o.group % 4))) } })) },
          // ECharts boxplot draws its median and outline in one path. Overlay an exact-width median in the on-fill token.
          { type: 'scatter', symbol: 'rect', symbolSize: [24, 2], z: 3, itemStyle: { color: token('chart-median-on-fill') }, data: medians.map(({ group, value }) => ({ value: [group, value] })) },
          // A separate hidden 0..1 axis centres text without inventing a box statistic or altering its value axis.
          { type: 'scatter', yAxisIndex: 1, symbolSize: 0, silent: true, tooltip: { show: false },
            label: { show: true, position: 'inside', formatter: unknown, color: theme.axisLabel.color }, data: unknownGroups.map(i => [i, 0.5]) },
        ],
      };
    },
  };
}

export function paretoData(spec: ParetoSpec, lang: Lang, unit: string): KindProjection {
  const source = unique(spec.items).filter(item => {
    if (!Number.isFinite(item.value) || item.value < 0) { chartDiagnostic('negative or non-finite Pareto value dropped'); return false; }
    return true;
  });
  const items = [...source].sort((a, b) => b.value - a.value);
  const total = items.reduce((sum, item) => sum + item.value, 0);
  const options = readCategoryTopN(spec.categoryTopN, spec.reaggregation);
  if (!options && spec.maxItems !== undefined && !Number.isFinite(spec.maxItems)) chartDiagnostic('non-finite Pareto cap; using 10');
  const { maxItems } = spec;
  const cap = Math.max(2, Math.floor(maxItems !== undefined && Number.isFinite(maxItems) ? maxItems : 10));
  const validTarget = spec.cumulativeTarget === undefined || (Number.isFinite(spec.cumulativeTarget) && spec.cumulativeTarget > 0 && spec.cumulativeTarget <= 1);
  if (!validTarget) chartDiagnostic('invalid Pareto target; using 0.8');
  const target = validTarget ? spec.cumulativeTarget ?? 0.8 : 0.8;
  const { kept, remainder } = options ? rankCategories(source, options, item => item.value)
    : splitCategories(items, items.length > cap ? cap - 1 : cap, { other: true });
  const remainderValue = sumCategoryValues(remainder, item => item.value);
  const grouped = remainderValue !== null;
  const label = otherLabel(lang);
  const rows: (ChartRow & { value: number; color: ThemeColorToken })[] = kept.map(item => ({ key: rowKey('pareto', item.id), label: item.label, value: item.value, color: 'chart-series-1', drill: spec.onItemClick ? () => spec.onItemClick?.(item.id) : undefined }));
  if (grouped) rows.push({ key: JSON.stringify(['pareto', 'other', null]), label, value: remainderValue, color: REMAINDER_COLOR, ...(options ? { groupLabel: otherGroupLabel(lang, remainder.length) } : {}) });
  let sum = 0;
  const cumulative = rows.map(row => { sum += row.value; return total ? sum / total * 100 : 0; });
  let originalSum = 0;
  const reached = total ? items.findIndex(item => { originalSum += item.value; return originalSum >= total * target; }) + 1 : 0;
  const tableValues = rows.map((row, i) => [row.groupLabel ?? row.label, `${row.value} ${unit}`, pct(itemAt(cumulative, i))]);
  // Both counts are source items, so «상위 n개» never exceeds the item count; a grouped chart also names its shown rows (#2720).
  const itemCount = grouped
    ? formatText(COMPONENTS_MESSAGES.chartParetoItemsGrouped, lang, { count: items.length, shown: rows.length, other: label })
    : formatText(COMPONENTS_MESSAGES.chartParetoItems, lang, { count: items.length });
  const valueHeader = formatText(COMPONENTS_MESSAGES.chartHeaderValue, lang);
  const cumulativeLabel = formatText(COMPONENTS_MESSAGES.chartCumulativePct, lang);
  return {
    rows, total, empty: total === 0,
    summary: total
      ? formatText(COMPONENTS_MESSAGES.chartParetoSummaryWithTarget, lang, { items: itemCount, total, unit, reached, pct: pct(target * 100) })
      : formatText(COMPONENTS_MESSAGES.chartParetoSummary, lang, { items: itemCount, total, unit }),
    headers: [formatText(COMPONENTS_MESSAGES.chartHeaderName, lang), valueHeader, cumulativeLabel], tableValues,
    csvHeaders: [formatText(COMPONENTS_MESSAGES.chartHeaderName, lang), `${valueHeader} (${unit})`, cumulativeLabel],
    csvValues: rows.map((row, i) => [row.groupLabel ?? row.label, row.value, itemAt(cumulative, i)]),
    legend: [{ label: valueHeader, color: 'chart-series-1', symbol: 'rect' }, ...(grouped ? [{ label, color: REMAINDER_COLOR, symbol: 'rect' } satisfies KindProjection['legend'][number]] : []), { label: cumulativeLabel, color: 'chart-series-2-stroke', symbol: 'line' }],
    seriesKeys: [rows.map(row => row.key), []],
    option: active => {
      const theme = chartTheme();
      const chosen = new Set(active);
      return {
        grid: { top: CHART_MARKS.barAxisNameTop, bottom: 24, left: 24, right: 48, containLabel: true },
        tooltip: kindItemTooltip<{ dataIndex: number }>(p => tableValues[p.dataIndex]),
        xAxis: { type: 'category', data: rows.map(row => row.label), axisLine: theme.axisLine, axisLabel: theme.axisLabel },
        yAxis: [{ type: 'value', min: 0, name: unit, axisLine: { show: false }, axisLabel: valueAxisLabel(theme.axisLabel), splitLine: theme.splitLine }, { type: 'value', min: 0, max: 100, name: '%', position: 'right', axisLine: { show: false }, axisLabel: valueAxisLabel({ ...theme.axisLabel, formatter: '{value}%' }), splitLine: { show: false } }],
        series: [
          { type: 'bar', data: rows.map(row => ({ value: row.value, itemStyle: { color: token(row.color), borderColor: token('chart-selection-outline'), borderWidth: selectionRing(chosen.has(row.key)) } })) },
          { type: 'line', yAxisIndex: 1, data: cumulative, showSymbol: lineSymbolShown(cumulative.length), lineStyle: { color: token('chart-series-2-stroke') }, itemStyle: { color: token('chart-series-2-stroke') },
            ...referenceMarkOptions(theme, [{ type: 'line', axis: 'y', value: target * 100, label: pct(target * 100), kind: 'target' }, ...(spec.referenceMarks ?? [])]) },
        ],
      };
    },
  };
}
