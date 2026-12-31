import { Profiler, StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { commitDockPanelGeometry, RESIZE_END } from '../../dock/panelGeometry';
import { DeclaredQueryPanelContext, WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart, type TimeScatterSpec } from '../AnalysisChart';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { scatterTimeAxis } from '../scatterTimeAxis';
import { Timeline } from '../Timeline';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { TimelineViewStore, type TimelineView } from '../timeline/timelineView';
import { recordingContext, type Op } from './laneTimelineLod.helpers';

echarts.use([CustomChart, ScatterChart, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);
await import('../EChartImpl');

type AxisOption = { min?: number; max?: number; axisLabel?: { customValues?: number[] } };
type GridOption = { left?: number; right?: number; top?: number; bottom?: number; containLabel?: boolean };
type RecordedOption = { xAxis?: AxisOption; yAxis?: AxisOption; grid?: GridOption; animation?: boolean };

const state = vi.hoisted(() => ({
  width: 800,
  height: 240,
  instances: [] as { dom: HTMLElement; instance: echarts.ECharts; options: RecordedOption[] }[],
}));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: state.width, height: state.height });
      const record = { dom: el!, instance, options: [] as RecordedOption[] };
      state.instances.push(record);
      const setOption = instance.setOption.bind(instance);
      instance.setOption = ((option: Parameters<typeof setOption>[0], opts?: Parameters<typeof setOption>[1]) => {
        record.options.push(option as unknown as RecordedOption);
        return setOption(option, opts);
      }) as typeof instance.setOption;
      return instance;
    }),
  };
});

class StillObserver { observe() {} unobserve() {} disconnect() {} }

const T0 = Date.UTC(2026, 11, 28, 0, 0, 0);
const HOUR = 3_600_000;
const points = [
  { id: 'p0', x: T0, y: 10, group: 'g1', label: 'First' },
  { id: 'p1', x: T0 + 2 * HOUR, y: 50, group: 'g1', label: 'Middle' },
  { id: 'p2', x: T0 + 6 * HOUR, y: 200, group: 'g2', label: 'Last' },
];
const groups = [{ id: 'g1', label: 'Group A' }, { id: 'g2', label: 'Group B' }];

function makeSpec(timeView?: TimelineView, more: Partial<TimeScatterSpec> = {}): TimeScatterSpec {
  return {
    kind: 'scatter',
    xType: 'time',
    xLabel: 'Time',
    yLabel: 'Value',
    points,
    groups,
    timeView,
    ...more,
  };
}

function liveAxis(instance: echarts.ECharts, axis: 'xAxis' | 'yAxis') {
  const model = (instance as unknown as {
    getModel: () => { getComponent: (name: string) => { axis: { scale: { getExtent: () => [number, number] } } } };
  }).getModel();
  return model.getComponent(axis).axis.scale.getExtent();
}

function liveAxisLabel(instance: echarts.ECharts) {
  const model = (instance as unknown as {
    getModel: () => { getComponent: (name: string) => { option: { axisLabel?: { alignMinLabel?: string; alignMaxLabel?: string; customValues?: number[] } } } };
  }).getModel();
  return model.getComponent('xAxis').option.axisLabel ?? {};
}

function liveGrid(instance: echarts.ECharts) {
  const model = (instance as unknown as {
    getModel: () => { getComponent: (name: string) => { option: GridOption; coordinateSystem: { getRect: () => { x: number; y: number; width: number; height: number } } } };
  }).getModel();
  const grid = model.getComponent('grid');
  return { option: grid.option, rect: grid.coordinateSystem.getRect() };
}

function mockBox(el: Element, rect: { left: number; width: number; top?: number; height?: number }) {
  const { left, width, top = 0, height = 240 } = rect;
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, top, width, height));
}

function makeTimelineData() {
  const chunk: TimelineChunk = {
    key: 'c0',
    from: T0,
    to: T0 + 6 * HOUR,
    carried: 0,
    start: Float64Array.from([T0, T0 + 3 * HOUR]),
    end: Float64Array.from([T0 + HOUR, T0 + 4 * HOUR]),
    barId: i => `b${i}`,
  };
  const data: TimelineData = { revision: 'r1', domain: [T0, T0 + 6 * HOUR], chunks: [chunk] };
  const rows: TimelineRows = { rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['c0', { row: Uint32Array.from([0, 0]) }]]) };
  const paint: TimelinePaint = { palette: [{ colorToken: 'chart-series-1', label: 'Run', emphasis: false }], colorOf: new Map([['c0', Uint8Array.from([0, 0])]]) };
  return { data, rows, paint };
}

