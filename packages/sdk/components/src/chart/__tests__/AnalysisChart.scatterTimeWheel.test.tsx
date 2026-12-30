import { Profiler, StrictMode } from 'react';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRegistry, I18nProvider, PlatformProvider, usePreferenceController, usePreferenceState, type PlatformLocation } from '@ap/kernel';
import { groupId, spaceId, type JsonValue } from '@ap/contracts';
import { Gauge } from 'lucide-react';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { commitDockPanelGeometry } from '../../dock/panelGeometry';
import { AnalysisChart, type ScatterSpec, type TimeScatterSpec } from '../AnalysisChart';
import { Timeline } from '../Timeline';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { SETTLED_MS, TimelineViewStore, type TimelineView } from '../timeline/timelineView';

echarts.use([CustomChart, ScatterChart, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);
await import('../EChartImpl');

type RecordedOption = { xAxis?: { min?: number; max?: number }; animation?: boolean };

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
const MINUTE = 60_000;
const DOMAIN: [number, number] = [T0, T0 + 6 * HOUR];

const points = [
  { id: 'p0', x: T0, y: 10, group: 'g1', label: 'First' },
  { id: 'p1', x: T0 + 2 * HOUR, y: 50, group: 'g1', label: 'Middle' },
  { id: 'p2', x: T0 + 6 * HOUR, y: 200, group: 'g2', label: 'Last' },
];
const groups = [{ id: 'g1', label: 'Group A' }, { id: 'g2', label: 'Group B' }];

function makeSpec(timeView?: TimelineView): TimeScatterSpec {
  return { kind: 'scatter', xType: 'time', xLabel: 'Time', yLabel: 'Value', points, groups, timeView };
}

function makeTimeline(revision = 'r1') {
  const chunk: TimelineChunk = {
    key: 'c0',
    from: DOMAIN[0],
    to: DOMAIN[1],
    carried: 0,
    start: Float64Array.from([T0, T0 + 3 * HOUR]),
    end: Float64Array.from([T0 + HOUR, T0 + 4 * HOUR]),
    barId: i => `b${i}`,
  };
  const data: TimelineData = { revision, domain: DOMAIN, chunks: [chunk] };
  const rows: TimelineRows = {
    rows: [{ id: 'r0', label: 'Row 0' }, { id: 'r1', label: 'Row 1' }],
    placements: new Map([['c0', { row: Uint32Array.from([0, 1]) }]]),
  };
  const paint: TimelinePaint = {
    palette: [{ colorToken: 'chart-series-1', label: 'Run', emphasis: false }],
    colorOf: new Map([['c0', Uint8Array.from([0, 0])]]),
  };
  return { data, rows, paint };
}

function stubCanvas2d() {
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
}

function gridRect(instance: echarts.ECharts) {
  const model = (instance as unknown as {
    getModel: () => { getComponent: (name: string) => { coordinateSystem: { getRect: () => { x: number; y: number; width: number; height: number } } } };
  }).getModel();
  return model.getComponent('grid').coordinateSystem.getRect();
}

function liveX(instance: echarts.ECharts) {
  const model = (instance as unknown as {
    getModel: () => { getComponent: (name: string) => { axis: { scale: { getExtent: () => [number, number] } } } };
  }).getModel();
  return model.getComponent('xAxis').axis.scale.getExtent();
}

function mockDomBox(el: Element, rect: { left: number; top?: number; width: number; height?: number }) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(rect.left, rect.top ?? 0, rect.width, rect.height ?? 240));
}

function fireWheel(target: Element, init: WheelEventInit) {
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function makeProvider() {
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'test' })],
    groups: [{ id: groupId('overview'), label: { ko: '분석', en: 'Analysis' }, icon: Gauge, space: spaceId('mars') }],
    menus: [testMenu({ id: 'test' })],
  });
  const session = testSession(['platform:view'], { user: { id: 'u1' } });
  const adapter = testAdapter({ session: () => session });
  const location: PlatformLocation = { read: () => '/', push: () => {}, replace: () => {}, href: u => u, absoluteUrl: u => u };
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry} location={location} serverPreferences>
          {children}
        </PlatformProvider>
      </I18nProvider>
    );
  };
}

const PREF_KEYS = ['chartKeys'] as const;
const TURN_INTERVAL_MS = SETTLED_MS * 2 / 3;

function advanceTime(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

async function zoomTurn(dom: HTMLElement, rect: ReturnType<typeof gridRect>) {
  fireWheel(dom, { ctrlKey: true, deltaY: -100, clientX: rect.x + rect.width * 0.5, clientY: rect.y + rect.height * 0.5 });
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
}

async function keepZooming(dom: HTMLElement, rect: ReturnType<typeof gridRect>) {
  await zoomTurn(dom, rect);
  advanceTime(TURN_INTERVAL_MS);
  await zoomTurn(dom, rect);
  advanceTime(TURN_INTERVAL_MS);
}

async function mountPair(options: { view?: TimelineViewStore; leastSpan?: number; chartKeys?: JsonValue; overview?: boolean } = {}) {
  stubCanvas2d();
  const view = options.view ?? new TimelineViewStore();
  const tl = makeTimeline();
  const Wrapper = options.chartKeys !== undefined ? makeProvider() : I18nProvider;
  let loadedKeys: unknown;
  let setPref: ((value: JsonValue) => void) | undefined;
  function Probe() {
    const controller = usePreferenceController();
    usePreferenceState(controller, PREF_KEYS);
    loadedKeys = controller?.get('chartKeys');
    setPref = value => { controller?.set('chartKeys', value); };
    return null;
  }
  const pair = (overview: boolean | undefined, domain = tl.data.domain) => (
    <Wrapper>
      {options.chartKeys !== undefined && <Probe />}
      <Timeline ariaLabel="Motions" data={domain === tl.data.domain ? tl.data : { ...tl.data, domain }} rows={tl.rows} paint={tl.paint} view={view} height={180} leastSpan={options.leastSpan} overview={overview} />
      <AnalysisChart chartId="tv-wheel" title="Runs" unit="ms" spec={makeSpec(view)} />
    </Wrapper>
  );
  const rendered = render(pair(options.overview));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  if (options.chartKeys !== undefined) {
    const keys = options.chartKeys;
    act(() => { setPref?.(keys); });
    await waitFor(() => { expect(loadedKeys).toEqual(keys); });
  }
  const record = state.instances[0]!;
  mockDomBox(record.dom, { left: 0, top: 0, width: 800, height: 240 });
  const canvas = rendered.container.querySelector('canvas[role="img"]') as HTMLCanvasElement;
  mockDomBox(canvas, { left: 0, top: 0, width: 800, height: 180 });
  const rect = gridRect(record.instance);
  // Wait for Timeline's first rAF so drawn frame is ready.
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  return { ...rendered, view, record, canvas, rect, tl,
    removeOverview: () => rendered.rerender(pair(false)),
    setDomain: (domain: TimelineData['domain']) => rendered.rerender(pair(options.overview, domain)),
  };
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('moves the paired scatter axis during an overview drag, before release', async () => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent { readonly pointerId = 1; });
  const view = new TimelineViewStore({ time: [T0 + HOUR, T0 + 3 * HOUR] });
  const { getByRole, record } = await mountPair({ view, overview: true });
  const slider = getByRole('slider', { name: /^전체 기간/u });
  const track = slider.querySelector<HTMLElement>('[data-timeline-track]')!;
  const window = track.querySelector<HTMLElement>('[data-timeline-window]')!;
  const width = Number.parseFloat(track.parentElement!.style.getPropertyValue('--timeline-plot-width'));
  expect(width).toBeGreaterThan(0);
  mockDomBox(track, { left: 0, width });
  const start = width / 3;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.pointerDown(window, { clientX: start, button: 0, buttons: 1 });
  fireEvent.pointerMove(track, { clientX: start + width / 6, buttons: 1 });
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  expect(liveX(record.instance)).toEqual([T0 + 2 * HOUR, T0 + 4 * HOUR]);
  expect(view.steps.canGoBack()).toBe(false);
  fireEvent.pointerUp(track, { clientX: start + width / 6 });
});

