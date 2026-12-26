import { useMemo } from 'react';
import type { Lang } from '@ap/kernel';
import type { AnalysisChartHorizontalOptions, ChartSeries } from './AnalysisChartFrame';
import { projectStackShares } from './analysisChartGeometry';
import { projectCategoryBars, type CategoryTopN } from './categoryTopN';
import type { ProjectedSeries } from './chartApplicability';
import { emptyCategoryKeys, emptyCategoryLabels, withoutCategories } from './chartEmptyCategories';
import { resolveRowTotals, type ValueLabels } from './chartValueLabels';

type CategoryRowsInput = {
  xType: 'category' | 'time';
  lang: Lang;
  sourcePoints?: ChartSeries['points'];
  /** For a time stack, the series have already been aligned by the Frame. */
  visibleSeries: ChartSeries[];
  categoryTopN?: CategoryTopN;
};

type CategoryVisibilityInput = CategoryRowsInput & {
  horizontal: boolean;
  hideEmptyCategories: boolean;
  emptyCategoryLabel?: string;
  wantsShares: boolean;
  stacked: boolean | undefined;
  wantsStartAlign: boolean;
  categoryValueMarks?: AnalysisChartHorizontalOptions['categoryValueMarks'];
  rowLabels?: AnalysisChartHorizontalOptions['rowLabels'];
  valueLabels?: ValueLabels;
  mayClientSum: boolean;
  allShown: boolean;
  serverTotals?: ReadonlyMap<string, number | null>;
};

function projectCategoryRows({ xType, lang, sourcePoints, visibleSeries, categoryTopN }: CategoryRowsInput) {
  if (xType === 'category') {
    return projectCategoryBars([...new Set(sourcePoints?.map(([x]) => x))], visibleSeries, categoryTopN, lang);
  }
  const displayed: ProjectedSeries[] = visibleSeries;
  return { categories: [], realCategories: [], displayed, other: undefined };
}

type CategoryRows = ReturnType<typeof projectCategoryRows>;

function normalizeCategoryRows({ displayed }: CategoryRows, { wantsShares }: { wantsShares: boolean }) {
  const shares = wantsShares ? projectStackShares(displayed) : undefined;
  return {
    tableSeries: shares?.kind === 'shares' ? shares.displayed : displayed,
    percent: shares?.kind === 'shares',
    negativeShares: shares?.kind === 'negative',
  };
}

function projectPlotRows(
  { categories, realCategories, displayed, other }: CategoryRows,
  { tableSeries, percent, negativeShares }: ReturnType<typeof normalizeCategoryRows>,
  { hideEmptyCategories, horizontal }: Pick<CategoryVisibilityInput, 'hideEmptyCategories' | 'horizontal'>,
) {
  // Emptiness is determined from the raw Top N values, even for a percent stack.
  const emptyKeys = hideEmptyCategories ? emptyCategoryKeys(categories, displayed) : [];
  const hiddenCategories = emptyKeys.length ? new Set(emptyKeys) : undefined;
  const rawSeries = hiddenCategories ? withoutCategories(displayed, hiddenCategories) : displayed;
  const plotOther = other && !hiddenCategories?.has(other.key) ? other : undefined;
  // Keep the raw point value for selection and extrema, and exclude the synthetic Other point.
  const realSeries = plotOther ? rawSeries.map(s => ({ ...s, points: s.points.slice(0, -1) })) : rawSeries;
  let series = rawSeries;
  if (percent) series = hiddenCategories ? withoutCategories(tableSeries, hiddenCategories) : tableSeries;

  return {
    categories: hiddenCategories ? categories.filter(x => !hiddenCategories.has(x)) : categories,
    realCategories: hiddenCategories ? realCategories.filter(x => !hiddenCategories.has(x)) : realCategories,
    rawSeries, realSeries, series, other: plotOther, hiddenCategories, percent, negativeShares,
    activeCategory: (category: string | null | undefined) =>
      horizontal && (category == null || !hiddenCategories?.has(category)) ? category : undefined,
  };
}