beforeEach(() => {
  state.width = 800;
  state.height = 240;
  state.instances = [];
  vi.stubGlobal('ResizeObserver', StillObserver);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('shows all points while timeView.time is null, and follows set and moved views without a mounted timeline', async () => {
  const view = new TimelineViewStore();
  render(<I18nProvider><AnalysisChart chartId="tv-null" title="Runs" unit="ms" spec={makeSpec(view)} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { instance } = state.instances[0]!;

  // While time is null: all points with 5% padding.
  const [fullMin, fullMax] = liveAxis(instance, 'xAxis');
  expect(fullMin).toBeLessThan(T0);
  expect(fullMax).toBeGreaterThan(T0 + 6 * HOUR);

  // Set a sub-period on an unmounted view (follows once settled, 150 ms).
  const sub: [number, number] = [T0 + HOUR, T0 + 3 * HOUR];
  act(() => { view.set({ time: sub }); });
  await waitFor(() => { expect(liveAxis(instance, 'xAxis')).toEqual(sub); });

  // Move to another period.
  const moved: [number, number] = [T0 + 2 * HOUR, T0 + 4 * HOUR];
  act(() => { view.set({ time: moved }); });
  await waitFor(() => { expect(liveAxis(instance, 'xAxis')).toEqual(moved); });

  // Reset back to null restores all points.
  act(() => { view.set({ time: null }); });
  await waitFor(() => {
    const [resetMin, resetMax] = liveAxis(instance, 'xAxis');
    expect(resetMin).toBeLessThan(T0);
    expect(resetMax).toBeGreaterThan(T0 + 6 * HOUR);
  });
});

it('keeps the value axis fixed to all points when timeView narrows or holds no points', async () => {
  const view = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR] });
  render(<I18nProvider><AnalysisChart chartId="tv-y" title="Runs" unit="ms" spec={makeSpec(view)} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { instance } = state.instances[0]!;
  const initialY = liveAxis(instance, 'yAxis');

  // Narrow to a window containing only p1 (y=50), excluding p0 (10) and p2 (200).
  act(() => { view.set({ time: [T0 + HOUR, T0 + 3 * HOUR] }); });
  await waitFor(() => { expect(liveAxis(instance, 'xAxis')).toEqual([T0 + HOUR, T0 + 3 * HOUR]); });
  expect(liveAxis(instance, 'yAxis')).toEqual(initialY);

  // Narrow to a window containing zero points.
  act(() => { view.set({ time: [T0 + 3 * HOUR, T0 + 4 * HOUR] }); });
  await waitFor(() => { expect(liveAxis(instance, 'xAxis')).toEqual([T0 + 3 * HOUR, T0 + 4 * HOUR]); });
  expect(liveAxis(instance, 'yAxis')).toEqual(initialY);
});

it('renders no React component when timeView moves', async () => {
  const view = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR] });
  const commits = vi.fn();
  render(
    <I18nProvider>
      <Profiler id="scatter" onRender={commits}>
        <AnalysisChart chartId="tv-norender" title="Runs" unit="ms" spec={makeSpec(view)} />
      </Profiler>
    </I18nProvider>,
  );
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { instance } = state.instances[0]!;
  commits.mockClear();

  act(() => { view.set({ time: [T0 + HOUR, T0 + 2 * HOUR] }); });
  act(() => { view.set({ time: [T0 + 2 * HOUR, T0 + 5 * HOUR] }); });
  await waitFor(() => { expect(liveAxis(instance, 'xAxis')).toEqual([T0 + 2 * HOUR, T0 + 5 * HOUR]); });
  expect(commits).not.toHaveBeenCalled();
});

it('unsubscribes on unmount and when timeView changes', async () => {
  const viewA = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR] });
  const viewB = new TimelineViewStore({ time: [T0 + HOUR, T0 + 2 * HOUR] });
  const unsubA: ReturnType<typeof vi.fn>[] = [];
  const unsubB: ReturnType<typeof vi.fn>[] = [];
  const spySub = (store: TimelineViewStore, bag: ReturnType<typeof vi.fn>[]) => {
    const orig = store.subscribe.bind(store);
    vi.spyOn(store, 'subscribe').mockImplementation((listener, opts) => {
      const off = orig(listener, opts);
      const tracked = vi.fn(() => off());
      bag.push(tracked);
      return tracked;
    });
  };
  spySub(viewA, unsubA);
  spySub(viewB, unsubB);
  const ui = (view?: TimelineView) => <I18nProvider><AnalysisChart chartId="tv-unsub" title="Runs" unit="ms" spec={makeSpec(view)} /></I18nProvider>;
  const { rerender, unmount } = render(ui(viewA));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const record = state.instances[0]!;
  expect(unsubA.length).toBeGreaterThan(0);

  // Switch from viewA to viewB.
  await act(async () => { rerender(ui(viewB)); });
  expect(liveAxis(record.instance, 'xAxis')).toEqual([T0 + HOUR, T0 + 2 * HOUR]);
  for (const off of unsubA) expect(off).toHaveBeenCalledTimes(1);
  expect(unsubB.length).toBeGreaterThan(0);

  const callsBeforeOldMove = record.options.length;
  act(() => { viewA.set({ time: [T0, T0 + HOUR] }); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  expect(record.options.length).toBe(callsBeforeOldMove);
  expect(liveAxis(record.instance, 'xAxis')).toEqual([T0 + HOUR, T0 + 2 * HOUR]);

  // Unmount and move viewB: must unsubscribe and must not call setOption or throw.
  unmount();
  for (const off of unsubB) expect(off).toHaveBeenCalledTimes(1);
  const callsAfterUnmount = record.options.length;
  act(() => { viewB.set({ time: [T0 + 3 * HOUR, T0 + 4 * HOUR] }); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  expect(record.options.length).toBe(callsAfterUnmount);
});

it('updates two scatters sharing one timeView independently', async () => {
  const view = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR] });
  function Pair({ second }: { second: boolean }) {
    return (
      <I18nProvider>
        <AnalysisChart chartId="tv-one" title="First" unit="ms" spec={makeSpec(view)} />
        {second && <AnalysisChart chartId="tv-two" title="Second" unit="ms" spec={makeSpec(view)} />}
      </I18nProvider>
    );
  }
  const { rerender } = render(<Pair second />);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(2); });

  const [first, second] = state.instances;
  const range: [number, number] = [T0 + HOUR, T0 + 4 * HOUR];
  act(() => { view.set({ time: range }); });
  await waitFor(() => {
    expect(liveAxis(first!.instance, 'xAxis')).toEqual(range);
    expect(liveAxis(second!.instance, 'xAxis')).toEqual(range);
  });

  // Unmounting the second leaves the first following.
  await act(async () => { rerender(<Pair second={false} />); });
  const nextRange: [number, number] = [T0 + 2 * HOUR, T0 + 3 * HOUR];
  act(() => { view.set({ time: nextRange }); });
  await waitFor(() => { expect(liveAxis(first!.instance, 'xAxis')).toEqual(nextRange); });
});

function attachPlotReporter(view: TimelineViewStore) {
  const attachment = view.attach({
    apply: next => { attachment.report({ ...view.get(), ...next }); },
    revealBar: () => false,
    read: () => view.get(),
    effective: saved => saved ?? view.get(),
    limits: () => ({ domain: [T0, T0 + 6 * HOUR] }),
  }, 'test-plot');
  return attachment;
}