it.each(['plot wheel', 'scatter wheel', 'second touch', 'scatter touch', 'scatter primary', 'window blur', 'hidden document', 'remove overview'] as const)(
  'keeps the painted timeline and scatter periods together across %s',
  async input => {
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      readonly pointerId: number;
      readonly isPrimary: boolean;
      constructor(type: string, init: PointerEventInit) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
        this.isPrimary = init.isPrimary ?? true;
      }
    });
    const origin = [T0 + HOUR, T0 + 3 * HOUR] as const;
    const view = new TimelineViewStore({ time: origin });
    const { getByRole, record, canvas, rect, removeOverview } = await mountPair({ view, overview: true });
    const slider = getByRole('slider');
    const track = slider.querySelector<HTMLElement>('[data-timeline-track]')!;
    const windowGrip = track.querySelector('[data-timeline-window]')!;
    const width = Number.parseFloat(track.parentElement!.style.getPropertyValue('--timeline-plot-width'));
    mockDomBox(track, { left: 0, width });
    const captured = new Set<number>();
    Object.assign(track, {
      setPointerCapture: (id: number) => captured.add(id),
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => captured.delete(id),
    });
    const painted = vi.fn();
    const stop = view.subscribe(painted, { when: 'frame' });
    const frame = () => act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    const point = { pointerId: 7, pointerType: 'touch', button: 0, buttons: 1, clientX: width / 3 };
    const moved = { ...point, clientX: width / 2 };
    const key = { key: 'ArrowRight', code: 'ArrowRight' };
    if (input === 'remove overview') fireEvent.keyDown(slider, key);
    else {
      fireEvent.pointerDown(windowGrip, point);
      fireEvent.pointerMove(track, moved);
      expect(captured.has(7)).toBe(true);
    }
    await frame();
    const draft = input === 'remove overview'
      ? [T0 + 1.5 * HOUR, T0 + 3.5 * HOUR] : [T0 + 2 * HOUR, T0 + 4 * HOUR];
    expect(painted).toHaveBeenLastCalledWith(expect.objectContaining({ time: draft }), draft);
    expect(liveX(record.instance)).toEqual(draft);
    expect(view.steps.canGoBack()).toBe(false);

    if (input === 'plot wheel' || input === 'scatter wheel') {
      const onPlot = input === 'plot wheel';
      fireEvent.wheel(onPlot ? canvas : record.dom, { shiftKey: true, deltaY: 100,
        clientX: onPlot ? 300 : rect.x + rect.width / 2, clientY: onPlot ? 25 : rect.y + rect.height / 2 });
      await frame();
      expect(captured.has(7)).toBe(true);
      expect(view.get().time).toEqual(draft);
      expect(liveX(record.instance)).toEqual(draft);
      fireEvent.pointerUp(track, { ...moved, buttons: 0 });
      expect(view.steps.canGoBack()).toBe(true);
      fireEvent.keyDown(slider, { ctrlKey: true, code: 'KeyZ', key: 'z' });
    } else if (input === 'second touch' || input === 'scatter touch' || input === 'scatter primary') {
      fireEvent.pointerDown(input === 'second touch' ? canvas : record.dom, {
        ...point, clientX: 300, isPrimary: input === 'scatter primary', pointerId: 8,
      });
    } else if (input === 'hidden document') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      fireEvent(document, new Event('visibilitychange'));
    } else if (input === 'window blur') {
      fireEvent.blur(window);
    } else {
      removeOverview();
      fireEvent.keyUp(window, key);
    }
    await frame();
    if (input === 'plot wheel' || input === 'scatter wheel') {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, SETTLED_MS)); });
    }
    expect(captured.size).toBe(0);
    expect(view.get().time).toEqual(origin);
    expect(painted).toHaveBeenLastCalledWith(expect.objectContaining({ time: origin }), origin);
    expect(liveX(record.instance)).toEqual(origin);
    expect(view.steps.canGoBack()).toBe(false);
    stop();
  },
);

const stripWheelCases: { chartKeys: JsonValue; key: string; ctrlKey: boolean }[] = [
  { chartKeys: { v: 1, set: 'letters', own: {} }, key: 'KeyZ', ctrlKey: false },
  { chartKeys: { v: 1, set: 'ctrl', own: { 'both.zoom': 'Mod+Wheel' } }, key: '', ctrlKey: true },
];

it.each((['plot', 'axis', 'names', 'strip key'] as const).flatMap(surface =>
  [true, false].map(primary => [surface, primary] as const),
))('cancels %s when the scatter receives another press (primary=%s)', async (surface, isPrimary) => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerId: number;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.isPrimary = init.isPrimary ?? true;
    }
  });
  const origin = [T0 + HOUR, T0 + 3 * HOUR] as const;
  const view = new TimelineViewStore({ time: origin });
  const { canvas, getByRole, record } = await mountPair({ view, overview: true });
  const root = getByRole('region', { name: 'Motions' });
  const on = surface === 'axis' ? root.querySelector('canvas[aria-hidden]')! : canvas;
  const add = vi.spyOn(window, 'addEventListener'), remove = vi.spyOn(window, 'removeEventListener');
  const held = new Set<number>();
  Object.assign(on, {
    setPointerCapture: (id: number) => held.add(id),
    hasPointerCapture: (id: number) => held.has(id),
    releasePointerCapture: (id: number) => held.delete(id),
  });
  const frame = () => act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  const at = { clientX: surface === 'names' ? 20 : 280, clientY: 12, pointerId: 7, buttons: 1, shiftKey: true };
  if (surface === 'strip key') fireEvent.keyDown(getByRole('slider'), { key: 'ArrowRight', code: 'ArrowRight' });
  else {
    fireEvent.pointerDown(on, at);
    fireEvent.pointerMove(on, { ...at, clientX: at.clientX + 40, clientY: 52 });
  }
  expect(view.get()).not.toMatchObject({ time: origin, rowHeight: 24 });
  fireEvent.pointerDown(record.dom, { pointerId: 8, buttons: 1, isPrimary });
  fireEvent.pointerUp(on, { ...at, buttons: 0 });
  await frame();
  expect(view.get()).toMatchObject({ time: origin, rowHeight: 24 });
  expect(liveX(record.instance)).toEqual(origin);
  expect(view.steps.canGoBack()).toBe(false);
  expect(held.size).toBe(0);
  const installed = add.mock.calls.filter(([, , options]) => options === true);
  expect(installed.length).toBeGreaterThan(0);
  expect(remove.mock.calls).toEqual(expect.arrayContaining(installed));
});

