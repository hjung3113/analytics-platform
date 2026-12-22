import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, ScatterChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import type { EChartProps } from '../EChart';
import { resolveChartConfig } from '../resolveChartConfig';

echarts.use([BarChart, LineChart, ScatterChart, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, SVGRenderer]);
let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; } }));
afterEach(cleanup);

const NOTE = '반올림해 합계와 다를 수 있음';
type FrameProps = Partial<AnalysisChartFrameProps>;
const bar = (id: string, values: (number | null)[], more: Partial<ChartSeries> = {}): ChartSeries =>
  ({ id, name: id.toUpperCase(), color: id === 'a' ? 'chart-blue' : 'chart-series-1', kind: 'bar', unit: 's', points: values.map((value, i) => [`R${i}`, value]), ...more });
const SERIES = [bar('a', [337.4667, 0.03]), bar('b', [194.6, 60.1])];
const STACK = { orientation: 'horizontal', stacked: true, reaggregation: 'sum', horizontal: { valueLabels: 'both' } } as const;
async function mount(more: FrameProps = {}, wide = false) {
  const frame = (next: FrameProps) => <I18nProvider>
    <AnalysisChartFrame {...({ chartId: 'numbers', title: 'Numbers', series: SERIES, xType: 'category', unit: 's', ...more, ...next } as AnalysisChartFrameProps)} {...(wide ? {} : { chrome: 'standard' as const })} />
  </I18nProvider>;
  const view = render(frame({}));
  await screen.findByRole('img');
  return { ...view, update: (next: FrameProps) => view.rerender(frame(next)) };
}
type Labelled = { id?: string; type?: string; symbol?: string; label?: { formatter?: (p: { value: unknown }) => string }; tooltip?: { valueFormatter?: (v: number) => string } };
const drawn = () => plot.option.series as Labelled[];
const segment = (id: string, value: number) => drawn().find(s => s.id === id)?.label?.formatter?.({ value });
const tooltip = (dataIndex: number) => (plot.option.tooltip as { formatter: (items: object[]) => string }).formatter(
  drawn().flatMap((s, seriesIndex) => s.type === 'bar' ? [{ seriesId: s.id, seriesIndex, dataIndex }] : []));
const openTable = () => {
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  return screen.getByRole('table');
};
const cells = (table: HTMLElement) => within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').slice(1).map(cell => cell.textContent));
const svgOf = (width: number, height: number) => {
  const engine = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height });
  engine.setOption({ ...plot.option, animation: false });
  const svg = engine.renderToSVGString();
  engine.dispose();
  return svg;
};