it('aligns plot to the timeline drawing area when left and width match within 1 px, and reverts when moved away', async () => {
  const view = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR] });
  const { container } = render(
    <I18nProvider>
      <div data-dock-layout="">
        <div data-dock-panel="scatter">
          <AnalysisChart chartId="tv-align" title="Runs" unit="ms" spec={makeSpec(view)} />
        </div>
      </div>
    </I18nProvider>,
  );
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { dom, instance } = state.instances[0]!;
  const panel = container.querySelector('[data-dock-panel="scatter"]')!;
  const dockRoot = container.querySelector('[data-dock-layout]')!;

  // Scatter box at left=100, width=800.
  mockBox(dom, { left: 100, width: 800 });

  // Timeline at left=101 (within 1 px), width=800, 176 px gutter, 12 px vertical scrollbar -> plotWidth=612.
  const attachment = attachPlotReporter(view);
  act(() => {
    attachment.reportPlot({ boxLeft: 101, boxWidth: 800, plotLeft: 277, plotWidth: 612 });
  });
  const aligned = liveGrid(instance);
  expect(aligned.option.containLabel).toBe(false);
  expect(aligned.option.left).toBe(177);
  expect(aligned.option.right).toBe(11);
  expect(aligned.rect.width).toBeCloseTo(612, 0);

  const resize = vi.spyOn(instance, 'resize');
  act(() => {
    attachment.reportPlot({ boxLeft: 101, boxWidth: 800, plotLeft: 277 + 1e-12, plotWidth: 612 });
  });
  expect(resize).not.toHaveBeenCalled();
  act(() => {
    attachment.reportPlot({ boxLeft: 101, boxWidth: 800, plotLeft: 277, plotWidth: 611.75 });
  });
  expect(resize).toHaveBeenCalledTimes(1);
  expect(liveGrid(instance).rect.width).toBe(611.75);
  resize.mockRestore();

  // Move the scatter panel horizontally without resizing (left=420, width still 800) and announce via dock geometry commit.
  mockBox(dom, { left: 420, width: 800 });
  act(() => { commitDockPanelGeometry([panel]); });
  const unaligned = liveGrid(instance);
  expect(unaligned.option.containLabel).toBe(true);
  expect(unaligned.option.left).toBe(48);
  expect(unaligned.option.right).toBe(40);
  // Same period is still shown when not aligned.
  expect(liveAxis(instance, 'xAxis')).toEqual([T0, T0 + 6 * HOUR]);

  // Move back into alignment and announce via RESIZE_END.
  mockBox(dom, { left: 100, width: 800 });
  act(() => { dockRoot.dispatchEvent(new Event(RESIZE_END)); });
  expect(liveGrid(instance).option.containLabel).toBe(false);

  // Timeline unmounts (plot cleared to null) -> scatter reverts to its own axis.
  act(() => { attachment.detach(); });
  expect(liveGrid(instance).option.containLabel).toBe(true);
});

it('keeps all points in table and CSV even when timeView shows a narrower period', async () => {
  const user = userEvent.setup();
  const view = new TimelineViewStore({ time: [T0 + HOUR, T0 + 3 * HOUR] });
  const csvSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const blobs: Blob[] = [];
  csvSpy.mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:mock'; });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

  render(
    <I18nProvider>
      <AnalysisChart
        chartId="tv-table"
        title="Runs"
        unit="ms"
        exportActions={{ exportAllowed: true }}
        spec={makeSpec(view, { referenceLines: [{ axis: 'y', value: 100, label: 'Target' }] })}
      />
    </I18nProvider>,
  );
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });

  // Open table: all 3 points are present even though only p1 is inside [1h, 3h].
  await user.click(screen.getByRole('button', { name: /표로 보기|Table/i }));
  const rows = screen.getAllByRole('row');
  // 1 header row + 3 data rows.
  expect(rows).toHaveLength(4);
  expect(screen.getByText('First')).toBeTruthy();
  expect(screen.getByText('Middle')).toBeTruthy();
  expect(screen.getByText('Last')).toBeTruthy();

  // Export CSV: contains all 3 points.
  await user.click(screen.getByRole('button', { name: /내보내기|Export/i }));
  const csvBtn = screen.queryByRole('button', { name: /CSV/i }) ?? screen.queryByRole('menuitem', { name: /CSV/i });
  if (csvBtn) await user.click(csvBtn);
  await waitFor(() => { expect(blobs.length).toBe(1); });
  const csv = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blobs[0]!);
  });
  expect(csv).toContain('p0');
  expect(csv).toContain('p1');
  expect(csv).toContain('p2');
});

