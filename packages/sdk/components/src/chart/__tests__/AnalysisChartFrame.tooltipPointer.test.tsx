import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import { toMs } from '../analysisChartShared';
import { frameOverrides } from '../__fixtures__/frameOverrides';
import { itemAt } from '../../itemAt';
import { overlaps, read } from './drawnText';
import { textOwners } from './textOwners';

const WIDTH = 384;
const HEIGHT = 200;
const FIRST = '2026-09-24T00:00:00';
const SECOND = '2026-09-25T00:00:00';
const { engines } = vi.hoisted(() => ({ engines: [] as echarts.ECharts[] }));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof echarts>();
  return {
    ...actual,
    init: (el: HTMLElement, theme: string | object) => {
      // EChart's outer box carries the height prop; the named image sits in a stage inside it (#3498).
      const sized = () => el.closest<HTMLElement>('[style*="height"]')!;
      const chart = actual.init(el, theme, { renderer: 'svg', width: WIDTH, height: parseFloat(sized().style.height) || HEIGHT });
      const setOption = chart.setOption.bind(chart);
      const resize = chart.resize.bind(chart);
      vi.spyOn(chart, 'resize').mockImplementation(options => resize({ width: WIDTH, height: parseFloat(sized().style.height), ...options }));
      vi.spyOn(chart, 'setOption').mockImplementation((option, options) => setOption({ ...option, animation: false }, options));
      engines.push(chart);
      return chart;
    },
  };
});
echarts.use([SVGRenderer]);

// Load the renderer with the test file so chart mount does not pay for the cold import.
await import('../EChartImpl');

// As in chartTooltipConfine, enable the actual ECharts/zrender browser event pipeline in jsdom.
const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };
let previousNode: boolean;
beforeEach(() => {
  previousNode = env.node;
  env.node = false;
  engines.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const { get } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
  // Stub only the layout of the hidden measurement box. A long row consumes two visual lines.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.hasAttribute('data-chart-tooltip-probe')) return get!.call(this);
    expect(this.style.maxWidth).toBe(`${WIDTH}px`);
    expect(this.style.overflowWrap).toBe('anywhere');
    const lines = this.innerHTML.split('<br>').reduce((sum, row) => sum + (row.includes('wrap-me') ? 2 : 1), 0);
    return 22 + lines * 18;
  });
});
afterEach(() => {
  cleanup();
  env.node = previousNode;
  vi.restoreAllMocks();
});

function line(index: number, points: ChartSeries['points'], extra?: Partial<ChartSeries>): ChartSeries {
  return { id: `s${index}`, name: `S${index}`, unit: 's', kind: 'line', color: 'chart-blue', points, ...extra };
}

const ten = Array.from({ length: 10 }, (_, k) => line(k, [[FIRST, 100 - k * 10], [SECOND, 100 - k * 10]]));

async function mount(series: ChartSeries[], extra?: Partial<AnalysisChartFrameProps>) {
  const tree = (height: number) => (
    <I18nProvider><DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <AnalysisChartFrame chartId="fit" title="Fit" unit="s" {...frameOverrides({ xType: 'time', height, ...extra })} series={series} />
    </DeclaredQueryPanelContext.Provider></I18nProvider>
  );
  const view = render(tree(HEIGHT));
  await act(() => vi.dynamicImportSettled());
  const root = screen.getByRole('img', { name: /^Fit:/ });
  // The named image commits before the lazily loaded EChartImpl's mount effect creates the engine; under load the query resolves in between (#3577).
  await waitFor(() => expect(engines[0]).toBeDefined());
  const chart = engines[0]!;
  return { chart, root, resize: (height: number) => {
    view.rerender(tree(height));
    act(() => chart.resize());
  } };
}

function hover(chart: echarts.ECharts, seriesIndex: number, point: [number | string, number | string]) {
  const [x, y] = chart.convertToPixel({ seriesIndex }, point);
  act(() => {
    chart.getZr().handler.dispatch('mousemove', { zrX: x, zrY: y });
  });
}