it.each([false, true])('keeps the shared scatter period through local strip moves after handover (StrictMode=%s)', async strict => {
  stubCanvas2d();
  const view = new TimelineViewStore({ time: [T0 + HOUR, T0 + 3 * HOUR] });
  const tl = makeTimeline();
  const pair = (newer: boolean) => {
    const content = <I18nProvider>
      <Timeline ariaLabel="Older" {...tl} view={view} height={180} overview />
      {newer && <Timeline ariaLabel="Newer" {...tl} view={view} height={180} overview />}
      <AnalysisChart chartId="tv-handover" title="Runs" unit="ms" spec={makeSpec(view)} />
    </I18nProvider>;
    return strict ? <StrictMode>{content}</StrictMode> : content;
  };
  const app = render(pair(false));
  await act(() => vi.dynamicImportSettled());
  const frame = () => act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  await frame();
  app.rerender(pair(true)); await frame();
  const older = within(app.getByRole('region', { name: 'Older' })), strip = older.getByRole('slider');
  const undo = older.getByRole('button', { name: '보기 되돌리기' });
  const all = older.getByRole('button', { name: '모든 행 보기' });
  const record = state.instances.find(instance => !instance.instance.isDisposed())!;
  const before = view.get(), period = liveX(record.instance);
  const value = () => Number(strip.getAttribute('aria-valuenow'));
  const key = { code: 'ArrowRight', key: 'ArrowRight' };
  for (const newer of [true, false]) {
    if (!newer) { app.rerender(pair(false)); await frame(); }
    const at = value();
    fireEvent.keyDown(strip, key);
    fireEvent.keyUp(strip, key); await frame();
    expect(value()).toBe(at + HOUR / 2);
    fireEvent.wheel(strip, { shiftKey: true, deltaX: 40 }); await frame();
    expect(value()).toBeGreaterThan(at + HOUR / 2);
    fireEvent.click(undo); await frame();
    expect(value()).toBe(at + HOUR / 2);
    fireEvent.click(all); await frame();
    expect(all).toHaveAttribute('aria-pressed', String(newer));
    expect(view.get()).toEqual(before);
    expect(view.steps.canGoBack()).toBe(false);
    expect(liveX(record.instance)).toEqual(period);
  }
});
it.each(stripWheelCases)('uses the time part of combined zoom over the strip ($chartKeys.set)', async ({ chartKeys, key, ctrlKey }) => {
  const { getByRole, view } = await mountPair({ chartKeys, overview: true });
  if (key) fireEvent.keyDown(window, { code: key });
  const wheel = fireWheel(getByRole('slider'), { ctrlKey, deltaY: -100 });
  expect(wheel.defaultPrevented).toBe(true);
  const { time, rowHeight } = view.get();
  expect(time![1] - time![0]).toBeCloseTo((DOMAIN[1] - DOMAIN[0]) * Math.exp(-0.2), 1);
  expect(rowHeight).toBe(24);
});

it('zooms and pans the shared view over the scatter plot with the same step and keeps the pointer time in place', async () => {
  const { view, record, rect } = await mountPair();
  const ratio = 0.25;
  const clientX = rect.x + rect.width * ratio;
  const clientY = rect.y + rect.height * 0.5;
  const aimedTime = DOMAIN[0] + (DOMAIN[1] - DOMAIN[0]) * ratio;

  // Zoom in (deltaY = -100 -> factor = exp(-0.2)).
  const zoomEvent = fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  expect(zoomEvent.defaultPrevented).toBe(true);
  const zoomed = view.get().time!;
  const expectedSpan = (DOMAIN[1] - DOMAIN[0]) * Math.exp(-0.2);
  expect(zoomed[1] - zoomed[0]).toBeCloseTo(expectedSpan, 1);
  // Time under pointer stays in place.
  expect(zoomed[0] + (zoomed[1] - zoomed[0]) * ratio).toBeCloseTo(aimedTime, 1);

  // Pan right with Shift+wheel (deltaY = 100 -> shift by 100 / rect.width * span).
  const beforePan = view.get().time!;
  const panEvent = fireWheel(record.dom, { shiftKey: true, deltaY: 100, clientX, clientY });
  expect(panEvent.defaultPrevented).toBe(true);
  const panned = view.get().time!;
  const expectedShift = (100 / rect.width) * (beforePan[1] - beforePan[0]);
  expect(panned[0] - beforePan[0]).toBeCloseTo(expectedShift, 1);
  expect(panned[1] - beforePan[1]).toBeCloseTo(expectedShift, 1);

  // Horizontal Shift+wheel fallback (deltaY = 0, deltaX = -50).
  const beforeHoriz = view.get().time!;
  const horizEvent = fireWheel(record.dom, { shiftKey: true, deltaY: 0, deltaX: -50, clientX, clientY });
  expect(horizEvent.defaultPrevented).toBe(true);
  const afterHoriz = view.get().time!;
  expect(afterHoriz[0] - beforeHoriz[0]).toBeCloseTo((-50 / rect.width) * (beforeHoriz[1] - beforeHoriz[0]), 1);

  // Wheel outside the plot rect (over y-axis gutter) does nothing and leaves page scroll alone.
  const beforeOutside = view.get().time!;
  const outsideEvent = fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX: rect.x - 10, clientY });
  expect(outsideEvent.defaultPrevented).toBe(false);
  expect(view.get().time).toEqual(beforeOutside);
});