it.each(['same handle', 'other handle'] as const)('aligns with a mounted Timeline using the %s and follows its time', async pairing => {
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  // Stub a minimal Canvas 2D context so Timeline mounts its renderer and reports its plot box.
  const ctx = new Proxy({
    measureText: () => ({ width: 24 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  } as Record<string, unknown>, {
    get(target, prop) {
      if (prop in target) return target[prop as string];
      return () => {};
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

  const { data, rows, paint } = makeTimelineData();
  const view = new TimelineViewStore({ time: [T0 + HOUR, T0 + 5 * HOUR] });
  const timeView = pairing === 'other handle' ? view.share() : view;
  const { container } = render(
    <I18nProvider>
      <Timeline ariaLabel="Motions" data={data} rows={rows} paint={paint} view={view} height={180} />
      <AnalysisChart chartId="tv-mounted-tl" title="Runs" unit="ms" spec={makeSpec(timeView)} />
    </I18nProvider>,
  );
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { dom, instance } = state.instances[0]!;

  // Give both the timeline's scroll/canvas and the scatter's plot the same outer left=40, width=800,
  // with a 15 px vertical scrollbar on the timeline (clientWidth = 785 -> plotWidth = 785 - 176 = 609).
  const scroll = container.querySelector('.overflow-y-auto') as HTMLElement;
  const canvas = container.querySelector('canvas[role="img"]') as HTMLElement;
  mockBox(scroll, { left: 40, width: 800 });
  mockBox(canvas, { left: 40, width: 785 });
  Object.defineProperty(scroll, 'clientWidth', { configurable: true, value: 785 });
  mockBox(dom, { left: 40, width: 800 });

  // Trigger window resize so Timeline re-measures and reports its plot box through the store.
  act(() => { window.dispatchEvent(new Event('resize')); });

  const aligned = liveGrid(instance);
  expect(aligned.option.containLabel).toBe(false);
  expect(aligned.option.left).toBe(176);
  expect(aligned.option.right).toBe(15);
  expect(aligned.rect.width).toBeCloseTo(609, 0);
  expect(liveAxis(instance, 'xAxis')).toEqual([T0 + HOUR, T0 + 5 * HOUR]);
  const narrowed: [number, number] = [T0 + 2 * HOUR, T0 + 3 * HOUR];
  act(() => { view.set({ time: narrowed }); });
  await waitFor(() => expect(liveAxis(instance, 'xAxis')).toEqual(narrowed));
});

it('does not expose plot reporting on the public TimelineView type', () => {
  const { data, rows, paint } = makeTimelineData();
  const view: TimelineView = new TimelineViewStore();
  // Type-level check: TimelineView has no reportPlot or plot property.
  type HasPlot = 'plot' extends keyof TimelineView ? true : false;
  const hasPlot: HasPlot = false;
  expect(hasPlot).toBe(false);
  expect(data.chunks).toHaveLength(1);
  expect(rows.rows).toHaveLength(1);
  expect(paint.palette).toHaveLength(1);
});

it('lines up on the first frame and holds the pointer time on the first wheel turn when scatter mounts before Timeline (C4)', async () => {
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  const ctx = new Proxy({
    measureText: () => ({ width: 24 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  } as Record<string, unknown>, {
    get(target, prop) { return prop in target ? target[prop as string] : () => {}; },
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

  const { data, rows, paint } = makeTimelineData();
  const view = new TimelineViewStore();
  function Pair({ showTimeline }: { showTimeline: boolean }) {
    return (
      <I18nProvider>
        <AnalysisChart chartId="tv-c4" title="Runs" unit="ms" spec={makeSpec(view)} />
        {showTimeline && <Timeline ariaLabel="Motions" data={data} rows={rows} paint={paint} view={view} height={180} />}
      </I18nProvider>
    );
  }
  const { container, rerender } = render(<Pair showTimeline={false} />);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { dom, instance } = state.instances[0]!;
  mockBox(dom, { left: 40, width: 800 });

  // Without a mounted timeline, time: null uses 5% padding.
  const [padMin, padMax] = liveAxis(instance, 'xAxis');
  expect(padMin).toBeLessThan(T0);
  expect(padMax).toBeGreaterThan(T0 + 6 * HOUR);

  // Stub geometry on new DOM nodes before mounting Timeline so createTimelineHost's resize sees the aligned box.
  const origRect = HTMLElement.prototype.getBoundingClientRect;
  const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === dom) return new DOMRect(40, 0, 800, 240);
    if (this.classList.contains('overflow-y-auto')) return new DOMRect(40, 0, 800, 180);
    if (this.tagName === 'CANVAS' && this.getAttribute('role') === 'img') return new DOMRect(40, 0, 800, 180);
    return origRect.call(this);
  });
  const cwDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return (this as HTMLElement).classList?.contains('overflow-y-auto') ? 800 : 0; },
  });

  try {
    await act(async () => { rerender(<Pair showTimeline />); });

    // On the very first frame (before any settle wait): exact domain [T0, T0 + 6h], aligned grid, no fade.
    expect(view.get().time).toBeNull();
    expect(view.movingTime).toEqual([T0, T0 + 6 * HOUR]);
    expect(liveAxis(instance, 'xAxis')).toEqual([T0, T0 + 6 * HOUR]);
    const aligned = liveGrid(instance);
    expect(aligned.option.containLabel).toBe(false);
    expect(aligned.option.left).toBe(176);
    expect(aligned.option.right).toBe(0);
    expect(aligned.rect.width).toBeCloseTo(624, 0);
    expect(dom.style.opacity).toBe('');

    // Left, middle and right times map to the exact same x as the timeline plot (176..800).
    expect(instance.convertToPixel('xAxis', T0)).toBeCloseTo(176, 1);
    expect(instance.convertToPixel('xAxis', T0 + 3 * HOUR)).toBeCloseTo(176 + 312, 1);
    expect(instance.convertToPixel('xAxis', T0 + 6 * HOUR)).toBeCloseTo(800, 1);

    // First wheel turn over the scatter holds the time under the pointer in place.
    const ratio = 0.25;
    const aimed = T0 + 6 * HOUR * ratio;
    const ev = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -100,
      clientX: 40 + 176 + 624 * ratio,
      clientY: aligned.rect.y + aligned.rect.height * 0.5,
    });
    dom.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    const zoomed = view.get().time!;
    expect(zoomed[0] + (zoomed[1] - zoomed[0]) * ratio).toBeCloseTo(aimed, 1);
    expect(container.querySelector('canvas[role="img"]')).toBeTruthy();
  } finally {
    rectSpy.mockRestore();
    if (cwDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', cwDesc);
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  }
});

it('recomputes time ticks when an unaligned scatter widens without changing the period (C5)', async () => {
  state.width = 480;
  const view = new TimelineViewStore({ time: [T0, T0 + HOUR] });
  render(<I18nProvider><AnalysisChart chartId="tv-c5" title="Runs" unit="ms" spec={makeSpec(view)} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { instance } = state.instances[0]!;

  const narrowTicks = liveAxisLabel(instance).customValues?.length ?? 0;
  expect(narrowTicks).toBeGreaterThan(0);

  // Widen the engine to 1000 px and fire window resize without changing the period.
  act(() => {
    instance.resize({ width: 1000, height: 240 });
    window.dispatchEvent(new Event('resize'));
  });
  const wideTicks = liveAxisLabel(instance).customValues?.length ?? 0;
  expect(wideTicks).toBeGreaterThan(narrowTicks);
  expect(liveAxis(instance, 'xAxis')).toEqual([T0, T0 + HOUR]);
});

it.each([
  { label: 'last tick with room', end: T0 + 6.5 * HOUR, plotWidth: 624, index: -1, key: 'alignMaxLabel', align: undefined },
  { label: 'last tick at the right edge', end: T0 + 6 * HOUR, plotWidth: 624, index: -1, key: 'alignMaxLabel', align: 'right' },
  { label: 'last tick near the right edge', end: T0 + (6 + 1 / 60) * HOUR, plotWidth: 624, index: -1, key: 'alignMaxLabel', align: 'right' },
  { label: 'first tick at the left edge', end: T0 + 6 * HOUR, plotWidth: 624, index: 0, key: 'alignMinLabel', align: undefined },
  { label: 'last tick beside too little room', end: T0 + 6 * HOUR, plotWidth: 608, index: -1, key: 'alignMaxLabel', align: 'right' },
  { label: 'last tick beside enough room', end: T0 + 6 * HOUR, plotWidth: 604, index: -1, key: 'alignMaxLabel', align: undefined },
] as const)('places the $label on an aligned plot', async ({ end, plotWidth, index, key, align }) => {
  const view = new TimelineViewStore({ time: [T0, end] });
  render(<I18nProvider><AnalysisChart chartId="tv-edge-labels" title="Runs" unit="ms" spec={makeSpec(view)} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { dom, instance } = state.instances[0]!;
  mockBox(dom, { left: 100, width: 800 });

  // Unaligned: no alignMinLabel / alignMaxLabel.
  expect(liveAxisLabel(instance).alignMinLabel).toBeUndefined();
  expect(liveAxisLabel(instance).alignMaxLabel).toBeUndefined();

  const attachment = attachPlotReporter(view);
  act(() => {
    attachment.reportPlot({ boxLeft: 100, boxWidth: 800, plotLeft: 276, plotWidth });
  });
  expect(liveGrid(instance).option.right).toBe(624 - plotWidth);
  const labels = liveAxisLabel(instance);
  expect(labels.customValues?.at(index)).toBe(index === 0 ? T0 : T0 + 6 * HOUR);
  expect(labels[key]).toBe(align);
  expect(instance.convertToPixel('xAxis', T0)).toBeCloseTo(176, 1);
  expect(instance.convertToPixel('xAxis', end)).toBeCloseTo(176 + plotWidth, 1);

  // 시간선을 옆으로 옮기면 산점도가 눈금 글을 가운데로 되돌린다.
  act(() => { attachment.reportPlot({ boxLeft: 120, boxWidth: 800, plotLeft: 296, plotWidth }); });
  expect(liveAxisLabel(instance).alignMinLabel).toBeUndefined();
  expect(liveAxisLabel(instance).alignMaxLabel).toBeUndefined();
});

it('right-aligns a last text that is longer than the room beside the plot', async () => {
  // A day's end shows its date too: more than the 16 px that a timeline with an overview leaves.
  const midnight = Date.UTC(2026, 11, 28), view = new TimelineViewStore({ time: [midnight - HOUR / 3, midnight] });
  render(<I18nProvider><AnalysisChart chartId="tv-date-edge" title="Runs" unit="ms" spec={makeSpec(view)} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { dom, instance } = state.instances[0]!;
  mockBox(dom, { left: 100, width: 800 });
  act(() => { attachPlotReporter(view).reportPlot({ boxLeft: 100, boxWidth: 800, plotLeft: 276, plotWidth: 608 }); });
  expect(liveGrid(instance).option.right).toBe(16);
  expect(liveAxisLabel(instance).customValues?.at(-1)).toBe(midnight);
  expect(liveAxisLabel(instance).alignMaxLabel).toBe('right');
});

it('right-aligns a lone tick only while its centred label would be cut (C9)', async () => {
  state.width = 352;
  const tick = 3_600_000;
  const view = new TimelineViewStore({ time: [tick - 0.75, tick] });
  render(<I18nProvider><AnalysisChart chartId="tv-lone-tick" title="Runs" unit="ms" spec={makeSpec(view)} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const record = state.instances[0]!;
  mockBox(record.dom, { left: 0, width: 352 });
  const attachment = attachPlotReporter(view);
  act(() => { attachment.reportPlot({ boxLeft: 0, boxWidth: 352, plotLeft: 176, plotWidth: 176 }); });
  const anchor = () => [...record.dom.querySelectorAll('svg text')]
    .find(text => text.textContent === '01-01 01:00:00.000')?.getAttribute('text-anchor');
  expect(liveAxisLabel(record.instance).customValues).toEqual([tick]);
  expect(anchor()).toBe('end');
  expect(liveAxisLabel(record.instance).alignMaxLabel).toBeUndefined();

  act(() => { view.set({ time: [tick - 0.375, tick + 0.375] }); });
  await waitFor(() => { expect(liveAxis(record.instance, 'xAxis')).toEqual([tick - 0.375, tick + 0.375]); });
  expect(liveAxisLabel(record.instance).customValues).toEqual([tick]);
  expect(anchor()).toBe('middle');
  expect(liveAxisLabel(record.instance).alignMinLabel).toBeUndefined();
});

it('works cleanly under React StrictMode with a paired Timeline', async () => {
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  const ctx = new Proxy({
    measureText: () => ({ width: 24 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  } as Record<string, unknown>, {
    get(target, prop) { return prop in target ? target[prop as string] : () => {}; },
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

  const { data, rows, paint } = makeTimelineData();
  const view = new TimelineViewStore();
  const { unmount } = render(
    <StrictMode>
      <I18nProvider>
        <Timeline ariaLabel="Motions" data={data} rows={rows} paint={paint} view={view} height={180} />
        <AnalysisChart chartId="tv-strict" title="Runs" unit="ms" spec={makeSpec(view)} />
      </I18nProvider>
    </StrictMode>,
  );
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBeGreaterThan(0); });
  const record = state.instances.at(-1)!;
  expect(liveAxis(record.instance, 'xAxis')).toEqual([T0, T0 + 6 * HOUR]);

  const target: [number, number] = [T0 + HOUR, T0 + 3 * HOUR];
  act(() => { view.set({ time: target }); });
  await waitFor(() => { expect(liveAxis(record.instance, 'xAxis')).toEqual(target); });
  expect(record.dom.style.opacity).toBe('');

  unmount();
  expect(record.dom.style.opacity).toBe('');
  expect(record.dom.style.transition).toBe('');
});

const ZOOM_WINDOW: readonly [number, number] = [T0 + HOUR, T0 + 4 * HOUR];
const waitSettle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });

function renderVisibleScatter(view: TimelineViewStore, more: Partial<TimeScatterSpec> = {}, visible = true) {
  return (
    <I18nProvider>
      <WorkspacePanelVisibleContext.Provider value={visible}>
        <AnalysisChart chartId="tv-pass" title="Runs" unit="ms" spec={makeSpec(view, more)} />
      </WorkspacePanelVisibleContext.Provider>
    </I18nProvider>
  );
}

function stubDocumentFonts() {
  const original = Object.getOwnPropertyDescriptor(document, 'fonts');
  const fonts = Object.assign(new EventTarget(), { status: 'loading', ready: new Promise<void>(() => {}) });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  return {
    arrive: () => act(async () => {
      fonts.status = 'loaded';
      fonts.dispatchEvent(new Event('loadingdone'));
      await new Promise(resolve => setTimeout(resolve, 50));
    }),
    restore: () => {
      if (original) Object.defineProperty(document, 'fonts', original);
      else Reflect.deleteProperty(document, 'fonts');
      setChartTextMeasurer(undefined);
    },
  };
}

it('keeps the settled period and aligned grid on engine restore (B1)', async () => {
  const view = new TimelineViewStore();
  render(renderVisibleScatter(view));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const { dom, instance } = state.instances[0]!;
  mockBox(dom, { left: 100, width: 800 });
  const attachment = attachPlotReporter(view);
  act(() => {
    attachment.reportPlot({ boxLeft: 100, boxWidth: 800, plotLeft: 276, plotWidth: 624 });
    view.set({ time: ZOOM_WINDOW });
  });
  await waitSettle();
  expect(liveAxis(instance, 'xAxis')).toEqual(ZOOM_WINDOW);

  act(() => { instance.dispatchAction({ type: 'restore' }); });
  expect(liveAxis(instance, 'xAxis')).toEqual(ZOOM_WINDOW);
  expect(liveGrid(instance).rect.x).toBe(176);
  expect(liveGrid(instance).rect.width).toBe(624);
});

it('shows the settled period when an option that waited in a hidden panel is applied (B2)', async () => {
  const view = new TimelineViewStore();
  const app = render(renderVisibleScatter(view));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const { instance } = state.instances[0]!;

  app.rerender(renderVisibleScatter(view, { yLabel: 'Other' }, false));
  act(() => { view.set({ time: ZOOM_WINDOW }); });
  await waitSettle();
  app.rerender(renderVisibleScatter(view, { yLabel: 'Other' }, true));
  await waitSettle();
  expect(liveAxis(instance, 'xAxis')).toEqual(ZOOM_WINDOW);
});

it('takes the ticks of the unaligned plot width immediately when alignment is released (B3)', async () => {
  const view = new TimelineViewStore({ time: [T0, T0 + 12 * HOUR] });
  render(renderVisibleScatter(view));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const { dom, instance } = state.instances[0]!;
  const ownTicks = liveAxisLabel(instance).customValues;

  mockBox(dom, { left: 100, width: 800 });
  const attachment = attachPlotReporter(view);
  act(() => { attachment.reportPlot({ boxLeft: 100, boxWidth: 800, plotLeft: 650, plotWidth: 250 }); });
  expect(liveAxisLabel(instance).customValues!.length).toBeLessThan(ownTicks!.length);

  mockBox(dom, { left: 400, width: 800 });
  act(() => { window.dispatchEvent(new Event('resize')); });
  expect(liveAxisLabel(instance).customValues).toEqual(ownTicks);
});

it('matches ticks to the real unaligned plot width across 200 to 900 px with wide value labels (B4)', async () => {
  const widePoints = points.map((p, i) => ({ ...p, y: i * 123_456_789_012 }));
  const view = new TimelineViewStore({ time: [T0, T0 + 12 * HOUR] });
  render(<I18nProvider><AnalysisChart chartId="tv-wide" title="Runs" unit="ms" spec={makeSpec(view, { points: widePoints })} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const { instance } = state.instances[0]!;
  const mismatched: number[] = [];
  let narrowed = 0;
  for (let width = 200; width <= 900; width += 10) {
    act(() => { instance.resize({ width, height: 240 }); });
    const plotWidth = liveGrid(instance).rect.width;
    const expected = scatterTimeAxis([], plotWidth, [T0, T0 + 12 * HOUR]).axisLabel?.customValues;
    if (JSON.stringify(expected) !== JSON.stringify(liveAxisLabel(instance).customValues)) mismatched.push(width);
    if (Math.abs(width - plotWidth) > 60) narrowed++;
  }
  expect(narrowed).toBeGreaterThan(0);
  expect(mismatched).toEqual([]);
});

it('re-evaluates right-edge tick alignment when a web font arrives on a chart without axis names (B5)', async () => {
  const fonts = stubDocumentFonts();
  try {
    setChartTextMeasurer(() => 2);
    const view = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR + 60_000] });
    render(<I18nProvider><AnalysisChart chartId="tv-noname" title="Runs" unit="" spec={makeSpec(view, { xLabel: '', yLabel: '' })} /></I18nProvider>);
    await act(() => vi.dynamicImportSettled());
    await waitFor(() => { expect(state.instances).toHaveLength(1); });
    const { dom, instance } = state.instances[0]!;
    mockBox(dom, { left: 100, width: 800 });
    const attachment = attachPlotReporter(view);
    act(() => { attachment.reportPlot({ boxLeft: 100, boxWidth: 800, plotLeft: 276, plotWidth: 624 }); });
    expect(liveAxisLabel(instance).alignMaxLabel).toBeUndefined();

    setChartTextMeasurer(() => 80);
    await fonts.arrive();
    expect(liveAxisLabel(instance).alignMaxLabel).toBe('right');
  } finally {
    fonts.restore();
  }
});

it('updates time ticks when the engine alone is resized without a window resize event (B6)', async () => {
  const view = new TimelineViewStore({ time: [T0, T0 + 12 * HOUR] });
  render(renderVisibleScatter(view));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const { instance } = state.instances[0]!;
  const initialCount = liveAxisLabel(instance).customValues!.length;

  act(() => { instance.resize({ width: 330, height: 240 }); });
  expect(liveAxisLabel(instance).customValues!.length).toBeLessThan(initialCount);
});

it('keeps an active Brush drag alive through a period settlement (B7)', async () => {
  const view = new TimelineViewStore();
  render(renderVisibleScatter(view));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const { instance } = state.instances[0]!;
  const ended = vi.fn();
  instance.on('brushEnd', ended);
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  await waitSettle();

  const dispatchPointer = (type: string, x: number, y: number) => act(() => {
    (instance.getZr().handler as unknown as { dispatch: (t: string, e: MouseEvent) => void })
      .dispatch(type, Object.assign(new MouseEvent(type, { button: 0 }), { zrX: x, zrY: y }));
  });
  const brushAreas = () => (instance as unknown as {
    getModel: () => { getComponent: (name: string) => { areas: unknown[] } };
  }).getModel().getComponent('brush').areas;

  dispatchPointer('mousedown', 200, 60);
  dispatchPointer('mousemove', 300, 120);
  expect(brushAreas()).toHaveLength(1);

  act(() => { view.set({ time: ZOOM_WINDOW }); });
  await waitSettle();
  expect(liveAxis(instance, 'xAxis')).toEqual(ZOOM_WINDOW);
  expect(brushAreas()).toHaveLength(1);

  dispatchPointer('mousemove', 400, 150);
  dispatchPointer('mouseup', 400, 150);
  expect(ended).toHaveBeenCalledTimes(1);
});

it('switches the followed axis when a declared panel changes timeView with equal points (C1)', async () => {
  const periodA: readonly [number, number] = [T0, T0 + 2 * HOUR];
  const periodB: readonly [number, number] = [T0 + HOUR, T0 + 4 * HOUR];
  const nextB: readonly [number, number] = [T0 + 2 * HOUR, T0 + 4 * HOUR];
  const laterA: readonly [number, number] = [T0, T0 + HOUR];
  const viewA = new TimelineViewStore({ time: periodA });
  const viewB = new TimelineViewStore({ time: periodB });
  const renderDeclared = (view: TimelineView) => (
    <I18nProvider>
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
        <AnalysisChart chartId="tv-c1" title="Runs" unit="ms" spec={makeSpec(view)} />
      </DeclaredQueryPanelContext.Provider>
    </I18nProvider>
  );
  const app = render(renderDeclared(viewA));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const { instance } = state.instances[0]!;
  expect(liveAxis(instance, 'xAxis')).toEqual(periodA);

  app.rerender(renderDeclared(viewB));
  expect(liveAxis(instance, 'xAxis')).toEqual(periodB);

  act(() => { viewB.set({ time: nextB }); });
  await waitSettle();
  expect(liveAxis(instance, 'xAxis')).toEqual(nextB);

  act(() => { viewA.set({ time: laterA }); });
  await waitSettle();
  expect(liveAxis(instance, 'xAxis')).toEqual(nextB);
});

it('projects a mark into the scatter’s drawn period and retires it on query, detach and table view', async () => {
  const view = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR] });
  const owner = attachPlotReporter(view);
  const user = userEvent.setup();
  render(renderVisibleScatter(view));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => expect(state.instances).toHaveLength(1));
  const { instance, dom } = state.instances[0]!;
  const resize = vi.spyOn(instance, 'resize');
  const option = vi.spyOn(instance, 'setOption');
  const gridRead = vi.spyOn(instance as unknown as { getModel: () => unknown }, 'getModel');
  const line = () => dom.querySelector<HTMLElement>('[data-scatter-time-mark]');
  expect(line()).toBeNull();
  const grid = liveGrid(instance).rect;
  gridRead.mockClear();

  act(() => owner.setMark(T0 + HOUR));
  await waitFor(() => expect(line()?.style.visibility).toBe('inherit'));
  expect(line()?.style.transform).toBe(`translate(${grid.x + Math.floor(Math.floor(grid.width) / 6)}px, ${grid.y}px)`);
  expect(resize).not.toHaveBeenCalled();
  expect(option).not.toHaveBeenCalled();
  expect(gridRead).not.toHaveBeenCalled();
  act(() => owner.setMark(T0 + 6 * HOUR));
  await waitFor(() => expect(line()?.style.transform).toBe(`translate(${grid.x + Math.floor(grid.width) - 1}px, ${grid.y}px)`));

  // The moving view has already left that time, but the scatter still shows all six hours.
  act(() => {
    owner.begin('wheel');
    owner.report({ ...view.get(), time: [T0 + 2 * HOUR, T0 + 4 * HOUR] });
    owner.setMark(T0 + 0.5 * HOUR);
  });
  await waitFor(() => expect(line()?.style.transform).toBe(`translate(${grid.x + Math.floor(Math.floor(grid.width) / 12)}px, ${grid.y}px)`));
  act(() => { owner.end('wheel'); });
  await waitFor(() => expect(line()?.style.visibility).toBe('hidden'));

  act(() => { owner.setMark(T0 + 3 * HOUR); });
  await waitFor(() => expect(line()?.style.visibility).toBe('inherit'));
  act(() => { owner.revise('query changed'); });
  await waitFor(() => expect(line()?.style.visibility).toBe('hidden'));

  act(() => { owner.setMark(T0 + 3 * HOUR); });
  await waitFor(() => expect(line()?.style.visibility).toBe('inherit'));
  act(() => owner.detach());
  await waitFor(() => expect(line()?.style.visibility).toBe('hidden'));

  const next = attachPlotReporter(view);
  act(() => {
    next.settle({ ...view.get(), time: [T0, T0 + 6 * HOUR] });
    next.setMark(T0 + 3 * HOUR);
  });
  await waitFor(() => expect(line()?.style.visibility).toBe('inherit'));
  await user.click(screen.getByRole('button', { name: /표로 보기|Table/i }));
  expect(line()?.style.visibility).toBe('hidden');
});

