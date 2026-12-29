import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import type { DockPanel } from '../../dock/dockTypes';
import { PanelHost } from '../../dock/PanelHost';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { AnalysisChart, type AnalysisChartProps, type ChartSpec, type ScatterSpec, type TimeScatterSpec } from '../AnalysisChart';

echarts.use([CustomChart, ScatterChart, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);
// Load the renderer with the test file so chart mount does not pay for the cold import.
await import('../EChartImpl');

type Option = { xAxis: { axisLabel: { customValues?: number[] } } };
const state = vi.hoisted(() => ({ width: 0, height: 240, dom: null as HTMLElement | null, options: [] as Option[] }));
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return { ...actual, init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
    const instance = actual.init(el, theme, { renderer: 'svg', width: state.width, height: state.height });
    state.dom = el;
    const setOption = instance.setOption.bind(instance);
    instance.setOption = ((option: Parameters<typeof setOption>[0], opts?: Parameters<typeof setOption>[1]) => {
      state.options.push(option as unknown as Option);
      return setOption(option, opts);
    }) as typeof instance.setOption;
    return instance;
  }) };
});
/** Watched but never reported: the size of a panel stays as it is. */
class StillObserver { observe() {} unobserve() {} disconnect() {} }
// jsdom has no canvas: a null context makes zrender size text with its own per-glyph estimate.
beforeEach(() => { state.height = 240; state.options = []; vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const start = Date.UTC(2026, 11, 28, 1), points = [0, 3, 6].map(hour => ({ id: `p${hour}`, x: start + hour * 3_600_000, y: hour + 1 }));
const timed: TimeScatterSpec = { kind: 'scatter', xType: 'time', xLabel: 'Start', yLabel: 'Duration', points };
async function draw(width: number, spec: ScatterSpec | TimeScatterSpec) {
  state.width = width; state.options = [];
  const { unmount } = render(<I18nProvider><AnalysisChart chartId={`scatter-${width}`} title="Runs" unit="s" spec={spec} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.options.length).toBeGreaterThan(0); });
  const drawn = state.options.map(option => option.xAxis.axisLabel.customValues);
  unmount();
  return drawn;
}

const first = Date.UTC(2026, 9, 21, 23, 47, 13);
const closeTimes: TimeScatterSpec = { ...timed, xLabel: 'Time', yLabel: 'Value', points: [0, 18_000, 60_000].map((ms, i) => ({ id: `c${i}`, x: first + ms, y: 10 + 1_000 * i })) };
const numbers: ScatterSpec = { kind: 'scatter', xLabel: 'Start', xUnit: '', yLabel: 'Duration', points };

it('places the ticks of a time axis for the plot it was drawn in', async () => {
  const wide = await draw(1200, timed), narrow = await draw(260, timed);
  expect(wide.at(-1)!.length).toBeGreaterThan(narrow.at(-1)!.length);
});

it('leaves an axis of numbers to the ticks of the engine', async () => {
  expect(new Set(await draw(1200, numbers))).toEqual(new Set([undefined]));
});

// The last text can reach past the plot, which then gets narrower: at these widths that takes the tick away, and the plot gets its width back.
it.each([[260, timed], [930, closeTimes], [937, closeTimes]])('stops drawing once the ticks have the plot of this width (%ipx)', async (width, spec) => {
  const plain = await draw(width, { ...numbers, points: spec.points }), time = await draw(width, spec);
  // The first drawing takes a width before the plot has one, and the ticks for that plot can change it once more.
  expect(time.length - plain.length).toBeGreaterThan(0);
  expect(time.length - plain.length).toBeLessThanOrEqual(2);
});

const wideNumbers: TimeScatterSpec = { ...timed, points: points.map(point => ({ ...point, y: point.y * 1e11 })) };
it('places the ticks anew when other data change the plot at the same width', async () => {
  const fresh = await draw(600, wideNumbers), before = await draw(600, timed);
  expect(fresh.at(-1)).not.toEqual(before.at(-1));
  state.options = [];
  const chart = (spec: TimeScatterSpec) => <I18nProvider><AnalysisChart chartId="scatter-data" title="Runs" unit="s" spec={spec} /></I18nProvider>;
  const { rerender } = render(chart(timed));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.options.at(-1)?.xAxis.axisLabel.customValues).toEqual(before.at(-1)); });
  await act(async () => { rerender(chart(wideNumbers)); });
  await waitFor(() => { expect(state.options.at(-1)?.xAxis.axisLabel.customValues).toEqual(fresh.at(-1)); });
  await act(async () => { rerender(chart(timed)); });
  await waitFor(() => { expect(state.options.at(-1)?.xAxis.axisLabel.customValues).toEqual(before.at(-1)); });
});