it('honors chartKeys preferences (letters set, held letters, own overrides, pinch) and leaves rows.zoom to page scroll', async () => {
  // Letters set: KeyX+Wheel = time.zoom, KeyY+Wheel = rows.zoom, KeyZ+Wheel = both.zoom.
  const { view, record, rect } = await mountPair({ chartKeys: { v: 1, set: 'letters' } });
  const clientX = rect.x + rect.width * 0.5;
  const clientY = rect.y + rect.height * 0.5;

  // Held KeyX zooms time.
  fireEvent.keyDown(window, { code: 'KeyX' });
  const xZoom = fireWheel(record.dom, { deltaY: -100, clientX, clientY });
  fireEvent.keyUp(window, { code: 'KeyX' });
  expect(xZoom.defaultPrevented).toBe(true);
  const afterX = view.get().time!;
  expect(afterX[1] - afterX[0]).toBeLessThan(DOMAIN[1] - DOMAIN[0]);

  // Held KeyZ (both.zoom) zooms time on scatter.
  fireEvent.keyDown(window, { code: 'KeyZ' });
  const zZoom = fireWheel(record.dom, { deltaY: -100, clientX, clientY });
  fireEvent.keyUp(window, { code: 'KeyZ' });
  expect(zZoom.defaultPrevented).toBe(true);
  const afterZ = view.get().time!;
  expect(afterZ[1] - afterZ[0]).toBeLessThan(afterX[1] - afterX[0]);

  // Held KeyY (rows.zoom) does nothing on scatter and lets the page scroll.
  fireEvent.keyDown(window, { code: 'KeyY' });
  const yWheel = fireWheel(record.dom, { deltaY: -100, clientX, clientY });
  fireEvent.keyUp(window, { code: 'KeyY' });
  expect(yWheel.defaultPrevented).toBe(false);
  expect(view.get().time).toEqual(afterZ);

  // Trackpad pinch (ctrlKey alone) still zooms in letters set.
  const pinch = fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  expect(pinch.defaultPrevented).toBe(true);
  expect(view.get().time![1] - view.get().time![0]).toBeLessThan(afterZ[1] - afterZ[0]);
});

it('honors custom own chartKeys overrides and ignores rows.zoom in ctrl set', async () => {
  const { view, record, rect } = await mountPair({
    chartKeys: { v: 1, set: 'ctrl', own: { 'time.zoom': 'Alt+Wheel' } },
  });
  const clientX = rect.x + rect.width * 0.5;
  const clientY = rect.y + rect.height * 0.5;

  // Alt+Wheel zooms.
  const altZoom = fireWheel(record.dom, { altKey: true, deltaY: -100, clientX, clientY });
  expect(altZoom.defaultPrevented).toBe(true);
  const afterAlt = view.get().time!;
  expect(afterAlt[1] - afterAlt[0]).toBeLessThan(DOMAIN[1] - DOMAIN[0]);

  // Mod+Shift+Wheel (rows.zoom in ctrl set) does nothing and does not preventDefault.
  const rowsZoom = fireWheel(record.dom, { ctrlKey: true, shiftKey: true, deltaY: -100, clientX, clientY });
  expect(rowsZoom.defaultPrevented).toBe(false);
  expect(view.get().time).toEqual(afterAlt);
});

it('adds up multiple turns before settle and keeps the time aimed at on the drawn scatter in place', async () => {
  const { view, record, rect } = await mountPair();
  const ratio = 0.25;
  const clientX = rect.x + rect.width * ratio;
  const clientY = rect.y + rect.height * 0.5;
  const aimedTime = DOMAIN[0] + (DOMAIN[1] - DOMAIN[0]) * ratio;

  // Three rapid turns within one run (before 150 ms settle): scatter still shows DOMAIN.
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });

  const afterThree = view.get().time!;
  const expectedSpan = (DOMAIN[1] - DOMAIN[0]) * Math.exp(-0.2) ** 3;
  expect(afterThree[1] - afterThree[0]).toBeCloseTo(expectedSpan, 0);
  // The time the user aimed at on the drawn scatter stays at `ratio` with no jump.
  expect(afterThree[0] + (afterThree[1] - afterThree[0]) * ratio).toBeCloseTo(aimedTime, 1);

  // A hand that drifts while the scatter is behind moves the view by those pixels of the view as it is, not of the older, wider one.
  const drift = 0.01, before = view.get().time!;
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX: rect.x + rect.width * (ratio + drift), clientY });
  const after = view.get().time!;
  expect(after[0] + (after[1] - after[0]) * (ratio + drift)).toBeCloseTo(before[0] + (before[1] - before[0]) * (ratio + drift), 0);
});

it('zooms where a pan of the same run went, not back where the scatter still is', async () => {
  const { view, record, rect } = await mountPair();
  act(() => { view.set({ time: [DOMAIN[0], DOMAIN[0] + HOUR] }); });
  await waitFor(() => { expect(liveX(record.instance)).toEqual([DOMAIN[0], DOMAIN[0] + HOUR]); });
  const clientX = rect.x + rect.width * 0.5, clientY = rect.y + rect.height * 0.5;
  for (let turn = 0; turn < 5; turn++) fireWheel(record.dom, { shiftKey: true, deltaY: rect.width / 2, clientX, clientY });
  const panned = view.get().time!;
  expect(panned[0]).toBeGreaterThan(DOMAIN[0] + HOUR);
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  const zoomed = view.get().time!;
  // The plot moves a few pixels as its labels change, so the middle may be off by a hundredth of the view.
  expect(Math.abs((zoomed[0] + zoomed[1]) - (panned[0] + panned[1])) / 2).toBeLessThan(HOUR / 100);
});

it('groups a wheel run within the scatter and across both charts into one undo step', async () => {
  const { view, record, canvas, rect } = await mountPair();
  const clientX = rect.x + rect.width * 0.5;
  const clientY = rect.y + rect.height * 0.5;

  // Run 1: two turns on the scatter -> wait for wheel rest (150 ms) -> ONE undo step.
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  const afterRun1 = view.get().time!;
  expect(afterRun1[1] - afterRun1[0]).toBeLessThan(DOMAIN[1] - DOMAIN[0]);
  expect(view.steps.canGoBack()).toBe(true);

  // Run 2: turn on scatter, then turn on timeline within 150 ms -> ONE undo step.
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  fireWheel(canvas, { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 80 });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  const afterRun2 = view.get().time!;
  expect(afterRun2[1] - afterRun2[0]).toBeLessThan(afterRun1[1] - afterRun1[0]);

  // Run 3: turn on timeline, then turn on scatter within 150 ms -> ONE undo step.
  fireWheel(canvas, { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 80 });
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  const afterRun3 = view.get().time!;
  expect(afterRun3[1] - afterRun3[0]).toBeLessThan(afterRun2[1] - afterRun2[0]);

  // Undoing once returns to afterRun2 (not between timeline and scatter turns).
  const back1 = view.back();
  expect(back1?.time).toEqual(afterRun2);
  view.set(back1!);
  // Undoing a second time returns to afterRun1 (not between scatter and timeline turns).
  const back2 = view.back();
  expect(back2?.time).toEqual(afterRun1);
  view.set(back2!);
  // Undoing a third time returns to the initial DOMAIN (not between the two scatter turns).
  const back3 = view.back();
  expect(back3?.time).toBeNull();
  expect(view.steps.canGoBack()).toBe(false);
  act(() => view.set(back3!));
  await waitFor(() => { expect(liveX(record.instance)).toEqual(DOMAIN); });
});