type PlotRows = ReturnType<typeof projectPlotRows>;

function resolveCategoryPresentation(
  { percent, negativeShares, rawSeries }: PlotRows,
  { xType, horizontal, stacked, wantsStartAlign, categoryValueMarks, rowLabels, valueLabels, hideEmptyCategories, emptyCategoryLabel }: CategoryVisibilityInput,
) {
  const startAlign = !percent && !negativeShares && horizontal && !!stacked && wantsStartAlign && rawSeries.length >= 2;
  const markDeclaration = !percent && horizontal && xType === 'category' && !startAlign && rawSeries.length > 0
    ? categoryValueMarks : undefined;

  // Percent stacks can label segments, while raw stacks can also show totals.
  let labels = horizontal && stacked ? valueLabels : undefined;
  if (percent && labels === 'total') labels = undefined;
  if (percent && labels === 'both') labels = 'segment';
  const wantsTotal = labels === 'total' || labels === 'both';
  return {
    startAlign, markDeclaration, valueLabels: labels, wantsTotal,
    rowLabelDeclaration: horizontal && xType === 'category' && !wantsTotal ? rowLabels : undefined,
    emptyCategoryLabel: horizontal && !hideEmptyCategories ? emptyCategoryLabel : undefined,
  };
}

export type ProjectedRowLabels = { name: string; byCategory: ReadonlyMap<string, string> };

function projectRowLabels(
  realCategories: CategoryRows['realCategories'],
  hiddenCategories: PlotRows['hiddenCategories'],
  declaration: CategoryVisibilityInput['rowLabels'],
) {
  if (!declaration) return;
  const byCategory = new Map<string, string>();
  for (const category of realCategories) {
    const text = declaration.text(category);
    if (text !== undefined) byCategory.set(category, text);
  }
  const table: ProjectedRowLabels = { name: declaration.name, byCategory };
  if (!hiddenCategories) return { table, plot: table };
  return { table, plot: { ...table, byCategory: withoutCategoryKeys(byCategory, hiddenCategories) } };
}

function projectCategoryMarks(
  categories: CategoryRows['categories'],
  hiddenCategories: PlotRows['hiddenCategories'],
  declaration: CategoryVisibilityInput['categoryValueMarks'],
) {
  if (!declaration) return;
  const byCategory = new Map<string, number>();
  for (const category of categories) {
    const value = declaration.byCategory.get(category);
    if (value != null && Number.isFinite(value)) byCategory.set(category, value);
  }
  const table = { label: declaration.label, byCategory };
  if (!hiddenCategories) return { table, plot: table };
  const visibleMarks = withoutCategoryKeys(byCategory, hiddenCategories);
  return { table, plot: visibleMarks.size ? { label: declaration.label, byCategory: visibleMarks } : undefined };
}

function projectCategoryTotals(
  { categories, displayed }: CategoryRows,
  hiddenCategories: PlotRows['hiddenCategories'],
  { wantsTotal, mayClientSum, allShown, serverTotals }: Pick<CategoryVisibilityInput, 'mayClientSum' | 'allShown' | 'serverTotals'> & { wantsTotal: boolean },
) {
  if (!wantsTotal) return;
  const table = resolveRowTotals({ displayed, categories, mayClientSum, allShown, serverTotals });
  return { table, plot: hiddenCategories && table ? withoutCategoryKeys(table, hiddenCategories) : table };
}

function withoutCategoryKeys<T>(values: ReadonlyMap<string, T>, excluded: ReadonlySet<string>) {
  return new Map([...values].filter(([key]) => !excluded.has(key)));
}

