import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type ChartSpec, type TopNBarSpec } from '../AnalysisChart';
import { boxPlotData } from '../boxPlotOption';
import type { EChartProps } from '../EChart';
import { histogramData } from '../histogram';
import { paretoData } from '../paretoOption';
import { scatterData } from '../scatterOption';
import { topNData } from '../topNBar';

echarts.use([BarChart, GridComponent, MarkLineComponent, TooltipComponent, SVGRenderer]);
let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; } }));
afterEach(cleanup);

const NOTE = '반올림해 합계와 다를 수 있음';
const VALUES = [337.4667, 194.6, 161.3, 60.1, 8.04];
const TEXTS = ['337.5', '194.6', '161.3', '60.1', '8.0'];
const named = (values: number[]) => values.map((value, i) => ({ id: `i${i}`, label: `Item ${i}`, value }));
const topN = (values: number[], more: Partial<TopNBarSpec> = {}): TopNBarSpec =>
  ({ kind: 'topNBar', defaultExpanded: true, items: named(values).map(item => ({ ...item, colorToken: 'chart-series-1' })), ...more });
async function mount(spec: ChartSpec) {
  const view = render(<I18nProvider><AnalysisChart chartId="numbers" title="Numbers" unit="s" spec={spec} chrome="standard" /></I18nProvider>);
  await screen.findByRole('img');
  return view;
}
const tooltip = (dataIndex: number) => (plot.option.tooltip as { formatter: (params: unknown) => string }).formatter({ dataIndex, seriesIndex: 0 });
const openTable = () => {
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  return screen.getByRole('table');
};
const column = (table: HTMLElement, index: number) => within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[index]?.textContent);

describe('one number text per chart (#4578)', () => {
  it('Top N writes one value alike in its label, tooltip, table and picker', async () => {
    await mount(topN(VALUES, { onItemClick: vi.fn() }));
    const { data } = (plot.option.series as { data: { labelText: string }[] }[])[0]!;
    expect(data.map(datum => datum.labelText)).toEqual(TEXTS.map(text => `${text} s`));
    TEXTS.forEach((text, i) => { expect(tooltip(i)).toContain(`${text} s`); });
    expect(column(openTable(), 1)).toEqual(TEXTS.map(text => `${text} s`));
    fireEvent.click(screen.getByRole('button', { name: /더보기/ }));
    expect(screen.getAllByRole('option').slice(1).map(option => option.textContent)).toEqual(TEXTS.map((text, i) => `Item ${i} · ${text} s`));
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it.each([[340, 320], [550, 320], [550, 170]])('Top N draws those texts whole at %i×%i', async (width, height) => {
    await mount(topN(VALUES));
    const engine = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height });
    engine.setOption({ ...plot.option, animation: false });
    const svg = engine.renderToSVGString();
    engine.dispose();
    for (const text of TEXTS) expect(svg).toContain(`>${text} s<`);
    expect(svg).not.toContain('337.4667');
  });

  it('a donut writes its values and shares alike in the legend, centre, tooltip and table', async () => {
    const { container } = await mount({ kind: 'donut', slices: named([28, 33.9, 24.5, 13.6]) });
    const shares = ['28.0%', '33.9%', '24.5%', '13.6%'];
    shares.forEach((share, i) => { expect(tooltip(i)).toContain(share); });
    expect(container).toHaveTextContent('Item 0 · 28.0 s · 28.0%');
    expect(container.querySelector('.pointer-events-none')).toHaveTextContent('100.0 s');
    const table = openTable();
    expect(column(table, 1)).toEqual(['28.0 s', '33.9 s', '24.5 s', '13.6 s']);
    expect(column(table, 2)).toEqual(shares);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(within(table).getByText('Numbers · s')).toBeVisible();
  });

  it('a donut whose written shares miss 100% says so once under the plot and in the table caption', async () => {
    await mount({ kind: 'donut', slices: named([1, 1, 1]) });
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    const table = openTable();
    expect(within(table).getByText(`Numbers · s · ${NOTE}`)).toBeVisible();
    expect(column(table, 2)).toEqual(['33.3%', '33.3%', '33.3%']);
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
  });

  it.each<[string, ChartSpec]>([
    ['a Pareto', { kind: 'pareto', items: named([10.04, 10.04, 10.04]) }],
    ['a histogram', { kind: 'histogram', xLabel: 'Time', xUnit: 's', bins: [0, 1, 2].map(start => ({ start, end: start + 1, count: 1 })) }],
  ])('%s shows its parts only in the table, so the note comes with it', async (_, spec) => {
    await mount(spec);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(within(openTable()).getByText(`Numbers · s · ${NOTE}`)).toBeVisible();
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
  });

  it('a heatmap writes tooltip, table and selection at the digits of its cells', async () => {
    await mount({ kind: 'heatmap', xLabels: ['x0', 'x1'], yLabels: ['y0'], cells: [{ x: 'x0', y: 'y0', value: 337.4667 }, { x: 'x1', y: 'y0', value: 0.03 }] });
    expect(tooltip(0)).toContain('337.5 s');
    expect(tooltip(1)).toContain('&lt;0.1 s');
    expect(column(openTable(), 2)).toEqual(['337.5 s', '<0.1 s']);
  });
});

