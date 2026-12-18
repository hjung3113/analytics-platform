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
import { AnalysisChart, type TopNBarSpec } from '../AnalysisChart';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import { chartGridRect } from '../heatmapGridContext';
import { DEFAULT_TICKS, fittedSplit } from '../valueAxisTicks';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { DockLayoutBase } from '../../dock/DockLayout';
import { column, group, row, stackFixture } from '../../dock/__tests__/harness';
import { useElementSize } from '../../state/useElementSize';
import type { DockviewApi } from 'dockview-react';

const dock = vi.hoisted(() => ({ api: null as DockviewApi | null }));
vi.mock('dockview-react', async importOriginal => {
  const actual = await importOriginal<typeof import('dockview-react')>();
  return {
    ...actual,
    DockviewReact: (props: React.ComponentProps<typeof actual.DockviewReact>) => <actual.DockviewReact {...props} onReady={event => {
      dock.api = event.api;
      props.onReady(event);
    }} />,
  };
});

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

describe('dock chart geometry (#4388)', () => {
  function Responsive({ id, onEvents, onResize, fill = false }: {
    id: string; onEvents?: Record<string, () => void>; onResize?: (width: number) => void; fill?: boolean;
  }) {
    const [width, setWidth] = useState(282);
    const size = useElementSize(fill, true);
    const option = barOption([width, 2, 3, 4], { series: [{ id: 's', type: 'bar', data: [width, 2, 3, 4], label: { show: true, formatter: '{c}px' } }] });
    return <div ref={size.ref} data-fit-host><EChartImpl ariaLabel={id} height={size.height ?? 240} option={option} onMeasureWidth={setWidth} onEvents={onEvents} onResize={onResize} /></div>;
  }

  it('draws ordinary responsive workspace width changes once with current marks', async () => {
    render(<WorkspacePanelVisibleContext.Provider value><div data-dock-panel="a"><Responsive id="ordinary" /></div></WorkspacePanelVisibleContext.Provider>);
    const chart = state.charts[0]!;
    await flushFrames();
    resetCounts(chart);
    fireResize(402.1);
    await flushFrames();
    expect(redrawCount(chart)).toBe(1);
    expect(chart.getWidth()).toBe(402);
    expect(svgText(chart)).toContain('402px');
  });

  it('reports changed geometry outside observer delivery even when two widths round to the same pending size', async () => {
    const inside = vi.fn();
    let delivering = false;
    const onResize = vi.fn(() => { if (delivering) inside('resize'); });
    const rendered = vi.fn(() => { if (delivering) inside('rendered'); });
    render(<WorkspacePanelVisibleContext.Provider value><div data-dock-panel="a"><Responsive id="ordered" onResize={onResize} onEvents={{ rendered }} /></div></WorkspacePanelVisibleContext.Provider>);
    await flushFrames();
    rendered.mockClear();
    act(() => {
      delivering = true;
      fireResize(402.1);
      fireResize(402.4);
      delivering = false;
    });
    await flushFrames();
    expect(inside).not.toHaveBeenCalled();
    expect(rendered).toHaveBeenCalled();
    expect(onResize.mock.calls).toEqual([[402]]);
  });

  const frames = new Map<number, FrameRequestCallback>();
  const step = () => act(() => {
    for (const [id, callback] of [...frames]) if (frames.delete(id)) callback(performance.now());
  });
  const quiet = () => { for (let i = 0; i < 5; i++) step(); };
  const layoutFor = (active: string, narrow = false) => stackFixture(column([40, 60], row(narrow ? [28.89, 71.11] : [50, 50], group(['a', 'b'], active), group(['c'])), group(['d'])));
  const rows = { heights: [300, 400], minimums: [100, 100], maximum: 470, maximizedHeight: 470 };
  const floating = { panels: [{ panelId: 'f', x: 0, y: 0, width: 320, height: 600 }, { panelId: 'g', x: 360, y: 0, width: 260, height: 300 }], onDismissPeek: () => {} };
  const overlay = (id: string) => document.querySelector(`[data-dock-panel="${id}"]`)?.closest<HTMLElement>('.dv-render-overlay');
  const floatBox = () => dock.api?.getPanel('f')?.group.element.closest<HTMLElement>('.dv-resize-container');

  async function stack({ onResize, topN }: { onResize?: (width: number) => void; topN?: TopNBarSpec } = {}) {
    let serial = 0;
    let inset = 0;
    const observers = new Map<ResizeObserverCallback, Set<Element>>();
    dock.api = null;
    frames.clear();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++serial, cb); return serial; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    vi.stubGlobal('ResizeObserver', class {
      private readonly targets = new Set<Element>();
      constructor(private readonly cb: ResizeObserverCallback) { observers.set(cb, this.targets); }
      observe(el: Element) { this.targets.add(el); }
      unobserve(el: Element) { this.targets.delete(el); }
      disconnect() { observers.delete(this.cb); }
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-dock-layout')) return new DOMRect(0, 0, 900, 470);
      if (this.matches('.dv-resize-container')) return new DOMRect(0, 0, Number.parseFloat(this.style.width) || 0, Number.parseFloat(this.style.height) || 0);
      if (this.matches('.dv-content-container, .dv-groupview')) {
        const element = this.closest('.dv-groupview');
        const match = dock.api?.groups.find(item => item.element === element);
        const float = element?.closest('.dv-resize-container')?.getBoundingClientRect();
        const trim = match?.activePanel?.id === 'b' ? inset : 0;
        return new DOMRect(0, 0, (float?.width ?? match?.width ?? 0) - trim, (float?.height ?? match?.height ?? 0) - trim - (this.matches('.dv-content-container') ? 40 : 0));
      }
      const parent = this.closest<HTMLElement>('.dv-render-overlay');
      if (parent) {
        const height = this.matches('[role="img"]') ? Number.parseFloat(this.parentElement!.parentElement!.style.height) : Number.parseFloat(parent.style.height);
        return new DOMRect(0, 0, Number.parseFloat(parent.style.width) || 0, height || 0);
      }
      return new DOMRect();
    });
    const deliver = (match: (el: Element) => boolean) => act(() => {
      for (const [cb, targets] of observers) {
        const entries = [...targets].filter(match).map(target => ({ target, contentRect: target.getBoundingClientRect() }) as ResizeObserverEntry);
        if (entries.length) cb(entries, {} as ResizeObserver);
      }
    });
    const panels = ['a', 'b', 'c', 'd', 'f', 'g'].map(id => ({ id, title: id, render: () => {
      if (topN && id === 'b') return <AnalysisChart chartId="dock-top-n" title="Ranking" unit="s" spec={topN} chrome="standard" size="fill" />;
      return ['c', 'd'].includes(id) ? id : <Responsive id={id} fill onResize={onResize} />;
    } }));
    const startLayout = layoutFor('b', Boolean(topN));
    const tree = (maximizedPanelId: string | null, activeLayout = startLayout) => <I18nProvider><DockLayoutBase {...{ panels, rows, floating, maximizedPanelId }} layout={activeLayout} label="Chart dock" minPanelSize={{ width: 20, height: 20 }} separatorLabel={() => 'Separator'} onEdit={() => {}} /></I18nProvider>;
    const view = render(tree(null));
    await act(() => vi.dynamicImportSettled());
    await waitFor(() => expect(dock.api).not.toBeNull());
    deliver(el => el.hasAttribute('data-dock-layout'));
    await waitFor(() => expect(state.charts).toHaveLength(4));
    quiet();
    const settle = () => {
      // For Top N, the observed fill host is inside AnalysisChart rather than marked with data-fit-host.
      deliver(el => el.matches('.dv-groupview, [data-fit-host]') || (topN !== undefined && !el.matches('[role="img"]') && el.closest('[data-dock-panel="b"]') !== null));
      deliver(el => el.matches('[role="img"]'));
      quiet();
    };
    settle();
    return { ...view, deliver, settle, inset: (value: number) => { inset = value; }, maximize: (id: string | null) => view.rerender(tree(id)), activateA: () => view.rerender(tree('b', layoutFor('a'))) };
  }

  function fitted(chart: ECharts) {
    const { width, height } = chart.getDom().closest('[data-fit-host]')!.getBoundingClientRect();
    expect([chart.getWidth(), chart.getHeight()]).toEqual([width, height]);
    expect(svgText(chart)).toContain(`${width}px`);
    expect(redrawCount(chart)).toBe(1);
  }

  it.each([
    ['maximize', 'b', false], ['restore', null, false], ['late maximize', 'b', true], ['late restore', null, true],
  ] as const)('fits the active stacked tab on the overlay commit for %s', async (_phase, maximized, late) => {
    const fixture = await stack();
    const chart = state.charts.find(item => item.getDom().getAttribute('aria-label') === 'b')!;
    const hidden = state.charts.find(item => item.getDom().getAttribute('aria-label') === 'a')!;
    resetCounts(hidden);
    if (maximized === null) {
      fixture.maximize('b');
      step();
      fixture.settle();
    }
    resetCounts(chart);
    fixture.maximize(maximized);
    if (late) {
      step();
      fixture.settle();
      resetCounts(chart);
      fixture.inset(15);
      fixture.deliver(el => el === dock.api?.getPanel('b')?.group.element);
    }
    step();
    fitted(chart);
    expect(state.charts).toHaveLength(4);
    expect(overlay('b')).toContainElement(chart.getDom());
    expect(redrawCount(hidden)).toBe(0);
  });

  it('fits the retained Top N SVG on maximize and restore, then refines ticks from the drawn grid', async () => {
    applyMotionPreference('reduce');
    const items = [61725, 49380, 45675, 37035, 32100, 24690, 12345].map((value, i) => ({ id: String(i), label: `Step ${i}`, value, colorToken: 'chart-series-1' as const }));
    const fixture = await stack({ topN: { kind: 'topNBar', defaultExpanded: true, items } });
    const chart = state.charts.find(item => item.getDom().getAttribute('aria-label') === 'Ranking')!;
    const hidden = state.charts.find(item => item.getDom().getAttribute('aria-label') === 'a')!;
    const node = chart.getDom();
    const axis = () => (chart.getOption().xAxis as { splitNumber: number; axisLabel: { hideOverlap?: boolean } }[])[0]!;
    const narrowSplit = fittedSplit(chartGridRect(chart)!.width);
    expect(narrowSplit).not.toBeNull();
    expect(axis()).toMatchObject({ splitNumber: narrowSplit, axisLabel: { hideOverlap: true } });
    resetCounts(hidden);

    const scenes: number[][] = [];
    chart.on('rendered', () => {
      const svg = node.querySelector('svg');
      const width = Number(svg?.getAttribute('width'));
      const height = Number(svg?.getAttribute('height'));
      if (width > 0 && height > 0 && svg?.querySelector('text')) scenes.push([chart.getWidth(), chart.getHeight(), width, height]);
    });

    for (const [maximized, expectedSplit] of [['b', null], [null, narrowSplit]] as const) {
      resetCounts(chart);
      scenes.length = 0;
      fixture.maximize(maximized);
      step();
      const { width, height } = overlay('b')!.getBoundingClientRect();
      // Check the first positive scene on the commit frame, before any synthesized plot observer echo.
      expect(scenes[0], maximized ? 'maximize SVG scene on overlay commit' : 'restore SVG scene on overlay commit')
        .toEqual([width, height, width, height]);
      fixture.settle();
      expect(fittedSplit(chartGridRect(chart)!.width)).toBe(expectedSplit);
      expect(axis().splitNumber).toBe(expectedSplit ?? DEFAULT_TICKS);
      expect(axis().axisLabel.hideOverlap === true).toBe(expectedSplit !== null);
      expect(state.counts.get(chart)?.resize).toBe(1);
      expect(redrawCount(chart)).toBeLessThanOrEqual(2); // One fit plus at most one tick option refinement, with no extra full draw for the observer echo.
      expect(redrawCount(hidden)).toBe(0);
      expect(state.charts).toHaveLength(4);
      expect(echarts.getInstanceByDom(node)).toBe(chart);
      expect(overlay('b')).toContainElement(node);
    }
  });

  it('fits the newly active tab in a maximized stacked group without drawing the covered tab', async () => {
    const fixture = await stack();
    fixture.maximize('b');
    step();
    fixture.settle();
    const a = state.charts.find(item => item.getDom().getAttribute('aria-label') === 'a')!;
    const b = state.charts.find(item => item.getDom().getAttribute('aria-label') === 'b')!;
    resetCounts(a);
    resetCounts(b);
    fixture.activateA();
    step();
    expect(a.getDom().closest('[data-dock-panel]')).toHaveAttribute('data-dock-visible', 'true');
    fitted(a);
    expect(redrawCount(b)).toBe(0);
    expect(state.charts).toHaveLength(4);
  });

  it.each([['clamp', 'b', 600, 470], ['expansion', null, 470, 600]] as const)('fits the same floating chart on stack %s', async (_phase, maximized, before, after) => {
    const notified = vi.fn();
    const fixture = await stack({ onResize: notified });
    const chart = state.charts.find(item => item.getDom().getAttribute('aria-label') === 'f')!;
    const neighbor = state.charts.find(item => item.getDom().getAttribute('aria-label') === 'g')!;
    const node = chart.getDom();
    if (maximized === null) {
      fixture.maximize('b');
      step();
      fixture.settle();
    }
    expect(floatBox()?.style.height).toBe(`${before}px`);
    resetCounts(chart);
    resetCounts(neighbor);
    fixture.maximize(maximized);
    step();
    expect(floatBox()?.style.height).toBe(`${after}px`);
    expect(overlay('f')?.style.height).toBe(`${after - 40}px`);
    fitted(chart);
    expect(redrawCount(neighbor)).toBe(0);
    notified.mockClear();
    fixture.deliver(el => el === node);
    quiet();
    expect(redrawCount(chart)).toBe(1);
    expect(notified).not.toHaveBeenCalled();
    expect(overlay('f')).toContainElement(node);
    expect(state.charts).toHaveLength(4);
  });

  it('cancels a queued dock fit on unmount', async () => {
    const onResize = vi.fn();
    const fixture = await stack({ onResize });
    const chart = state.charts.find(item => item.getDom().getAttribute('aria-label') === 'b')!;
    resetCounts(chart);
    onResize.mockClear();
    fixture.maximize('b');
    fixture.unmount();
    expect(frames.size).toBe(0);
    quiet();
    expect(chart.isDisposed()).toBe(true);
    expect(redrawCount(chart)).toBe(0);
    expect(onResize).not.toHaveBeenCalled();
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
