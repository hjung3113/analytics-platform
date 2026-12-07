import type { CustomSeriesOption } from 'echarts/charts';
import type { ChartSeries } from './AnalysisChartFrame';
import type { ChartOptionInput } from './buildChartOption';
import { chartMarkFontSize } from './chartMarks';

type EmptyCategoryInput = Pick<ChartOptionInput, 'horizontal' | 'xType' | 'categories' | 'displayed' | 'emptyCategoryLabel'>;
const LABEL_GAP = 4;

/** No visible series is the Frame's all-series-off state. Zero is a displayed value. */
export function emptyCategoryKeys(categories: readonly string[], displayed: EmptyCategoryInput['displayed']) {
  if (!displayed.length) return [];
  const withValues = new Set<string>();
  for (const series of displayed) {
    for (const [category, value] of series.points) {
      if (value != null) withValues.add(category);
    }
  }
  return categories.filter(category => !withValues.has(category));
}

export function emptyCategoryLabels({ horizontal, xType, categories, displayed, emptyCategoryLabel }: EmptyCategoryInput) {
  if (!horizontal || xType !== 'category' || emptyCategoryLabel === undefined || !displayed.length) return;
  return new Map(emptyCategoryKeys(categories, displayed).map(category => [category, emptyCategoryLabel]));
}

export function withoutCategories(series: ChartSeries[], excluded: ReadonlySet<string>) {
  return series.map(s => ({ ...s, points: s.points.filter(([x]) => !excluded.has(x)) }));
}

export function emptyCategorySeries(categories: readonly string[], labels: ReadonlyMap<string, string>, color: string): CustomSeriesOption {
  const fontSize = chartMarkFontSize();
  return {
    // No explicit id: ECharts assigns one that cannot clash with a consumer series id.
    type: 'custom', silent: true, animation: false, clip: true,
    tooltip: { show: false },
    // Encode only the category, so the text follows zoom without supplying a numeric axis value.
    encode: { x: -1, y: 0 },
    data: categories.flatMap((category, index) => labels.has(category) ? [[index]] : []),
    renderItem: (params, api) => {
      const grid = params.coordSys as { type: string; x: number; width: number };
      const index = Number(api.value(0));
      const category = categories[index];
      return { type: 'text', style: {
        x: grid.x + LABEL_GAP, y: api.coord([0, index])[1], text: category === undefined ? undefined : labels.get(category),
        fill: color, fontSize, verticalAlign: 'middle',
        width: Math.max(0, grid.width - LABEL_GAP), overflow: 'truncate',
      } };
    },
  };
}
