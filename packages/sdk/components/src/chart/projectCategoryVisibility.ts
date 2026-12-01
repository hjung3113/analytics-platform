import type { Lang } from '@ap/kernel';
import type { AnalysisChartHorizontalOptions, ChartSeries } from './AnalysisChartFrame';
import { projectStackShares } from './analysisChartGeometry';
import { projectCategoryBars, type CategoryTopN } from './categoryTopN';
import { emptyCategoryKeys, emptyCategoryLabels, withoutCategories } from './chartEmptyCategories';
import { resolveRowTotals, type ValueLabels } from './chartValueLabels';

type CategoryVisibilityInput = {
  xType: 'category' | 'time';
  horizontal: boolean;
  lang: Lang;
  sourcePoints?: ChartSeries['points'];
  /** For a time stack, the series have already been aligned by the Frame. */
  visibleSeries: ChartSeries[];
  categoryTopN?: CategoryTopN;
  hideEmptyCategories: boolean;
  emptyCategoryLabel?: string;
  wantsShares: boolean;
  stacked: boolean | undefined;
  wantsStartAlign: boolean;
  categoryValueMarks?: AnalysisChartHorizontalOptions['categoryValueMarks'];
  valueLabels?: ValueLabels;
  mayClientSum: boolean;
  allShown: boolean;
  serverTotals?: ReadonlyMap<string, number | null>;
};

/** The table and CSV keep the Top N rows. Only the plot then drops empty rows. */
export function projectCategoryVisibility(input: CategoryVisibilityInput) {
  const { xType, horizontal, visibleSeries, wantsShares, stacked, mayClientSum, allShown, serverTotals } = input;
  const projection = xType === 'category'
    ? projectCategoryBars([...new Set(input.sourcePoints?.map(([x]) => x))], visibleSeries, input.categoryTopN, input.lang)
    : undefined;
  const { categories, realCategories, displayed: rawSeries, other } = projection
    ?? { categories: [], realCategories: [], displayed: visibleSeries, other: undefined };
  const emptyKeys = input.hideEmptyCategories ? emptyCategoryKeys(categories, rawSeries) : [];
  const hiddenCategories = emptyKeys.length ? new Set(emptyKeys) : undefined;
  const rawPlotSeries = hiddenCategories ? withoutCategories(rawSeries, hiddenCategories) : rawSeries;
  const plotCategories = hiddenCategories ? categories.filter(x => !hiddenCategories.has(x)) : categories;
  const plotRealCategories = hiddenCategories ? realCategories.filter(x => !hiddenCategories.has(x)) : realCategories;
  const plotOther = other && !hiddenCategories?.has(other.key) ? other : undefined;

  // Keep the raw point value for selection and extrema, and exclude the synthetic Other point.
  const realSeries = plotOther ? rawPlotSeries.map(s => ({ ...s, points: s.points.slice(0, -1) })) : rawPlotSeries;
  const shares = wantsShares ? projectStackShares(rawSeries) : undefined;
  const percent = shares?.kind === 'shares';
  const negativeShares = shares?.kind === 'negative';
  const tableSeries = percent ? shares.displayed : rawSeries;
  let plotSeries = rawPlotSeries;
  if (percent) plotSeries = hiddenCategories ? withoutCategories(tableSeries, hiddenCategories) : tableSeries;

  const startAlign = !percent && !negativeShares && horizontal && !!stacked && input.wantsStartAlign && rawPlotSeries.length >= 2;
  const markDeclaration = !percent && horizontal && xType === 'category' && !startAlign && rawPlotSeries.length > 0
    ? input.categoryValueMarks : undefined;
  let tableMarks: { label: string; byCategory: Map<string, number> } | undefined;
  if (markDeclaration) {
    const byCategory = new Map<string, number>();
    for (const category of categories) {
      const value = markDeclaration.byCategory.get(category);
      if (value != null && Number.isFinite(value)) byCategory.set(category, value);
    }
    tableMarks = { label: markDeclaration.label, byCategory };
  }
  let plotMarks = tableMarks;
  if (hiddenCategories && tableMarks) {
    const byCategory = withoutCategoryKeys(tableMarks.byCategory, hiddenCategories);
    plotMarks = byCategory.size ? { label: tableMarks.label, byCategory } : undefined;
  }

  // Percent stacks can label segments, while raw stacks can also show totals.
  let valueLabels = horizontal && stacked ? input.valueLabels : undefined;
  if (percent && valueLabels === 'total') valueLabels = undefined;
  if (percent && valueLabels === 'both') valueLabels = 'segment';
  const wantsTotal = valueLabels === 'total' || valueLabels === 'both';
  const totals = wantsTotal ? resolveRowTotals({ displayed: rawSeries, categories, mayClientSum, allShown, serverTotals }) : undefined;
  const plotTotals = hiddenCategories && totals ? withoutCategoryKeys(totals, hiddenCategories) : totals;
  const emptyCategoryLabel = horizontal && !input.hideEmptyCategories ? input.emptyCategoryLabel : undefined;
  const emptyLabels = emptyCategoryLabels({ horizontal, xType, categories, displayed: rawSeries, emptyCategoryLabel });

  return {
    table: { categories, series: tableSeries, other, categoryValueMarks: tableMarks, totals, wantsTotal, emptyLabels },
    plot: {
      categories: plotCategories, realCategories: plotRealCategories, rawSeries: rawPlotSeries, realSeries, series: plotSeries,
      other: plotOther, hiddenCategories, percent, negativeShares, categoryValueMarks: plotMarks, totals: plotTotals,
      startAlign, valueLabels, emptyCategoryLabel,
      // The selected row can change independently of the series and category projection.
      activeCategory: (category: string | null | undefined) =>
        horizontal && (category == null || !hiddenCategories?.has(category)) ? category : undefined,
    },
  };
}

function withoutCategoryKeys<T>(values: ReadonlyMap<string, T>, excluded: ReadonlySet<string>) {
  return new Map([...values].filter(([key]) => !excluded.has(key)));
}
