import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { applyMotionPreference } from '@ap/ui';
import EChartImpl from '../EChartImpl';
import { EChart } from '../EChart';
import { echartImageBlob } from '../chartImageCopy';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import { DOCK_RESIZE_END, InWorkspacePanelProvider, WorkspacePanelVisibleContext } from '../../workspace/panelContext';

echarts.use([BarChart, BrushComponent, DataZoomComponent, GridComponent, TooltipComponent, SVGRenderer]);

type Counts = {
  eagerSetOption: number;
  lazySetOption: number;
  resize: number;
  takeBrushCursor: { brushType: unknown; brushMode: unknown; silent?: boolean }[];
  getDataURL: number;
  paints: number;
};

const state = vi.hoisted(() => ({
  width: 282,
  height: 240,
  charts: [] as ECharts[],
  counts: new WeakMap<ECharts, Counts>(),
  observers: [] as ResizeObserverCallback[],
}));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: state.width, height: state.height });
      const counts: Counts = { eagerSetOption: 0, lazySetOption: 0, resize: 0, takeBrushCursor: [], getDataURL: 0, paints: 0 };
      const painter = instance.getZr().painter;
      const refresh = painter.refresh;
      painter.refresh = (...args) => { counts.paints += 1; return refresh.apply(painter, args); };
      const origSetOption = instance.setOption.bind(instance);
      instance.setOption = ((option: Parameters<typeof origSetOption>[0], opts?: Parameters<typeof origSetOption>[1]) => {
        const lazy = typeof opts === 'object' && opts !== null && 'lazyUpdate' in opts && Boolean(opts.lazyUpdate);
        if (lazy) counts.lazySetOption += 1;
        else counts.eagerSetOption += 1;
        return origSetOption(option, opts);
      }) as typeof instance.setOption;
      const origResize = instance.resize.bind(instance);
      instance.resize = ((opts?: Parameters<typeof origResize>[0]) => {
        counts.resize += 1;
        return origResize({ width: state.width, height: state.height, ...opts });
      }) as typeof instance.resize;
      const origDispatch = instance.dispatchAction.bind(instance);
      instance.dispatchAction = ((payload: Parameters<typeof origDispatch>[0], opt?: Parameters<typeof origDispatch>[1]) => {
        if (payload && typeof payload === 'object' && 'type' in payload && payload.type === 'takeGlobalCursor') {
          const brushOption = (payload as { brushOption?: { brushType?: unknown; brushMode?: unknown } }).brushOption;
          const silent = typeof opt === 'object' && opt !== null && 'silent' in opt ? Boolean((opt as { silent?: boolean }).silent) : undefined;
          counts.takeBrushCursor.push({ brushType: brushOption?.brushType, brushMode: brushOption?.brushMode, silent });
        }
        return origDispatch(payload, opt);
      }) as typeof instance.dispatchAction;
      const origGetDataURL = instance.getDataURL.bind(instance);
      instance.getDataURL = ((opts?: Parameters<typeof origGetDataURL>[0]) => {
        counts.getDataURL += 1;
        return origGetDataURL(opts);
      }) as typeof instance.getDataURL;
      state.charts.push(instance);
      state.counts.set(instance, counts);
      return instance;
    }),
  };
});

const THEME_STYLE = `[aria-label] { --text-caption: 12px; } [data-theme="redraw-theme"] [aria-label] { --text-caption: 14px; }`;
const CATEGORIES = ['a', 'b', 'c', 'd'];

function barOption(values: number[], extra: Record<string, unknown> = {}): EChartsCoreOption {
  return {
    animation: false,
    xAxis: { type: 'category', data: CATEGORIES },
    yAxis: {},
    brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' },
    dataZoom: [{ id: 'z', type: 'inside', start: 0, end: 100 }],
    series: [{ id: 's', type: 'bar', data: values }],
    ...extra,
  };
}

function resetCounts(chart: ECharts) {
  const c = state.counts.get(chart)!;
  c.eagerSetOption = 0;
  c.lazySetOption = 0;
  c.resize = 0;
  c.takeBrushCursor.length = 0;
  c.getDataURL = 0;
  c.paints = 0;
}

function redrawCount(chart: ECharts): number {
  const c = state.counts.get(chart)!;
  // Each eager setOption, resize, or brush-cursor takeGlobalCursor flush performs a full draw pass.
  return c.eagerSetOption + c.resize + c.takeBrushCursor.length;
}