it('moves the timeline, strip and scatter together without a chart draw during the label drag', async () => {
  const ops: Op[] = [];
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(recordingContext(ops));
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerId = 1;
    readonly isPrimary = true;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 800, 180));
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800);
  const view = new TimelineViewStore();
  const { data, rows, paint } = makeTimelineData();
  const { container } = render(<I18nProvider>
    <Timeline ariaLabel="Motions" timeMark overview data={data} rows={rows} paint={paint} view={view} height={180} />
    <AnalysisChart chartId="mark-drag" title="Runs" unit="ms" spec={makeSpec(view)} />
  </I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  const label = screen.getByRole('slider', { name: '시각 선' });
  await waitFor(() => expect(label.getAttribute('aria-valuemin')).toBe(String(T0)));
  const { dom, instance } = state.instances[0]!;
  const main = container.querySelector<HTMLElement>('[data-timeline-mark-line]')!;
  const strip = container.querySelector<HTMLElement>('[data-timeline-overview-mark]')!;
  const scatter = () => dom.querySelector<HTMLElement>('[data-scatter-time-mark]')!;
  fireEvent.keyDown(label, { key: 'ArrowRight', code: 'ArrowRight' });
  await waitFor(() => expect(scatter()?.style.visibility).toBe('inherit'));
  expect([main, strip, scatter()].map(line => line.style.visibility)).toEqual(['inherit', 'inherit', 'inherit']);
  const originals = [main, strip, scatter()].map(line => line.style.transform);
  const options = vi.spyOn(instance, 'setOption');
  const resize = vi.spyOn(instance, 'resize');

  fireEvent.pointerDown(label, { clientX: 480, clientY: 15, buttons: 1 });
  ops.length = 0;
  fireEvent.pointerMove(label, { clientX: 515, clientY: 15, buttons: 1 });
  await waitFor(() => expect([main, strip, scatter()].map(line => line.style.transform)).not.toEqual(originals));
  const plot = view.plot!;
  const position = (view.mark! - data.domain[0]) / (data.domain[1] - data.domain[0]) * plot.plotWidth;
  expect(main.style.transform).toBe(`translateX(${plot.plotLeft + Math.floor(position)}px)`);
  expect(strip.style.transform).toBe(`translateX(${Math.floor(position)}px)`);
  const scatterX = parseFloat(scatter().style.transform.slice('translate('.length));
  expect(scatterX).toBeCloseTo(plot.plotLeft + Math.floor(position));
  expect(ops).toHaveLength(0);
  expect(options).not.toHaveBeenCalled();
  expect(resize).not.toHaveBeenCalled();
  fireEvent.pointerUp(label, { clientX: 515, clientY: 15, buttons: 0 });
});

