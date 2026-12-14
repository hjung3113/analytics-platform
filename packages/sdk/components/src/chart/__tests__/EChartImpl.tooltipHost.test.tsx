import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts } from 'echarts/core';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import EChartImpl from '../EChartImpl';
import { EChart } from '../../host';
import { HeatmapClipHeightContext } from '../heatmapGridContext';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';

echarts.use([BarChart, GridComponent, TooltipComponent, SVGRenderer]);

// ECharts registers no pointer listeners in a Node process (zrender `env.node`); as in `chartTooltipConfine.test.tsx`, the flag is off
// while a chart is mounted so the hover reaches the tooltip. `zrender` is ECharts' dependency and not this package's, so a static import
// cannot resolve it: the module ECharts itself loads is imported at runtime through ECharts.
const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

const CHART_WIDTH = 320;
const CHART_HEIGHT = 240;
const BAR_TEXT = 'a · 3';
/** The bar's middle: half its height up from the axis, at the first category. */
const BAR_POINT = [0, 1.5];

type ChartLike = {
  convertToPixel: (finder: string, value: number[]) => number[];
  getZr: () => { handler: { dispatch: (name: string, event: object) => void }; findHover: (x: number, y: number) => { target?: unknown } };
};
/** The ECharts tooltip component as a caller writes it: one object, or an array of them. */
type TooltipOption = Record<string, unknown> | Record<string, unknown>[];

const state = vi.hoisted(() => ({ charts: [] as ChartLike[] }));

// The real engine draws with SVG at a fixed size (jsdom has no canvas 2d context).
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: CHART_WIDTH, height: CHART_HEIGHT });
      state.charts.push(instance as unknown as ChartLike);
      return instance;
    }),
  };
});

/** One bar at the first category; `animation: false` lets the bar be hovered as soon as it is drawn. Every tooltip entry shows one
 * childless text node, so the shown tooltip is found by its text wherever in the document it lands. */
const barOption = (tooltip: TooltipOption) => {
  const withText = (entry: Record<string, unknown>) => ({ formatter: () => BAR_TEXT, ...entry });
  return {
    animation: false, xAxis: { type: 'category', data: ['a'] }, yAxis: {}, series: [{ type: 'bar', data: [3] }],
    tooltip: Array.isArray(tooltip) ? tooltip.map(withText) : withText(tooltip),
  };
};
/** An explicit ECharts `appendTo` destination: a selector, an element or a callback returning one. */
const DESTINATIONS = [
  { where: 'selector', appendTo: () => '#tooltip-dest' },
  { where: 'element', appendTo: (dest: HTMLElement) => dest },
  { where: 'callback', appendTo: (dest: HTMLElement) => () => dest },
];

let dest: HTMLElement;
let prevNode = env.node;

beforeEach(() => {
  prevNode = env.node;
  env.node = false;
  state.charts = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  dest = document.createElement('div');
  dest.id = 'tooltip-dest';
  document.body.appendChild(dest);
});

afterEach(() => {
  cleanup();
  dest.remove();
  env.node = prevNode;
  vi.restoreAllMocks();
});

// The first action would be dropped if the consumer tried to arm Brush before the engine had a model.
it('arms a rectangle from onReady after the initial cursor and event setup', async () => {
  const option = {
    ...barOption({}),
    brush: { xAxisIndex: 0 },
  };
  const grab = { type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect' } } as const;
  const taken = vi.fn();
  const ended = vi.fn();
  const onEvents = { globalcursortaken: taken, brushend: ended };
  const onReady = vi.fn((chart: ECharts) => chart.dispatchAction(grab));
  const plot = (ready: typeof onReady) => (
    <I18nProvider>
      <EChart ariaLabel="Ready Brush" option={option} onReady={ready} onEvents={onEvents} brushCursor={{ brushType: false, silent: true }} />
    </I18nProvider>
  );
  const view = render(plot(onReady));
  await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  const chart = onReady.mock.calls[0]![0];
  expect(taken).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    type: 'globalcursortaken', key: 'brush', brushOption: { brushType: 'rect' },
  }), chart);

  const nextReady = vi.fn<typeof onReady>();
  view.rerender(plot(nextReady));
  expect(nextReady).not.toHaveBeenCalled();

  const [x, y] = chart.convertToPixel({ gridIndex: 0 }, BAR_POINT) as [number, number];
  act(() => {
    chart.getZr().handler.dispatch('mousedown', Object.assign(new MouseEvent('mousedown'), { zrX: x, zrY: y }));
    chart.getZr().handler.dispatch('mousemove', Object.assign(new MouseEvent('mousemove'), { zrX: x + 20, zrY: y + 20 }));
    chart.getZr().handler.dispatch('mouseup', Object.assign(new MouseEvent('mouseup'), { zrX: x + 20, zrY: y + 20 }));
  });
  expect(ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    areas: [expect.objectContaining({ brushType: 'rect' })],
  }), chart);
});