/** ECharts appends the HTML tooltip to EChart's sibling host, outside the named image (#3498). */
function tipOf(root: HTMLElement) {
  return root.nextElementSibling!.lastElementChild as HTMLElement;
}

function rows(root: HTMLElement) {
  const tip = tipOf(root);
  expect(tip.style.visibility).not.toBe('hidden');
  expect(tip.style.display).not.toBe('none');
  return tip.innerHTML.split('<br>');
}

describe('Frame axis tooltip measured fit through ECharts', () => {
  it('cuts ten series to the measured box and refreshes the pin on a vertical move at the same x', async () => {
    const { chart, root } = await mount(ten);
    // Exercise TooltipView's axis cache without its item-hover handler clearing it on every move.
    act(() => chart.setOption({ axisPointer: { triggerOn: 'mousemove' }, tooltip: { triggerOn: 'click' } }));
    const x = toMs(FIRST);
    hover(chart, 9, [x, 10]);
    expect(rows(root)).toHaveLength(9);
    expect(rows(root).at(-1)).toContain('외 3개');
    expect(rows(root).join('')).toContain('S9:');
    expect(rows(root).join('')).not.toContain('S6:');

    const actions = vi.spyOn(chart, 'dispatchAction');
    hover(chart, 9, [x, 10]);
    expect(actions.mock.calls.filter(([action]) => action.type === 'hideTip')).toHaveLength(0);

    hover(chart, 8, [x, 20]);
    expect(rows(root).join('')).toContain('S8:');
    expect(rows(root).join('')).not.toContain('S9:');

    act(() => {
      chart.getZr().trigger('globalout', {});
      const [px, py] = chart.convertToPixel({ seriesIndex: 8 }, [x, 20]);
      chart.dispatchAction({ type: 'showTip', x: px, y: py });
    });
    expect(rows(root).join('')).toContain('S6:');
    expect(rows(root).join('')).not.toContain('S8:');
  });

  it('pins a low-ranked line at its cumulative stack position', async () => {
    const { chart, root } = await mount(ten, { stackMode: 'stack', reaggregation: 'sum' });
    const total = ten.reduce((sum, series) => sum + Number(series.points[0]?.[1]), 0);
    hover(chart, 9, [toMs(FIRST), total]);
    expect(rows(root).join('')).toContain('S9:');
    expect(rows(root).join('')).not.toContain('S6:');
  });

  it('pins a low-ranked right-axis value by its plotted pixel', async () => {
    const left = Array.from({ length: 9 }, (_, k) => line(k, [[FIRST, 490 + k], [SECOND, 1000]]));
    const right = line(9, [[FIRST, 50], [SECOND, 100]], { axis: 'right', unit: '%' });
    const { chart, root } = await mount([...left, right], { vertical: { rightAxis: { unit: '%' } } });
    hover(chart, 9, [toMs(FIRST), 50]);
    expect(rows(root).join('')).toContain('S9: <strong>50 %</strong>');
    expect(rows(root).at(-1)).toContain('외 3개');
  });

  it('reads the resized height at hover and keeps the option', async () => {
    const { chart, root, resize } = await mount(ten);
    const x = toMs(FIRST);
    hover(chart, 0, [x, 100]);
    expect(rows(root).at(-1)).toContain('외 3개');
    const optionCalls = vi.mocked(chart.setOption).mock.calls.length;
    resize(160);
    expect(chart.getHeight()).toBe(160);
    expect(vi.mocked(chart.setOption).mock.calls).toHaveLength(optionCalls);
    hover(chart, 0, [x, 100]);
    expect(rows(root).at(-1)).toContain('외 5개');
  });

  it('measures repeated timestamps as separate rows from the same series', async () => {
    const series = line(0, [...ten.map((_, k): [string, number] => [FIRST, 10 + k]), [SECOND, 30]]);
    const { chart, root } = await mount([series]);
    hover(chart, 0, [toMs(FIRST), 19]);
    expect(rows(root)).toHaveLength(9);
    expect(rows(root).filter(row => row.includes('S0:'))).toHaveLength(7);
    expect(rows(root).at(-1)).toContain('외 3개');
  });

  it('keeps the given rows when a sparse timestamp exactly fits', async () => {
    const series = ten.map((s, k) => ({ ...s, points: [...(k === 9 ? [] : [[FIRST, 10 + k] as [string, number]]), [SECOND, 100] as [string, number]] }));
    const { chart, root } = await mount(series, { height: 202 });
    hover(chart, 0, [toMs(FIRST), 10]);
    expect(rows(root).slice(1).map(row => /S\d+/.exec(row)?.[0])).toEqual(ten.slice(0, 9).map(s => s.name));
    expect(rows(root).join('')).not.toContain('외');
  });

  it('counts wrapping and the mark in the visible row-pitch window and escapes the category', async () => {
    const label = '<b>category</b>';
    const categories = [label, ...Array.from({ length: 14 }, (_, k) => `row${k}`)];
    const bars = ten.map((s, k) => ({ ...s, kind: 'bar' as const, name: k === 0 ? 'wrap-me' : s.name,
      points: categories.map((category): [string, number] => [category, 100 - k * 10]) }));
    const { chart, root } = await mount(bars, {
      orientation: 'horizontal', xType: 'category', tooltipMode: 'axis',
      horizontal: { rowPitch: 28, categoryValueMarks: { label: 'mark', byCategory: new Map([[label, 65]]) } },
    });
    expect(chart.getHeight()).toBeGreaterThan(HEIGHT);
    root.parentElement!.style.overflowY = 'auto';
    Object.defineProperty(root.parentElement, 'clientHeight', { configurable: true, value: HEIGHT });
    hover(chart, 9, [10, label]);
    expect(tipOf(root).querySelector('strong')?.textContent).toBe('100 s');
    expect(rows(root)[0]).toContain('&lt;b&gt;category&lt;/b&gt;');
    expect(rows(root).join('')).not.toContain('<b>');
    expect(rows(root).join('')).toContain('S9:');
    expect(rows(root).at(-2)).toContain('외 5개');
    expect(rows(root).at(-1)).toContain('mark: 65 s');
  });
});