function categoryVisibilityResult(
  { categories, displayed, other }: CategoryRows,
  series: ChartSeries[],
  plotRows: PlotRows,
  { startAlign, valueLabels, wantsTotal, emptyCategoryLabel }: ReturnType<typeof resolveCategoryPresentation>,
  marks: ReturnType<typeof projectCategoryMarks>,
  rowLabels: ReturnType<typeof projectRowLabels>,
  totals: ReturnType<typeof projectCategoryTotals>,
  emptyLabels: ReturnType<typeof emptyCategoryLabels>,
) {
  return {
    table: { categories, series, rawSeries: displayed, other, categoryValueMarks: marks?.table, rowLabels: rowLabels?.table, totals: totals?.table, wantsTotal, emptyLabels },
    plot: { ...plotRows, categoryValueMarks: marks?.plot, rowLabels: rowLabels?.plot, totals: totals?.plot, startAlign, valueLabels, emptyCategoryLabel },
  };
}

/** The table and CSV keep the Top N rows. Only the plot then drops empty rows. */
export function projectCategoryVisibility(input: CategoryVisibilityInput) {
  const rows = projectCategoryRows(input);
  const shares = normalizeCategoryRows(rows, input);
  const plot = projectPlotRows(rows, shares, input);
  const presentation = resolveCategoryPresentation(plot, input);
  const { categories, displayed } = rows;
  const { hiddenCategories } = plot;
  const marks = projectCategoryMarks(categories, hiddenCategories, presentation.markDeclaration);
  const rowLabels = projectRowLabels(rows.realCategories, hiddenCategories, presentation.rowLabelDeclaration);
  const totals = projectCategoryTotals(rows, hiddenCategories, { ...input, wantsTotal: presentation.wantsTotal });
  const emptyLabels = emptyCategoryLabels({
    horizontal: input.horizontal, xType: input.xType, categories, displayed, emptyCategoryLabel: presentation.emptyCategoryLabel,
  });
  return categoryVisibilityResult(rows, shares.tableSeries, plot, presentation, marks, rowLabels, totals, emptyLabels);
}

export function useCategoryVisibility(input: CategoryVisibilityInput) {
  const { xType, lang, sourcePoints, visibleSeries, categoryTopN, wantsShares, hideEmptyCategories, horizontal, mayClientSum, allShown, serverTotals } = input;
  const rows = useMemo(() => projectCategoryRows({ xType, lang, sourcePoints, visibleSeries, categoryTopN }),
    [xType, lang, sourcePoints, visibleSeries, categoryTopN]);
  const shares = useMemo(() => normalizeCategoryRows(rows, { wantsShares }), [rows, wantsShares]);
  const plot = useMemo(() => projectPlotRows(rows, shares, { hideEmptyCategories, horizontal }),
    [rows, shares, hideEmptyCategories, horizontal]);

  const presentation = resolveCategoryPresentation(plot, input);
  const { categories, displayed, realCategories } = rows;
  const { hiddenCategories } = plot;
  const { markDeclaration, rowLabelDeclaration, wantsTotal, emptyCategoryLabel } = presentation;
  const marks = useMemo(() => projectCategoryMarks(categories, hiddenCategories, markDeclaration),
    [categories, hiddenCategories, markDeclaration]);
  const rowLabels = useMemo(() => projectRowLabels(realCategories, hiddenCategories, rowLabelDeclaration),
    [realCategories, hiddenCategories, rowLabelDeclaration]);
  const totals = useMemo(() => projectCategoryTotals(rows, hiddenCategories, { wantsTotal, mayClientSum, allShown, serverTotals }),
    [rows, hiddenCategories, wantsTotal, mayClientSum, allShown, serverTotals]);
  const emptyLabels = useMemo(() => emptyCategoryLabels({ horizontal, xType, categories, displayed, emptyCategoryLabel }),
    [horizontal, xType, categories, displayed, emptyCategoryLabel]);
  return categoryVisibilityResult(rows, shares.tableSeries, plot, presentation, marks, rowLabels, totals, emptyLabels);
}