async function flushFrames() {
  await act(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

function fireResize(width: number, height = state.height) {
  state.width = width;
  state.height = height;
  const entry = { contentRect: { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 } } as ResizeObserverEntry;
  act(() => {
    for (const cb of state.observers) cb([entry], {} as ResizeObserver);
  });
}

function svgText(chart: ECharts): string {
  return chart.getDom().querySelector('svg')?.textContent ?? '';
}

function categoryFontSizes(chart: ECharts): string[] {
  return Array.from(chart.getDom().querySelectorAll<SVGTextElement>('svg text'))
    .filter(el => CATEGORIES.includes(el.textContent ?? ''))
    .map(el => el.style.fontSize);
}

beforeEach(() => {
  state.width = 282;
  state.height = 240;
  state.charts.length = 0;
  state.observers.length = 0;
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: ResizeObserverCallback) { state.observers.push(cb); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-motion');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Item 1: one redraw per resize and no-op brush cursor skip', () => {
  it.each([[true, 1114, 626], [false, 249, 323]])('fits a stable chart in the observer delivery when maximized becomes %s', async (maximized, width, height) => {
    const option = barOption([1, 2, 3, 4]);
    const onResize = vi.fn();
    const ui = (expanded: boolean) => <InWorkspacePanelProvider value><div data-test-maximized={expanded}>
      <EChartImpl option={option} onResize={onResize} ariaLabel="stable chart" />
    </div></InWorkspacePanelProvider>;
    const view = render(ui(!maximized));
    const chart = state.charts[0]!;
    await flushFrames();
    resetCounts(chart);

    view.rerender(ui(maximized));
    act(() => {
      fireResize(width, height);
      expect([chart.getWidth(), chart.getHeight()]).toEqual([width, height]);
      expect(onResize).not.toHaveBeenCalled();
    });
    expect(redrawCount(chart)).toBe(1);
    await flushFrames();
    expect(redrawCount(chart)).toBe(1);
    expect(onResize).toHaveBeenCalledExactlyOnceWith(width);
  });

  it('fits promptly on maximize and still applies the option for the measured width', async () => {
    function ResizingChart() {
      const [width, setWidth] = useState(282);
      const option = barOption([1, 2, 3, 4], { xAxis: { type: 'category', data: CATEGORIES, axisLabel: { width } } });
      return <EChartImpl option={option} ariaLabel="responsive chart" onMeasureWidth={setWidth} />;
    }
    const ui = (maximized: boolean) => <InWorkspacePanelProvider value><div data-test-maximized={maximized}>
      <ResizingChart />
    </div></InWorkspacePanelProvider>;
    const view = render(ui(false));
    const chart = state.charts[0]!;
    await flushFrames();
    resetCounts(chart);
    view.rerender(ui(true));

    act(() => {
      fireResize(1114, 626);
      expect([chart.getWidth(), chart.getHeight()]).toEqual([1114, 626]);
    });
    await flushFrames();
    expect((chart.getOption().xAxis as { axisLabel: { width: number } }[])[0]?.axisLabel.width).toBe(1114);
    expect(state.counts.get(chart)?.resize).toBe(1);
  });

  it('fits the committed panel height without waiting for another observer delivery', async () => {
    const option = barOption([1, 2, 3, 4]);
    const ui = (height: number) => <InWorkspacePanelProvider value>
      <EChartImpl option={option} height={height} ariaLabel="fill chart" />
    </InWorkspacePanelProvider>;
    const view = render(ui(240));
    const chart = state.charts[0]!;
    await flushFrames();
    resetCounts(chart);
    vi.spyOn(chart.getDom(), 'clientWidth', 'get').mockReturnValue(282);
    vi.spyOn(chart.getDom(), 'clientHeight', 'get').mockReturnValue(626);

    view.rerender(ui(626));
    expect(chart.getHeight()).toBe(626);
    fireResize(282, 626);
    await flushFrames();
    expect(redrawCount(chart)).toBe(1);
  });

  it.each([[true, false], [true, true], [false, false], [false, true]])('fits successive committed boxes (maximized=%s, responsive=%s) but batches a later sash resize', async (maximized, responsive) => {
    const stableOption = barOption([1, 2, 3, 4]);
    function Chart() {
      const [width, setWidth] = useState(282);
      return <EChartImpl ariaLabel="chart" onMeasureWidth={responsive ? setWidth : undefined}
        option={responsive ? barOption([1, 2, 3, 4], { xAxis: { type: 'category', data: CATEGORIES, axisLabel: { width } } }) : stableOption} />;
    }
    const ui = (expanded: boolean) => <InWorkspacePanelProvider value><div data-test-maximized={expanded}><Chart /></div></InWorkspacePanelProvider>;
    const view = render(ui(!maximized));
    const chart = state.charts[0]!;
    await flushFrames();
    view.rerender(ui(maximized));
    const width = maximized ? 1099 : 249;
    fireResize(width, 240);
    expect(chart.getWidth()).toBe(width);
    await flushFrames();
    await flushFrames();
    act(() => {
      fireResize(width + 15, 626);
      expect([chart.getWidth(), chart.getHeight()]).toEqual([width + 15, 626]);
      if (responsive) expect((chart.getOption().xAxis as { axisLabel: { width: number } }[])[0]?.axisLabel.width).toBe(width);
    });
    if (responsive) await waitFor(() => expect((chart.getOption().xAxis as { axisLabel: { width: number } }[])[0]?.axisLabel.width).toBe(width + 15));
    const root = view.container;
    vi.spyOn(chart.getDom(), 'clientWidth', 'get').mockReturnValue(width + 30);
    vi.spyOn(chart.getDom(), 'clientHeight', 'get').mockReturnValue(626);
    root.dispatchEvent(new Event(DOCK_RESIZE_END));
    act(() => {
      fireResize(width + 30, 626);
      expect(chart.getWidth()).toBe(width + 15);
    });
    await flushFrames();
    expect(chart.getWidth()).toBe(width + 30);
  });

  it.each([[true, 1114, 1099, 626], [false, 249, 264, 322]])('fits a late mixed fill commit when maximized becomes %s', async (maximized, firstWidth, width, height) => {
    const option = barOption([1, 2, 3, 4]);
    const ui = (expanded: boolean, fill: number) => <InWorkspacePanelProvider value><div data-test-maximized={expanded}>
      <EChartImpl option={option} height={fill} ariaLabel="late fill" />
    </div></InWorkspacePanelProvider>;
    const view = render(ui(!maximized, 240));
    const chart = state.charts[0]!;
    await flushFrames();
    view.rerender(ui(maximized, 240));
    fireResize(firstWidth, 240);
    expect(chart.getWidth()).toBe(firstWidth);
    await flushFrames();
    await flushFrames();

    vi.spyOn(chart.getDom(), 'clientWidth', 'get').mockReturnValue(width);
    vi.spyOn(chart.getDom(), 'clientHeight', 'get').mockReturnValue(height);
    view.rerender(ui(maximized, height));
    expect([chart.getDom().clientWidth, chart.getDom().clientHeight]).toEqual([width, height]);
    expect([chart.getWidth(), chart.getHeight()]).toEqual([width, height]);
  });

  it('fits a retained sibling on its first visible resize after restoring, without painting while covered', async () => {
    const option = barOption([1, 2, 3, 4]);
    const ui = (visible: boolean) => <WorkspacePanelVisibleContext.Provider value={visible}>
      <InWorkspacePanelProvider value>
        <EChartImpl option={option} ariaLabel="retained sibling" />
      </InWorkspacePanelProvider>
    </WorkspacePanelVisibleContext.Provider>;
    const view = render(ui(true));
    const chart = state.charts[0]!;
    await flushFrames();
    resetCounts(chart);
    view.rerender(ui(false));
    fireResize(0, 0);
    await flushFrames();
    expect(state.counts.get(chart)?.paints).toBe(0);
    view.rerender(ui(true));
    fireResize(343, 240);
    expect([chart.getWidth(), chart.getHeight()]).toEqual([343, 240]);
    expect(state.charts).toEqual([chart]);
  });

  it('merges ResizeObserver resize and the following option update into 1 redraw and skips unset brush release', async () => {
    function ResizingChart() {
      const [width, setWidth] = useState(282);
      const option = barOption([1, 2, 3, 4], {
        xAxis: { type: 'category', data: CATEGORIES, axisLabel: { width: Math.floor(width / 2) } },
      });
      return <EChartImpl option={option} ariaLabel="resizing-chart" onMeasureWidth={setWidth} brushCursor={{ brushType: false }} />;
    }

    render(<ResizingChart />);
    const chart = state.charts[0]!;
    resetCounts(chart);

    fireResize(537);
    await flushFrames();

    const c = state.counts.get(chart)!;
    expect(redrawCount(chart)).toBe(1);
    expect(c.takeBrushCursor).toEqual([]);
    expect(c.resize).toBe(1);
    expect(c.eagerSetOption).toBe(0);
    expect(chart.getWidth()).toBe(537);
    expect((chart.getOption().xAxis as { axisLabel: { width: number } }[])[0]?.axisLabel.width).toBe(Math.floor(537 / 2));
  });

  it('visible previous-stage AnalysisChartFrame redraws once per resize', async () => {
    const categories = ['EQ1', 'EQ2', 'EQ3', 'EQ4'];
    const series = [{ id: 'prev', color: 'chart-blue' as const, name: 'Previous', points: categories.map((x, i) => [x, (i + 1) * 10] as [string, number]) }];
    render(
      <I18nProvider>
        <AnalysisChartFrame
          chartId="hw-previous"
          title="Previous Stage"
          unit="s"
          xType="category"
          orientation="horizontal"
          horizontal={{
            rowPitch: 28,
            rowGroups: { header: 'Equipment', byCategory: new Map(categories.map(id => [id, { group: id, label: 'Module 1' }])) },
          }}
          series={series}
        />
      </I18nProvider>,
    );
    await act(() => vi.dynamicImportSettled());
    await waitFor(() => expect(state.charts.length).toBeGreaterThan(0));
    const chart = state.charts.at(-1)!;
    await flushFrames();
    resetCounts(chart);

    fireResize(537);
    await flushFrames();

    const c = state.counts.get(chart)!;
    expect(redrawCount(chart)).toBe(1);
    expect(c.takeBrushCursor).toEqual([]);
    expect(chart.getWidth()).toBe(537);
  });

  it('still resizes once via rAF fallback when onResize does not change the option', async () => {
    const stable = barOption([1, 2, 3, 4]);
    const onResize = vi.fn();
    render(<EChartImpl option={stable} ariaLabel="steady-chart" onResize={onResize} brushCursor={{ brushType: false }} />);
    const chart = state.charts[0]!;
    resetCounts(chart);

    fireResize(537);
    expect(onResize).not.toHaveBeenCalled();
    await flushFrames();
    expect(onResize).toHaveBeenCalledWith(537);

    const c = state.counts.get(chart)!;
    expect(c.resize).toBe(1);
    expect(c.eagerSetOption).toBe(0);
    expect(c.takeBrushCursor).toEqual([]);
    expect(chart.getWidth()).toBe(537);
  });

  it('still releases a brush cursor that is really on (including alongside an option update and after a resize)', async () => {
    const optA = barOption([1, 2, 3, 4]);
    const optB = barOption([4, 3, 2, 1]);
    const optC = barOption([2, 2, 2, 2]);
    const { rerender } = render(
      <EChartImpl option={optA} ariaLabel="brush-chart" brushCursor={{ brushType: 'lineX', brushMode: 'single' }} />,
    );
    const chart = state.charts[0]!;
    expect(state.counts.get(chart)!.takeBrushCursor).toEqual([{ brushType: 'lineX', brushMode: 'single', silent: undefined }]);
    resetCounts(chart);

    // Turning brush off alongside a replaceMerge option update must still release the armed cursor.
    rerender(<EChartImpl option={optB} ariaLabel="brush-chart" brushCursor={{ brushType: false }} />);
    expect(state.counts.get(chart)!.takeBrushCursor).toEqual([{ brushType: false, brushMode: undefined, silent: undefined }]);
    resetCounts(chart);

    // Resize while brush is off: 0 takeGlobalCursor calls.
    fireResize(500);
    await flushFrames();
    expect(state.counts.get(chart)!.takeBrushCursor).toEqual([]);

    // Switch to another brush mode after the resize, then release it.
    rerender(<EChartImpl option={optB} ariaLabel="brush-chart" brushCursor={{ brushType: 'lineY', brushMode: 'single' }} />);
    expect(state.counts.get(chart)!.takeBrushCursor).toEqual([{ brushType: 'lineY', brushMode: 'single', silent: undefined }]);
    resetCounts(chart);

    rerender(<EChartImpl option={optC} ariaLabel="brush-chart" brushCursor={{ brushType: false }} />);
    expect(state.counts.get(chart)!.takeBrushCursor).toEqual([{ brushType: false, brushMode: undefined, silent: undefined }]);
  });

  it('calls public EChart onResize only after the engine has taken the new width and grid (C1)', async () => {
    const readGridWidth = (instance: ECharts) => (instance as unknown as {
      getModel: () => { getComponent: (name: string) => { coordinateSystem?: { getRect: () => { width: number; height: number } } } | undefined };
    }).getModel().getComponent('grid')?.coordinateSystem?.getRect().width ?? 0;
    const observed: { arg: number; engineWidth: number; gridWidth: number }[] = [];
    let chart: ECharts | null = null;
    const option = barOption([1, 2, 3, 4]);
    render(
      <I18nProvider>
        <EChart
          option={option}
          ariaLabel="public-resize"
          onReady={c => { chart = c; }}
          onResize={width => {
            if (!chart) return;
            observed.push({ arg: width, engineWidth: chart.getWidth(), gridWidth: readGridWidth(chart) });
          }}
        />
      </I18nProvider>,
    );
    await act(() => vi.dynamicImportSettled());
    await waitFor(() => expect(chart).not.toBeNull());
    const initialGridWidth = readGridWidth(chart!);
    expect(initialGridWidth).toBeGreaterThan(0);

    fireResize(537);
    await flushFrames();

    expect(observed).toHaveLength(1);
    expect(observed[0]!.arg).toBe(537);
    expect(observed[0]!.engineWidth).toBe(537);
    expect(observed[0]!.gridWidth).toBeGreaterThan(initialGridWidth);
    expect(observed[0]!.gridWidth).toBe(readGridWidth(chart!));
  });
});

describe('Item 3: hidden tab deferral, catch-up, image export, first-mount hidden, and sameDrawing', () => {
  it.each([
    { before: [0, 4, 8, 12], after: [110, 112, 114, 116], hadBreak: false, hasBreak: true },
    { before: [110, 112, 114, 116], after: [0, 4, 8, 12], hadBreak: true, hasBreak: false },
  ])('updates the fitted Y-axis break on reveal (visible mark $hadBreak → $hasBreak)', async ({ before, after, hadBreak, hasBreak }) => {
    const series = (values: number[]) => [{ id: 'trend', name: 'Trend', color: 'chart-blue' as const,
      points: CATEGORIES.map((category, index): [string, number] => [category, values[index]!]) }];
    const previousSeries = series(before);
    const nextSeries = series(after);
    const vertical = { yFit: true };
    const tree = (visible: boolean, data: typeof previousSeries) => (
      <I18nProvider>
        <WorkspacePanelVisibleContext.Provider value={visible}>
          <AnalysisChartFrame chartId="dock-trend" title="Trend" unit="s" xType="category" vertical={vertical} series={data} />
        </WorkspacePanelVisibleContext.Provider>
      </I18nProvider>
    );

    const { rerender } = render(tree(true, previousSeries));
    await act(() => vi.dynamicImportSettled());
    await waitFor(() => expect(state.charts).toHaveLength(1));
    await flushFrames();
    const chart = state.charts[0]!;
    const breakMark = () => chart.getDom().querySelector('svg path[d="M1 8L5 0"]') !== null;
    expect(breakMark()).toBe(hadBreak);
    resetCounts(chart);

    rerender(tree(false, previousSeries));
    rerender(tree(false, nextSeries));
    await flushFrames();
    expect(redrawCount(chart)).toBe(0);
    expect(state.counts.get(chart)?.lazySetOption).toBe(0);
    expect(breakMark()).toBe(hadBreak);

    rerender(tree(true, nextSeries));
    await flushFrames();
    expect(svgText(chart)).toContain(String(after[0]));
    expect(breakMark()).toBe(hasBreak);

    resetCounts(chart);
    rerender(tree(false, nextSeries));
    rerender(tree(true, nextSeries));
    await flushFrames();
    expect(redrawCount(chart)).toBe(0);
    expect(state.counts.get(chart)?.lazySetOption).toBe(0);
    expect(breakMark()).toBe(hasBreak);
  });

  it('draws 0 times in a hidden tab across option, resize, theme and motion changes, then draws latest once on show', async () => {
    applyMotionPreference('on');
    const makeOpt = (values: number[], duration = 400) => barOption(values, {
      animation: true,
      animationDuration: duration,
      animationDurationUpdate: duration,
      series: [{ id: 's', type: 'bar', data: values, label: { show: true } }],
    });
    const tree = (visible: boolean, values: number[]) => (
      <>
        <style>{THEME_STYLE}</style>
        <WorkspacePanelVisibleContext.Provider value={visible}>
          <EChartImpl option={makeOpt(values)} ariaLabel="tab-chart" brushCursor={{ brushType: false }} />
        </WorkspacePanelVisibleContext.Provider>
      </>
    );

    const { rerender } = render(tree(true, [10, 20, 30, 40]));
    const chart = state.charts[0]!;
    expect(svgText(chart)).toContain('10');
    expect(categoryFontSizes(chart)).toContain('12px');
    resetCounts(chart);

    // Switch tab to hidden.
    rerender(tree(false, [10, 20, 30, 40]));
    // Multiple option updates in a row while hidden.
    rerender(tree(false, [11, 22, 33, 44]));
    rerender(tree(false, [77, 88, 99, 66]));
    // Resize while hidden.
    fireResize(520, 300);
    // Theme change while hidden.
    await act(async () => { document.documentElement.setAttribute('data-theme', 'redraw-theme'); });
    // Motion setting change while hidden.
    act(() => applyMotionPreference('reduce'));
    await flushFrames();

    // Pinned count: 0 redraws while hidden!
    const c = state.counts.get(chart)!;
    expect(redrawCount(chart)).toBe(0);
    expect(c.eagerSetOption).toBe(0);
    expect(c.lazySetOption).toBe(0);
    expect(c.resize).toBe(0);
    expect(c.takeBrushCursor).toEqual([]);

    // Opening the tab draws the latest data (77/88/99/66), size (520x300), theme (14px), and reduced motion (finished).
    rerender(tree(true, [77, 88, 99, 66]));
    await flushFrames();

    expect(redrawCount(chart)).toBe(1);
    expect(chart.getWidth()).toBe(520);
    expect(chart.getHeight()).toBe(300);
    expect(svgText(chart)).toContain('77');
    expect(svgText(chart)).not.toContain('11');
    expect(categoryFontSizes(chart)).toContain('14px');
    expect(chart.getZr().animation.isFinished()).toBe(true);
  });

  it('defers a renderer paint already queued when the tab was hidden', async () => {
    const option = barOption([10, 20, 30, 40]);
    const tree = (visible: boolean) => (
      <WorkspacePanelVisibleContext.Provider value={visible}>
        <EChartImpl option={option} ariaLabel="queued-paint" />
      </WorkspacePanelVisibleContext.Provider>
    );
    const { rerender } = render(tree(true));
    const chart = state.charts[0]!;
    await flushFrames();
    resetCounts(chart);

    rerender(tree(false));
    chart.getZr().refreshImmediately();
    expect(state.counts.get(chart)!.paints).toBe(0);

    rerender(tree(true));
    await flushFrames();
    expect(state.counts.get(chart)!.paints).toBe(1);
    expect(redrawCount(chart)).toBe(0);
  });

  it('applies a hidden motion preference change when an otherwise unchanged chart is shown', async () => {
    applyMotionPreference('on');
    const option = barOption([10, 20, 30, 40]);
    const tree = (visible: boolean) => (
      <WorkspacePanelVisibleContext.Provider value={visible}>
        <EChartImpl option={option} ariaLabel="motion-chart" />
      </WorkspacePanelVisibleContext.Provider>
    );
    const { rerender } = render(tree(true));
    const chart = state.charts[0]!;
    await flushFrames();
    rerender(tree(false));
    resetCounts(chart);
    const refresh = vi.spyOn(chart.getZr(), 'refresh');

    act(() => applyMotionPreference('reduce'));
    await flushFrames();
    expect(refresh).not.toHaveBeenCalled();

    rerender(tree(true));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(redrawCount(chart)).toBe(0);
  });

  it('draws once and fires onReady once when hidden at first mount and later shown', async () => {
    const onReady = vi.fn();
    const opt1 = barOption([5, 6, 7, 8], { series: [{ id: 's', type: 'bar', data: [5, 6, 7, 8], label: { show: true } }] });
    const opt2 = barOption([91, 92, 93, 94], {
      series: [{ id: 's', type: 'bar', data: [91, 92, 93, 94], label: { show: true } }],
      media: [{ query: { minWidth: 400 }, option: { yAxis: [{}, { id: 'media-axis', type: 'value' }] } }],
    });
    const tree = (visible: boolean, opt: EChartsCoreOption) => (
      <>
        <style>{THEME_STYLE}</style>
        <WorkspacePanelVisibleContext.Provider value={visible}>
          <EChartImpl option={opt} ariaLabel="hidden-mount" onReady={onReady} brushCursor={{ brushType: false }} />
        </WorkspacePanelVisibleContext.Provider>
      </>
    );

    const { rerender } = render(tree(false, opt1));
    const chart = state.charts[0]!;
    rerender(tree(false, opt2));
    fireResize(480, 260);
    await act(async () => { document.documentElement.setAttribute('data-theme', 'redraw-theme'); });
    await flushFrames();

    expect(redrawCount(chart)).toBe(0);
    expect(onReady).not.toHaveBeenCalled();

    rerender(tree(true, opt2));
    await flushFrames();

    expect(onReady).toHaveBeenCalledExactlyOnceWith(chart);
    expect(chart.getWidth()).toBe(480);
    expect(svgText(chart)).toContain('91');
    expect(chart.getOption().series).toMatchObject([{ data: [91, 92, 93, 94] }]);
    expect(chart.getOption().yAxis).toMatchObject([{}, { id: 'media-axis', axisLabel: { fontSize: 14 } }]);
    expect(redrawCount(chart)).toBe(1);
  });

  it('copying or exporting a chart image from a hidden tab flushes and returns the current drawing', async () => {
    const opt1 = barOption([10, 20, 30, 40], { series: [{ id: 's', type: 'bar', data: [10, 20, 30, 40], label: { show: true } }] });
    const opt2 = barOption([555, 666, 777, 888], { series: [{ id: 's', type: 'bar', data: [555, 666, 777, 888], label: { show: true } }] });
    let captured: ECharts | null = null;
    const tree = (visible: boolean, opt: EChartsCoreOption) => (
      <WorkspacePanelVisibleContext.Provider value={visible}>
        <EChartImpl option={opt} ariaLabel="export-hidden" onReady={c => { captured = c; }} />
      </WorkspacePanelVisibleContext.Provider>
    );

    const { rerender } = render(tree(true, opt1));
    expect(captured).not.toBeNull();
    resetCounts(captured!);

    // Hide tab and update option + size while hidden.
    rerender(tree(false, opt2));
    fireResize(460, 250);
    await flushFrames();
    expect(redrawCount(captured!)).toBe(0);

    // The image-copy path must read the current drawing on its first capture while the tab is hidden.
    const blob = echartImageBlob(captured);
    const svg = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(blob);
    });
    const image = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expect(image.documentElement.getAttribute('width')).toBe('460');
    const labels = Array.from(image.querySelectorAll('text'), node => node.textContent);
    expect(labels).toEqual(expect.arrayContaining(['555', '666', '777', '888']));
    expect(labels).not.toContain('10');
  });

  it('captures a compatible option queued just before the panel was hidden', () => {
    const option = (value: number): EChartsCoreOption => barOption([value, 2, 3, 4], {
      dataZoom: [],
      series: [{ id: 's', type: 'bar', data: [value, 2, 3, 4], label: { show: true } }],
    });
    const tree = (visible: boolean, declaration: EChartsCoreOption) => (
      <WorkspacePanelVisibleContext.Provider value={visible}>
        <EChartImpl option={declaration} ariaLabel="queued-export" markContinuity />
      </WorkspacePanelVisibleContext.Provider>
    );
    const { rerender } = render(tree(true, option(123)));
    const chart = state.charts[0]!;
    const next = option(456);
    resetCounts(chart);
    rerender(tree(true, next));
    expect(state.counts.get(chart)!.lazySetOption).toBe(0);
    expect(state.counts.get(chart)!.eagerSetOption).toBe(0);
    rerender(tree(false, next));

    const url = chart.getDataURL({ type: 'svg' });
    const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1));
    expect(svg).toMatch(/>456<\/text>/);
  });

  it('does not process a queued compatible markContinuity update on the scheduled frame after hiding, then draws latest on show (C2)', async () => {
    const option = (value: number): EChartsCoreOption => barOption([value, 2, 3, 4], {
      dataZoom: [],
      series: [{ id: 's', type: 'bar', data: [value, 2, 3, 4], label: { show: true } }],
    });
    const tree = (visible: boolean, declaration: EChartsCoreOption) => (
      <WorkspacePanelVisibleContext.Provider value={visible}>
        <EChartImpl option={declaration} ariaLabel="queued-hide-show" markContinuity />
      </WorkspacePanelVisibleContext.Provider>
    );
    const { rerender } = render(tree(true, option(123)));
    const chart = state.charts[0]!;
    expect(svgText(chart)).toContain('123');
    let updatedEvents = 0;
    chart.on('updated', () => { updatedEvents += 1; });
    resetCounts(chart);

    const next = option(456);
    rerender(tree(true, next));
    rerender(tree(false, next));
    // Run the real scheduled animation frames while hidden: the engine must not process the update.
    await flushFrames();

    const c = state.counts.get(chart)!;
    expect(updatedEvents).toBe(0);
    expect(c.eagerSetOption).toBe(0);
    expect(c.lazySetOption).toBe(0);
    expect(c.paints).toBe(0);
    expect(svgText(chart)).toContain('123');
    expect(svgText(chart)).not.toContain('456');

    // Showing the tab draws the latest option immediately.
    rerender(tree(true, next));
    await flushFrames();
    expect(svgText(chart)).toContain('456');
    expect(svgText(chart)).not.toContain('123');
  });

  it('captures the latest drawing after a queued markContinuity update was held across hidden frames (C2)', async () => {
    const option = (value: number): EChartsCoreOption => barOption([value, 2, 3, 4], {
      dataZoom: [],
      series: [{ id: 's', type: 'bar', data: [value, 2, 3, 4], label: { show: true } }],
    });
    const tree = (visible: boolean, declaration: EChartsCoreOption) => (
      <WorkspacePanelVisibleContext.Provider value={visible}>
        <EChartImpl option={declaration} ariaLabel="queued-hide-capture" markContinuity />
      </WorkspacePanelVisibleContext.Provider>
    );
    const { rerender } = render(tree(true, option(123)));
    const chart = state.charts[0]!;
    let updatedEvents = 0;
    chart.on('updated', () => { updatedEvents += 1; });
    resetCounts(chart);

    const next = option(456);
    rerender(tree(true, next));
    rerender(tree(false, next));
    await flushFrames();

    expect(updatedEvents).toBe(0);
    expect(state.counts.get(chart)!.paints).toBe(0);

    const url = chart.getDataURL({ type: 'svg' });
    const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1));
    expect(svg).toMatch(/>456<\/text>/);
    expect(svg).not.toMatch(/>123<\/text>/);
  });

  it('keeps retained marks and an in-progress Brush across a visible deferred markContinuity update (C2 / #3644 #3669)', async () => {
    const option = (values: number[]): EChartsCoreOption => barOption(values, {
      dataZoom: [],
      series: [{ id: 's', type: 'bar', data: values.map((value, i) => ({ id: CATEGORIES[i], value })), label: { show: true } }],
    });
    const { rerender } = render(
      <EChartImpl option={option([10, 20, 30, 40])} ariaLabel="continuity-brush" markContinuity brushCursor={{ brushType: 'lineX', brushMode: 'single' }} />,
    );
    const chart = state.charts[0]!;
    const brushModel = () => (chart as unknown as {
      getModel: () => { getComponent: (name: string) => { areas?: unknown[] } | undefined };
    }).getModel().getComponent('brush');
    const beforeBrush = brushModel();
    expect(beforeBrush).toBeDefined();
    act(() => {
      chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineX', coordRange: [0, 2], xAxisIndex: 0 }] });
    });
    expect(brushModel()?.areas).toHaveLength(1);
    const barElements = () => {
      const data = (chart as unknown as {
        getModel: () => { getSeriesByIndex: (index: number) => { getData: () => { count: () => number; getItemGraphicEl: (index: number) => unknown } } };
      }).getModel().getSeriesByIndex(0).getData();
      return Array.from({ length: data.count() }, (_, i) => data.getItemGraphicEl(i));
    };
    const beforeBars = barElements();
    expect(beforeBars).toHaveLength(4);
    expect(beforeBars.every(Boolean)).toBe(true);
    resetCounts(chart);

    rerender(
      <EChartImpl option={option([40, 30, 20, 10])} ariaLabel="continuity-brush" markContinuity brushCursor={{ brushType: 'lineX', brushMode: 'single' }} />,
    );
    await flushFrames();

    const c = state.counts.get(chart)!;
    // One replaceMerge apply with no `series: []` emptying call and no brush cursor re-arm.
    expect(c.eagerSetOption).toBe(1);
    expect(c.lazySetOption).toBe(0);
    expect(c.takeBrushCursor).toEqual([]);
    expect(brushModel()).toBe(beforeBrush);
    expect(brushModel()?.areas).toHaveLength(1);
    expect(barElements()).toEqual(beforeBars);
    expect(svgText(chart)).toContain('40');
  });

  it('skips applying the same drawing under a new object, but still applies when only a function changes', () => {
    const makeWithFn = (formatter: () => string): EChartsCoreOption => barOption([1, 2, 3, 4], {
      series: [{ id: 's', type: 'bar', data: [1, 2, 3, 4], label: { show: true, formatter } }],
    });
    const sharedFn = () => 'same-label';
    const { rerender } = render(<EChartImpl option={makeWithFn(sharedFn)} ariaLabel="same-drawing" />);
    const chart = state.charts[0]!;
    expect(svgText(chart)).toContain('same-label');
    resetCounts(chart);

    // Same data + same function reference under a brand-new object: skipped!
    rerender(<EChartImpl option={makeWithFn(sharedFn)} ariaLabel="same-drawing" />);
    expect(redrawCount(chart)).toBe(0);

    // Option that changes ONLY a function reference: applied!
    rerender(<EChartImpl option={makeWithFn(() => 'updated-fn-label')} ariaLabel="same-drawing" />);
    expect(state.counts.get(chart)!.eagerSetOption).toBeGreaterThan(0);
    expect(svgText(chart)).toContain('updated-fn-label');
  });
});