it('retires a retained panel mark hold and projects a boundary mark at its painted raster on reveal', async () => {
  vi.stubGlobal('devicePixelRatio', 1.25);
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(recordingContext([]));
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerId = 1;
    readonly isPrimary = true;
  });
  state.width = 576;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, state.width, 240));
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => state.width);
  const view = new TimelineViewStore();
  const { data, rows, paint } = makeTimelineData();
  const bounded: TimelineData = { ...data, domain: [T0, T0 + 1_200_000] };
  const spec = makeSpec(view);
  const scene = (visible: boolean) => <I18nProvider>
    <WorkspacePanelVisibleContext.Provider value={visible}>
      <div style={{ visibility: visible ? 'inherit' : 'hidden' }}>
        <Timeline ariaLabel="Motions" timeMark overview data={bounded} rows={rows} paint={paint} view={view} height={180} />
        <AnalysisChart chartId="retained-mark" title="Runs" unit="ms" spec={spec} />
      </div>
    </WorkspacePanelVisibleContext.Provider>
  </I18nProvider>;
  const { container, rerender } = render(scene(true));
  await act(() => vi.dynamicImportSettled());
  const label = screen.getByRole('slider', { name: '시각 선' });
  await waitFor(() => expect(label.getAttribute('aria-valuemin')).toBe(String(T0)));
  const axis = container.querySelector('canvas')!;
  const findLines = () => Array.from(container.querySelectorAll<HTMLElement>(
    '[data-timeline-mark-line], [data-timeline-overview-mark], [data-scatter-time-mark]',
  ));
  fireEvent.pointerDown(axis, { clientX: 205, clientY: 12, buttons: 1 });
  fireEvent.pointerUp(axis, { clientX: 205, clientY: 12 });
  await waitFor(() => expect(findLines().map(line => line.style.visibility)).toEqual(['inherit', 'inherit', 'inherit']));
  expect(view.mark).toBe(T0 + 87_000);
  fireEvent.pointerDown(label, { clientX: 205, clientY: 12, buttons: 1 });
  fireEvent.pointerMove(label, { clientX: 245, clientY: 12, buttons: 1 });
  expect(view.mark).toBe(T0 + 207_000);
  rerender(scene(false));
  await waitFor(() => expect(findLines().map(line => line.style.visibility)).toEqual(['hidden', 'hidden', 'hidden']));
  fireEvent.pointerUp(label, { clientX: 275, clientY: 12 });
  expect(view.mark).toBe(T0 + 87_000);
  rerender(scene(true));
  await waitFor(() => expect(findLines().map(line => line.style.visibility)).toEqual(['inherit', 'inherit', 'inherit']));
  const check = (column: number, origin: number) => {
    const [plot, strip, scatter] = findLines();
    expect(plot!.style.transform).toBe(`translateX(${origin + column / 1.25}px)`);
    expect(strip!.style.transform).toBe(`translateX(${column / 1.25}px)`);
    expect(parseFloat(scatter!.style.transform.slice('translate('.length))).toBeCloseTo(origin + column / 1.25);
    expect(findLines().map(line => line.style.width)).toEqual(['0.8px', '0.8px', '0.8px']);
  };
  check(36, 176);
  fireEvent.keyDown(label, { key: 'End', code: 'End' });
  await waitFor(() => check(499, 176));
});