describe('trusted numbers (#4578)', () => {
  const diverging = (more: object = {}): ChartSpec => ({ kind: 'heatmap', xLabels: ['x0'], yLabels: ['y0'], cells: [{ x: 'x0', y: 'y0', value: 1000 }],
    scale: { type: 'diverging', domain: [0, 1000], pivot: 10.04 }, ...more });

  it('a heatmap pivot keeps its own digits, and a menu format wins', async () => {
    await mount(diverging());
    expect(screen.getByText('10.04 목표')).toBeInTheDocument();
    cleanup();
    await mount(diverging({ valueFormat: (value: number) => value.toFixed(1) }));
    expect(screen.getByText('10.0 목표')).toBeInTheDocument();
  });

  it.each<[string, (valueFormat: (value: number) => string) => ChartSpec]>([
    ['donut', valueFormat => ({ kind: 'donut', slices: named([1, 1, 1]), valueFormat })],
    ['heatmap', valueFormat => diverging({ valueFormat })],
  ])('an unchanged render of a %s formats nothing', async (_, spec) => {
    const valueFormat = vi.fn((value: number) => value.toFixed(1));
    const same = spec(valueFormat);
    const frame = () => <I18nProvider><AnalysisChart chartId="numbers" title="Numbers" unit="s" spec={same} chrome="standard" /></I18nProvider>;
    const view = render(frame());
    await screen.findByRole('img');
    openTable();
    expect(valueFormat).toHaveBeenCalled();
    valueFormat.mockClear();
    view.rerender(frame());
    expect(valueFormat).not.toHaveBeenCalled();
  });
});