it('places the ticks for the data that came while a docked panel was hidden', async () => {
  const fresh = await draw(600, wideNumbers), before = await draw(600, timed);
  vi.stubGlobal('ResizeObserver', StillObserver);
  state.options = [];
  const dock = (spec: TimeScatterSpec, visible: boolean) => {
    const panel: DockPanel = { id: 'runs', title: 'Runs', render: () => <AnalysisChart chartId="scatter-dock" title="Runs" unit="s" spec={spec} /> };
    return <I18nProvider><PanelHost id="runs" instanceId="dock" panel={panel} visible={visible} geometry="one" mergeChartHead={false} fitPeek={false} onEdit={() => {}} /></I18nProvider>;
  };
  const { rerender } = render(dock(timed, true));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.options.at(-1)?.xAxis.axisLabel.customValues).toEqual(before.at(-1)); });
  await act(async () => { rerender(dock(timed, false)); });
  await act(async () => { rerender(dock(wideNumbers, false)); });
  await act(async () => { rerender(dock(wideNumbers, true)); });
  await waitFor(() => { expect(state.options.at(-1)?.xAxis.axisLabel.customValues).toEqual(fresh.at(-1)); }, { timeout: 500 });
});

// A lower plot writes fewer values beside it, which gives the times more width.
it('places the ticks anew when only the height changes, there and back', async () => {
  const reports = new Map<Element, (height: number) => void>();
  vi.stubGlobal('ResizeObserver', class implements ResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      reports.set(target, height => {
        const box = [{ inlineSize: 225, blockSize: height }];
        this.callback([{ target, contentRect: new DOMRect(0, 0, 225, height), borderBoxSize: box, contentBoxSize: box, devicePixelContentBoxSize: box }], this);
      });
    }
    unobserve() {}
    disconnect() {}
  });
  const at = Date.UTC(2026, 11, 28, 1), rows: TimeScatterSpec = { ...timed, points: [1e8, 1.01e10, 2.01e10].map((y, i) => ({ id: `h${i}`, x: at + i * 18_000, y })) };
  state.width = 225;
  render(<I18nProvider><AnalysisChart chartId="scatter-height" title="Runs" unit="s" spec={rows} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.options.length).toBeGreaterThan(0); });
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
  const ticks = () => state.options.at(-1)?.xAxis.axisLabel.customValues;
  await settle();
  const tall = ticks();
  const report = async (height: number) => { act(() => { reports.get(state.dom!)!(height); }); await settle(); };
  await report(95);
  expect(ticks()).not.toEqual(tall);
  await report(240);
  expect(ticks()).toEqual(tall);
});

it('leaves the published types of a scatter as they were', () => {
  expectTypeOf<Extract<ChartSpec, { kind: 'scatter' }>>().toEqualTypeOf<ScatterSpec>();
  expectTypeOf<Extract<keyof ScatterSpec, 'xType'>>().toBeNever();
});

it('updates the tick text inside a declared panel when a width change keeps the same tick value', async () => {
  const reports = new Map<Element, (width: number) => void>();
  vi.stubGlobal('ResizeObserver', class implements ResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      reports.set(target, width => {
        const box = [{ inlineSize: width, blockSize: 240 }];
        this.callback([{ target, contentRect: new DOMRect(0, 0, width, 240), borderBoxSize: box, contentBoxSize: box, devicePixelContentBoxSize: box }], this);
      });
    }
    unobserve() {}
    disconnect() {}
  });
  const narrow: TimeScatterSpec = {
    ...timed,
    points: [
      { id: 't0', x: Date.UTC(2026, 11, 28, 11, 59, 39), y: 1 },
      { id: 't1', x: Date.UTC(2026, 11, 28, 12, 0, 17), y: 2 },
    ],
  };
  state.width = 180;
  render(
    <I18nProvider>
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
        <AnalysisChart chartId="scatter-panel-width" title="Runs" unit="s" spec={narrow} />
      </DeclaredQueryPanelContext.Provider>
    </I18nProvider>,
  );
  await act(() => vi.dynamicImportSettled());
  const svgTexts = () => [...(state.dom?.querySelectorAll('text') ?? [])].map(node => node.textContent ?? '');
  await waitFor(() => { expect(svgTexts()).toContain('12-28 12:00'); });
  act(() => { reports.get(state.dom!)!(200); });
  await waitFor(() => { expect(svgTexts()).toContain('12-28 12:00:00'); }, { timeout: 500 });
});

