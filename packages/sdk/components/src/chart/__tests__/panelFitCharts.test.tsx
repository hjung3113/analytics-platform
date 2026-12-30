import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactElement } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, HeatmapChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GraphicComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitDockPanelGeometry } from '../../dock/panelGeometry';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { EChartProps } from '../EChart';
import '../chartTextLayout';

echarts.use([BarChart, CustomChart, HeatmapChart, LineChart, PieChart, ScatterChart, BrushComponent, DataZoomComponent, GraphicComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, VisualMapComponent, SVGRenderer]);

/** The height of each drawing the engine is given, in order: another one than the last is a resize. */
const drawn: number[] = [];
let plot: EChartProps | undefined;
vi.mock('../EChartImpl', () => {
  // As the engine: it starts, and learns a size, in an effect.
  const Engine = (props: EChartProps) => {
    const { height = NaN } = props;
    useEffect(() => { plot = props; if (drawn.at(-1) !== height) drawn.push(height); });
    return <div role="img" aria-label={props.ariaLabel} />;
  };
  return { loadSankeySeries: () => import('../sankeySeries'), default: Engine };
});

/** A page of blocks: a line of text is 20px high, a line of the legend 20px in a box with 4px above and below, and three entries of 100px stand on one. */
const TOOLBAR = 32; const LINE = 20; const ENTRY = 100;
const panel = { width: 340, height: 0 };
/** How much wider the letters of the present font are. */
let letters = 1;
const reads = { count: 0 };
const flow = (element: Element): Element[] => [...element.children].flatMap(child => {
  const { display, position } = getComputedStyle(child);
  return display === 'contents' ? flow(child) : display === 'none' || position === 'absolute' ? [] : [child];
});
const perLine = () => Math.max(1, Math.floor(panel.width / (ENTRY * letters)));
function rectOf(element: Element): DOMRect {
  reads.count += 1;
  if (getComputedStyle(element).display === 'none') return new DOMRect();
  const { width } = panel;
  const own = Number.parseFloat((element as HTMLElement).style.height);
  const part = (element as HTMLElement).dataset.fillPart;
  if (part === 'toolbar') return new DOMRect(0, 0, width, TOOLBAR);
  if (part === 'hint' || part === 'quiet') return new DOMRect(0, 0, width, LINE);
  if (part === 'slack') return new DOMRect(0, 0, width, (element as HTMLElement).style.height === 'auto' ? LINE : 36);
  if (part === 'legend') return new DOMRect(0, 0, width, own || Math.ceil(flow(element).length / perLine()) * LINE + 8);
  if (part === 'side') return new DOMRect(0, 0, 128, own || Math.max(flow(element).length, element.querySelectorAll('li, label').length) * LINE + 8);
  if (part === 'table') return new DOMRect(0, 0, width, 600);
  const list = element.closest('[data-fill-part="legend"]');
  if (list) {
    const at = flow(list).indexOf(element);
    if (at >= 0) return new DOMRect(at % perLine() * ENTRY * letters, 4 + Math.floor(at / perLine()) * LINE, (ENTRY - 10) * letters, LINE);
  }
  if (element.matches('[aria-label="선택 요약"]')) return new DOMRect(0, 0, width, LINE);
  return new DOMRect();
}
const observers = new Set<() => void>();
const fonts = Object.assign(new EventTarget(), { status: 'loaded', ready: new Promise(() => {}) });
let sheet: HTMLStyleElement;
beforeEach(() => {
  drawn.length = 0; observers.clear(); plot = undefined; letters = 1; panel.width = 340; reads.count = 0;
  sheet = document.head.appendChild(document.createElement('style'));
  sheet.textContent = '*{margin:0;padding:0}.contents{display:contents}.hidden,[hidden]{display:none!important}.absolute,.sr-only{position:absolute}.max-h-20{max-height:80px}[data-fill-part="legend"]{padding-bottom:4px}';
  setChartTextMeasurer(text => text.length * 6 * letters);
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  vi.stubGlobal('ResizeObserver', class {
    private readonly targets = new Set<Element>();
    private readonly report: () => void;
    constructor(callback: ResizeObserverCallback) {
      this.report = () => { this.targets.forEach(target => { callback([{ target, contentRect: new DOMRect(0, 0, panel.width, panel.height) } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }); };
      observers.add(this.report);
    }
    observe(target: Element) { this.targets.add(target); }
    unobserve(target: Element) { this.targets.delete(target); }
    disconnect() { observers.delete(this.report); }
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => panel.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => panel.height);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return rectOf(this); });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => { cleanup(); sheet.remove(); localStorage.clear(); setChartTextMeasurer(undefined); Reflect.deleteProperty(document, 'fonts'); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const resize = (height: number, width = panel.width) => { Object.assign(panel, { height, width }); act(() => { observers.forEach(report => { report(); }); }); };
const ui = (chart: ReactElement) => <I18nProvider>{chart}</I18nProvider>;
async function mount(height: number, chart: ReactElement) {
  panel.height = height;
  const view = render(ui(chart));
  await screen.findByRole('img');
  // What the engine learned before its first frame is no resize of a drawing.
  drawn.splice(0, drawn.length - 1);
  return view;
}
const part = (name: string) => [...document.querySelectorAll<HTMLElement>(`[data-fill-part="${name}"]`)].filter(element => getComputedStyle(element).display !== 'none' && !element.classList.contains('sr-only'));
const more = () => document.querySelector<HTMLElement>('[data-fill-part="more"]');
/** What a reader sees: the lines on how to use it, whether «선택 없음» stands, the lines of the legend, «+N», and the height the engine draws in. */
const shown = () => {
  const legend = part('legend')[0];
  return [part('hint').length, part('quiet').length, legend ? (rectOf(legend).height - 8) / LINE : 0, more()?.textContent ?? '', plot?.height];
};

const names = ['가', '나', '다', '라', '마', '바', '사'];
const seriesOf = (count: number) => names.slice(0, count).map((name, i): ChartSeries => ({ id: `s${i}`, name, color: 'chart-series-1', kind: 'bar', points: [['갑', 3 + i], ['을', 5 + i]] }));
const frame = (count: number, over: { fillMin?: number; height?: number; legend?: boolean; unit?: string } = {}) => {
  const { unit = '건', ...rest } = over;
  return <AnalysisChartFrame chartId="f" title="차트" unit={unit} size="fill" chrome="standard" series={seriesOf(count)} valueFormat={String} xType="category" {...rest} />;
};
const chart = (spec: ChartSpec) => <AnalysisChart chartId="c" title="차트" unit="건" size="fill" chrome="standard" spec={spec} />;
const slices = names.map((label, i) => ({ id: `s${i}`, label, value: 10 + i }));
const donut = () => chart({ kind: 'donut', slices });
const topN = () => chart({ kind: 'topNBar', items: slices.map(item => ({ ...item, colorToken: 'chart-series-1' as const })), topN: 7, defaultExpanded: true });

/** 32px of each height are the toolbar. A chart with axes needs 60% of the rest and 48px for the lines of its axes, so the texts have 7, 19, 35 and 67px; the others have 55, 67, 83 and 115px. */
const HEIGHTS = [170, 200, 240, 320] as const;
type Shown = [hints: number, quiet: number, lines: number, more: string, plot: number];
const KINDS: [string, ReactElement, [Shown, Shown, Shown, Shown]][] = [
  ['Frame', frame(2), [[0, 0, 1, '', 110], [0, 0, 1, '', 140], [0, 0, 1, '', 180], [1, 0, 1, '', 240]]],
  ['Frame, seven series', frame(7), [[0, 0, 1, '+4', 110], [0, 0, 1, '+4', 140], [0, 0, 1, '+4', 180], [0, 0, 2, '+1', 240]]],
  ['Top N', topN(), [[0, 0, 0, '', 138], [0, 0, 0, '', 168], [0, 1, 0, '', 188], [1, 1, 0, '', 248]]],
  ['Pareto', chart({ kind: 'pareto', items: slices }), [[0, 0, 1, '', 110], [0, 0, 1, '', 140], [0, 0, 1, '', 180], [0, 1, 1, '', 240]]],
  ['box plot', chart({ kind: 'boxPlot', whisker: 'minMax', groups: slices.map(({ id, label }) => ({ id, label, stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5, n: 5 } })) }), [[0, 0, 0, '', 138], [0, 0, 0, '', 168], [0, 1, 0, '', 188], [0, 1, 0, '', 268]]],
  ['scatter', chart({ kind: 'scatter', xLabel: 'x', xUnit: 'm', yLabel: 'y', points: [{ id: 'a', x: 1, y: 2, group: '가' }, { id: 'b', x: 2, y: 3, group: '나' }] }), [[0, 0, 1, '', 110], [0, 0, 1, '', 140], [0, 0, 1, '', 180], [0, 1, 1, '', 240]]],
  ['histogram', chart({ kind: 'histogram', xLabel: 'x', xUnit: 'm', values: [1, 2, 2, 3, 3, 3], binning: { width: 1 } }), [[0, 0, 0, '', 138], [0, 0, 0, '', 168], [0, 0, 0, '', 208], [0, 0, 0, '', 288]]],
  ['heatmap', chart({ kind: 'heatmap', xLabels: ['갑', '을'], yLabels: ['가'], cells: [{ x: '갑', y: '가', value: 1 }, { x: '을', y: '가', value: null }] }), [[0, 0, 1, '', 110], [0, 0, 1, '', 140], [0, 0, 1, '', 180], [0, 1, 1, '', 240]]],
  ['donut', donut(), [[0, 0, 2, '', 90], [0, 0, 2, '', 120], [0, 1, 2, '', 140], [0, 1, 2, '', 220]]],
  ['Sankey', chart({ kind: 'sankey', items: slices, paths: [{ steps: ['s0', 's1'], value: 3 }, { steps: ['s0', 's2'], value: 4 }] }), [[1, 0, 1, '', 90], [1, 0, 1, '', 120], [1, 0, 1, '', 160], [1, 0, 1, '', 240]]],
];

describe('a chart that fills a low panel (#4557)', () => {
  it.each(KINDS)('%s: shows what the height has room for, on the way up and down', async (_kind, element, expected) => {
    await mount(HEIGHTS[0], element);
    const up = HEIGHTS.map(height => { resize(height); return shown(); });
    expect(up).toEqual(expected);
    expect([...HEIGHTS].reverse().map(height => { resize(height); return shown(); }).reverse()).toEqual(up);
  });

  it.each<[string, () => ReactElement, string[]]>([
    ['Top N', topN, ['1 1 0', '0 1 0', '0 0 0']],
    ['donut', donut, ['0 1 2', '0 0 2', '0 0 1']],
    ['Frame', () => frame(7), ['1 0 3', '0 0 3', '0 0 2', '0 0 1']],
  ])('%s: the how-to goes first, then «선택 없음», then the legend line by line', async (_kind, element, order) => {
    await mount(600, element());
    const seen = Array.from({ length: 48 }, (_, i) => { resize(600 - 10 * i); const [hints, quiet, lines] = shown(); return `${String(hints)} ${String(quiet)} ${String(lines)}`; });
    expect(seen.filter((state, i) => state !== seen[i - 1])).toEqual(order);
  });

  it('opens the whole legend behind «+N», where a series can be hidden, and gives the focus back', async () => {
    await mount(170, frame(7));
    const button = screen.getByRole('button', { name: '+4 범례 모두 보기' });
    // What is behind the button is out of reach in the row.
    expect(part('legend')[0]!.querySelectorAll('[data-legend-hidden]')).toHaveLength(4);
    act(() => { button.focus(); });
    fireEvent.click(button);
    const list = await screen.findByRole('dialog', { name: '범례' });
    expect(within(list).getAllByRole('checkbox')).toHaveLength(7);
    fireEvent.click(within(list).getByRole('checkbox', { name: /사/ }));
    await waitFor(() => { expect((plot!.option as { series: { id: string; data: unknown[] }[] }).series.filter(({ id, data }) => /^s\d$/.test(id) && data.length)).toHaveLength(6); });
    expect(within(list).getByRole('checkbox', { name: /사/ })).not.toBeChecked();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    expect(document.activeElement).toBe(more());
  });

  it.each([
    ['a click', (tip: HTMLElement) => { fireEvent.pointerDown(tip, { pointerType: 'mouse' }); fireEvent.click(tip); }],
    ['a tap', (tip: HTMLElement) => { fireEvent.pointerDown(tip, { pointerType: 'touch' }); fireEvent.pointerUp(tip, { pointerType: 'touch' }); fireEvent.click(tip); }],
    ['the focus', (tip: HTMLElement) => { tip.focus(); }],
  ])('says how to use the chart in the tip of its heading, which %s opens', async (_how, open) => {
    await mount(170, topN());
    expect(part('hint')).toHaveLength(0);
    act(() => { open(screen.getByRole('button', { name: '차트 설명' })); });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('클릭');
    // A higher panel has it under the plot again, and this chart then has no tip (once focus leaves it, #4560 C1).
    resize(400);
    if (document.activeElement instanceof HTMLElement) act(() => { (document.activeElement as HTMLElement).blur(); });
    expect(part('hint')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '차트 설명' })).toBeNull();
  });

  it('says in the tip of a Frame why no note can be left, once the line under the plot is gone', async () => {
    await mount(170, frame(2));
    expect(part('hint')).toHaveLength(0);
    act(() => { screen.getByRole('button', { name: '차트 설명' }).focus(); });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('이 화면에서 주석을 남길 수 없습니다.');
  });

  it('puts one entry more behind «+N» where the button would not fit beside the last', async () => {
    panel.width = 312;
    await mount(170, frame(7));
    expect(more()).toHaveTextContent('+5');
    expect(part('legend')[0]!.querySelectorAll('[data-legend-hidden]')).toHaveLength(5);
  });

  it('never leaves a selection out', async () => {
    await mount(170, donut());
    expect(shown()).toEqual([0, 0, 2, '', 90]);
    act(() => { (plot!.onEvents!.click as (event: object) => void)({ componentType: 'series', seriesIndex: 0, dataIndex: 1, name: '나', event: { event: new MouseEvent('click') } }); });
    expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('1개 선택');
    // The legend gives it a line.
    expect(shown()).toEqual([0, 0, 1, '+3', 90]);
  });

  it.each([['Frame', () => frame(7)], ['Top N', topN], ['donut', donut]] as const)('%s: an open table takes the place of the legend and the plot, under the toolbar', async (_kind, element) => {
    await mount(170, element());
    const height = plot!.height;
    fireEvent.click(screen.getByRole('button', { name: /표/ }));
    expect(part('table')).toHaveLength(1);
    expect(part('table')[0]!).toHaveStyle({ flex: '1 1 0' });
    expect(getComputedStyle(part('table')[0]!.querySelector('thead')!.closest('table')!).display).not.toBe('none');
    expect(getComputedStyle(document.querySelector('[data-fill-part="plot"]')!.closest('[hidden]')!).display).toBe('none');
    expect(part('toolbar')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /표/ }));
    expect(part('table')).toHaveLength(0);
    // The engine never knew.
    expect(drawn).toEqual([height]);
  });

  it('keeps the least height a menu declares, and everything around the plot', async () => {
    await mount(170, frame(7, { fillMin: 200 }));
    expect(shown().slice(0, 4)).toEqual([1, 0, 3, '']);
    expect(plot!.height).toBeGreaterThanOrEqual(200);
  });
  it('leaves a chart with a height of its own as it is', async () => {
    await mount(170, frame(7, { height: 300 }));
    expect(shown()).toEqual([1, 0, 3, '', 300]);
  });

  it('measures again when a font arrives, and when the legend or a text changes', async () => {
    const view = await mount(170, frame(7));
    expect(more()).toHaveTextContent('+4');
    letters = 1.5;
    act(() => { fonts.dispatchEvent(new Event('loadingdone')); });
    await waitFor(() => { expect(more()).toHaveTextContent('+5'); });
    view.rerender(ui(frame(6)));
    expect(more()).toHaveTextContent('+4');
    view.rerender(ui(frame(2)));
    expect(more()).toBeNull();
  });

  it('resizes the engine once for each change, and reads nothing where nothing changed', async () => {
    const view = await mount(170, frame(7));
    expect(drawn).toHaveLength(1);
    for (const height of [200, 240, 320, 170]) {
      drawn.length = 0; drawn.push(plot!.height!); reads.count = 0;
      resize(height);
      expect(drawn, `${String(height)}px`).toHaveLength(2);
      // The parts are as high as they were: only the division is done again.
      expect(reads.count, `${String(height)}px`).toBe(0);
    }
    drawn.length = 0; drawn.push(plot!.height!); reads.count = 0;
    view.rerender(ui(frame(7)));
    resize(170);
    expect(drawn).toHaveLength(1);
    expect(reads.count).toBe(0);
  });

  it('follows a docked panel when its sash is let go, once', async () => {
    panel.height = 170;
    render(ui(<div data-dock-panel="" data-testid="dock">{frame(7)}</div>));
    await screen.findByRole('img');
    drawn.splice(0, drawn.length - 1);
    panel.height = 320;
    act(() => { commitDockPanelGeometry([screen.getByTestId('dock')]); });
    expect(shown().slice(0, 4)).toEqual([0, 0, 2, '+1']);
    expect(drawn).toHaveLength(2);
  });

  describe('gives the room around the drawing to the drawing', () => {
    /** What the engine lays out from the option of the chart at a height. */
    async function laidOut(element: ReactElement, height: number) {
      await mount(170, element);
      const engine = echarts.init(null, undefined, { renderer: 'svg', ssr: true, width: 550, height });
      try {
        engine.setOption({ ...plot!.option, animation: false });
        const model = (engine as unknown as { getModel: () => { getComponent: (type: string) => { option: { bottom: number; top: number } } | undefined; getSeriesByIndex: (index: number) => { getData: () => { getItemLayout: (index: number) => { r: number; r0: number } } } } }).getModel();
        return { grid: model.getComponent('grid')?.option, ring: model.getSeriesByIndex(0).getData().getItemLayout(0) };
      } finally { engine.dispose(); }
    }
    it.each<[string, ReactElement, number, number, number]>([
      ['Frame', frame(2), 24, 34, 44],
      ['scatter', chart({ kind: 'scatter', xLabel: 'x', xUnit: 'm', yLabel: 'y', points: [{ id: 'a', x: 1, y: 2 }] }), 28, 38, 56],
      ['Pareto', chart({ kind: 'pareto', items: slices }), 4, 14, 24],
      ['heatmap', chart({ kind: 'heatmap', xLabels: ['갑'], yLabels: ['가'], cells: [{ x: '갑', y: '가', value: 1 }] }), 4, 14, 16],
    ])('%s: under the plot', async (_kind, element, low, between, high) => {
      const bottoms = [];
      for (const height of [100, 180, 300]) { bottoms.push((await laidOut(element, height)).grid?.bottom); cleanup(); }
      expect(bottoms).toEqual([low, between, high]);
    });
    it('around a ring, which never gets smaller in a higher panel', async () => {
      const { ring } = await laidOut(donut(), 100);
      expect([ring.r, ring.r0].map(Math.round)).toEqual([48, 33]);
      cleanup();
      let last = 0;
      for (let height = 100; height <= 260; height += 8) {
        const { r } = (await laidOut(donut(), height)).ring; cleanup();
        expect(r).toBeGreaterThanOrEqual(last - 0.01); last = r;
      }
      expect(last).toBeCloseTo(260 * 0.4);
    });
    it('and leaves a chart of a fixed size as it is', async () => {
      expect((await laidOut(<AnalysisChartFrame chartId="f" title="차트" unit="건" size="regular" chrome="standard" series={seriesOf(2)} valueFormat={String} xType="category" />, 100)).grid?.bottom).toBe(44);
    });
  });

  it('B2-2: drops «선택 없음» when a side legend is cut, even if the plot already has >= 60%', async () => {
    const manySlices = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, label: `항목 ${i + 1}`, value: 10 }));
    await mount(170, <AnalysisChart chartId="c" title="차트" unit="건" size="fill" chrome="standard" legendPlacement="side" spec={{ kind: 'donut', slices: manySlices }} />);
    // Room under toolbar = 170 - 32 = 138; quiet = 20 -> plot would be 118 (85.5% >= 60%), but 6 side entries = 128px > 118px (cut!).
    expect(screen.getByText('선택 없음')).toHaveClass('sr-only');
  });

  it('C1: holds the present cut while focus is in legend keys, +N, its popover, hints tip, or idle summary, and refits when focus leaves', async () => {
    // 1. Legend key focused -> shrink from 320 (2 lines) to 170 (would cut to 1 line)
    await mount(320, frame(7));
    expect(more()).toHaveTextContent('+1');
    const secondLineKey = screen.getByRole('checkbox', { name: /라/ });
    act(() => { secondLineKey.focus(); });
    resize(170);
    expect(secondLineKey.closest('[data-legend-hidden]')).toBeNull();
    expect(document.activeElement).toBe(secondLineKey);
    expect(more()).toHaveTextContent('+1');
    act(() => { secondLineKey.blur(); });
    expect(more()).toHaveTextContent('+4');

    // 2. +N trigger focused -> grow to 400 (all keys would fit)
    const trigger = more()!;
    act(() => { trigger.focus(); });
    resize(400);
    expect(more()).toBe(trigger);
    expect(document.activeElement).toBe(trigger);
    act(() => { trigger.blur(); });
    expect(more()).toBeNull();

    // 3. +N popover checkbox focused -> grow to 400
    resize(170);
    fireEvent.click(more()!);
    const list = await screen.findByRole('dialog', { name: '범례' });
    const box = within(list).getByRole('checkbox', { name: /사/ });
    act(() => { box.focus(); });
    resize(400);
    expect(screen.getByRole('dialog', { name: '범례' })).toBeInTheDocument();
    expect(document.activeElement).toBe(box);
    fireEvent.keyDown(box, { key: 'Escape' });
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    // Focus returned to +N, so cut still holds until focus leaves +N.
    expect(document.activeElement).toBe(more());
    act(() => { more()!.blur(); });
    expect(more()).toBeNull();
    cleanup();

    // 4. Hints-only InfoTip focused in Top N -> grow to 400
    await mount(170, topN());
    const tip = screen.getByRole('button', { name: '차트 설명' });
    act(() => { tip.focus(); });
    resize(400);
    expect(screen.getByRole('button', { name: '차트 설명' })).toBe(tip);
    expect(document.activeElement).toBe(tip);
    act(() => { tip.blur(); });
    expect(part('hint')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '차트 설명' })).toBeNull();
    cleanup();

    // 5. Focusable idle summary focused in Top N -> shrink to 170
    await mount(240, topN());
    const summary = screen.getByRole('region', { name: '선택 요약' });
    act(() => { summary.focus(); });
    resize(170);
    expect(part('quiet')).toHaveLength(1);
    expect(document.activeElement).toBe(summary);
    act(() => { summary.blur(); });
    expect(part('quiet')).toHaveLength(0);
  });

  it('C2: open table replaces the plot in a low Frame even with legend off and no unit row', async () => {
    await mount(170, frame(2, { legend: false, unit: '' }));
    const height = plot!.height;
    fireEvent.click(screen.getByRole('button', { name: /표/ }));
    expect(part('table')).toHaveLength(1);
    expect(part('table')[0]!).toHaveStyle({ flex: '1 1 0' });
    const plotEl = document.querySelector<HTMLElement>('[data-fill-part="plot"]')!;
    expect(getComputedStyle(plotEl).display).toBe('none');
    fireEvent.click(screen.getByRole('button', { name: /표/ }));
    expect(part('table')).toHaveLength(0);
    expect(getComputedStyle(plotEl).display).not.toBe('none');
    expect(drawn).toEqual([height]);
  });

  it('C8: hidden dock tab does not measure or write, and fits once on reveal only if size, font or content changed', async () => {
    panel.height = 170;
    const view = render(ui(<WorkspacePanelVisibleContext.Provider value={false}>{frame(7)}</WorkspacePanelVisibleContext.Provider>));
    await screen.findByRole('img');
    expect(more()).toBeNull();
    expect(document.querySelectorAll('[data-legend-hidden]')).toHaveLength(0);

    // Resize and font load while hidden -> zero reads and no writes.
    reads.count = 0;
    resize(200);
    letters = 1.2;
    act(() => { fonts.dispatchEvent(new Event('loadingdone')); });
    expect(reads.count).toBe(0);
    expect(more()).toBeNull();

    // First reveal -> fits once.
    letters = 1;
    panel.height = 170;
    view.rerender(ui(<WorkspacePanelVisibleContext.Provider value={true}>{frame(7)}</WorkspacePanelVisibleContext.Provider>));
    expect(reads.count).toBeGreaterThan(0);
    expect(more()).toHaveTextContent('+4');

    // Hide and reveal at unchanged size/font/content -> zero reads.
    view.rerender(ui(<WorkspacePanelVisibleContext.Provider value={false}>{frame(7)}</WorkspacePanelVisibleContext.Provider>));
    reads.count = 0;
    view.rerender(ui(<WorkspacePanelVisibleContext.Provider value={true}>{frame(7)}</WorkspacePanelVisibleContext.Provider>));
    expect(reads.count).toBe(0);
    expect(more()).toHaveTextContent('+4');

    // Hide, change size, reveal -> fits once.
    view.rerender(ui(<WorkspacePanelVisibleContext.Provider value={false}>{frame(7)}</WorkspacePanelVisibleContext.Provider>));
    panel.height = 320;
    reads.count = 0;
    view.rerender(ui(<WorkspacePanelVisibleContext.Provider value={true}>{frame(7)}</WorkspacePanelVisibleContext.Provider>));
    expect(more()).toHaveTextContent('+1');
    // Height-only change reuses cached natural measurements.
    expect(reads.count).toBe(0);
  });

  it('B2 cost: adding or removing +N by the fit itself does not start a second natural measurement', async () => {
    await mount(170, frame(7));
    expect(more()).toHaveTextContent('+4');
    // Grow to 400 (removes +N) then back to 170 (adds +N): height-only changes must not trigger natural re-reads.
    reads.count = 0;
    resize(400);
    expect(more()).toBeNull();
    expect(reads.count).toBe(0);
    resize(170);
    expect(more()).toHaveTextContent('+4');
    expect(reads.count).toBe(0);
  });
});
