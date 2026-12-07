import { expect, it } from 'vitest';
import type { ChartSeries } from '../AnalysisChartFrame';
import { projectCategoryVisibility } from '../projectCategoryVisibility';

const first: ChartSeries = {
  id: 'a', name: 'A', color: 'chart-series-1',
  points: [['large', 6], ['empty', null], ['small', 3], ['tiny', 1]],
  notApplicable: new Set(['empty']),
};
const second: ChartSeries = {
  id: 'b', name: 'B', color: 'chart-series-2',
  points: [['large', 2], ['small', 1], ['tiny', 3]],
};
const input = {
  xType: 'category' as const, horizontal: true, lang: 'ko' as const,
  sourcePoints: first.points, visibleSeries: [first, second],
  hideEmptyCategories: true, wantsShares: false, stacked: true, wantsStartAlign: false,
  mayClientSum: true, allShown: true,
};

it('normalizes after aggregating Other and hides empty rows only in the plot', () => {
  const visibleSeries: ChartSeries[] = [
    { ...first, points: [['large', 6], ['empty', null], ['small', 6], ['tiny', 0]] },
    { ...second, points: [['large', 2], ['small', 0], ['tiny', 2]] },
  ];
  const { table, plot } = projectCategoryVisibility({
    ...input, visibleSeries, wantsShares: true, categoryTopN: { count: 2, sortBy: 'original' },
  });
  const other = '__categoryOther';
  expect(table.other).toEqual({ key: other, label: '기타', groupLabel: '기타 (2개 범주 묶음)' });
  expect(table.categories).toEqual(['large', 'empty', other]);
  expect(table.series.map(s => s.points)).toEqual([
    [['large', 75], ['empty', null], [other, 75]],
    [['large', 25], ['empty', null], [other, 25]],
  ]);
  expect(table.series[0]?.notApplicable?.has('empty')).toBe(true);
  expect(table.series[1]?.notApplicable?.has('empty')).toBeFalsy();
  expect(plot.percent).toBe(true);
  expect(plot.other).toBe(table.other);
  expect(plot.categories).toEqual(['large', other]);
  expect(plot.realCategories).toEqual(['large']);
  expect(plot.series.map(s => s.points)).toEqual([
    [['large', 75], [other, 75]], [['large', 25], [other, 25]],
  ]);
  expect(plot.realSeries.map(s => s.points)).toEqual([[['large', 6]], [['large', 2]]]);
});

it('keeps an all-not-applicable Other in the table and removes it from the plot', () => {
  const row: ChartSeries = { ...first, points: [['zero', 0], ['empty', null], ['absent', null]], notApplicable: new Set(['empty', 'absent']) };
  const { table, plot } = projectCategoryVisibility({
    ...input, sourcePoints: row.points, visibleSeries: [row], categoryTopN: { count: 1 },
  });
  const other = '__categoryOther';
  expect(table.series[0]?.points).toEqual([['zero', 0], [other, null]]);
  expect(table.series[0]?.notApplicable).toEqual(new Set([other]));
  expect(table.other?.key).toBe(other);
  expect(plot.other).toBeUndefined();
  expect(plot.hiddenCategories).toEqual(new Set([other]));
  expect(plot.series[0]?.points).toEqual([['zero', 0]]);
});

it('uses the table for totals and projects category marks and the active row onto the plot', () => {
  const { table, plot } = projectCategoryVisibility({
    ...input, valueLabels: 'both',
    categoryValueMarks: { label: 'Target', byCategory: new Map([['large', 7], ['empty', 4], ['tiny', null]]) },
  });
  expect(table.totals?.get('large')).toEqual({ value: 8, partial: false, missing: [] });
  expect(plot.totals).toEqual(table.totals);
  expect(table.categoryValueMarks?.byCategory).toEqual(new Map([['large', 7], ['empty', 4]]));
  expect(plot.categoryValueMarks?.byCategory).toEqual(new Map([['large', 7]]));
  expect(plot.activeCategory('empty')).toBeUndefined();
  expect(plot.activeCategory('large')).toBe('large');
});