describe('one number text per Frame (#4578)', () => {
  it('writes a value alike in its segment label, total, tooltip and table', async () => {
    await mount(STACK);
    expect(segment('a', 337.4667)).toBe('337.5');
    expect(segment('b', 60.1)).toBe('60.1');
    expect(segment('a', 0.03)).toBe('<0.1');
    expect(JSON.stringify(plot.option)).toContain('532.1');
    expect(tooltip(0)).toContain('337.5 s');
    expect(tooltip(1)).toContain('&lt;0.1 s');
    expect(cells(openTable())).toEqual([['337.5', '194.6', '532.1'], ['<0.1', '60.1', '60.1']]);
  });

  it('labels follow the menu format', async () => {
    await mount({ ...STACK, valueFormat: v => `~${Math.round(v)}` });
    expect(segment('a', 337.4667)).toBe('~337');
    expect(tooltip(0)).toContain('~337 s');
    expect(cells(openTable())[0]).toEqual(['~337', '~195', '~532']);
  });

  it('labels redraw when the menu format changes', async () => {
    const view = await mount({ ...STACK, valueFormat: v => v.toFixed(1) });
    expect(segment('a', 337.4667)).toBe('337.5');
    view.update({ valueFormat: v => v.toFixed(3) });
    expect(segment('a', 337.4667)).toBe('337.467');
  });

  it.each([[undefined, '337.5', '<0.1'], [0, '337', '<1'], [3, '337.467', '0.030']])('a stored format with decimals %s gives every text those digits', async (decimals, first, small) => {
    const result = resolveChartConfig({ version: 1, kind: 'bar', orientation: 'horizontal', x: { field: 'row', type: 'category' }, stack: 'stack',
      measures: [{ field: 'a' }, { field: 'b' }], valueFormat: { kind: 'number', ...(decimals === undefined ? {} : { decimals }) } },
    [{ row: 'R0', a: 337.4667, b: 194.6 }, { row: 'R1', a: 0.03, b: 60.1 }],
    { row: { label: 'Row' }, a: { label: 'A', unit: 's', reaggregation: 'sum' }, b: { label: 'B', unit: 's', reaggregation: 'sum' } });
    if (result.status !== 'ok') throw new Error(result.problem.code);
    await mount({ ...result.frame, horizontal: { valueLabels: 'both' } } as FrameProps);
    expect(segment('a', 337.4667)).toBe(first);
    expect(segment('a', 0.03)).toBe(small);
    expect(cells(openTable()).map(row => row[0])).toEqual([first, small]);
  });

  it('hiding a series or zooming does not change the digits', async () => {
    const view = await mount({ ...STACK, series: [bar('a', [1234.5, 900.25]), bar('b', [1.25, 2.5]), bar('c', [3.75, 4])] });
    expect(segment('b', 1.25)).toBe('1');
    view.update({ visibleSeriesIds: ['b', 'c'] });
    expect(segment('b', 1.25)).toBe('1');
    act(() => plot.onEvents?.datazoom?.({}, { getOption: () => ({ dataZoom: [{ start: 0, end: 50 }] }) } as never));
    expect(segment('b', 1.25)).toBe('1');
    expect(cells(openTable())).toEqual([['1', '4', '5'], ['3', '4', '7']]);
  });

  it('the right axis has digits of its own', async () => {
    await mount({ series: [bar('a', [1200.5, 800]), bar('b', [0.25, 0.5], { axis: 'right', unit: 'ratio' })], vertical: { rightAxis: { unit: 'ratio' } } });
    expect(cells(openTable())).toEqual([['1,201', '0.25'], ['800', '0.50']]);
  });

  it('a percent stack writes every share alike and says once that thirds miss 100%', async () => {
    await mount({ ...STACK, stacked: undefined, stackMode: 'percent', series: [bar('a', [1, 1]), bar('b', [1, 1]), bar('c', [1, 2])] });
    expect(segment('a', 100 / 3)).toBe('33.3%');
    expect(segment('c', 50)).toBe('50.0%');
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    const table = openTable();
    expect(cells(table)).toEqual([['33.3', '33.3', '33.3'], ['25.0', '25.0', '50.0']]);
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    expect(table).toHaveAccessibleName(`Numbers ${NOTE}`);
  });

  it('a stack says once that its written parts miss the written total, and changes no value', async () => {
    await mount({ ...STACK, series: [bar('a', [10.04]), bar('b', [10.04]), bar('c', [10.04])] });
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    const table = openTable();
    expect(cells(table)).toEqual([['10.0', '10.0', '10.0', '30.1']]);
    expect(table).toHaveAccessibleName(`Numbers ${NOTE}`);
  });

  it('a stack without part labels waits for the table, and one that adds up says nothing', async () => {
    const parts = [bar('a', [10.04]), bar('b', [10.04]), bar('c', [10.04])];
    const view = await mount({ ...STACK, horizontal: { valueLabels: 'total' }, series: parts });
    expect(screen.queryByText(NOTE)).toBeNull();
    const table = openTable();
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    view.update({ series: SERIES });
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(table).toHaveAccessibleName('Numbers');
  });

  it.each([[340, 320], [550, 320], [550, 170]])('draws labels and totals in one precision at %i×%i', async (width, height) => {
    await mount({ ...STACK, series: [bar('a', [337.4667, 194.62]), bar('b', [161.3, 260.18])] });
    const svg = svgOf(width, height);
    for (const text of ['337.5', '194.6', '161.3', '260.2', '498.8', '454.8']) expect(svg).toContain(`>${text}<`);
  });
});
