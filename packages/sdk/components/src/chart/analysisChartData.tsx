import { formatText, type Lang } from '@ap/kernel';
import type { Reaggregation } from '@ap/contracts';
import { COMPONENTS_MESSAGES } from '../messages';
import { topNData } from './topNBar';
import { histogramData } from './histogram';
import { seriesColors, unknownLabel, type KindProjection } from './analysisChartShared';
import { scatterData } from './scatterOption';
import { boxPlotData } from './boxPlotOption';
import { paretoData } from './paretoOption';
import type { ThemeColorToken } from '@ap/ui/theme';
import { statusLabel, type ChartStatus } from './chartStatus';
import type { CategoryChartSpec } from './AnalysisChart';
import type { HeatmapCell, HeatmapSpec } from './heatmapOption';
import { categoryOtherBlocked, otherGroupLabel, otherLabel, rankCategories, REMAINDER_COLOR, splitCategories, sumCategoryValues, validCategoryTopN, type CategoryTopN } from './categoryTopN';

export type ChartRow = { groupLabel?: string; status?: ChartStatus; reading?: HeatmapCell['reading']; categoryLabel?: string; key: string; label: string; value: number | null; x?: string; y?: string; share?: number; color?: ThemeColorToken; drill?: () => void; markSelectable?: boolean };
export const cellKey = (x: string, y: string) => JSON.stringify([x, y]);
export function chartDiagnostic(message: string) { if (process.env.NODE_ENV !== 'production') console.error(`AnalysisChart: ${message}`); }
export function unique<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter(item => {
    if (seen.has(item.id)) { chartDiagnostic('duplicate ID dropped'); return false; }
    seen.add(item.id); return true;
  });
}

export const heatmapNullLabel = (spec: HeatmapSpec, lang: Lang) => spec.nullLabel ?? formatText(COMPONENTS_MESSAGES.chartHeatmapNotMeasured, lang);

/** The reading adds facts beyond the category and the visible status, which keep their existing wording and glyph. */
export function heatmapReadingDetail({ reading, status, categoryLabel }: ChartRow, { categoryShown = true } = {}): string | undefined {
  if (!reading) return undefined;
  const label = reading.label === status?.label || (categoryShown && reading.label === categoryLabel) ? undefined : reading.label;
  const reason = reading.reason === status?.reason ? undefined : reading.reason;
  return label ? statusLabel({ label, reason }) : reason;
}

/** A displayed category can supply the judgment in the table and selection summary. */
export function heatmapVisibleReading(row: ChartRow, { categoryShown = true } = {}) {
  const { categoryLabel, reading, status } = row;
  if (!categoryShown || categoryLabel === undefined || !reading?.categoryCoversLabel) return { status, detail: heatmapReadingDetail(row, { categoryShown }) };
  if (status?.label === reading.label) {
    const detail = [status.reason, reading.reason === status.reason ? undefined : reading.reason].filter(Boolean).join(' · ');
    return { status: undefined, detail };
  }
  return { status, detail: reading.reason === status?.reason ? undefined : reading.reason };
}

export const chartColors = {
  seq0: 'chart-heat-seq-0', seq1: 'chart-heat-seq-1', seq2: 'chart-heat-seq-2', seq3: 'chart-heat-seq-3', seq4: 'chart-heat-seq-4',
  div0: 'chart-heat-div-0', div1: 'chart-heat-div-1', div2: 'chart-heat-div-2', div3: 'chart-heat-div-3', div4: 'chart-heat-div-4',
  good: 'chart-status-good', warn: 'chart-status-warn', critical: 'chart-status-critical',
  unknown: 'chart-no-data', pattern: 'chart-no-data-pattern', selection: 'chart-selection-outline',
  series1: 'chart-series-1', series2: 'chart-series-2', series3: 'chart-series-3', series4: 'chart-series-4', remainder: REMAINDER_COLOR,
} as const satisfies Record<string, ThemeColorToken>;

export function readCategoryTopN(options: CategoryTopN | undefined, reaggregation: Reaggregation | undefined) {
  if (!options) return undefined;
  if (!validCategoryTopN(options)) {
    chartDiagnostic('categoryTopN.count must be a positive safe integer; ignored');
    return undefined;
  }
  return categoryOtherBlocked(options, reaggregation) ? { ...options, other: false } : options;
}

const donutSeriesColors = [...seriesColors, 'chart-series-5'] as const;