describe('Frame axis tooltip row form and clipped geometry (#3499)', () => {
  it('opens with one formatted time header from the engine', async () => {
    const { chart, root } = await mount(ten.slice(0, 3));
    hover(chart, 0, [toMs(FIRST), 100]);
    expect(rows(root)[0]).toBe('2026-09-24 00:00:00');
    expect(rows(root).join('')).not.toContain(FIRST);
  });

  it('keeps the full date and time in the header where the tick text is short (#4577)', async () => {
    const hours = ['2026-09-24T21:00:00', '2026-09-24T22:00:00', '2026-09-24T23:00:00'];
    const { chart, root } = await mount([line(0, hours.map((x, index) => [x, 100 + index]))]);
    const axis = (chart.getOption() as { xAxis: { axisLabel: { formatter: (value: number, index: number) => string } }[] }).xAxis[0]!;
    expect(axis.axisLabel.formatter(toMs(hours[1]!), 1)).toBe('22:00');
    hover(chart, 0, [toMs(hours[1]!), 101]);
    expect(rows(root)[0]).toBe('2026-09-24 22:00:00');
  });

  it('shows a native color dot and a bold value in each series row', async () => {
    const { chart, root } = await mount(ten.slice(0, 3));
    hover(chart, 0, [toMs(FIRST), 100]);
    const tip = tipOf(root);
    expect([...tip.querySelectorAll('span')].map(dot => dot.style.borderRadius)).toEqual(['10px', '10px', '10px']);
    expect([...tip.querySelectorAll('strong')].map(value => value.textContent)).toEqual(['100 s', '90 s', '80 s']);
  });

  it('pins the low-ranked segment under the pointer inside a horizontal stack', async () => {
    const bars = [100, 20, ...Array<number>(8).fill(30)].map((value, k) => line(k, [['row', value]], { kind: 'bar' }));
    const { chart, root } = await mount(bars, { orientation: 'horizontal', xType: 'category', tooltipMode: 'axis', stackMode: 'stack', reaggregation: 'sum' });
    hover(chart, 1, [103, 'row']);
    expect(rows(root).join('')).toContain('S1:');
    expect(rows(root).at(-1)).toContain('외');
  });

  it.each([
    ['overflow', 'auto'],
    ['contain', 'paint'],
  ])('fits and places the tooltip inside an enclosing dock viewport with %s: %s', async (property, value) => {
    const { chart, root } = await mount(ten);
    const panel = root.parentElement!.parentElement!;
    panel.style.setProperty(property, value);
    Object.defineProperty(panel, 'clientHeight', { configurable: true, value: 140 });
    Object.defineProperty(panel, 'clientWidth', { configurable: true, value: WIDTH });
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 30, WIDTH, 140));
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
    hover(chart, 0, [toMs(FIRST), 100]);
    const shown = rows(root);
    const height = 22 + shown.length * 18;
    expect(height).toBeLessThanOrEqual(140);
    expect(shown.at(-1)).toContain('외 6개');
    const tooltip = chart.getOption().tooltip as { position: (
      point: [number, number], params: unknown, dom: Element, rect: unknown, sizes: { contentSize: [number, number] }
    ) => [number, number] }[];
    const [, top] = tooltip[0]!.position([100, 160], [], tipOf(root), null, { contentSize: [100, height] });
    expect(top).toBeGreaterThanOrEqual(30);
    expect(top + height).toBeLessThanOrEqual(170);
  });

  it('keeps all fitting rows and the chart width inside a paint-contained inline ancestor', async () => {
    const series = ten.slice(0, 3);
    const { chart, root } = await mount(series);
    const wrapper = root.parentElement!.parentElement!;
    wrapper.prepend('Results');
    wrapper.style.display = 'inline';
    wrapper.style.contain = 'paint';
    wrapper.style.overflow = 'visible';
    // The text generates an inline fragment even though the inline box has zero client dimensions.
    const fragment = new DOMRect(0, 0, 64, 18);
    vi.spyOn(wrapper, 'getClientRects').mockReturnValue(Object.assign([fragment], { item: (index: number) => index === 0 ? fragment : null }));
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(fragment);
    expect([wrapper.clientWidth, wrapper.clientHeight]).toEqual([0, 0]);

    hover(chart, 0, [toMs(FIRST), 100]);
    expect(rows(root)).toHaveLength(series.length + 1);
    const tip = tipOf(root);
    expect([...tip.querySelectorAll('strong')].map(value => value.textContent)).toEqual(['100 s', '90 s', '80 s']);
    expect(tip.style.maxWidth).toBe('100%');
  });

  it('does not count an ordinary inline element whose name is an object key as atomic', async () => {
    const series = ten.slice(0, 3);
    const { chart, root } = await mount(series);
    const panel = root.parentElement!.parentElement!;
    const wrapper = document.createElement('constructor');
    panel.before(wrapper);
    wrapper.append('Results', panel);
    wrapper.style.display = 'inline';
    wrapper.style.contain = 'paint';
    wrapper.style.overflow = 'visible';
    const fragment = new DOMRect(0, 0, 64, 18);
    vi.spyOn(wrapper, 'getClientRects').mockReturnValue(Object.assign([fragment], { item: (index: number) => index === 0 ? fragment : null }));
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(fragment);
    hover(chart, 0, [toMs(FIRST), 100]);
    expect(rows(root)).toHaveLength(series.length + 1);
    expect(tipOf(root).style.maxWidth).toBe('100%');
  });

  // An inline fieldset or button stays `display: inline` but its box is atomic, so paint containment clips both axes.
  it.each(['fieldset', 'button'])('fits and places the tooltip inside a paint-contained inline %s', async tag => {
    const { chart, root } = await mount(ten);
    const panel = root.parentElement!.parentElement!;
    const box = document.createElement(tag);
    if (tag === 'button') box.style.appearance = 'none';
    panel.before(box);
    box.append(panel);
    box.style.display = 'inline';
    box.style.contain = 'paint';
    box.style.overflow = 'visible';
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 140 });
    Object.defineProperty(box, 'clientWidth', { configurable: true, value: WIDTH });
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 30, WIDTH, 140));
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, WIDTH, HEIGHT));
    expect(getComputedStyle(box).display).toBe('inline');
    hover(chart, 0, [toMs(FIRST), 100]);
    const shown = rows(root);
    const height = 22 + shown.length * 18;
    expect(height).toBeLessThanOrEqual(140);
    expect(shown.at(-1)).toContain('외 6개');
    const tooltip = chart.getOption().tooltip as { position: (
      point: [number, number], params: unknown, dom: Element, rect: unknown, sizes: { contentSize: [number, number] }
    ) => [number, number] }[];
    const [, top] = tooltip[0]!.position([100, 160], [], tipOf(root), null, { contentSize: [100, height] });
    expect(top).toBeGreaterThanOrEqual(30);
    expect(top + height).toBeLessThanOrEqual(170);
  });

  it('keeps the first equally close pixel candidate and skips a null value', async () => {
    const series = ten.map((s, k) => k > 2 ? s : { ...s, points: [[FIRST, k === 0 ? null : 1], [SECOND, 100]] as ChartSeries['points'] });
    const { chart, root } = await mount(series);
    hover(chart, 1, [toMs(FIRST), 1]);
    const shown = rows(root).join('');
    expect(shown).toContain('S1:');
    expect(shown).not.toMatch(/S0:|S2:/);
  });
});