it('delivers the initial declared brushCursor globalcursortaken event once before onReady (C4)', async () => {
  const option = {
    ...barOption({}),
    brush: { xAxisIndex: 0 },
  };
  const order: string[] = [];
  const taken = vi.fn(() => { order.push('globalcursortaken'); });
  const onReady = vi.fn((_chart: ECharts) => { order.push('onReady'); });
  render(
    <I18nProvider>
      <EChart
        ariaLabel="Initial Brush Event"
        option={option}
        onReady={onReady}
        onEvents={{ globalcursortaken: taken }}
        brushCursor={{ brushType: 'rect' }}
      />
    </I18nProvider>,
  );
  await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  const chart = onReady.mock.calls[0]![0];
  expect(taken).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    type: 'globalcursortaken', key: 'brush', brushOption: { brushType: 'rect' },
  }), chart);
  expect(order).toEqual(['globalcursortaken', 'onReady']);
});

/** Mounts the chart, hovers its bar and returns the shown tooltip once its text is drawn somewhere in the document. */
const mountAndHover = async (tooltip: TooltipOption) => {
  render(<EChartImpl ariaLabel="Chart" option={barOption(tooltip)} />);
  const chart = state.charts[0]!;
  const plot = await screen.findByRole('img', { name: 'Chart' });
  await waitFor(() => {
    const [x, y] = chart.convertToPixel('grid', BAR_POINT);
    expect(chart.getZr().findHover(x!, y!).target).toBeDefined();
  });
  const [x, y] = chart.convertToPixel('grid', BAR_POINT);
  act(() => { chart.getZr().handler.dispatch('mousemove', { zrX: x, zrY: y, offsetX: x, offsetY: y }); });
  let shown: HTMLElement | null = null;
  await waitFor(() => {
    shown = [...document.body.querySelectorAll<HTMLElement>('div')].find(node => node.childElementCount === 0 && node.textContent === BAR_TEXT) ?? null;
    expect(shown).not.toBeNull();
  });
  return { plot, tip: shown!, host: plot.nextElementSibling as HTMLElement };
};

it('keeps the HTML tooltip outside the pinned heatmap stage clip', async () => {
  render(<HeatmapClipHeightContext.Provider value={160}>
    <EChartImpl ariaLabel="Pinned" height={CHART_HEIGHT} option={barOption({})} />
  </HeatmapClipHeightContext.Provider>);
  const plot = await screen.findByRole('img', { name: 'Pinned' });
  const chart = state.charts[0]!;
  const [x, y] = chart.convertToPixel('grid', BAR_POINT);
  act(() => { chart.getZr().handler.dispatch('mousemove', { zrX: x, zrY: y, offsetX: x, offsetY: y }); });
  const tip = await screen.findByText(BAR_TEXT);
  expect(tip.closest('[data-chart-tooltip]')).toBeTruthy();
  expect(tip.closest('.overflow-clip')).toBeNull();
  expect(plot).toHaveStyle({ clipPath: 'inset(0 0 80px)' });
  expect(plot.parentElement).toHaveStyle({ height: '240px' });
});

describe('an explicit tooltip destination is kept (#3498 review 2, C4)', () => {
  it.each(DESTINATIONS)('tooltip object with appendTo as a $where: the tooltip lands there, not in the chart', async ({ appendTo }) => {
    const { host, tip } = await mountAndHover({ appendTo: appendTo(dest) });
    expect(tip.parentElement).toBe(dest);
    expect(host.childElementCount).toBe(0);
  });

  it('tooltip array with appendTo on its first entry: the tooltip lands there', async () => {
    const { host, tip } = await mountAndHover([{ appendTo: dest }]);
    expect(tip.parentElement).toBe(dest);
    expect(host.childElementCount).toBe(0);
  });

  it('tooltip object with appendToBody: true: the tooltip lands in document.body, not in the chart', async () => {
    const { host, tip } = await mountAndHover({ appendToBody: true });
    expect(tip.parentElement).toBe(document.body);
    expect(host.childElementCount).toBe(0);
  });

  it.each([
    { shape: 'tooltip object', tooltip: () => ({}) },
    { shape: 'tooltip array', tooltip: () => [{}] },
  ])('$shape without appendTo: the tooltip lands in the sibling host, outside the image', async ({ tooltip }) => {
    const { host, tip } = await mountAndHover(tooltip());
    expect(tip.parentElement).toBe(host);
    expect(host).toHaveClass('absolute', 'inset-0');
    expect(tip.closest('[role="img"]')).toBeNull();
    expect(dest.childElementCount).toBe(0);
  });
});