/** One projection for plot, table, selection and CSV. Synthetic aggregate rows never invent drill IDs. */
export function chartData(spec: CategoryChartSpec, lang: Lang, unit = ''): { cells: HeatmapCell[]; rows: ChartRow[]; total: number; extended?: KindProjection } {
  if (spec.kind === 'histogram') { const extended = histogramData(spec, lang); return { cells: [], rows: extended.rows, total: extended.total, extended }; }
  if (spec.kind === 'topNBar') { const extended = topNData(spec, lang, unit); return { cells: [], rows: extended.rows, total: extended.total, extended }; }
  if (spec.kind === 'scatter') { const extended = scatterData(spec, lang, unit); return { cells: [], rows: extended.rows, total: extended.total, extended }; }
  if (spec.kind === 'boxPlot') { const extended = boxPlotData(spec, lang, unit); return { cells: [], rows: extended.rows, total: extended.total, extended }; }
  if (spec.kind === 'pareto') { const extended = paretoData(spec, lang, unit); return { cells: [], rows: extended.rows, total: extended.total, extended }; }
  if (spec.kind === 'heatmap') {
    const seen = new Set<string>();
    const cells = spec.cells.filter(cell => {
      const key = cellKey(cell.x, cell.y);
      if (!spec.xLabels.includes(cell.x) || !spec.yLabels.includes(cell.y) || seen.has(key) || (cell.value !== null && !Number.isFinite(cell.value))) {
        chartDiagnostic('invalid, duplicate or out-of-axis cell ignored'); return false;
      }
      seen.add(key); return true;
    });
    const categories = spec.categories === undefined ? undefined : new Map(spec.categories.map(category => [category.id, formatText(category.label, lang)]));
    const nullLabel = heatmapNullLabel(spec, lang);
    return { cells, total: 0, rows: cells.map(c => {
      const categoryLabel = categories && ((c.category === undefined ? undefined : categories.get(c.category)) ?? unknownLabel(lang));
      const label = [c.y, c.x, categoryLabel, c.value === null ? nullLabel : undefined].filter(part => part !== undefined).join(' · ');
      return { key: cellKey(c.x, c.y), label, ...(categoryLabel === undefined ? {} : { categoryLabel }), x: c.x, y: c.y, value: c.value, ...(c.status && { status: c.status }), ...(c.reading && { reading: c.reading }), drill: c.actionable !== false && spec.onCellClick ? () => spec.onCellClick?.(c.x, c.y) : undefined, ...(c.markSelectable === false && { markSelectable: false }) };
    }) };
  }
  const seen = new Set<string>();
  const slices = spec.slices.filter(slice => {
    if (slice.value < 0 || !Number.isFinite(slice.value) || seen.has(slice.id)) { chartDiagnostic('negative, non-finite or duplicate slice dropped'); return false; }
    seen.add(slice.id); return true;
  });
  const sum = slices.reduce((n, slice) => n + slice.value, 0);
  if (spec.total !== undefined && (!Number.isFinite(spec.total) || spec.total < sum)) chartDiagnostic('total is below sum or non-finite; using sum');
  const total = spec.total !== undefined && Number.isFinite(spec.total) ? Math.max(sum, spec.total) : sum;
  const options = readCategoryTopN(spec.categoryTopN, spec.reaggregation);
  const { maxSlices } = spec;
  const max = Math.max(2, Math.min(5, maxSlices !== undefined && Number.isFinite(maxSlices) ? Math.floor(maxSlices) : 5));
  // Legacy donut sorts only when grouping is needed.
  const { kept, remainder } = options ? rankCategories(slices, options, slice => slice.value)
    : slices.length > max ? splitCategories([...slices].sort((a, b) => b.value - a.value), max - 1, { other: true })
    : { kept: slices, remainder: [] };
  const unclassified = total - sum;
  let colorIndex = 0;
  const rows: ChartRow[] = kept.map(slice => ({
    key: JSON.stringify(['slice', slice.id]), label: slice.label, value: slice.value,
    color: slice.color ?? donutSeriesColors[colorIndex++ % donutSeriesColors.length],
    share: total ? slice.value / total * 100 : 0,
    drill: spec.onSliceClick ? () => spec.onSliceClick?.(slice.id) : undefined,
  }));
  const remainderValue = sumCategoryValues(remainder, slice => slice.value);
  const other = remainderValue === null ? undefined : {
    key: 'other', label: otherLabel(lang), value: remainderValue, share: total ? remainderValue / total * 100 : 0,
    color: chartColors.remainder, ...(options ? { groupLabel: otherGroupLabel(lang, remainder.length) } : {}),
  };
  if (other && !options) rows.push(other);
  if (unclassified > 0) rows.push({ key: 'unclassified', label: formatText(COMPONENTS_MESSAGES.chartUnclassified, lang), value: unclassified, share: unclassified / total * 100, color: chartColors.unknown });
  if (other && options) rows.push(other);
  return { cells: [], rows, total };
}
