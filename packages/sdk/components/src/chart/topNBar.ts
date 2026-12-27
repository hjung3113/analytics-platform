import { formatText, type Lang } from '@ap/kernel';
import { isThemeColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { COMPONENTS_MESSAGES } from '../messages';
import type { TopNBarSpec } from './AnalysisChart';
import { chartDiagnostic, type ChartRow } from './chartRows';
import { otherGroupLabel, otherLabel, rankCategories, readCategoryTopN, REMAINDER_COLOR, sumCategoryValues } from './categoryTopN';
import { writtenOnce, type KindProjection } from './analysisChartShared';
import { chartTheme, token } from './EChart';
import { kindItemTooltip } from './kindItemTooltip';
import { barRadius, selectionRing } from './chartMarks';
import { chartPrecision, valueWriter } from './chartNumbers';
import type { FitNames, FitValue } from './chartTextLayout';
import { insideLabelStyle, OUTSIDE_VALUE_TEXT, segmentLabelStyle } from './chartValueLabels';
import { referenceMarkOptions, referenceValues } from './referenceMarks';
import { axisEnds } from './valueAxis';
import { rankedUnitAxis, rowValueAxisName, valueWithUnit, withUnit } from './chartUnit';
import { DEFAULT_TICKS, stepAlignedEnds, ticksForSplit, type FittedSplit } from './valueAxisTicks';

/** Top N grid margins, outside the `containLabel` axis labels. */
const GRID = { top: 12, bottom: 12, left: 16, right: 24 } as const;
/** The widest column of row names. */
const ROW_LABEL_WIDTH = 112;

/** Caller aggregates; this projection alone owns ordering, limiting, table and export. */
export function topNData(spec: TopNBarSpec, lang: Lang | boolean, unit: string): KindProjection {
  const resolved: Lang = typeof lang === 'string' ? lang : lang ? 'ko' : 'en';
  const seen = new Set<string>();
  const options = readCategoryTopN(spec.categoryTopN, spec.reaggregation);
  const validN = spec.topN === undefined || (Number.isInteger(spec.topN) && spec.topN >= 1);
  if (!options && !validN) chartDiagnostic('invalid TopN limit; using 8');
  const valid = spec.items.filter(item => {
    if (seen.has(item.id) || !Number.isFinite(item.value) || item.value < 0 || !isThemeColorToken(item.colorToken)) {
      chartDiagnostic('invalid or duplicate TopN item dropped'); return false;
    }
    seen.add(item.id); return true;
  });
  const labels = new Map(valid.map(item => [item.id, item.label]));
  const limit = validN ? spec.topN ?? 8 : 8;
  const { kept: items, remainder } = options ? rankCategories(valid, options, item => item.value)
    : { kept: [...valid].sort((a, b) => b.value - a.value).filter((item, index, ranked) => index < limit || item.value === ranked[0]?.value), remainder: [] };
  const rows: (ChartRow & { value: number; color: ThemeColorToken })[] = items.map(item => ({ key: JSON.stringify(['topNBar', item.id]), label: item.label, value: item.value, color: item.colorToken, drill: spec.onItemClick ? () => spec.onItemClick?.(item.id) : undefined }));
  const remainderValue = sumCategoryValues(remainder, item => item.value);
  if (remainderValue !== null) rows.push({
    key: JSON.stringify(['topNBar', 'other', null]), label: otherLabel(resolved), value: remainderValue,
    color: REMAINDER_COLOR, groupLabel: otherGroupLabel(resolved, remainder.length),
  });
  const legendSeen = new Set<string>();
  const legend = (spec.legend ?? []).filter(entry => {
    if (!isThemeColorToken(entry.colorToken) || !items.some(item => item.colorToken === entry.colorToken) || legendSeen.has(entry.colorToken)) return false;
    legendSeen.add(entry.colorToken); return true;
  }).map(entry => ({ label: entry.label, color: entry.colorToken, symbol: 'rect' }));
  const text = valueWriter(spec.valueFormat, chartPrecision(rows.map(row => row.value)), resolved);
  const valueLabel = (row: typeof rows[number]) => text(row.value);
  const tableValues = writtenOnce(() => rows.map(row => [row.groupLabel ?? row.label, valueLabel(row)]));
  const xReferences = referenceValues(spec.referenceMarks, 'x', { bandExtent: 'required' });
  const headers = [formatText(COMPONENTS_MESSAGES.chartHeaderName, resolved), withUnit(formatText(COMPONENTS_MESSAGES.chartHeaderValue, resolved), unit)];
  const unitAxis = writtenOnce(() => rankedUnitAxis({ unit, left: GRID.left, names: rows.map(row => row.label), min: Math.min(0, ...xReferences) }));
  return {
    rows, total: rows.reduce((n, row) => n + row.value, 0), empty: !rows.length,
    summary: formatText(COMPONENTS_MESSAGES.chartTopNSummary, resolved, { count: rows.length }),
    headers,
    numericColumns: [1],
    get tableValues() { return tableValues(); },
    csvHeaders: headers, csvValues: rows.map(row => [row.groupLabel ?? row.label, row.value]),
    legend, seriesKeys: [rows.map(row => row.key)], labels,
    unitAxes: () => [unitAxis()],
    option: (active, fittedSplit, [unitName = ''] = []) => {
      const theme = chartTheme();
      const insideLabel = (fill: ThemeColorToken) => {
        const style = segmentLabelStyle(fill);
        return insideLabelStyle({ color: token(style.text), chip: style.chip }, token('surface-card'));
      };
      const valueText = (row: typeof rows[number]) => {
        const inside = insideLabel(row.color);
        return { ...inside, fitValue: { text: valueLabel(row), inside, outside: { color: token(OUTSIDE_VALUE_TEXT) } } satisfies FitValue };
      };
      // The tick count fitted to the drawn plot width by `AnalysisChart` (#3467); unmeasured or wide, ECharts' defaults.
      const { axisLabel: fittedLabel, ...fittedTicks } = fittedSplit === undefined || fittedSplit === null ? {} : ticksForSplit(fittedSplit);
      const narrowAxisEnds = xReferences.length && fittedSplit !== undefined && fittedSplit !== null && fittedSplit < DEFAULT_TICKS
        ? stepAlignedEnds(Math.min(0, ...xReferences), Math.max(0, ...rows.map(r => r.value), ...xReferences), fittedSplit)
        : undefined;
      return {
        grid: { ...GRID, containLabel: true },
        tooltip: kindItemTooltip<{ dataIndex: number }>(p => {
          const row = rows[p.dataIndex];
          return row && [row.groupLabel ?? row.label, valueWithUnit(valueLabel(row), unit)];
        }),
        xAxis: { type: 'value', min: 0, ...(unitName ? rowValueAxisName(unitName, unitAxis().startGap) : {}),
          ...(narrowAxisEnds ?? (xReferences.length ? axisEnds(() => Math.min(0, ...xReferences), extent => Math.max(extent.max, ...xReferences), { splitNumber: fittedSplit ?? undefined }) : {})),
          axisLine: { show: false }, axisLabel: { ...theme.axisLabel, ...fittedLabel }, splitLine: theme.splitLine, ...fittedTicks },
        yAxis: { type: 'category', inverse: true, data: rows.map(row => row.label), axisLine: { ...theme.axisLine, onZero: false }, axisLabel: { ...theme.axisLabel, fitNames: { room: ROW_LABEL_WIDTH } satisfies FitNames } },
        series: [{ type: 'bar', sdkMark: 'bar', itemStyle: { borderRadius: barRadius(true, 1) }, ...referenceMarkOptions(theme, spec.referenceMarks),
          label: { show: true, position: 'insideRight', formatter: ({ data }: { data?: { labelText: string } }) => data?.labelText ?? '' },
          data: rows.map(row => ({
            value: row.value, labelText: valueLabel(row), label: valueText(row),
            itemStyle: { color: token(row.color), borderColor: token('chart-selection-outline'), borderWidth: selectionRing(active.includes(row.key)) },
          })) }],
      };
    },
  };
}
