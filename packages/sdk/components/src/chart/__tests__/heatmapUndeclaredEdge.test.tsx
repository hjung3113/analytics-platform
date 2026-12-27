import { act, cleanup, render, screen } from '@testing-library/react';
import { useContext } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart } from '../AnalysisChart';
import type { EChartProps } from '../EChart';
import { heatmapStates } from '../heatmap.design';
import { HeatmapGridContext, heatmapSizeByGrid, type HeatmapGridSpec } from '../heatmapGridContext';
import type { HeatmapSpec } from '../heatmapOption';

// The snapshot was recorded before #4647 added `HeatmapCategory.statusEdge`: a heatmap that declares no edge keeps the option it had.
let plot: EChartProps;
let gridSpec: HeatmapGridSpec | null;
vi.mock('../EChartImpl', () => ({ default: function Plot(props: EChartProps) {
  gridSpec = useContext(HeatmapGridContext);
  plot = props;
  return <div role="img" aria-label={props.ariaLabel} />;
} }));
afterEach(cleanup);

const SIZES = [[48, 18], [32, 15], [6, 18], [5, 5]] as const;
const statuses = {
  over: { tone: 'danger', label: 'Above the limit', reason: 'upper 4' },
  under: { tone: 'warning', label: 'Below the limit' },
  unjudged: { tone: 'neutral', label: 'Not judged' },
} as const;
const verdicts = (statusDisplay: HeatmapSpec['statusDisplay']): HeatmapSpec => ({
  kind: 'heatmap', statusDisplay, xLabels: ['A', 'B', 'C', 'D', 'E'], yLabels: ['R1'],
  categories: [
    { id: 'normal', label: { ko: '정상', en: 'Normal' }, tone: 'success' }, { id: 'over', label: { ko: '초과', en: 'Over' }, tone: 'danger' },
    { id: 'under', label: { ko: '미달', en: 'Under' }, tone: 'warning' }, { id: 'unjudged', label: { ko: '판정 불가', en: 'Not judged' }, tone: 'neutral' },
  ],
  cells: [
    { x: 'A', y: 'R1', value: 3, category: 'normal' }, { x: 'B', y: 'R1', value: 9.1, category: 'over', status: statuses.over },
    { x: 'C', y: 'R1', value: 1.2, category: 'under', status: statuses.under }, { x: 'D', y: 'R1', value: null, category: 'over', status: statuses.over },
    { x: 'E', y: 'R1', value: 2, category: 'unjudged', status: statuses.unjudged },
  ],
  selectedCell: { x: 'B', y: 'R1' },
});
const specs: Record<string, HeatmapSpec> = {
  'categories, marker': verdicts(undefined), 'categories, border': verdicts('border'),
  'scale, marker': heatmapStates['verdict-marker'].sample.spec, 'scale, border': heatmapStates['verdict-border'].sample.spec,
  'missing with a status': heatmapStates['unknown+verdict'].sample.spec, 'missing alone': heatmapStates.unknown.sample.spec,
  thresholds: heatmapStates['scale-threshold'].sample.spec,
};

type Series = { data: { value?: number[]; label?: { formatter: () => string } }[]; renderItem?: (params: unknown, api: unknown) => unknown };
/** The option as text: a function is written as what it answers at each cell size. */
function written() {
  const series = plot.option.series as Series[];
  const answers = SIZES.map(([width, height]) => {
    heatmapSizeByGrid.set(gridSpec!, [width, height]);
    const pitch = [width + Math.min(8, width / 3), height + Math.min(8, height / 3)] as const;
    return {
      cell: `${width}x${height}`,
      labels: series[0]!.data.map(item => item.label!.formatter()),
      drawn: series.slice(1).map(({ data, renderItem }) => (data as (number[] | { value: number[] })[]).map(item => Array.isArray(item) ? item : item.value).map(row => renderItem!(
        { coordSys: { type: 'cartesian2d', x: 0, y: 0, width: 5 * pitch[0], height: pitch[1] } },
        { value: (at: number) => row[at], coord: ([x = 0]: number[]) => [(x + 0.5) * pitch[0], pitch[1] / 2], size: () => pitch },
      ))),
    };
  });
  const tooltip = plot.option.tooltip as { formatter: (params: { dataIndex: number }) => string };
  const { series: _, ...rest } = plot.option;
  return { option: JSON.stringify(rest), series: series.map(item => JSON.stringify(item)), answers: answers.map(answer => JSON.stringify(answer)), tooltips: series[0]!.data.map((_, dataIndex) => tooltip.formatter({ dataIndex })) };
}

it.each(Object.keys(specs))('builds the same option for a heatmap without a declared edge: %s', async name => {
  const { container } = render(<I18nProvider><AnalysisChart chartId="heat" title="Heat" unit="s" spec={specs[name]!} /></I18nProvider>);
  await screen.findByRole('img');
  await act(async () => {});
  expect(written()).toMatchSnapshot();
  expect([...container.querySelectorAll('[data-chart-status-legend]')].map(item => item.textContent)).toMatchSnapshot('status legend');
});
