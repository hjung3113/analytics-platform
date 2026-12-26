import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, ScatterChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import type { EChartProps } from '../EChart';
import { labelWidth } from '../chartValueLabels';
import { resolveChartConfig } from '../resolveChartConfig';

echarts.use([BarChart, LineChart, ScatterChart, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, SVGRenderer]);
let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; } }));
afterEach(cleanup);
const numbers = vi.hoisted(() => ({ scans: 0, written: 0 }));
vi.mock('@ap/contracts', async importOriginal => {
  const real = await importOriginal<typeof import('@ap/contracts')>();
  return { ...real, formatNumber: (...args: Parameters<typeof real.formatNumber>) => { numbers.written++; return real.formatNumber(...args); } };
});
vi.mock('../chartNumbers', async importOriginal => {
  const real = await importOriginal<typeof import('../chartNumbers')>();
  const counted = <A extends unknown[], R>(run: (...args: A) => R) => (...args: A) => { numbers.scans++; return run(...args); };
  return { ...real, seriesPrecision: counted(real.seriesPrecision), valuesByX: counted(real.valuesByX), valueText: counted(real.valueText) };
});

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
    expect(segment('a', 100 / 3)).toBe('33.3');
    expect(segment('c', 50)).toBe('50.0');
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

  it('a percent stack keeps the loaded share digits while a series is hidden', async () => {
    const view = await mount({ ...STACK, stacked: undefined, stackMode: 'percent', series: [bar('a', [1]), bar('b', [1]), bar('c', [2])] });
    const table = openTable();
    expect(cells(table)).toEqual([['25', '25', '50']]);
    view.update({ visibleSeriesIds: ['b', 'c'] });
    expect(cells(table)).toEqual([['33', '67']]);
    expect(segment('c', 200 / 3)).toBe('67');
  });

  it('a percent stack that turns positive when a series is hidden has fixed share digits', async () => {
    const view = await mount({ ...STACK, stacked: undefined, stackMode: 'percent', series: [bar('a', [-1]), bar('b', [1]), bar('c', [2])] });
    view.update({ visibleSeriesIds: ['b', 'c'] });
    expect(cells(openTable())).toEqual([['33.3', '66.7']]);
  });

  it('a share just under the whole says so and needs no note', async () => {
    await mount({ ...STACK, stacked: undefined, stackMode: 'percent', series: [bar('a', [9998]), bar('b', [2])] });
    expect(segment('a', 99.98)).toBe('>99.9');
    expect(cells(openTable())).toEqual([['>99.9', '<0.1']]);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it.each([NaN, Infinity])('a reading of %s is missing on every surface', async bad => {
    await mount({ ...STACK, horizontal: { valueLabels: 'both' }, series: [bar('a', [-3.25, 0, 1]), bar('b', [bad, bad, 2])], onPointClick: vi.fn() });
    expect(tooltip(0)).toContain('미측정');
    expect(tooltip(0)).not.toContain('0.00');
    expect(tooltip(1)).toContain('0.00 s');
    fireEvent.click(screen.getByRole('button', { name: /더보기/ }));
    expect(screen.getAllByRole('option').map(option => option.textContent)).toContain('R0 · B · 미측정');
    expect(cells(openTable())).toEqual([['-3.25', '미측정', '≥ -3.25 (B 미측정)'], ['0.00', '미측정', '≥ 0.00 (B 미측정)'], ['1.00', '2.00', '3.00']]);
  });

  describe('a partial total whose known part is smaller than the chart writes', () => {
    const PARTIAL = [bar('a', [1000, 0.4]), bar('b', [1, null])];
    const zoom = (start: number, end: number) => act(() => plot.onEvents?.datazoom?.({}, { getOption: () => ({ dataZoom: [{ start, end }] }) } as never));
    const totalLabels = () => (drawn().find(s => s.id?.startsWith('__total')) as { data: { label: { formatter: string } }[] }).data.map(item => item.label.formatter);
    const gutter = () => (plot.option.grid as { right: number }).right;

    it('is a lower bound with one significant digit in the plot; its part and tooltip keep the chart digits', async () => {
      await mount({ ...STACK, series: PARTIAL });
      expect(totalLabels()).toEqual(['1,001', '≥ 0.4']);
      expect(segment('a', 0.4)).toBe('<1');
      expect(tooltip(1)).toContain('&lt;1 s');
      expect(tooltip(1)).not.toContain('≥');
    });

    it('is the same lower bound in the table', async () => {
      await mount({ ...STACK, series: PARTIAL });
      expect(cells(openTable())).toEqual([['1,000', '1', '1,001'], ['<1', '미측정', '≥ 0.4 (B 미측정)']]);
    });

    it('reads the same when zoomed to its row', async () => {
      await mount({ ...STACK, series: PARTIAL });
      zoom(60, 100);
      expect(totalLabels()).toEqual(['≥ 0.4']);
    });

    it('has its room in the plot, zoomed away or not', async () => {
      const view = await mount({ ...STACK, series: [bar('a', [1000, 1]), bar('b', [1, null])] });
      const ordinary = gutter();
      view.update({ series: [bar('a', [1000, 0.00004]), bar('b', [1, null])] });
      const wide = ordinary + labelWidth('≥ 0.00004') - labelWidth('≥ 1,001');
      expect(gutter()).toBe(wide);
      zoom(0, 40);
      expect(totalLabels()).toEqual(['1,001']);
      expect(gutter()).toBe(wide);
    });

    it('of a server total reads the same', async () => {
      await mount({ ...STACK, series: PARTIAL, reaggregation: undefined, serverTotals: new Map([['R0', 1001], ['R1', 0.4]]) });
      expect(totalLabels()).toEqual(['1,001', '≥ 0.4']);
    });

    it.each<[string, FrameProps, string]>([
      ['a menu format', { valueFormat: v => v < 1 ? '<1 unit' : v.toFixed(0) }, '≥ <1 unit'],
      ['stored digits', { decimals: 0 }, '≥ <1'],
    ])('keeps the text of %s', async (_, more, text) => {
      await mount({ ...STACK, series: PARTIAL, ...more } as FrameProps);
      expect(totalLabels()[1]).toBe(text);
      expect(cells(openTable())[1]?.[2]).toBe(`${text} (B 미측정)`);
    });

    it('gets the rounding note where the written parts miss it', async () => {
      await mount({ ...STACK, series: [bar('a', [1000, 3]), bar('b', [1, -2.6]), bar('c', [1, null])] });
      expect(totalLabels()[1]).toBe('≥ 0.4');
      expect(screen.getAllByText(NOTE)).toHaveLength(1);
    });
  });

  it('a bound keeps its own digits beside larger readings, and a menu format wins', async () => {
    const more = { series: [bar('a', [1000])], vertical: { bounds: new Map([['R0', { lower: 10, upper: 80.04 }]]) } };
    const view = await mount(more);
    expect(tooltip(0)).toContain('80.04');
    expect(cells(openTable())).toEqual([['1,000', '10', '80.04']]);
    view.update({ valueFormat: v => v.toFixed(1) });
    expect(tooltip(0)).toContain('80.0');
    expect(tooltip(0)).not.toContain('80.04');
    expect(cells(screen.getByRole('table'))).toEqual([['1000.0', '10.0', '80.0']]);
    view.update({ valueFormat: undefined, decimals: 0 });
    expect(cells(screen.getByRole('table'))).toEqual([['1,000', '10', '80']]);
  });

  it('a selection average keeps its own digits and its maximum the chart digits; an invalid reading is not counted', async () => {
    await mount({ series: [bar('a', [12, 13, NaN])] });
    act(() => plot.onEvents?.brushEnd?.({ areas: [{ coordRange: [0, 2] }] }, { dispatchAction: () => {} } as never));
    expect(screen.getByText(/n=2/)).toHaveTextContent('avg 12.5 s · max 13 s');
  });

  it.each([[[1000, 1001], '1,000.5', '1,001'], [[1000.1, 1001.2], '1,000.65', '1,001'], [[1000, 1000, 1001], '1,000.3', '1,001']])(
    'an average of %j differs from the readings around it', async (values, avg, max) => {
      await mount({ series: [bar('a', values)] });
      act(() => plot.onEvents?.brushEnd?.({ areas: [{ coordRange: [0, values.length - 1] }] }, { dispatchAction: () => {} } as never));
      expect(screen.getByText(new RegExp(`n=${values.length}`))).toHaveTextContent(`avg ${avg} s · max ${max} s`);
    });

  it('exponent parts that miss the written total get the note; an upstream difference does not', async () => {
    const view = await mount({ ...STACK, series: [bar('a', [1.23e15]), bar('b', [1e12])] });
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    view.update({ series: [bar('a', [1e9]), bar('b', [1.04])], reaggregation: undefined, serverTotals: new Map([['R0', 1e9 + 1.6]]) });
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('counts only the rows in the window while the table is closed', async () => {
    await mount({ ...STACK, series: [bar('a', [1, 10.04]), bar('b', [2, 10.04]), bar('c', [3, 10.04])] });
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    const zoom = (start: number, end: number) => act(() => plot.onEvents?.datazoom?.({}, { getOption: () => ({ dataZoom: [{ start, end }] }) } as never));
    zoom(0, 40);
    expect(screen.queryByText(NOTE)).toBeNull();
    openTable();
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
  });

  it('an unchanged render scans nothing, writes none of its own numbers and keeps the option', async () => {
    const view = await mount(STACK);
    openTable();
    const { option } = plot;
    expect(numbers.written).toBeGreaterThan(0);
    Object.assign(numbers, { scans: 0, written: 0 });
    const spread = vi.spyOn(Map.prototype, 'values');
    view.update({});
    const scannedTotals = spread.mock.contexts.filter(map => [...(map as Map<string, unknown>).entries()].some(([, value]) => typeof value === 'object' && value !== null && 'partial' in value));
    spread.mockRestore();
    expect(numbers).toEqual({ scans: 0, written: 0 });
    expect(scannedTotals).toEqual([]);
    expect(plot.option).toBe(option);
    // A new function with the same text is read again, but the drawing stays.
    view.update({ valueFormat: v => v.toFixed(1) });
    const formatted = plot.option;
    view.update({ valueFormat: v => v.toFixed(1) });
    expect(plot.option).toBe(formatted);
  });

  it('shows a setting that changed behind the same menu function, and scans nothing for it', async () => {
    let digits = 1;
    const view = await mount({ ...STACK, series: [bar('a', [12.5]), bar('b', [1])], valueFormat: v => v.toFixed(digits) });
    const table = openTable();
    expect(cells(table)).toEqual([['12.5', '1.0', '13.5']]);
    const { option } = plot;
    numbers.scans = 0;
    view.update({});
    expect(plot.option).toBe(option);
    digits = 3;
    view.update({});
    expect(cells(table)).toEqual([['12.500', '1.000', '13.500']]);
    expect(tooltip(0)).toContain('12.500 s');
    expect(segment('a', 12.5)).toBe('12.500');
    expect(JSON.stringify(plot.option)).toContain('13.500');
    expect(numbers.scans).toBe(0);
  });

  it.each<[string, number[], FrameProps, boolean]>([
    ['the chart added them', [1e15, -1e15, 0.51, 0.51], {}, true],
    ['the chart added them and floats lost some', [1e16, 1.4, 1.4, -1e16], {}, true],
    ['the server total differs before rounding', [1e14, -1e14, 1.4], { reaggregation: undefined, serverTotals: new Map([['R0', 1.6]]) }, false],
  ])('parts that cancel get the note only for rounding: %s', async (_, parts, more, note) => {
    await mount({ ...STACK, ...more, series: parts.map((part, i) => bar(`p${i}`, [part])) } as FrameProps);
    expect(screen.queryAllByText(NOTE)).toHaveLength(note ? 1 : 0);
  });

  it.each([[340, 320], [550, 320], [550, 170]])('draws labels and totals in one precision at %i×%i', async (width, height) => {
    await mount({ ...STACK, series: [bar('a', [337.4667, 194.62]), bar('b', [161.3, 260.18])] });
    const svg = svgOf(width, height);
    for (const text of ['337.5', '194.6', '161.3', '260.2', '498.8', '454.8']) expect(svg).toContain(`>${text}<`);
  });
});