it('respects domain and leastSpan limits on wheel zoom and pan', async () => {
  const leastSpan = 30 * MINUTE;
  const { view, record, rect } = await mountPair({ leastSpan });
  const clientX = rect.x + rect.width * 0.5;
  const clientY = rect.y + rect.height * 0.5;

  // Zoom in aggressively: span never goes below leastSpan.
  for (let i = 0; i < 20; i++) {
    fireWheel(record.dom, { ctrlKey: true, deltaY: -500, clientX, clientY });
  }
  const minZoom = view.get().time!;
  expect(minZoom[1] - minZoom[0]).toBeCloseTo(leastSpan, 0);

  // Pan far past the right edge: clamped to DOMAIN[1] without shrinking span.
  for (let i = 0; i < 20; i++) {
    fireWheel(record.dom, { shiftKey: true, deltaY: 5000, clientX, clientY });
  }
  const rightEdge = view.get().time!;
  expect(rightEdge[1]).toBeCloseTo(DOMAIN[1], 0);
  expect(rightEdge[1] - rightEdge[0]).toBeCloseTo(leastSpan, 0);

  // Zoom out aggressively: clamped to DOMAIN.
  for (let i = 0; i < 20; i++) {
    fireWheel(record.dom, { ctrlKey: true, deltaY: 500, clientX, clientY });
  }
  expect(view.get().time).toEqual(DOMAIN);
});

it('leaves page scroll alone when wheel has no action, no timeline is mounted, or scatter has no timeView', async () => {
  // 1. With mounted timeline: plain wheel (no modifiers) does not preventDefault.
  const { view, record, rect, unmount } = await mountPair();
  const clientX = rect.x + rect.width * 0.5;
  const clientY = rect.y + rect.height * 0.5;
  const plainWheel = fireWheel(record.dom, { deltaY: -100, clientX, clientY });
  expect(plainWheel.defaultPrevented).toBe(false);
  expect(view.get().time).toBeNull();
  expect(liveX(record.instance)).toEqual(DOMAIN);
  unmount();

  // 2. With timeView but NO mounted timeline (limits unknown): Ctrl+wheel does nothing and lets page scroll.
  state.instances = [];
  const soloView = new TimelineViewStore({ time: [T0 + HOUR, T0 + 4 * HOUR] });
  const solo = render(<I18nProvider><AnalysisChart chartId="tv-solo" title="Runs" unit="ms" spec={makeSpec(soloView)} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const soloRec = state.instances[0]!;
  mockDomBox(soloRec.dom, { left: 0, top: 0, width: 800, height: 240 });
  const soloRect = gridRect(soloRec.instance);
  const soloWheel = fireWheel(soloRec.dom, {
    ctrlKey: true, deltaY: -100, clientX: soloRect.x + soloRect.width * 0.5, clientY: soloRect.y + soloRect.height * 0.5,
  });
  expect(soloWheel.defaultPrevented).toBe(false);
  expect(soloView.get().time).toEqual([T0 + HOUR, T0 + 4 * HOUR]);
  solo.unmount();

  // 3. Plain numeric scatter without timeView: unchanged, no preventDefault.
  state.instances = [];
  const numericSpec: ScatterSpec = {
    kind: 'scatter',
    xUnit: 'ms',
    xLabel: 'X',
    yLabel: 'Y',
    points: [{ id: 'n1', x: 1, y: 2, label: 'A' }, { id: 'n2', x: 5, y: 8, label: 'B' }],
  };
  render(<I18nProvider><AnalysisChart chartId="tv-plain" title="Plain" unit="ms" spec={numericSpec} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const plainRec = state.instances[0]!;
  mockDomBox(plainRec.dom, { left: 0, top: 0, width: 800, height: 240 });
  const plainRect = gridRect(plainRec.instance);
  const plainScatterWheel = fireWheel(plainRec.dom, {
    ctrlKey: true, deltaY: -100, clientX: plainRect.x + plainRect.width * 0.5, clientY: plainRect.y + plainRect.height * 0.5,
  });
  expect(plainScatterWheel.defaultPrevented).toBe(false);
});

it('removes wheel and key listeners on unmount', async () => {
  const { view, record, rect, unmount } = await mountPair();
  const removeWheelSpy = vi.spyOn(record.dom, 'removeEventListener');
  const removeWinSpy = vi.spyOn(window, 'removeEventListener');

  unmount();

  expect(removeWheelSpy).toHaveBeenCalledWith('wheel', expect.any(Function));
  expect(removeWinSpy).toHaveBeenCalledWith('keydown', expect.any(Function), true);
  expect(removeWinSpy).toHaveBeenCalledWith('keyup', expect.any(Function), true);

  const before = view.get().time;
  const ev = fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX: rect.x + rect.width * 0.5, clientY: rect.y + rect.height * 0.5 });
  expect(ev.defaultPrevented).toBe(false);
  expect(view.get().time).toEqual(before);
});