describe('the tooltip host is contained by the chart box whatever positioning class the caller passes (#3498 review 2, C5)', () => {
  it('className="static" inside a larger positioned panel: the host fills an inner positioned stage the size of the chart', async () => {
    render(<div className="relative" style={{ width: 640 }}><EChartImpl ariaLabel="Chart" option={barOption({})} className="static" /></div>);
    const plot = await screen.findByRole('img', { name: 'Chart' });
    const host = plot.nextElementSibling!;
    const stage = host.parentElement!;
    const outer = stage.parentElement!;
    // The host's containing block is the chart's own box: a positioned stage that also holds the plot, whatever positions the outer element.
    expect(stage).toBe(plot.parentElement);
    expect(stage).toHaveClass('relative', 'h-full', 'w-full');
    expect(host).toHaveClass('absolute', 'inset-0', 'pointer-events-none');
    // The caller's layout classes stay on the outer element alone, and they win its positioning: the panel is what positions it.
    expect([...outer.children]).toEqual([stage]);
    expect(outer).toHaveClass('static', 'w-full');
    expect(outer).not.toHaveClass('relative');
    expect(outer.parentElement).toHaveClass('relative');
    expect(host.closest('[role="img"]')).toBeNull();
  });
});

/** Hovers the bar of the mounted chart and returns the shown tooltip once its text is drawn somewhere in the document. */
const hover = async () => {
  const chart = state.charts[0]!;
  await waitFor(() => {
    const [x, y] = chart.convertToPixel('grid', BAR_POINT);
    expect(chart.getZr().findHover(x!, y!).target).toBeDefined();
  });
  const [x, y] = chart.convertToPixel('grid', BAR_POINT);
  act(() => { chart.getZr().handler.dispatch('mousemove', { zrX: x, zrY: y, offsetX: x, offsetY: y }); });
  let shown: HTMLElement | null = null;
  await waitFor(() => {
    shown = [...document.body.querySelectorAll<HTMLElement>('div')].find(node => node.childElementCount === 0 && node.textContent === BAR_TEXT) ?? null;
    expect(shown).not.toBeNull();
  });
  return shown!;
};

describe('a changed tooltip destination redraws inside a declared panel (#3498 review 3, C6)', () => {
  const inPanel = (tooltip: TooltipOption) => (
    <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}><EChartImpl ariaLabel="Chart" option={barOption(tooltip)} /></DeclaredQueryPanelContext.Provider>
  );

  it.each([
    { from: 'no destination', first: () => [{}], second: () => [{ appendTo: () => dest }], lands: () => dest },
    { from: 'an explicit destination', first: () => [{ appendTo: () => dest }], second: () => [{}], lands: () => screen.getByRole('img', { name: 'Chart' }).nextElementSibling },
  ])('from $from to the other on the same chart: the tooltip follows', async ({ first, second, lands }) => {
    const { rerender } = render(inPanel(first()));
    await screen.findByRole('img', { name: 'Chart' });
    rerender(inPanel(second()));
    const tip = await hover();
    expect(tip.parentElement).toBe(lands());
  });

  const inZoomPanel = (tooltip: TooltipOption) => (
    <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <EChartImpl ariaLabel="Chart" option={{ ...barOption(tooltip), dataZoom: [{ type: 'inside', start: 10, end: 90 }] }} />
    </DeclaredQueryPanelContext.Provider>
  );

  describe.each([
    { shape: 'object', wrap: (entry: Record<string, unknown>) => entry },
    { shape: 'one-entry array', wrap: (entry: Record<string, unknown>) => [entry] },
  ])('fixed tooltip id with inside dataZoom ($shape)', ({ wrap }) => {
    const hostTooltip = () => wrap({ id: 'tip' });
    const callerTooltip = () => wrap({ id: 'tip', appendTo: () => dest });

    it.each([
      { direction: 'host to caller', first: hostTooltip, second: callerTooltip, target: (host: Element) => dest, original: (host: Element) => host },
      { direction: 'caller to host', first: callerTooltip, second: hostTooltip, target: (host: Element) => host, original: () => dest },
    ])('moves the tooltip $direction (C6)', async ({ first, second, target, original }) => {
      const { rerender } = render(inZoomPanel(first()));
      const plot = await screen.findByRole('img', { name: 'Chart' });
      const host = plot.nextElementSibling!;
      expect((await hover()).parentElement).toBe(original(host));

      rerender(inZoomPanel(second()));

      expect((await hover()).parentElement).toBe(target(host));
    });
  });

  it('preserves live zoom with fresh callbacks to the same and different elements (C7)', async () => {
    const withDestination = (element: HTMLElement) => inZoomPanel({ id: 'tip', appendTo: () => element });
    const { rerender } = render(withDestination(dest));
    const plot = await screen.findByRole('img', { name: 'Chart' });
    const chart = echarts.getInstanceByDom(plot)!;
    const liveZoom = () => (chart.getOption().dataZoom as unknown[])[0];
    expect(liveZoom()).toMatchObject({ start: 10, end: 90 });

    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    expect(liveZoom()).toMatchObject({ start: 30, end: 60 });

    rerender(withDestination(dest));
    expect(liveZoom()).toMatchObject({ start: 30, end: 60 });
    expect((await hover()).parentElement).toBe(dest);

    rerender(withDestination(document.body));
    expect(liveZoom()).toMatchObject({ start: 30, end: 60 });
    expect((await hover()).parentElement).toBe(document.body);
  });
});

