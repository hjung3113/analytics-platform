import { formatText, type Lang } from '@ap/kernel';
import type { ThemeColorToken } from '@ap/ui/theme';
import { COMPONENTS_MESSAGES } from '../messages';
import { rowKey, writtenOnce, type KindProjection } from './analysisChartShared';
import { chartPrecision, percentOf, referenceText, roundingShows, shareNumber, sharePrecision, valueWriter } from './chartNumbers';
import type { ParetoSpec } from './AnalysisChart';
import { chartDiagnostic, unique, type ChartRow } from './chartRows';
import { otherGroupLabel, otherLabel, rankCategories, readCategoryTopN, REMAINDER_COLOR, splitCategories, sumCategoryValues } from './categoryTopN';
import { chartTheme, token } from './EChart';
import { CHART_MARKS, lineSymbolShown, selectionRing } from './chartMarks';
import { itemAt } from '../itemAt';
import { kindItemTooltip } from './kindItemTooltip';
import { referenceMarkOptions } from './referenceMarks';
import { GRID_TOP } from './analysisChartGeometry';
import { axisName, valueWithUnit, withUnit } from './chartUnit';
import { valueAxisLabel } from './valueAxis';
import { alignedAxisScale, DEFAULT_TICKS } from './valueAxisTicks';

const GRID_LEFT = 24;
const PARETO_RIGHT_TICKS = [0, 20, 40, 60, 80, 100].map(value => ({ formattedLabel: `${value}%`, tick: { value } }));
/** The name is centred on the axis: from there it has the margin and the gap before the numbers on its left, and as much on its right. */
const AXIS_NAME_ROOM = 2 * (GRID_LEFT + 8);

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
  // The whole is reached at the last positive row, and never while a positive item is left out. The running share itself stays raw.
  const shown = new Set([...kept, ...remainder]);
  const omits = items.some(item => item.value > 0 && !shown.has(item));
  const lastPositive = rows.reduce((last, row, i) => row.value > 0 ? i : last, rows.length);
  const isWhole = (i: number) => !omits && i >= lastPositive;
  let originalSum = 0;
  const reached = total ? items.findIndex(item => { originalSum += item.value; return originalSum >= total * target; }) + 1 : 0;
  const values = rows.map(row => row.value);
  const precision = chartPrecision([...values, total]);
  const text = valueWriter(spec.valueFormat, precision, lang);
  const shares = sharePrecision(cumulative.filter((_, i) => !isWhole(i)));
  const targetText = `${referenceText(percentOf(target), lang)}%`;
  // The column header says the unit of a cell; a reading says it on the value.
  const rowTexts = (row: typeof rows[number], i: number, as: 'cells' | 'reading') => {
    const [value, cumulated] = [text(row.value), shareNumber(itemAt(cumulative, i), shares, lang, isWhole(i))];
    return [row.groupLabel ?? row.label, ...(as === 'cells' ? [value, cumulated] : [valueWithUnit(value, unit), `${cumulated}%`])];
  };
  const tableValues = writtenOnce(() => rows.map((row, i) => rowTexts(row, i, 'cells')));
  // Both counts are source items, so «상위 n개» never exceeds the item count; a grouped chart also names its shown rows (#2720).
  const itemCount = grouped
    ? formatText(COMPONENTS_MESSAGES.chartParetoItemsGrouped, lang, { count: items.length, shown: rows.length, other: label })
    : formatText(COMPONENTS_MESSAGES.chartParetoItems, lang, { count: items.length });
  const valueHeader = formatText(COMPONENTS_MESSAGES.chartHeaderValue, lang);
  const cumulativeLabel = formatText(COMPONENTS_MESSAGES.chartCumulativePct, lang);
  const headers = [formatText(COMPONENTS_MESSAGES.chartHeaderName, lang), withUnit(valueHeader, unit), cumulativeLabel];
  return {
    rows, total, empty: total === 0,
    // A menu format's digits are unknown here, so only the chart's own digits can be checked.
    tableRounds: !spec.valueFormat && !omits && roundingShows(values, total, precision, { madeBy: 'chart' }),
    summary: total
      ? formatText(COMPONENTS_MESSAGES.chartParetoSummaryWithTarget, lang, { items: itemCount, total: valueWithUnit(text(total), unit), reached, pct: targetText })
      : formatText(COMPONENTS_MESSAGES.chartParetoSummary, lang, { items: itemCount, total: valueWithUnit(text(total), unit) }),
    headers,
    get tableValues() { return tableValues(); },
    csvHeaders: headers,
    csvValues: rows.map((row, i) => [row.groupLabel ?? row.label, row.value, itemAt(cumulative, i)]),
    legend: [{ label: valueHeader, color: 'chart-series-1', symbol: 'rect' }, ...(grouped ? [{ label, color: REMAINDER_COLOR, symbol: 'rect' } satisfies KindProjection['legend'][number]] : []), { label: cumulativeLabel, color: 'chart-series-2-stroke', symbol: 'line' }],
    seriesKeys: [rows.map(row => row.key), []],
    unitAxes: () => [{ unit, room: AXIS_NAME_ROOM }],
    option: (active, _split, [unitName = ''] = []) => {
      const theme = chartTheme();
      const chosen = new Set(active);
      let maxBar = 0;
      let allInteger = values.length > 0;
      for (const v of values) {
        if (v > maxBar) maxBar = v;
        if (allInteger && !Number.isInteger(v)) allInteger = false;
      }
      const leftScale = alignedAxisScale(0, maxBar, DEFAULT_TICKS, { integer: allInteger });
      return {
        grid: { top: unitName ? CHART_MARKS.barAxisNameTop : GRID_TOP, bottom: 24, left: GRID_LEFT, right: 48, containLabel: true },
        tooltip: kindItemTooltip<{ dataIndex: number }>(p => {
          const row = rows[p.dataIndex];
          return row && rowTexts(row, p.dataIndex, 'reading');
        }),
        xAxis: { type: 'category', data: rows.map(row => row.label), axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, fitNames: {} } },
        yAxis: [
          { type: 'value', ...leftScale, ...axisName(unitName), axisLine: { show: false }, axisLabel: valueAxisLabel(theme.axisLabel), splitLine: theme.splitLine },
          { type: 'value', min: 0, max: 100, interval: 20, position: 'right', axisLine: { show: false }, axisLabel: valueAxisLabel({ ...theme.axisLabel, formatter: '{value}%' }), splitLine: { show: false } },
        ],
        series: [
          { type: 'bar', barMaxWidth: CHART_MARKS.columnMaxWidth, data: rows.map(row => ({ value: row.value, itemStyle: { color: token(row.color), borderColor: token('chart-selection-outline'), borderWidth: selectionRing(chosen.has(row.key)) } })) },
          { type: 'line', yAxisIndex: 1, data: cumulative, showSymbol: lineSymbolShown(cumulative.length), lineStyle: { color: token('chart-series-2-stroke') }, itemStyle: { color: token('chart-series-2-stroke') },
            ...referenceMarkOptions(theme, [{ type: 'line', axis: 'y', value: target * 100, label: targetText, kind: 'target' }, ...(spec.referenceMarks ?? [])], { axisTicks: PARETO_RIGHT_TICKS }) },
        ],
      };
    },
  };
}