it('fades the scatter to opacity 0.4 while behind without React render or ECharts call, and clears on every path', async () => {
  const viewA = new TimelineViewStore({ time: [T0, T0 + 6 * HOUR] });
  const viewB = new TimelineViewStore({ time: [T0 + HOUR, T0 + 4 * HOUR] });
  const commits = vi.fn();
  function Host({ view }: { view?: TimelineView }) {
    return (
      <Profiler id="scatter" onRender={commits}>
        <AnalysisChart chartId="tv-fade" title="Runs" unit="ms" spec={makeSpec(view)} />
      </Profiler>
    );
  }
  const { rerender, unmount } = render(<I18nProvider><Host view={viewA} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const record = state.instances[0]!;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  function keepMoving(view: TimelineView, first: readonly [number, number], next: readonly [number, number] | null) {
    act(() => { view.set({ time: first }); });
    expect(record.dom.style.opacity).toBe('');
    advanceTime(TURN_INTERVAL_MS);
    act(() => { view.set({ time: next }); });
    advanceTime(TURN_INTERVAL_MS);
  }

  // 1. None on first mount.
  expect(record.dom.style.opacity).toBe('');

  // 2. No fade when only rows move.
  act(() => { viewA.set({ topRowId: 'r1', rowHeight: 32 }); });
  expect(record.dom.style.opacity).toBe('');

  // 3. Fades after delay when time differs, with NO ECharts setOption and NO React commit.
  commits.mockClear();
  const optionsBefore = record.options.length;
  keepMoving(viewA, [T0 + HOUR, T0 + 4 * HOUR], [T0 + HOUR, T0 + 3 * HOUR]);
  expect(record.dom.style.opacity).toBe('0.4');
  expect(record.dom.style.transition).toContain('--motion-duration-');
  expect(record.dom.style.transition).toContain('--motion-ease-');
  expect(commits).not.toHaveBeenCalled();
  expect(record.options.length).toBe(optionsBefore);

  // 4. 움직임이 멈춰 다시 그리면 바로 밝아지기 시작한다.
  advanceTime(SETTLED_MS);
  expect(liveX(record.instance)).toEqual([T0 + HOUR, T0 + 3 * HOUR]);
  expect(record.dom.style.opacity).toBe('');
  expect(record.dom.style.transition).toBe('opacity var(--motion-duration-fast) var(--motion-ease-standard)');
  expect(commits).not.toHaveBeenCalled();

  // 5. Clears immediately when view moves back to the drawn time before settle.
  keepMoving(viewA, [T0 + 2 * HOUR, T0 + 5 * HOUR], [T0 + 2 * HOUR, T0 + 4 * HOUR]);
  expect(record.dom.style.opacity).toBe('0.4');
  act(() => { viewA.set({ time: [T0 + HOUR, T0 + 3 * HOUR] }); });
  expect(record.dom.style.opacity).toBe('');

  // 6. Clears when view is reset (time: null) after settle.
  keepMoving(viewA, [T0 + 2 * HOUR, T0 + 4 * HOUR], null);
  expect(record.dom.style.opacity).toBe('0.4');
  advanceTime(SETTLED_MS);
  expect(record.dom.style.opacity).toBe('');

  // 7. Clears when timeView changes while faded.
  keepMoving(viewA, [T0 + HOUR, T0 + 5 * HOUR], [T0 + 2 * HOUR, T0 + 5 * HOUR]);
  expect(record.dom.style.opacity).toBe('0.4');
  await act(async () => { rerender(<I18nProvider><Host view={viewB} /></I18nProvider>); });
  expect(record.dom.style.opacity).toBe('');
  expect(record.dom.style.transition).toBe('');

  // 8. Clears on unmount while faded (no leftover opacity or transition).
  keepMoving(viewB, [T0, T0 + 3 * HOUR], [T0, T0 + 2 * HOUR]);
  expect(record.dom.style.opacity).toBe('0.4');
  unmount();
  expect(record.dom.style.opacity).toBe('');
  expect(record.dom.style.transition).toBe('');
});

it.each(['older timeline leaves first', 'current timeline leaves first'])('keeps the current shared view when the %s (C7)', async order => {
  stubCanvas2d();
  const view = new TimelineViewStore();
  const first = makeTimeline();
  const second = makeTimeline('r2');
  const period = [T0 + HOUR, T0 + 4 * HOUR] as const;
  const scene = (older: TimelineData | null, current: boolean) => (
    <I18nProvider>
      {older && <Timeline ariaLabel="Older timeline" data={older} rows={first.rows} paint={first.paint} view={view} height={180} />}
      {current && <Timeline ariaLabel="Current timeline" data={second.data} rows={second.rows} paint={second.paint} view={view} height={180} />}
      <AnalysisChart chartId="tv-owner-a" title="Runs A" unit="ms" spec={makeSpec(view)} />
      <AnalysisChart chartId="tv-owner-b" title="Runs B" unit="ms" spec={makeSpec(view)} />
    </I18nProvider>
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(this.closest('[aria-label="Older timeline"]') ? 0 : 100, 0, 800, 240);
  });
  const { rerender } = render(scene(first.data, true));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(2); });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const frame = () => act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  act(() => { view.set({ time: period }); });
  await frame();
  advanceTime(SETTLED_MS);
  const plot = view.plot;
  expect(plot?.boxLeft).toBe(100);
  const checkPeriod = (time: readonly number[]) => {
    expect(view.get().time).toEqual(time);
    expect(view.settledTime).toEqual(time);
    for (const { instance } of state.instances) expect(liveX(instance)).toEqual(time);
  };
  checkPeriod(period);

  const revised: TimelineData = { ...first.data, revision: 'r3', domain: [T0 + 8 * HOUR, T0 + 9 * HOUR] };
  rerender(scene(revised, true));
  expect(view.revision).toBe('r2');
  expect(view.plot).toEqual(plot);
  checkPeriod(period);
  await frame();
  advanceTime(SETTLED_MS);
  checkPeriod(period);

  const olderLeavesFirst = order === 'older timeline leaves first';
  rerender(scene(olderLeavesFirst ? null : revised, olderLeavesFirst));
  await frame();
  advanceTime(SETTLED_MS);
  expect(view.revision).toBe('r2');
  expect(view.plot).toEqual(olderLeavesFirst ? plot : null);
  checkPeriod(period);
  if (!olderLeavesFirst) {
    rerender(scene({ ...revised, revision: 'r4' }, false));
    await frame();
    advanceTime(SETTLED_MS);
    expect(view.revision).toBe('r2');
    expect(view.plot).toBeNull();
    checkPeriod(period);
  }
  const next = [T0 + 2 * HOUR, T0 + 3 * HOUR] as const;
  act(() => { view.set({ time: next }); });
  await frame();
  advanceTime(SETTLED_MS);
  checkPeriod(next);
  rerender(scene(null, false));
  checkPeriod(next);
});

