import { formatText, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { seriesColors as fills, rowKey, writtenOnce, type KindProjection } from './analysisChartShared';
import { absentLabel } from './chartApplicability';
import type { BoxPlotSpec, BoxStats } from './AnalysisChart';
import { chartDiagnostic, unique } from './chartRows';
import { chartPrecision, valueText, valueWriter, WHOLE } from './chartNumbers';
import { chartTheme, strokeToken, token } from './EChart';
import { CHART_MARKS, chartAxisFontSize, columnSlotWidth } from './chartMarks';
import { itemAt } from '../itemAt';
import { tooltipValueSegments } from './chartLabelData';
import { kindItemTooltip } from './kindItemTooltip';
import { isFiniteReferenceMark, referenceBandData, referenceLineOption, referenceValues, type ChartReferenceMark } from './referenceMarks';
import { axisName, valueWithUnit, withUnit } from './chartUnit';
import { axisEnds, valueAxisLabel } from './valueAxis';

const GRID_LEFT = 24;
/** The name is centred on the axis: from there it has the margin and the gap before the numbers on its left, and as much on its right. */
const AXIS_NAME_ROOM = 2 * (GRID_LEFT + 8);

function validStats(stats: BoxStats, mode: BoxPlotSpec['whisker']) {
  const { min, q1, median, q3, max, outliers = [], n } = stats;
  const iqr = q3 - q1;
  return [min, q1, median, q3, max, ...outliers].every(Number.isFinite)
    && min <= q1 && q1 <= median && median <= q3 && q3 <= max
    && (n === undefined || (Number.isInteger(n) && n >= 0))
    && (mode !== 'tukey' || (q1 - 1.5 * iqr <= min && max <= q3 + 1.5 * iqr));
}

export function boxPlotData(spec: BoxPlotSpec, lang: Lang, unit: string): KindProjection {
  const unknown = absentLabel('null', lang);
  const groups = unique(spec.groups).map(g => {
    if (g.stats && !validStats(g.stats, spec.whisker)) { chartDiagnostic('invalid box statistics; using Not measured'); return { ...g, stats: null }; }
    return g;
  });
  const rows = groups.map(g => ({ key: rowKey('boxPlot', g.id), label: g.label, value: g.stats?.median ?? null, drill: spec.onGroupClick ? () => spec.onGroupClick?.(g.id) : undefined }));
  const statistics = groups.flatMap(({ stats }) => stats ? [stats.min, stats.q1, stats.median, stats.q3, stats.max, ...(stats.outliers ?? [])] : []);
  const number = valueWriter(spec.valueFormat, chartPrecision(statistics), lang);
  const cell = (v: number) => number(v);
  const reading = (v: number) => valueWithUnit(number(v), unit);
  const noneLabel = formatText(COMPONENTS_MESSAGES.chartNone, lang);
  const rowTexts = (g: typeof groups[number], text: (v: number) => string) => [g.label, ...[g.stats?.min, g.stats?.q1, g.stats?.median, g.stats?.q3, g.stats?.max].map(v => v === undefined ? unknown : text(v)), g.stats?.n === undefined ? unknown : valueText(g.stats.n, WHOLE, lang), g.stats ? (g.stats.outliers ?? []).map(text).join('; ') || noneLabel : unknown];
  const tableValues = writtenOnce(() => groups.map(g => rowTexts(g, cell)));
  const names = [formatText(COMPONENTS_MESSAGES.chartGroup, lang), 'Min', 'Q1', formatText(COMPONENTS_MESSAGES.chartMedian, lang), 'Q3', 'Max', 'n', formatText(COMPONENTS_MESSAGES.chartOutliers, lang)];
  const headers = names.map((name, i) => i > 0 && i !== 6 ? withUnit(name, unit) : name);
  const outliers = groups.flatMap((g, i) => (g.stats?.outliers ?? []).map(value => ({ group: i, value })));
  const medians = groups.flatMap((g, group) => g.stats ? [{ group, value: g.stats.median }] : []);
  const unknownGroups = groups.flatMap((g, i) => g.stats ? [] : [i]);
  const marks = (spec.referenceMarks ?? spec.referenceLines?.map<ChartReferenceMark>(line => ({ ...line, type: 'line', axis: 'y' })))?.filter(isFiniteReferenceMark);
  const yReferences = referenceValues(marks, 'y', { bandExtent: 'required' });
  return {
    rows, total: 0, empty: !groups.some(g => g.stats),
    headers, wrapColumns: [7],
    get tableValues() { return tableValues(); },
    csvHeaders: headers,
    csvValues: groups.map(g => [g.label, ...[g.stats?.min, g.stats?.q1, g.stats?.median, g.stats?.q3, g.stats?.max].map(value => value ?? unknown), g.stats?.n ?? unknown, g.stats ? JSON.stringify(g.stats.outliers ?? []) : unknown]),
    summary: formatText(spec.whisker === 'tukey' ? COMPONENTS_MESSAGES.chartBoxSummaryTukey : COMPONENTS_MESSAGES.chartBoxSummaryMinMax, lang, {
      groups: groups.length,
      unknown: groups.filter(g => !g.stats).length,
    }),
    // The axis names the groups.
    legend: unknownGroups.length ? [{ label: unknown, color: 'chart-no-data', stroke: 'chart-no-data-pattern', unknown: true, symbol: 'rect' }] : [],
    seriesKeys: [rows.map((r, i) => itemAt(groups, i).stats ? r.key : undefined), outliers.map(o => itemAt(rows, o.group).key), medians.map(m => itemAt(rows, m.group).key)],
    unitAxes: () => [{ unit, room: AXIS_NAME_ROOM }],
    option: (active, _split, [unitName = ''] = []) => {
      const theme = chartTheme();
      const chosen = new Set(active);
      const bands = referenceBandData(theme, marks);
      return {
        grid: { top: 24, bottom: 24, left: GRID_LEFT, right: 24, containLabel: true },
        tooltip: kindItemTooltip<{ seriesIndex: number; dataIndex: number }>(p => {
          let index: number | undefined = p.dataIndex;
          if (p.seriesIndex === 1) index = outliers[p.dataIndex]?.group;
          else if (p.seriesIndex === 2) index = medians[p.dataIndex]?.group;
          const group = index === undefined ? undefined : groups[index];
          return group && tooltipValueSegments(names, rowTexts(group, reading));
        }),
        xAxis: { type: 'category', data: groups.map(g => g.label), axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, fitNames: {} } },
        yAxis: [{ type: 'value', ...axisName(unitName), axisLine: theme.axisLine, axisLabel: valueAxisLabel(theme.axisLabel), splitLine: theme.splitLine,
          ...(yReferences.length ? axisEnds(extent => Math.min(0, extent.min, ...yReferences), extent => Math.max(0, extent.max, ...yReferences)) : {}),
        }, { type: 'value', show: false, min: 0, max: 1 }],
        series: [
          { type: 'boxplot', sdkMark: 'boxplot', boxWidth: ['65%', CHART_MARKS.columnMaxWidth], itemStyle: { borderColor: token(strokeToken(itemAt(fills, 0))) },
            markLine: { ...referenceLineOption(theme, marks), fitText: 'reference' },
            ...(bands.length ? { markArea: { silent: true, fitText: 'reference', data: bands } } : {}),
            data: groups.map((g, i) => ({ value: g.stats ? [g.stats.min, g.stats.q1, g.stats.median, g.stats.q3, g.stats.max] : ['-', '-', '-', '-', '-'], itemStyle: { color: token(itemAt(fills, i % 4)), borderColor: token(strokeToken(itemAt(fills, i % 4))), borderWidth: chosen.has(itemAt(rows, i).key) ? 3 : 1.5 } })), // A box is drawn by its outline, so selection thickens it instead of a ring that would hide its colour (#2736).
          },
          { type: 'scatter', symbolSize: 5, data: outliers.map(o => ({ value: [o.group, o.value], itemStyle: { color: token(strokeToken(itemAt(fills, o.group % 4))) } })) },
          // ECharts boxplot draws its median and outline in one path. Overlay an exact-width median in the on-fill token following the slot width.
          { type: 'custom', z: 3, encode: { x: 0, y: 1 }, itemStyle: { color: token('chart-median-on-fill') },
            renderItem: (_params: unknown, api: { value: (dim: number) => unknown; coord: (point: unknown[]) => number[]; size?: (val: number[]) => number[]; visual: (key: string) => string }) => {
              const [cx = NaN, cy = NaN] = api.coord([api.value(0), api.value(1)]);
              const band = Math.abs(api.size?.([1, 0])?.[0] ?? 0);
              const w = band > 0 ? columnSlotWidth(band) : CHART_MARKS.columnMaxWidth;
              return { type: 'rect', shape: { x: cx - w / 2, y: cy - 1, width: w, height: 2 }, style: { fill: api.visual('color') } };
            },
            data: medians.map(({ group, value }) => ({ value: [group, value] })),
          },
          // Dashed cell for «미측정» groups, matching ChartLegendSample paint and the slot's box width (#4560 FIX6).
          ...(unknownGroups.length ? [{
            type: 'custom' as const, yAxisIndex: 1, z: 2, silent: true, animation: false, clip: true, tooltip: { show: false },
            renderItem: (params: { coordSys?: { height?: number } }, api: { value: (dim: number) => unknown; coord: (point: unknown[]) => number[]; size?: (val: number[]) => number[] }) => {
              const [cx = NaN, cy = NaN] = api.coord([api.value(0), api.value(1)]);
              if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
              const band = Math.abs(api.size?.([1, 0])?.[0] ?? 0);
              const w = band > 0 ? columnSlotWidth(band) : CHART_MARKS.columnMaxWidth;
              const plotH = params.coordSys?.height ?? CHART_MARKS.nullBoxDepth;
              const fontSize = chartAxisFontSize();
              const h = Math.min(Math.max(CHART_MARKS.barMinLength, plotH - 2), Math.max(CHART_MARKS.nullBoxDepth, fontSize + 10));
              const insetX = w >= 1 ? 0.5 : w / 2;
              const insetY = h >= 1 ? 0.5 : h / 2;
              return {
                type: 'rect', silent: true, extra: { boxNullCell: true },
                shape: { x: cx - w / 2 + insetX, y: cy - h / 2 + insetY, width: Math.max(0, w - 2 * insetX), height: Math.max(0, h - 2 * insetY), r: CHART_MARKS.legendSwatchRadius },
                style: { fill: token('chart-no-data'), stroke: token('chart-no-data-pattern'), lineWidth: 1, lineDash: [...CHART_MARKS.nullBoxDash] },
              };
            },
            data: unknownGroups.map(i => [i, 0.5]),
          }] : []),
          // A separate hidden 0..1 axis centres text without inventing a box statistic or altering its value axis.
          { type: 'scatter', yAxisIndex: 1, symbolSize: 0, silent: true, tooltip: { show: false }, fitText: 'caption',
            label: { show: true, position: 'inside', formatter: unknown, color: theme.axisLabel.color }, data: unknownGroups.map(i => [i, 0.5]) },
        ],
      };
    },
  };
}