describe('kind projections', () => {
  it('a Pareto gives one digit count to values, total and cumulative shares', () => {
    const data = paretoData({ kind: 'pareto', items: named(VALUES) }, 'en', 's');
    expect(data.tableValues.map(row => row[1])).toEqual(TEXTS.map(text => `${text} s`));
    expect(data.tableValues.map(row => row[2])).toEqual(['44.3%', '69.9%', '91.1%', '98.9%', '100.0%']);
    expect(data.summary).toContain('Total 761.5 s');
    expect(data.summary).toContain('80%');
  });

  it('a box plot gives one digit count to its statistics and outliers', () => {
    const { tableValues } = boxPlotData({ kind: 'boxPlot', whisker: 'minMax', groups: [
      { id: 'a', label: 'A', stats: { min: 1.23456, q1: 2, median: 3.5, q3: 4, max: 15.555, outliers: [20.04], n: 1200 } },
    ] }, 'en', 's');
    expect(tableValues[0]).toEqual(['A', '1.2 s', '2.0 s', '3.5 s', '4.0 s', '15.6 s', '1,200', '20.0 s']);
  });

  it('a histogram writes edges at the digits of its bins, whole counts and one share precision', () => {
    const { rows, tableValues, summary } = histogramData({ kind: 'histogram', xLabel: 'Time', xUnit: 's', bins: [
      { start: 100, end: 100.25, count: 1234 }, { start: 100.25, end: 100.5, count: 4936 },
    ] }, 'en');
    expect(rows.map(row => row.label)).toEqual(['100.0–100.3', '100.3–100.5']);
    expect(tableValues).toEqual([['100.0 s', '100.3 s', '1,234', '20%'], ['100.3 s', '100.5 s', '4,936', '80%']]);
    expect(summary).toContain('6,170');
  });

  it('two different histogram edges never read alike', () => {
    const { rows, tableValues } = histogramData({ kind: 'histogram', xLabel: 'Time', xUnit: 's', bins: [{ start: 1, end: 1.0000001, count: 1 }] }, 'en');
    expect(rows[0]?.label).toBe('1.0000000–1.0000001');
    expect(tableValues[0]?.slice(0, 2)).toEqual(['1.0000000 s', '1.0000001 s']);
  });

  it('a Pareto target keeps its own digits, and a cumulative share below the whole is not written as the whole', () => {
    const target = paretoData({ kind: 'pareto', items: named([8, 1.95, 0.05]), cumulativeTarget: 0.8004 }, 'en', 's');
    expect(target.summary).toContain('80.04%');
    expect(JSON.stringify(target.option([]))).toContain('80.04%');
    const near = paretoData({ kind: 'pareto', items: named([9998, 2, 0]) }, 'en', 's');
    expect(near.tableValues.map(row => row[2])).toEqual(['>99.9%', '100.0%', '100.0%']);
  });

  it('a Pareto whose remainder is left out never says it reached the whole or blames rounding', () => {
    const data = paretoData({ kind: 'pareto', items: named([10.04, 10.04, 10.04]), categoryTopN: { count: 2, sortBy: 'original', other: false } }, 'en', 's');
    expect(data.tableValues.map(row => row[2])).toEqual(['33.3%', '66.7%']);
    expect(data.tableRounds).toBe(false);
  });

  it('a scatter gives each axis its own digits, and each declared bound its own', () => {
    const { tableValues, rows } = scatterData({ kind: 'scatter', xLabel: 'Lot', yLabel: 'Time', xUnit: '', points: [
      { id: 'a', x: null, y: 12.345, category: 'one' }, { id: 'b', x: null, y: 0.02, category: 'one' },
    ], xCategories: { order: ['one'], jitter: 0, bounds: new Map([['one', { lower: 1.04, upper: 20 }]]) } }, 'en', 's');
    expect(tableValues.map(row => row.slice(4))).toEqual([['12.3 s', '1.04', '20'], ['<0.1 s', '1.04', '20']]);
    expect(rows[0]?.label).toContain('1.04 s');
    const plain = scatterData({ kind: 'scatter', xLabel: 'Size', yLabel: 'Time', xUnit: 'mm', points: [{ id: 'a', x: 0.123, y: 1234.5 }] }, 'en', 's');
    expect(plain.tableValues[0]?.slice(3)).toEqual(['0.12 mm', '1,235 s']);
  });

  it('a menu format is followed everywhere the kind writes a value, and needs no rounding note', () => {
    const valueFormat = (value: number) => value.toFixed(3);
    expect(topNData(topN([1.5], { valueFormat }), 'en', 's').tableValues).toEqual([['Item 0', '1.500 s']]);
    const pareto = paretoData({ kind: 'pareto', items: named([10.04, 10.04, 10.04]), valueFormat }, 'en', 's');
    expect(pareto.tableValues[0]?.[1]).toBe('10.040 s');
    expect(pareto.summary).toContain('Total 30.120 s');
    expect(pareto.tableRounds).toBeFalsy();
    expect(boxPlotData({ kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'A', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5, n: 7 } }], valueFormat }, 'en', 's').tableValues[0]?.slice(1, 7))
      .toEqual(['1.000 s', '2.000 s', '3.000 s', '4.000 s', '5.000 s', '7']);
    expect(histogramData({ kind: 'histogram', xLabel: 'Time', xUnit: 's', bins: [{ start: 0, end: 1, count: 3 }], valueFormat }, 'en').tableValues[0]).toEqual(['0.000 s', '1.000 s', '3', '100%']);
  });
});