it('aligns plot to a timeline whose overview adds end inset outside the scroller', async () => {
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(recordingContext([]));
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  state.width = 800;
  const view = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR] });
  const { data, rows, paint } = makeTimelineData();
  const { container } = render(
    <I18nProvider>
      <Timeline ariaLabel="Timeline" overview data={data} rows={rows} paint={paint} view={view} height={180} />
      <AnalysisChart chartId="tv-overview-align" title="Runs" unit="ms" spec={makeSpec(view)} />
    </I18nProvider>,
  );
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const { dom, instance } = state.instances[0]!;
  const scroller = container.querySelector<HTMLDivElement>('div.overflow-y-auto')!;
  const plotCanvas = container.querySelector<HTMLCanvasElement>('canvas[role="img"]')!;
  const plotBox = scroller.parentElement!.parentElement!;

  // In a browser, overview applies pe-4 (16 px) inside plotBox, shrinking scroller/canvas to 784 px while plotBox & scatter dom stay 800 px.
  Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 784 });
  Object.defineProperty(scroller, 'offsetWidth', { configurable: true, value: 784 });
  vi.spyOn(plotBox, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 800, 180));
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 784, 180));
  vi.spyOn(plotCanvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 784, 180));
  mockBox(dom, { left: 100, width: 800 });

  act(() => { fireEvent(window, new Event('resize')); });
  await waitFor(() => {
    const aligned = liveGrid(instance);
    expect(aligned.option.containLabel).toBe(false);
    expect(aligned.option.left).toBe(176);
    expect(aligned.option.right).toBe(16);
  });
});