// A bar whose glyph has no room still tells its judgement in words (#4778).
describe('the judgement of a bar whose status glyph is left out', () => {
  const GAP = 5;
  const status = { tone: 'warning' as const, label: '상한 초과', reason: '기준 미확정', marker: '!' };
  const kept = { tone: 'neutral' as const, label: '판정 보류', marker: '?' };
  // A percent stack ends with the plot, so no glyph can move past its bars.
  it.each([
    { why: 'over the plot edge', values: [1, 99], stackMode: 'stack' as const, bar: 0, beside: 1 },
    { why: 'on the glyph of a longer piece', values: [90, 7, 3], stackMode: 'percent' as const, bar: 2, beside: 1 },
  ])('stands in the tooltip and in «표로 보기»: $why', async ({ why, values, stackMode, bar, beside }) => {
    const series = values.map((value, k) => line(k, [['row', value], ['other', value]], { kind: 'bar' }));
    const { chart, root } = await mount(series, {
      orientation: 'horizontal', xType: 'category', stackMode, reaggregation: 'sum',
      pointStatus: ({ seriesId, x }) => x !== 'row' ? undefined : seriesId === `s${bar}` ? status : seriesId === `s${beside}` ? kept : undefined,
    });
    // Two rows a series, in the order of the series.
    const { plot, bars } = read(chart);
    const piece = itemAt(bars, bar * 2);
    const glyphs = textOwners(chart).filter(({ role }) => role === 'K');
    expect(glyphs.map(({ text }) => text), 'only the glyph of the other piece is drawn').toEqual(['?']);
    const other = itemAt(glyphs, 0).box;
    const engine = { ...other, x: piece.x + piece.width - GAP - other.width };
    expect({ edge: engine.x < plot.x, glyph: overlaps(engine, other) }, why).toEqual({ edge: bar === 0, glyph: bar !== 0 });

    act(() => { chart.getZr().handler.dispatch('mousemove', { zrX: piece.x + piece.width / 2, zrY: piece.y + piece.height / 2 }); });
    const own = rows(root).filter(row => row.includes(`S${bar}:`));
    expect(own).toHaveLength(1);
    expect(own[0]).toContain('상한 초과 · 기준 미확정');

    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = within(screen.getByRole('table'));
    expect(table.getByRole('row', { name: /^row/ })).toHaveTextContent(`S${bar}: ! 상한 초과 · 기준 미확정`);
    expect(table.getByRole('row', { name: /^other/ })).not.toHaveTextContent('상한 초과');
    expect(textOwners(chart).filter(({ role }) => role === 'K').map(({ text }) => text), 'the same chart, still without the glyph').toEqual(['?']);
  });
});