it('releases the old engine and binds once when points return (C8)', async () => {
  const view = new TimelineViewStore();
  const active = new Set<symbol>();
  const track = <Args extends unknown[]>(subscribe: (...args: Args) => () => void) => (...args: Args) => {
    const stop = subscribe(...args), id = Symbol();
    active.add(id);
    return () => { active.delete(id); stop(); };
  };
  const subscribe = track(view.subscribe.bind(view));
  const subscribeSettled = track(view.subscribeSettled.bind(view));
  const subscribePlot = track(view.subscribePlot.bind(view));
  vi.spyOn(view, 'subscribe').mockImplementation(subscribe);
  vi.spyOn(view, 'subscribeSettled').mockImplementation(subscribeSettled);
  vi.spyOn(view, 'subscribePlot').mockImplementation(subscribePlot);
  const scene = (given: TimeScatterSpec['points']) => (
    <I18nProvider><AnalysisChart chartId="tv-empty" title="Runs" unit="ms" spec={{ ...makeSpec(view), points: given }} /></I18nProvider>
  );
  const { rerender, unmount } = render(scene(points));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const [old] = state.instances;
  if (!old) throw new Error('Missing first scatter');
  expect(active.size).toBe(3);
  const original = [...active];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  act(() => { view.set({ time: [T0, T0 + 3 * HOUR] }, { run: 'wheel' }); });
  advanceTime(TURN_INTERVAL_MS);
  act(() => { view.set({ time: [T0, T0 + 2 * HOUR] }, { run: 'wheel' }); });
  rerender(scene(points.slice(1)));
  expect([...active]).toEqual(original);
  expect(old.dom.style.opacity).toBe('');
  rerender(scene([]));
  expect(old.instance.isDisposed()).toBe(true);
  expect(old.dom.isConnected).toBe(false);
  advanceTime(TURN_INTERVAL_MS);
  expect(old.dom.style.opacity).toBe('');
  expect(active.size).toBe(0);
  advanceTime(SETTLED_MS);
  vi.useRealTimers();

  rerender(scene(points));
  await waitFor(() => { expect(state.instances).toHaveLength(2); });
  const [ , current] = state.instances;
  if (!current) throw new Error('Missing replacement scatter');
  expect(active.size).toBe(3);
  expect(liveX(current.instance)).toEqual([T0, T0 + 2 * HOUR]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const next = [T0 + HOUR, T0 + 3 * HOUR] as const;
  act(() => { view.set({ time: next }); });
  advanceTime(SETTLED_MS * 2);
  expect(liveX(current.instance)).toEqual(next);
  expect(current.dom.style.opacity).toBe('');
  unmount();
  expect(active.size).toBe(0);
});

it('settles both channels and draws the latest period when a frame subscriber sets it (C10)', async () => {
  const view = new TimelineViewStore();
  const first = [T0, T0 + 4 * HOUR] as const;
  const latest = [T0 + HOUR, T0 + 3 * HOUR] as const;
  view.subscribe(({ time }) => { if (time === first) view.set({ time: latest }); }, { when: 'frame' });
  const publicSettled = vi.fn(), scatterSettled = vi.fn();
  view.subscribe(publicSettled, { when: 'settled' });
  view.subscribeSettled(scatterSettled);
  render(<I18nProvider><AnalysisChart chartId="tv-nested" title="Runs" unit="ms" spec={makeSpec(view)} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances).toHaveLength(1); });
  const record = state.instances[0]!;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  act(() => { view.set({ time: first }); });
  advanceTime(SETTLED_MS * 3);
  expect(publicSettled.mock.calls.map(([state]) => state.time)).toEqual([latest]);
  expect(scatterSettled.mock.calls.map(([state]) => state.time)).toEqual([latest]);
  expect(liveX(record.instance)).toEqual(latest);
  expect(record.dom.style.opacity).toBe('');
});

it('reports and settles the painted whole range while the next domain is awaiting paint', async () => {
  const { view, record, setDomain } = await mountPair();
  const painted: unknown[] = [], settled: unknown[] = [];
  view.subscribe((...notice) => { painted.push(notice); }, { when: 'frame' });
  view.subscribe((...notice) => { settled.push(notice); }, { when: 'settled' });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => { frames.delete(frame); });
  const paint = () => act(() => {
    for (const [frame, callback] of [...frames]) if (frames.delete(frame)) callback(performance.now());
  });
  const b: TimelineData['domain'] = [T0, T0 + 7 * HOUR];
  const c: TimelineData['domain'] = [T0, T0 + 9 * HOUR];
  const whole = { ...view.get(), time: null };
  expect(liveX(record.instance)).toEqual(DOMAIN);
  setDomain(b);
  paint();
  expect(painted).toEqual([[whole, b]]);
  advanceTime(SETTLED_MS - 1);
  setDomain(c);
  expect(frames.size).toBeGreaterThan(0);
  advanceTime(1);
  expect(settled).toEqual([[whole, b]]);
  expect(view.settledTime).toEqual(b);
  expect(view.get().time).toBeNull();
  expect(liveX(record.instance)).toEqual(b);

  paint();
  expect(painted).toEqual([[whole, b], [whole, c]]);
  advanceTime(SETTLED_MS - 1);
  expect(settled).toEqual([[whole, b]]);
  expect(liveX(record.instance)).toEqual(b);
  advanceTime(1);
  expect(settled).toEqual([[whole, b], [whole, c]]);
  expect(liveX(record.instance)).toEqual(c);
});

it('clears the fade when the paired timeline resets its view on data.revision change', async () => {
  const { view, record, rect, tl, rerender } = await mountPair();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // 산점도가 흐려질 때까지 휠로 확대한다.
  await keepZooming(record.dom, rect);
  expect(record.dom.style.opacity).toBe('0.4');

  // Change data.revision before the scatter settles: timeline resets to DOMAIN (which matches the scatter's drawn time) -> fade clears.
  const nextTl = makeTimeline('r2');
  await act(async () => {
    rerender(
      <I18nProvider>
        <Timeline ariaLabel="Motions" data={nextTl.data} rows={tl.rows} paint={tl.paint} view={view} height={180} />
        <AnalysisChart chartId="tv-wheel" title="Runs" unit="ms" spec={makeSpec(view)} />
      </I18nProvider>,
    );
  });
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  expect(record.dom.style.opacity).toBe('');
});

it('settles on the kept last period without reverting when Timeline unmounts between two wheel turns (C1)', async () => {
  stubCanvas2d();
  const view = new TimelineViewStore();
  const tl = makeTimeline();
  function Scene({ showTimeline }: { showTimeline: boolean }) {
    return (
      <I18nProvider>
        {showTimeline && <Timeline ariaLabel="Motions" data={tl.data} rows={tl.rows} paint={tl.paint} view={view} height={180} />}
        <AnalysisChart chartId="tv-c1-a" title="First" unit="ms" spec={makeSpec(view)} />
        <AnalysisChart chartId="tv-c1-b" title="Second" unit="ms" spec={makeSpec(view)} />
      </I18nProvider>
    );
  }
  const { rerender } = render(<Scene showTimeline />);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(2); });
  const [first, second] = state.instances;
  mockDomBox(first!.dom, { left: 0, top: 0, width: 800, height: 240 });
  mockDomBox(second!.dom, { left: 0, top: 0, width: 800, height: 240 });
  const rect = gridRect(first!.instance);
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });

  const clientX = rect.x + rect.width * 0.5;
  const clientY = rect.y + rect.height * 0.5;

  // Turn 1: draw frame A (arms 150 ms settle timer for A).
  fireWheel(first!.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  const periodA = [...view.get().time!] as [number, number];

  // Turn 2: updates kept state to B, then unmount Timeline BEFORE next rAF!
  fireWheel(first!.dom, { ctrlKey: true, deltaY: -100, clientX, clientY });
  const periodB = [...view.get().time!] as [number, number];
  expect(periodB).not.toEqual(periodA);

  await act(async () => { rerender(<Scene showTimeline={false} />); });

  // Both scatters settle on B and clear fade right away.
  expect(liveX(first!.instance)).toEqual(periodB);
  expect(liveX(second!.instance)).toEqual(periodB);
  expect(first!.dom.style.opacity).toBe('');
  expect(second!.dom.style.opacity).toBe('');

  // Wait past A's 150 ms timer: neither scatter reverts to A.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
  expect(view.get().time).toEqual(periodB);
  expect(liveX(first!.instance)).toEqual(periodB);
  expect(liveX(second!.instance)).toEqual(periodB);
  expect(first!.dom.style.opacity).toBe('');
  expect(second!.dom.style.opacity).toBe('');

  // Undo step from the wheel run still goes back to DOMAIN.
  expect(view.steps.canGoBack()).toBe(true);
  expect(view.back()?.time).toBeNull();
});

