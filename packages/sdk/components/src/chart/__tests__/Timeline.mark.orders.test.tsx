import { act, fireEvent, render, within } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart, type TimeScatterSpec } from '../AnalysisChart';
import { Timeline } from '../Timeline';
import { SETTLED_MS, TimelineViewStore } from '../timeline/timelineView';
import type { TimelineData } from '../timelineTypes';
import { recordingContext } from './laneTimelineLod.helpers';

const box = vi.hoisted(() => ({ width: 576 }));
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: (element: HTMLElement) => actual.init(element, undefined, { renderer: 'svg', width: box.width, height: 200 }),
  };
});
echarts.use([CustomChart, ScatterChart, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);
await import('../EChartImpl');

const full: [number, number] = [0, 1_200_000];
const chunk = { key: 'c', from: 0, to: full[1], carried: 0, start: Float64Array.of(50_000), end: Float64Array.of(300_000), barId: () => 'bar' };
const rows = { rows: [{ id: 'row', label: 'Row' }], placements: new Map([['c', { bar: Uint32Array.of(0), row: Uint32Array.of(0) }]]) };
const paint = { palette: [{ colorToken: 'chart-series-1' as const, label: 'Bars', emphasis: false }], colorOf: new Map() };
const gutter = 176;
const ratio = 1.25;
const point = (x: number, buttons = 1) => ({ clientX: x, clientY: 12, button: 0, buttons });
const key = (element: Element, code: string, init?: KeyboardEventInit) => fireEvent.keyDown(element, { key: code, code, ...init });

const endings = ['release', 'escape', 'blur', 'pointercancel', 'lostpointercapture', 'second button', 'resize', 'hide', 'domain'] as const;
const stops = ['plot', 'label', 'clear', 'strip'] as const;
const namedTags = ['확대', '축소', '전체 시간', '행 높게', '행 낮게', '모든 행 보기', '보기 되돌리기'];
const heldStops = [...stops, '조작 방법', ...namedTags, '표로 보기', '선택 구간 확대', '구간 지우기', 'Row header', 'Outside', 'body'] as const;
type HeldStop = typeof heldStops[number];
type Ending = typeof endings[number];
type Stop = typeof stops[number];

async function play(marked: boolean, endings: Ending[], stops: Stop[], distant: boolean, heldStop: HeldStop, openTip: boolean, clearKey: 'Delete' | 'Backspace') {
  box.width = 576;
  const view = new TimelineViewStore();
  const spec: TimeScatterSpec = { kind: 'scatter', xType: 'time', xLabel: 'Time', yLabel: 'Value', timeView: view,
    points: [{ id: 'p0', x: full[0], y: 1 }, { id: 'p1', x: full[1], y: 2 }] };
  let domain = full, revision = 'query', panel = true, optIn = marked, first = true, second = false;
  let firstTime: number | null = null, givenTime: number | null = null;
  const notices: unknown[] = [], snapshots: unknown[] = [];
  view.onMove(move => notices.push(move));
  view.subscribe((state, period) => { notices.push([state, period]); }, { when: 'settled' });
  const tree = () => {
    const data: TimelineData = { revision, domain, chunks: [chunk] };
    return <I18nProvider>
      <button>Outside</button>
      <WorkspacePanelVisibleContext.Provider value={panel}>
        <div style={{ visibility: panel ? 'inherit' : 'hidden' }}>
          {first && <Timeline ariaLabel="First timeline" overview data={data} rows={rows} paint={paint} view={view} timeMark={optIn} rowHeader={<button>Row header</button>} />}
          {second && <Timeline ariaLabel="Second timeline" overview data={{ ...data, revision: distant ? 'other' : revision }} rows={rows} paint={paint} view={view} timeMark={optIn} />}
          <AnalysisChart chartId="mounted-orders" title="Scatter" unit="ms" spec={spec} />
        </div>
      </WorkspacePanelVisibleContext.Provider>
    </I18nProvider>;
  };
  const scene = render(tree());
  const rebuild = () => scene.rerender(tree());
  const queries = within(scene.container);
  const region = (name = 'First timeline') => scene.container.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
  const namedRegion = () => queries.getByRole('region', { name: 'First timeline' });
  const axis = () => region().querySelector('canvas')!;
  const label = () => region().querySelector<HTMLElement>('[role="slider"][aria-label="시각 선"]')!;
  const clear = () => region().querySelector<HTMLButtonElement>('button[aria-label="지우기"]')!;
  const strip = () => region().querySelector<HTMLElement>('[aria-describedby][role="slider"]:not([aria-label="시각 선"])')!;
  const press = (element: Element, start: number, end = start) => {
    fireEvent.pointerDown(element, point(start));
    if (start !== end) fireEvent.pointerMove(element, point(end));
    fireEvent.pointerUp(element, point(end, 0));
  };
  const field = (element: HTMLElement | null | undefined, time: number | null, period: readonly number[], origin: number, width: number) => {
    if (!element) { expect(time === null || !panel || !optIn).toBe(true); return; }
    const [from = 0, to = 0] = period;
    const shown = panel && time !== null && time >= from && time <= to;
    expect(element.style.visibility).toBe(shown ? 'inherit' : 'hidden');
    if (!shown) return;
    const columns = Math.round(width * ratio);
    // Walk the column boundaries in time, independently of the rendering projection.
    let column = 0;
    while (column + 1 < columns && (from * columns + (to - from) * (column + 1)) <= time * columns) column++;
    const x = Number(element.style.transform.match(/translateX?\(([-.\d]+)/)?.[1]);
    expect(x).toBeCloseTo(origin + column / ratio);
    expect(parseFloat(element.style.width)).toBeCloseTo(1 / ratio);
  };
  const capture = (name: string, settleView = false) => {
    act(() => { vi.advanceTimersByTime(settleView ? SETTLED_MS * 3 : 32); });
    snapshots.push([name, view.get(), view.steps.canGoBack(), view.settledTime, [...notices]]);
    if (!marked) return;
    const width = box.width - gutter;
    const visible = view.movingTime ?? domain;
    const mainPeriod = second ? domain : visible;
    if (first && optIn) {
      field(region().querySelector<HTMLElement>('[data-timeline-mark-line]'), firstTime, mainPeriod, gutter, width);
      field(region().querySelector<HTMLElement>('[data-timeline-overview-mark]'), firstTime, domain, 0, width);
    }
    if (second && optIn) {
      const other = region('Second timeline');
      field(other.querySelector<HTMLElement>('[data-timeline-mark-line]'), givenTime, visible, gutter, width);
      field(other.querySelector<HTMLElement>('[data-timeline-overview-mark]'), givenTime, domain, 0, width);
    }
    const scatter = scene.container.querySelector<HTMLElement>('[data-scatter-time-mark]');
    if (view.limits) field(scatter, givenTime, view.settledTime ?? domain, gutter, width);
    else if (scatter) expect(scatter.style.visibility).toBe('hidden');
    const active = document.activeElement;
    const focusedTimeline = active?.closest('section[aria-label$="timeline"]');
    if (focusedTimeline && panel && active === clear()) {
      expect(firstTime).not.toBeNull();
      expect(active?.closest('[data-marked]')?.getAttribute('data-marked')).toBe('true');
    }
  };
  try {
    await act(() => vi.dynamicImportSettled());
    capture('initial', true);
    press(axis(), 205);
    if (marked) firstTime = givenTime = 87_000;
    capture('axis press');
    const plot = region().querySelector('canvas[role="img"]')!;
    press(plot, 230, 260);
    if (marked) {
      const named = within(region());
      const outside = queries.getByRole('button', { name: 'Outside' });
      const namedStops: Partial<Record<HeldStop, () => HTMLElement>> = {
        plot: namedRegion,
        label: () => named.getByRole('slider', { name: '시각 선' }),
        clear: () => named.getByRole('button', { name: '지우기' }),
        strip: () => named.getByRole('slider', { name: /^전체 기간 띠/ }),
        body: () => document.body,
        Outside: () => outside,
      };
      const target = namedStops[heldStop]?.() ?? named.getByRole('button', { name: heldStop });
      const knob = label();
      fireEvent.pointerDown(knob, point(205));
      fireEvent.pointerMove(knob, point(245));
      expect(view.mark).toBe(207_000);
      act(() => {
        if (openTip && namedTags.includes(heldStop)) key(document.activeElement!, 'Tab');
        if (target === document.body) (document.activeElement as HTMLElement).blur();
        else target.focus();
      });
      const tip = () => heldStop === '조작 방법'
        ? document.querySelector('[data-fill-tip][data-state$="open"]')
        : document.querySelector('[role="tooltip"][aria-hidden="true"]:not([hidden])');
      expect(document.activeElement).toBe(target);
      if (heldStop === '조작 방법' || (openTip && namedTags.includes(heldStop))) expect(tip()).toBeTruthy();
      key(target, 'Escape');
      expect(view.mark).toBe(firstTime);
      expect(document.activeElement).toBe(target);
      if (heldStop === '조작 방법') expect(tip()).toBeTruthy();
      act(() => outside.focus());
      expect(key(outside, 'Escape', { repeat: true })).toBe(false);
      fireEvent.keyUp(outside, { key: 'Escape', code: 'Escape' });
      fireEvent.pointerUp(knob, point(300, 0));
      expect(view.mark).toBe(firstTime);

      fireEvent.pointerDown(knob, point(205));
      fireEvent.pointerMove(knob, point(245));
      const clearAt = clearKey === 'Delete' ? named.getByRole('slider', { name: '시각 선' }) : named.getByRole('button', { name: '지우기' });
      act(() => clearAt.focus());
      key(clearAt, clearKey);
      expect(view.mark).toBeNull();
      expect(document.activeElement).toBe(namedRegion());
      fireEvent.pointerUp(knob, point(300, 0));
      expect(view.mark).toBeNull();
      press(axis(), 205);
    }
    capture('held key order');
    for (const ending of endings) {
      const origin = firstTime;
      if (marked) {
        fireEvent.pointerDown(label(), point(205));
      }
      capture('grab');
      if (marked) fireEvent.pointerMove(label(), point(225));
      if (marked) firstTime = givenTime = 147_000;
      capture('first move');
      if (marked) fireEvent.pointerMove(label(), point(245));
      if (marked) firstTime = givenTime = 207_000;
      capture('draft');
      switch (ending) {
        case 'release':
          if (marked) fireEvent.pointerUp(label(), point(245, 0));
          break;
        case 'escape':
          if (marked) key(label(), 'Escape');
          break;
        case 'blur':
          fireEvent.blur(window);
          break;
        case 'pointercancel':
          if (marked) fireEvent.pointerCancel(label(), point(245, 0));
          break;
        case 'lostpointercapture':
          if (marked) fireEvent.lostPointerCapture(label(), point(245, 0));
          break;
        case 'second button':
          if (marked) fireEvent.pointerMove(label(), point(245, 3));
          break;
        case 'resize':
          box.width = 616;
          fireEvent.resize(window);
          break;
        case 'hide':
          queries.getByRole('button', { name: 'Outside' }).focus();
          panel = false;
          rebuild();
          break;
        case 'domain':
          domain = [0, 1_100_000];
          rebuild();
          break;
      }
      if (marked && ending !== 'release') firstTime = givenTime = origin;
      capture(ending, ending === 'domain');
      if (marked) fireEvent.pointerUp(label(), point(300, 0));
      capture('late release');
      panel = true;
      box.width = 576;
      domain = full;
      rebuild();
      fireEvent.resize(window);
      capture('restore frame', ending === 'domain');
      press(axis(), 205);
      if (marked) firstTime = givenTime = 87_000;
      capture('reposition');
    }
    for (const stop of stops) {
      if (marked) {
        const element = { plot: region(), label: label(), clear: clear(), strip: strip() }[stop];
        element.focus();
        key(element, 'Escape');
        firstTime = givenTime = null;
      }
      capture(`escape ${stop}`);
      if (marked) key(document.activeElement!, 'Escape', { repeat: true });
      capture('repeat');
      press(axis(), 205);
      if (marked) firstTime = givenTime = 87_000;
      capture('after Escape');
    }
    press(axis(), 198, 420);
    capture('axis drag', true);
    const canvas = region().querySelector('canvas[role="img"]')!;
    fireEvent.wheel(canvas, { ...point(300), ctrlKey: true, deltaY: -45 });
    capture('wheel', true);
    fireEvent.wheel(canvas, { ...point(300), shiftKey: true, deltaY: 45 });
    capture('pan', true);
    region().focus();
    key(region(), 'KeyZ', { key: 'z', ctrlKey: true });
    capture('undo', true);
    act(() => view.set({ time: full }));
    capture('whole period', true);
    press(canvas, 205);
    capture('bar');
    revision = 'new query';
    firstTime = givenTime = null;
    rebuild();
    capture('query', true);
    press(axis(), 205);
    if (marked) firstTime = givenTime = 87_000;
    capture('before toggle');
    optIn = false;
    rebuild();
    capture('off');
    optIn = marked;
    rebuild();
    capture('on');
    second = true;
    if (distant) givenTime = null;
    rebuild();
    capture('second', true);
    press(axis(), 234);
    if (marked) firstTime = 174_000;
    capture('first on own view');
    second = false;
    rebuild();
    first = false;
    rebuild();
    capture('unmount', true);
    first = true;
    firstTime = givenTime;
    rebuild();
    capture('remount', true);
    return snapshots;
  } finally {
    scene.unmount();
  }
}

const count = Number(process.env.AP_MOUNTED_MARK_SEEDS ?? 12);
it.each(Array.from({ length: count }, (_, index) => index + 1))('keeps the mounted surfaces and view in sync, seed %d', async seed => {
  vi.useFakeTimers();
  vi.stubGlobal('devicePixelRatio', ratio);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerId = 1;
    readonly isPrimary = true;
  });
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => recordingContext([]) as never);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, box.width, 200));
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => box.width);
  const [order] = fc.sample(fc.tuple(
    fc.shuffledSubarray([...endings], { minLength: 3, maxLength: 4 }),
    fc.shuffledSubarray([...stops], { minLength: 1, maxLength: 2 }),
    fc.boolean(),
    fc.constantFrom(...heldStops),
    fc.boolean(),
    fc.constantFrom('Delete' as const, 'Backspace' as const),
  ), { seed, numRuns: 1 });
  try {
    const [finish, focus, distant, heldStop, openTip, clearKey] = order!;
    const marked = await play(true, finish, focus, distant, heldStop, openTip, clearKey);
    const baseline = await play(false, finish, focus, distant, heldStop, openTip, clearKey);
    expect(marked).toEqual(baseline);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
}, 10_000);