it('keeps the held option and an active brush drag inside a declared panel when a width change keeps ticks and texts', async () => {
  const reports = new Map<Element, (width: number) => void>();
  vi.stubGlobal('ResizeObserver', class implements ResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      reports.set(target, width => {
        const box = [{ inlineSize: width, blockSize: 240 }];
        this.callback([{ target, contentRect: new DOMRect(0, 0, width, 240), borderBoxSize: box, contentBoxSize: box, devicePixelContentBoxSize: box }], this);
      });
    }
    unobserve() {}
    disconnect() {}
  });
  const narrow: TimeScatterSpec = {
    ...timed,
    points: [
      { id: 't0', x: Date.UTC(2026, 11, 28, 11, 59, 39), y: 1 },
      { id: 't1', x: Date.UTC(2026, 11, 28, 12, 0, 17), y: 2 },
    ],
  };
  state.width = 180;
  render(
    <I18nProvider>
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
        <AnalysisChart chartId="scatter-panel-width-same" title="Runs" unit="s" spec={narrow} />
      </DeclaredQueryPanelContext.Provider>
    </I18nProvider>,
  );
  await act(() => vi.dynamicImportSettled());
  const svgTexts = () => [...(state.dom?.querySelectorAll('text') ?? [])].map(node => node.textContent ?? '');
  await waitFor(() => { expect(svgTexts()).toContain('12-28 12:00'); });
  const chart = echarts.getInstanceByDom(state.dom!)!;
  const brushEnd = vi.fn();
  chart.on('brushEnd', brushEnd);
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

  const [x0, y0] = chart.convertToPixel({ seriesIndex: 0 }, [narrow.points[0]!.x!, narrow.points[0]!.y!]) as unknown as [number, number];
  const [x1, y1] = chart.convertToPixel({ seriesIndex: 0 }, [narrow.points[1]!.x!, narrow.points[1]!.y!]) as unknown as [number, number];
  const pointer = (type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y: number) => {
    act(() => { chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type, { button: 0 }), { zrX: x, zrY: y })); });
  };
  const brushAreas = () => (chart as unknown as { getModel: () => { getComponent: (key: string) => { areas: unknown[] } | undefined } })
    .getModel().getComponent('brush')?.areas ?? [];

  const drawsBefore = state.options.length;
  pointer('mousedown', x0, y0);
  pointer('mousemove', (x0 + x1) / 2, (y0 + y1) / 2);
  expect(brushAreas()).toHaveLength(1);

  act(() => { reports.get(state.dom!)!(181); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

  expect(state.options.length).toBe(drawsBefore);
  expect(svgTexts()).toContain('12-28 12:00');
  expect(brushAreas()).toHaveLength(1);

  pointer('mousemove', x1, y1);
  pointer('mouseup', x1, y1);
  expect(brushEnd).toHaveBeenCalledTimes(1);
  expect((brushEnd.mock.calls[0]?.[0] as { areas?: unknown[] } | undefined)?.areas).toHaveLength(1);
});

it('refuses a time scatter mixed with xUnit or xCategories while keeping plain scatter and ChartSpec assignable', () => {
  const chartSpec: ChartSpec = numbers;
  const accepted: AnalysisChartProps['spec'][] = [numbers, chartSpec, timed];
  expect(accepted).toHaveLength(3);
  // @ts-expect-error time scatter rejects xUnit and xCategories
  const mixed: AnalysisChartProps['spec'] = { ...timed, xUnit: 'ms', xCategories: { order: ['A', 'B'], jitter: 0 } };
  void mixed;
});