describe('a changed tooltip destination with a root media array, or beside a changed callback (#3519)', () => {
  type Build = (tooltip: TooltipOption) => Record<string, unknown>;
  const panel = (build: Build, tooltip: TooltipOption) => (
    <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <EChartImpl ariaLabel="Chart" option={{ ...barOption(tooltip), ...build(tooltip) }} />
    </DeclaredQueryPanelContext.Provider>
  );
  const mount = (build: Build, first: TooltipOption) => {
    const view = render(panel(build, first));
    return { ...view, plot: screen.getByRole('img', { name: 'Chart' }) };
  };
  /** One active branch (the chart is wider than `minWidth`) that declares zoom bounds and no tooltip. */
  const ZOOM_MEDIA = [{ query: { minWidth: 1 }, option: { dataZoom: [{ start: 10, end: 90 }] } }];
  const withMedia: Build = () => ({ media: ZOOM_MEDIA });

  it('the tooltip follows the destination although the active media branch omits tooltip (C6)', async () => {
    const { rerender, plot } = mount(withMedia, [{ id: 'tip', appendTo: () => dest }]);
    const host = plot.nextElementSibling!;
    expect((await hover()).parentElement).toBe(dest);

    rerender(panel(withMedia, [{ id: 'tip', appendTo: () => document.body }]));
    expect((await hover()).parentElement).toBe(document.body);
    rerender(panel(withMedia, [{ id: 'tip' }]));
    expect((await hover()).parentElement).toBe(host);
  });

  it('the live zoom survives the destination change under a media branch that declares zoom bounds (C7)', async () => {
    const { rerender, plot } = mount(withMedia, [{ id: 'tip', appendTo: () => dest }]);
    const chart = echarts.getInstanceByDom(plot)!;
    const liveZoom = () => (chart.getOption().dataZoom as unknown[])[0];
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    expect(liveZoom()).toMatchObject({ start: 30, end: 60 });

    rerender(panel(withMedia, [{ id: 'tip', appendTo: () => document.body }]));
    expect(liveZoom()).toMatchObject({ start: 30, end: 60 });
    expect((await hover()).parentElement).toBe(document.body);
  });

  it('a destination changed together with a series label formatter installs both (C8)', async () => {
    const label = (text: string): Build => () => ({ series: [{ type: 'bar', data: [3], label: { show: true, formatter: () => text } }] });
    const { rerender, plot } = mount(label('3 ms'), [{ id: 'tip', appendTo: () => dest }]);
    await waitFor(() => expect(plot.textContent).toContain('3 ms'));

    rerender(panel(label('3 s'), [{ id: 'tip', appendTo: () => document.body }]));
    await waitFor(() => expect(plot.textContent).toContain('3 s'));
    expect(plot.textContent).not.toContain('3 ms');
    expect((await hover()).parentElement).toBe(document.body);
  });

  it('U6 installs a new series formatter before the tooltip destination changes', async () => {
    const label = (formatter: () => string): Build => () => ({
      series: [{ type: 'bar', data: [3], label: { show: true, formatter } }],
    });
    const seconds = label(() => '3 s');
    const { rerender, plot } = mount(label(() => '3 ms'), { id: 'tip', appendTo: dest });
    await waitFor(() => expect(plot).toHaveTextContent('3 ms'));
    rerender(panel(seconds, { id: 'tip', appendTo: dest }));
    expect(plot).toHaveTextContent('3 s');
    expect((await hover()).parentElement).toBe(dest);

    rerender(panel(seconds, { id: 'tip' }));
    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
    expect(plot).toHaveTextContent('3 s');
  });

  it('without any destination, a tooltip entry that appears where there was none clears nothing (C9)', async () => {
    // With a dataZoom of the same shape the full redraw is a replace-merge, the path that used to clear the tooltip first.
    const zoom: Build = () => ({ dataZoom: [{ type: 'inside', start: 10, end: 90 }] });
    const { rerender, plot } = mount(zoom, []);
    const chart = echarts.getInstanceByDom(plot)!;
    const setOption = vi.spyOn(chart, 'setOption');

    rerender(panel(zoom, [{ id: 'tip' }]));

    // The full redraw only: emptying the series and the option itself, with no tooltip clear before them.
    expect(setOption).toHaveBeenCalledTimes(2);
    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
  });

  it('preserves value-mode zoom on linked axes without media when only the destination changes (C1)', async () => {
    const twoAxes: Build = () => ({
      xAxis: [{ type: 'value', min: 0, max: 100 }, { type: 'value', min: 0, max: 200 }],
      yAxis: [{ type: 'value' }, { type: 'value' }],
      series: [{ type: 'bar', xAxisIndex: 0, yAxisIndex: 0, data: [[25, 3]] }, { type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: [[25, 3]] }],
      dataZoom: [{ type: 'inside', xAxisIndex: [0, 1] }],
    });
    const { rerender, plot } = mount(twoAxes, [{ id: 'tip', appendTo: () => dest }]);
    const chart = echarts.getInstanceByDom(plot)!;
    const extent = (axisIndex: number) => (chart as unknown as {
      getModel: () => { getComponent: (type: string, index: number) => { axis: { scale: { getExtent: () => [number, number] } } } };
    }).getModel().getComponent('xAxis', axisIndex).axis.scale.getExtent();

    act(() => chart.dispatchAction({ type: 'dataZoom', startValue: 20, endValue: 40 }));
    expect(extent(0)).toEqual([20, 40]);
    expect(extent(1)).toEqual([20, 40]);

    rerender(panel(twoAxes, [{ id: 'tip', appendTo: () => document.body }]));
    expect(extent(0)).toEqual([20, 40]);
    expect(extent(1)).toEqual([20, 40]);
  });

  it('preserves value-mode zoom on linked axes under media when only the destination changes (C1)', async () => {
    const twoAxesMedia: Build = () => ({
      xAxis: [{ type: 'value', min: 0, max: 100 }, { type: 'value', min: 0, max: 200 }],
      yAxis: [{ type: 'value' }, { type: 'value' }],
      series: [{ type: 'bar', xAxisIndex: 0, yAxisIndex: 0, data: [[25, 3]] }, { type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: [[25, 3]] }],
      dataZoom: [{ type: 'inside', xAxisIndex: [0, 1] }],
      media: ZOOM_MEDIA,
    });
    const { rerender, plot } = mount(twoAxesMedia, [{ id: 'tip', appendTo: () => dest }]);
    const chart = echarts.getInstanceByDom(plot)!;
    const extent = (axisIndex: number) => (chart as unknown as {
      getModel: () => { getComponent: (type: string, index: number) => { axis: { scale: { getExtent: () => [number, number] } } } };
    }).getModel().getComponent('xAxis', axisIndex).axis.scale.getExtent();

    act(() => chart.dispatchAction({ type: 'dataZoom', startValue: 20, endValue: 40 }));
    expect(extent(0)).toEqual([20, 40]);
    expect(extent(1)).toEqual([20, 40]);

    rerender(panel(twoAxesMedia, [{ id: 'tip', appendTo: () => document.body }]));
    expect(extent(0)).toEqual([20, 40]);
    expect(extent(1)).toEqual([20, 40]);
  });

  it('keeps a media branch tooltip destination on replay and activates another branch after resize (C2)', async () => {
    const mediaDest = document.createElement('div');
    mediaDest.id = 'media-tip';
    document.body.appendChild(mediaDest);
    try {
      const branchMedia: Build = () => ({
        media: [
          { query: { minWidth: 250 }, option: { tooltip: { id: 'tip', appendTo: '#media-tip' } } },
          { query: { maxWidth: 249 }, option: {} },
        ],
      });
      const { rerender, plot } = mount(branchMedia, [{ id: 'tip', appendTo: () => dest }]);
      expect((await hover()).parentElement).toBe(mediaDest);

      rerender(panel(branchMedia, [{ id: 'tip', appendTo: () => document.body }]));
      expect((await hover()).parentElement).toBe(mediaDest);

      const chart = echarts.getInstanceByDom(plot)!;
      act(() => chart.resize({ width: 200, height: CHART_HEIGHT }));
      rerender(panel(branchMedia, [{ id: 'tip', appendTo: () => dest }]));
      expect((await hover()).parentElement).toBe(dest);
    } finally {
      mediaDest.remove();
    }
  });

  it('a destination changed together with a series tooltip formatter installs both (C3)', async () => {
    const hoverText = async (text: string) => {
      const chart = state.charts[0]!;
      await waitFor(() => {
        const [x, y] = chart.convertToPixel('grid', BAR_POINT);
        expect(chart.getZr().findHover(x!, y!).target).toBeDefined();
      });
      const [x, y] = chart.convertToPixel('grid', BAR_POINT);
      act(() => { chart.getZr().handler.dispatch('mousemove', { zrX: x, zrY: y, offsetX: x, offsetY: y }); });
      let shown: HTMLElement | null = null;
      await waitFor(() => {
        shown = [...document.body.querySelectorAll<HTMLElement>('div')].find(node => node.childElementCount === 0 && node.textContent === text) ?? null;
        expect(shown).not.toBeNull();
      });
      return shown!;
    };
    const withSeriesTip = (text: string, appendTo: () => HTMLElement) => (
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
        <EChartImpl
          ariaLabel="Chart"
          option={{
            animation: false,
            xAxis: { type: 'category', data: ['a'] },
            yAxis: {},
            tooltip: [{ id: 'tip', appendTo }],
            series: [{ type: 'bar', data: [3], tooltip: { formatter: () => text } }],
          }}
        />
      </DeclaredQueryPanelContext.Provider>
    );
    const { rerender } = render(withSeriesTip('old-series-tip', () => dest));
    await screen.findByRole('img', { name: 'Chart' });
    expect((await hoverText('old-series-tip')).parentElement).toBe(dest);

    rerender(withSeriesTip('new-series-tip', () => document.body));
    expect((await hoverText('new-series-tip')).parentElement).toBe(document.body);
  });

  it('accepts a new drawing with a stable cyclic opaque payload (C4)', async () => {
    const canvas = document.createElement('canvas') as HTMLCanvasElement & { self?: unknown };
    canvas.self = canvas;
    vi.spyOn(canvas, 'toDataURL').mockReturnValue('data:,');
    let text = 'first tooltip';
    const withGraphic: Build = () => {
      const label = text;
      return { graphic: [{ type: 'image', style: { image: canvas } }], tooltip: { formatter: () => label } };
    };
    const { rerender, plot } = mount(withGraphic, [{}]);
    text = BAR_TEXT;
    expect(() => rerender(panel(withGraphic, [{}]))).not.toThrow();
    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
  });

  it('appendToBody: false alone is not a destination override and clears nothing (C5)', async () => {
    const zoom: Build = () => ({ dataZoom: [{ type: 'inside', start: 10, end: 90 }] });
    const { rerender, plot } = mount(zoom, []);
    const chart = echarts.getInstanceByDom(plot)!;
    const setOption = vi.spyOn(chart, 'setOption');

    rerender(panel(zoom, [{ id: 'tip', appendToBody: false }]));

    expect(setOption).toHaveBeenCalledTimes(2);
    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
  });

  it('T1 applies the option to move the tooltip under media without a datazoom event', async () => {
    const { rerender, plot } = mount(withMedia, { id: 'tip', appendTo: dest });
    const chart = echarts.getInstanceByDom(plot)!;
    const setOption = vi.spyOn(chart, 'setOption');
    const datazoom = vi.fn();
    chart.on('datazoom', datazoom);
    expect((await hover()).parentElement).toBe(dest);

    rerender(panel(withMedia, { id: 'tip' }));

    expect(setOption).toHaveBeenCalledTimes(1);
    expect(datazoom).not.toHaveBeenCalled();
    const host = plot.nextElementSibling!;
    expect((await hover()).parentElement).toBe(host);
    expect(host.childElementCount).toBe(1);
    expect(dest.childElementCount).toBe(0);
    expect(chart.getOption().tooltip).toHaveLength(1);
  });

  const mixedRangeZoom: Build = () => ({
    xAxis: { type: 'value', min: 0, max: 100 },
    series: [{ type: 'bar', data: [[35, 3]] }],
    dataZoom: [{ type: 'inside', rangeMode: ['value', 'percent'] }],
  });

  it('T2 keeps an unset value bound and its range mode under media', () => {
    const withBound: Build = tooltip => ({
      ...mixedRangeZoom(tooltip),
      media: [{ query: { minWidth: 1 }, option: { dataZoom: [{ startValue: 20, end: 90 }] } }],
    });
    const { rerender, plot } = mount(withBound, { id: 'tip', appendTo: dest });
    const chart = echarts.getInstanceByDom(plot)!;
    const liveZoom = () => (chart.getOption().dataZoom as unknown[])[0];
    const zoomModel = () => (chart as unknown as {
      getModel: () => {
        getComponent: (type: string) => { getRangePropMode: () => string[]; settledOption: Record<string, unknown> };
      };
    }).getModel().getComponent('dataZoom');
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    act(() => chart.dispatchAction({ type: 'dataZoom', end: 50 }));
    const model = zoomModel();
    const settled = { ...model.settledOption };
    expect(liveZoom()).toMatchObject({ start: 0, end: 50 });
    expect(model.getRangePropMode()).toEqual(['value', 'percent']);

    rerender(panel(withBound, { id: 'tip' }));

    expect(liveZoom()).toMatchObject({ start: 0, end: 50 });
    expect(zoomModel().getRangePropMode()).toEqual(['value', 'percent']);
    expect(zoomModel().settledOption).toEqual(settled);
  });

  it('T3 keeps the live percent window when rangeMode is configured without media', () => {
    const { rerender, plot } = mount(mixedRangeZoom, { id: 'tip', appendTo: dest });
    const chart = echarts.getInstanceByDom(plot)!;
    const liveZoom = () => (chart.getOption().dataZoom as unknown[])[0];
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    expect(liveZoom()).toMatchObject({ start: 30, end: 60 });

    rerender(panel(mixedRangeZoom, { id: 'tip' }));

    expect(liveZoom()).toMatchObject({ start: 30, end: 60 });
  });

  it('T4 an anonymous media tooltip patch inherits the new root destination', async () => {
    const withConfine: Build = () => ({
      media: [{ query: { minWidth: 1 }, option: { tooltip: { confine: true } } }],
    });
    const { rerender, plot } = mount(withConfine, { id: 'tip', appendTo: dest });
    const chart = echarts.getInstanceByDom(plot)!;
    expect((await hover()).parentElement).toBe(dest);

    rerender(panel(withConfine, { id: 'tip' }));

    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
    expect(chart.getOption().tooltip).toMatchObject([{ confine: true }]);
  });

  it('T5 a later matching media branch without a tooltip keeps the earlier branch destination', async () => {
    const overlapping: Build = () => ({
      media: [
        { query: { minWidth: 1 }, option: { tooltip: { id: 'tip', appendTo: '#tooltip-dest' } } },
        { query: { minHeight: 1 }, option: {} },
      ],
    });
    const { rerender } = mount(overlapping, { id: 'tip', appendTo: 'body' });
    expect((await hover()).parentElement).toBe(dest);

    rerender(panel(overlapping, { id: 'tip' }));

    expect((await hover()).parentElement).toBe(dest);
  });

  it('T6 an explicit false with a stable destination keeps the media chart and live zoom', async () => {
    const { rerender, plot } = mount(withMedia, { id: 'tip', appendTo: dest });
    const chart = echarts.getInstanceByDom(plot)!;
    const liveZoom = () => (chart.getOption().dataZoom as unknown[])[0];
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    expect(liveZoom()).toMatchObject({ start: 30, end: 60 });
    expect((await hover()).parentElement).toBe(dest);
    rerender(panel(withMedia, { id: 'tip', appendTo: dest, appendToBody: false }));

    expect(liveZoom()).toMatchObject({ start: 30, end: 60 });
    expect(chart.getOption().tooltip).toMatchObject([{ appendTo: dest, appendToBody: false }]);
    expect((await hover()).parentElement).toBe(dest);
  });

  it('T7 returns the tooltip from the body to the sibling host when appendToBody is omitted', async () => {
    const { rerender, plot } = mount(withMedia, [{ id: 'tip', appendToBody: true }]);
    expect((await hover()).parentElement).toBe(document.body);

    rerender(panel(withMedia, [{ id: 'tip' }]));

    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
  });

  it('T8 installs the new root formatter at the new destination', async () => {
    const { rerender, plot } = mount(withMedia, { id: 'tip', appendTo: dest });
    const chart = echarts.getInstanceByDom(plot)!;
    expect((await hover()).parentElement).toBe(dest);

    rerender(panel(withMedia, { id: 'tip', formatter: () => 'new root tooltip' }));
    act(() => chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: 0 }));

    await waitFor(() => expect(plot.nextElementSibling).toHaveTextContent('new root tooltip'));
    expect(dest.childElementCount).toBe(0);
  });

  const MOVE_EVENTS = ['brushselected', 'rendered', 'finished', 'updated', 'datazoom'];
  const BRUSH_DEBOUNCE_MS = 120;
  // Let the Brush debounce and zrender frame finish before reading events.
  const MOVE_DRAIN_MS = 300;
  const drainMoveEvents = () => act(async () => {
    await new Promise(resolve => setTimeout(resolve, MOVE_DRAIN_MS));
  });
  const watchEvents = (chart: ECharts, names: string[]) => {
    const events: string[] = [];
    for (const name of names) {
      chart.on(name, () => { events.push(name); });
    }
    return events;
  };

  it('U1 redraws the Brush chart with the tooltip in the new destination', async () => {
    const finished = vi.fn();
    const onInit = (chart: ECharts) => chart.on('finished', finished);
    const withBrush = (appendTo?: HTMLElement) => (
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
        <EChartImpl ariaLabel="Chart" onInit={onInit} option={{
          ...barOption({ id: 'tip', appendTo }),
          media: ZOOM_MEDIA,
          brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single', throttleType: 'debounce', throttleDelay: BRUSH_DEBOUNCE_MS },
          toolbox: { show: false, feature: { brush: { type: ['lineX', 'clear'] } } },
        }} />
      </DeclaredQueryPanelContext.Provider>
    );
    const { rerender } = render(withBrush(dest));
    await waitFor(() => expect(finished).toHaveBeenCalled());
    const plot = screen.getByRole('img', { name: 'Chart' });
    const chart = echarts.getInstanceByDom(plot)!;
    chart.off('finished', finished);
    const setOption = vi.spyOn(chart, 'setOption');
    const events = watchEvents(chart, MOVE_EVENTS);

    rerender(withBrush());
    await drainMoveEvents();

    expect(setOption).toHaveBeenCalledTimes(1);
    expect(events).toContain('finished');
    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
  });

  it('U2 redraws a chart with a shown tooltip and displays it in the new destination on hover', async () => {
    const { rerender, plot } = mount(withMedia, { id: 'tip', appendTo: dest });
    const chart = echarts.getInstanceByDom(plot)!;
    chart.getZr().flush();
    const finished = vi.fn();
    chart.on('finished', finished);
    expect((await hover()).parentElement).toBe(dest);
    // The hover can schedule an emphasis paint on the next engine frame.
    await waitFor(() => expect(finished).toHaveBeenCalled());
    chart.off('finished', finished);
    const events = watchEvents(chart, [...MOVE_EVENTS, 'showtip', 'hidetip', 'updateaxispointer']);

    rerender(panel(withMedia, { id: 'tip' }));
    await drainMoveEvents();

    expect(events).toContain('finished');
    expect(dest.childElementCount).toBe(0);
    expect(plot.nextElementSibling?.textContent).toBe('');
    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
  });

  it('U3 updates a root tooltip axis pointer label formatter on a destination change', async () => {
    const tooltip = (formatter: () => string): TooltipOption => ({
      id: 'tip', trigger: 'axis', axisPointer: { type: 'cross', label: { show: true, formatter } },
    });
    const { rerender, plot } = mount(withMedia, { ...tooltip(() => 'old crosshair'), appendTo: dest });
    expect((await hover()).parentElement).toBe(dest);
    await waitFor(() => expect(plot).toHaveTextContent('old crosshair'));

    rerender(panel(withMedia, tooltip(() => 'new crosshair')));

    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
    await waitFor(() => expect(plot).toHaveTextContent('new crosshair'));
  });

  it('U5 keeps live zoom when equal series records come from different realms', async () => {
    const formatter = () => 'same bar label';
    const crossRealmSeries: Build = () => {
      const series: unknown = runInNewContext('({ type: "bar", data: [3], label: { show: true, formatter } })', { formatter });
      return { media: ZOOM_MEDIA, series: [series] };
    };
    const { rerender, plot } = mount(crossRealmSeries, { id: 'tip', appendTo: dest });
    const chart = echarts.getInstanceByDom(plot)!;
    act(() => chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    expect(chart.getOption().dataZoom).toMatchObject([{ start: 30, end: 60 }]);

    rerender(panel(crossRealmSeries, { id: 'tip' }));

    expect(chart.getOption().dataZoom).toMatchObject([{ start: 30, end: 60 }]);
    expect((await hover()).parentElement).toBe(plot.nextElementSibling);
  });

  it('U7 installs the axis formatter before a theme change', async () => {
    const axisLabel = (formatter: () => string): Build => () => ({
      xAxis: { type: 'category', data: ['a'], axisLabel: { formatter } },
    });
    const first = axisLabel(() => 'first axis label');
    const second = axisLabel(() => 'second axis label');
    const { rerender, plot, unmount } = mount(first, { id: 'tip', appendTo: dest });
    await waitFor(() => expect(plot).toHaveTextContent('first axis label'));

    rerender(panel(second, { id: 'tip', appendTo: dest }));
    expect(plot).toHaveTextContent('second axis label');
    const root = document.documentElement;
    const previousTheme = root.getAttribute('data-theme');
    try {
      root.setAttribute('data-theme', 'tooltip-host-axis-patch-test');
      await waitFor(() => expect(plot).toHaveTextContent('second axis label'));

      rerender(panel(first, { id: 'tip' }));

      await waitFor(() => expect(plot).toHaveTextContent('first axis label'));
      expect((await hover()).parentElement).toBe(plot.nextElementSibling);
    } finally {
      unmount();
      if (previousTheme === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', previousTheme);
    }
  });

  it('U8 removes the old tooltip on move and the new tooltip on unmount', async () => {
    const { rerender, plot, unmount } = mount(withMedia, { id: 'tip', appendTo: dest });
    expect((await hover()).parentElement).toBe(dest);

    rerender(panel(withMedia, { id: 'tip' }));
    const host = plot.nextElementSibling!;
    await hover();
    await waitFor(() => expect(host).toHaveTextContent(BAR_TEXT));

    unmount();

    expect(dest.childElementCount).toBe(0);
    expect(host.childElementCount).toBe(0);
  });
});