it('keeps the settled period and fade during selection, dock move and resize before settle (C2)', async () => {
  stubCanvas2d();
  const view = new TimelineViewStore();
  const tl = makeTimeline();
  function Scene({ selectedId }: { selectedId?: string }) {
    return (
      <I18nProvider>
        <div data-dock-layout="">
          <Timeline ariaLabel="Motions" data={tl.data} rows={tl.rows} paint={tl.paint} view={view} height={180} />
          <div data-dock-panel="scatter">
            <AnalysisChart chartId="tv-c2" title="Runs" unit="ms" spec={{ ...makeSpec(view), selectedId }} />
          </div>
        </div>
      </I18nProvider>
    );
  }
  const { container, rerender } = render(<Scene />);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.instances.length).toBe(1); });
  const record = state.instances[0]!;
  mockDomBox(record.dom, { left: 0, top: 0, width: 800, height: 240 });
  const rect = gridRect(record.instance);
  const panel = container.querySelector('[data-dock-panel="scatter"]')!;
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    // 계속 확대하면 산점도는 전에 그린 기간을 보여 주며 흐려진다.
    await keepZooming(record.dom, rect);
    const movingB = [...view.get().time!] as [number, number];
    expect(movingB).not.toEqual(DOMAIN);
    expect(record.dom.style.opacity).toBe('0.4');
    expect(liveX(record.instance)).toEqual(DOMAIN);

    // (a) React option rebuild (selecting a point) must keep settled DOMAIN and keep fade on.
    await act(async () => { rerender(<Scene selectedId="p1" />); });
    expect(liveX(record.instance)).toEqual(DOMAIN);
    expect(record.dom.style.opacity).toBe('0.4');

    // (b) Dock panel move must keep settled DOMAIN and keep fade on.
    mockDomBox(record.dom, { left: 120, top: 0, width: 800, height: 240 });
    act(() => { commitDockPanelGeometry([panel]); });
    expect(liveX(record.instance)).toEqual(DOMAIN);
    expect(record.dom.style.opacity).toBe('0.4');

    // (c) Window / engine resize must keep settled DOMAIN and keep fade on.
    act(() => {
      record.instance.resize({ width: 700, height: 240 });
      window.dispatchEvent(new Event('resize'));
    });
    expect(liveX(record.instance)).toEqual(DOMAIN);
    expect(record.dom.style.opacity).toBe('0.4');

    // 휠을 멈추면 산점도가 새 기간을 그리고 밝아지기 시작한다.
    advanceTime(SETTLED_MS);
    expect(liveX(record.instance)).toEqual(movingB);
    expect(record.dom.style.opacity).toBe('');
  } finally {
    vi.useRealTimers();
  }
});

it('updates the scatter to the new revision domain when revision and scatter points change together mid-wheel (C3)', async () => {
  const { view, record, rect, tl, rerender } = await mountPair();
  // Move view mid-wheel (unaligned scatter).
  fireWheel(record.dom, { ctrlKey: true, deltaY: -100, clientX: rect.x + rect.width * 0.5, clientY: rect.y + rect.height * 0.5 });
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  const movingB = [...view.get().time!] as [number, number];
  expect(movingB).not.toEqual(DOMAIN);

  // In the same React render, switch Timeline to revision r2 with a new domain C AND replace scatter points.
  const domainC: [number, number] = [T0 + 10 * HOUR, T0 + 16 * HOUR];
  const nextChunk: TimelineChunk = {
    key: 'c2',
    from: domainC[0],
    to: domainC[1],
    carried: 0,
    start: Float64Array.from([domainC[0]]),
    end: Float64Array.from([domainC[0] + HOUR]),
    barId: () => 'b2',
  };
  const nextData: TimelineData = { revision: 'r2', domain: domainC, chunks: [nextChunk] };
  const nextRows: TimelineRows = { rows: tl.rows.rows, placements: new Map([['c2', { row: Uint32Array.from([0]) }]]) };
  const nextPaint: TimelinePaint = { palette: tl.paint.palette, colorOf: new Map([['c2', Uint8Array.from([0])]]) };
  const nextPoints = [
    { id: 'q0', x: domainC[0], y: 12, group: 'g1', label: 'New First' },
    { id: 'q1', x: domainC[1], y: 80, group: 'g2', label: 'New Last' },
  ];

  await act(async () => {
    rerender(
      <I18nProvider>
        {false}
        <Timeline ariaLabel="Motions" data={nextData} rows={nextRows} paint={nextPaint} view={view} height={180} />
        <AnalysisChart chartId="tv-wheel" title="Runs" unit="ms" spec={{ ...makeSpec(view), points: nextPoints }} />
      </I18nProvider>,
    );
  });
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
  await waitFor(() => { expect(liveX(record.instance)).toEqual(domainC); });
  expect(view.get().time).toBeNull();
  expect(record.dom.style.opacity).toBe('');
});

it.each([
  'normal motion',
  'data-motion',
  'prefers-reduced-motion',
])('keeps full opacity for one wheel notch and fades for a longer run with %s', async (motion) => {
  const prevMotion = document.documentElement.getAttribute('data-motion');
  if (motion === 'normal motion') {
    document.documentElement.setAttribute('data-motion', 'on');
  } else if (motion === 'data-motion') {
    document.documentElement.setAttribute('data-motion', 'reduce');
  } else {
    document.documentElement.removeAttribute('data-motion');
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  }
  try {
    const { view, record, rect, unmount } = await mountPair();
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const writeOpacity = vi.spyOn(record.dom.style, 'opacity', 'set');

    await zoomTurn(record.dom, rect);
    expect(view.get().time).not.toEqual(DOMAIN);
    advanceTime(SETTLED_MS * 2);
    expect(liveX(record.instance)).toEqual(view.get().time);
    expect(writeOpacity).not.toHaveBeenCalled();
    expect(record.dom.style.transition).toBe('');

    await keepZooming(record.dom, rect);
    expect(record.dom.style.opacity).toBe('0.4');
    expect(record.dom.style.transition).toBe(motion === 'normal motion'
      ? 'opacity var(--motion-duration-base) var(--motion-ease-standard)' : '');

    advanceTime(SETTLED_MS);
    expect(liveX(record.instance)).toEqual(view.get().time);
    expect(record.dom.style.opacity).toBe('');
    expect(record.dom.style.transition).toBe(motion === 'normal motion'
      ? 'opacity var(--motion-duration-fast) var(--motion-ease-standard)' : '');
    unmount();
    expect(record.dom.style.transition).toBe('');
  } finally {
    vi.useRealTimers();
    if (prevMotion === null) document.documentElement.removeAttribute('data-motion');
    else document.documentElement.setAttribute('data-motion', prevMotion);
  }
});
