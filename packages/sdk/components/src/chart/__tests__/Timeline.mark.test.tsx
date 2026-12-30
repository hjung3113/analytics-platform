import { Profiler } from 'react';
import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Timeline, type TimelineProps } from '../Timeline';
import { escapeTimeline, TimelineViewStore } from '../timeline/timelineView';
import { recordingContext, type Op } from './laneTimelineLod.helpers';
import { installTimelineScrollBox } from './timelineScrollBox.helpers';

const domain: [number, number] = [0, 424_000];
const data = { revision: 'query', domain, chunks: [{
  key: 'chunk', from: domain[0], to: domain[1], carried: 0,
  start: Float64Array.of(30_000), end: Float64Array.of(150_000), barId: () => 'bar',
}] };
const rows = { rows: [{ id: 'row', label: 'Row' }], placements: new Map([
  ['chunk', { bar: Uint32Array.of(0), row: Uint32Array.of(0) }],
]) };
const paint = { palette: [{ colorToken: 'chart-series-1' as const, label: 'Bars', emphasis: false }], colorOf: new Map() };
const calls: Op[] = [];
let latestFrame = 0;
let frames: Map<number, FrameRequestCallback>;
let layout: ReturnType<typeof installTimelineScrollBox>;
let width = 600;
function flush() {
  act(() => {
    for (let i = 0; i < 8 && frames.size; i++) {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(run => run(0));
    }
  });
}

beforeEach(() => {
  calls.length = 0; width = 600; frames = new Map();
  layout = installTimelineScrollBox();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { frames.set(++latestFrame, run); return latestFrame; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerId: number;
    readonly isPrimary: boolean;
    constructor(name: string, init: PointerEventInit) {
      super(name, init);
      this.pointerId = init.pointerId ?? 1;
      this.isPrimary = init.isPrimary ?? true;
    }
  });
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => recordingContext(calls) as never);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 200));
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => width);
});
afterEach(() => { cleanup(); layout.restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const tree = (view: TimelineViewStore, props?: Partial<TimelineProps>) =>
  <I18nProvider><Timeline ariaLabel="Timeline" data={data} rows={rows} paint={paint} view={view} {...props} /></I18nProvider>;
function setup(props?: Partial<TimelineProps>) {
  const view = new TimelineViewStore();
  const result = render(tree(view, { timeMark: true, ...props }));
  flush();
  const axis = result.container.querySelector('canvas')!;
  return { ...result, axis, view };
}
const slider = () => screen.getByRole('slider', { name: '시각 선' });
const line = () => document.querySelector<HTMLElement>('[data-timeline-mark-line]')!;
const region = () => screen.getByRole('region', { name: 'Timeline' });
const point = (clientX: number, other: PointerEventInit = {}) => ({ clientX, clientY: 12, button: 0, buttons: 1, ...other });
function press(on: Element, from: number, to = from, other?: PointerEventInit) {
  fireEvent.pointerDown(on, point(from, other));
  fireEvent.pointerUp(on, point(to, other));
  flush();
}
function key(on: Element, code: string, options?: KeyboardEventInit) {
  fireEvent.keyDown(on, { key: code, code, ...options });
  flush();
}

it('opts in without changing the off-axis press or snapshot', () => {
  const { axis, view } = setup({ timeMark: false });
  const before = view.get();
  press(axis, 250);
  expect(screen.queryByRole('slider', { name: '시각 선' })).toBeNull();
  expect(line()).toBeNull();
  expect(view.get()).toEqual(before);
  expect(view.mark).toBeNull();
});

it('marks the axis release and keeps larger axis drags as view zooms', () => {
  const { axis, view } = setup();
  const before = view.get();
  const move = vi.fn();
  view.onMove(move);
  press(axis, 250, 253);
  expect(view.mark).toBe(77_000);
  expect(view.get()).toEqual(before);
  expect(move).not.toHaveBeenCalled();
  expect(slider().getAttribute('aria-valuetext')).toBe('1970-01-01 00:01:17');
  expect(slider().textContent).toBe('00:01:17');
  fireEvent.pointerDown(axis, point(250));
  fireEvent.pointerMove(axis, point(289));
  fireEvent.pointerUp(axis, point(289));
  flush();
  expect(view.get().time).not.toBeNull();
  expect(view.mark).toBe(77_000);
});

it.each([{ x: 100 }, { x: 250, button: 2 }, { x: 250, isPrimary: false }])('ignores corner and other presses %o', ({ x, ...other }) => {
  const { axis, view } = setup();
  press(axis, x, x, other);
  expect(view.mark).toBeNull();
});

it('moves the label by its displacement with zero React commits and canvas calls until release', () => {
  const view = new TimelineViewStore();
  const onRender = vi.fn();
  const result = render(<Profiler id="time mark" onRender={onRender}>{tree(view, { timeMark: true })}</Profiler>);
  flush();
  press(result.container.querySelector('canvas')!, 250);
  press(slider(), 260);
  expect(document.activeElement).toBe(slider());
  expect(view.mark).toBe(74_000);
  fireEvent.pointerDown(slider(), point(260));
  const spoken = slider().getAttribute('aria-valuetext');
  onRender.mockClear();
  calls.length = 0;
  fireEvent.pointerMove(slider(), point(290));
  flush();
  expect(view.mark).toBe(104_000);
  expect(slider().getAttribute('aria-valuetext')).toBe(spoken);
  expect(onRender).not.toHaveBeenCalled();
  expect(calls).toHaveLength(0);
  fireEvent.pointerUp(slider(), point(291));
  flush();
  expect(view.mark).toBe(105_000);
  expect(slider().getAttribute('aria-valuetext')).not.toBe(spoken);
});

it.each(['Escape', 'blur', 'pointercancel', 'lostpointercapture', 'second pointer', 'document hidden', 'settings'])('restores a cancelled label drag (%s)', (reason) => {
  const { axis, view } = setup();
  press(axis, 250);
  fireEvent.pointerDown(slider(), point(250));
  fireEvent.pointerMove(slider(), point(350));
  flush();
  expect(view.mark).toBe(174_000);
  if (reason === 'Escape') key(slider(), reason);
  else if (reason === 'blur') fireEvent.blur(window);
  else if (reason === 'lostpointercapture') fireEvent(slider(), new PointerEvent(reason, point(350, { bubbles: true })));
  else if (reason === 'second pointer') fireEvent.pointerDown(axis, point(300, { pointerId: 2 }));
  else if (reason === 'document hidden') {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
  } else if (reason === 'settings') act(() => { expect(escapeTimeline(view)).toBe(true); });
  else fireEvent.pointerCancel(slider(), point(350));
  flush();
  expect(view.mark).toBe(74_000);
});

it.each([
  ['ArrowLeft', false, 211_000], ['ArrowDown', false, 211_000],
  ['ArrowRight', false, 213_000], ['ArrowUp', false, 213_000],
  ['ArrowLeft', true, 202_000], ['ArrowRight', true, 222_000],
  ['Home', false, 0], ['End', false, 424_000],
  ['Escape', false, null], ['Delete', false, null], ['Backspace', false, null],
] as const)('handles %s (Shift %s) independently of the view', (code, shiftKey, expected) => {
  const { view } = setup();
  const before = view.get();
  expect(slider().getAttribute('aria-valuetext')).toBe('없음');
  act(() => { slider().focus(); });
  key(slider(), 'ArrowRight');
  expect(view.mark).toBe(212_000);
  key(slider(), code, { shiftKey });
  expect(view.mark).toBe(expected);
  expect(view.get()).toEqual(before);
  expect(document.activeElement).toBe(expected === null ? region() : slider());
});

it('clears the bar and mark one at a time, giving an axis-focused mark priority', () => {
  const select = vi.fn();
  const { axis, view } = setup({ onSelectBar: select });
  press(axis, 250);
  press(screen.getByRole('img', { name: 'Timeline' }), 250);
  expect(select).toHaveBeenLastCalledWith('bar');
  key(region(), 'Escape');
  expect(select).toHaveBeenLastCalledWith(null);
  expect(view.mark).toBe(74_000);
  key(region(), 'Escape');
  expect(view.mark).toBeNull();
  press(axis, 250);
  press(screen.getByRole('img', { name: 'Timeline' }), 250);
  act(() => slider().focus());
  key(slider(), 'Escape');
  expect(view.mark).toBeNull();
  expect(select).toHaveBeenLastCalledWith('bar');
});

it('keeps the strip mark with an offscreen plot mark and removes both on a new query', () => {
  const { axis, view, rerender } = setup({ overview: true });
  press(axis, 250);
  const strip = document.querySelector<HTMLElement>('[data-timeline-overview-mark]')!;
  expect(strip.style.visibility).toBe('inherit');
  act(() => { view.set({ time: [150_000, 250_000] }); });
  flush();
  expect(line().style.visibility).toBe('hidden');
  expect(strip.style.visibility).toBe('inherit');
  rerender(tree(view, { timeMark: true, overview: true, data: { ...data, revision: 'next' } }));
  flush();
  expect(view.mark).toBeNull();
  expect(strip.style.visibility).toBe('hidden');
});

it.each([1, 1.25, 1.6, 2])('uses the painted device column across zoom, pan and resize at DPR %s', ratio => {
  vi.stubGlobal('devicePixelRatio', ratio);
  const { axis, view } = setup();
  press(axis, 352);
  const time = view.mark!;
  expect(time).toBeGreaterThan(0);
  const check = () => {
    const plot = view.plot!;
    const painted = view.movingTime!;
    const origin = Math.round(plot.plotLeft * ratio);
    const columns = axis.width - origin;
    const column = origin + Math.floor((time - painted[0]) / (painted[1] - painted[0]) * columns);
    expect(line().style.transform).toBe(`translateX(${column / ratio}px)`);
    expect(parseFloat(line().style.width) * ratio).toBeCloseTo(1);
  };
  check();
  act(() => view.set({ time: [50_000, 350_000] })); flush();
  check();
  act(() => view.set({ time: [100_000, 400_000] })); flush();
  check();
  width = 721.4;
  fireEvent.resize(window);
  flush();
  expect(axis.width).toBe(Math.floor(width * ratio));
  check();
});

it.each(['Home', 'End'])('keeps the label and clear control inside the plot at %s without shifting the text', code => {
  const { view } = setup();
  const knob = slider(), box = knob.parentElement!;
  act(() => knob.focus());
  key(knob, code);
  const before = [box.style.transform, line().style.transform];
  const button = document.querySelector<HTMLButtonElement>('button[aria-label="지우기"]')!;
  fireEvent.pointerEnter(knob);
  expect([box.style.transform, line().style.transform]).toEqual(before);
  const left = parseFloat(box.style.transform.slice('translateX('.length));
  const labelWidth = parseFloat(box.style.getPropertyValue('--timeline-mark-label-width'));
  const buttonLeft = left + parseFloat(box.style.getPropertyValue('--timeline-mark-clear'));
  expect(Math.min(left, buttonLeft)).toBeGreaterThanOrEqual(view.plot!.plotLeft);
  expect(Math.max(left + labelWidth, buttonLeft + 28)).toBeLessThanOrEqual(view.plot!.plotLeft + view.plot!.plotWidth);
  fireEvent.click(button);
  flush();
  expect(view.mark).toBeNull();
  expect(document.activeElement).toBe(region());
});

it('keeps bar choice, tooltip, range and context menu active at the time under the line', () => {
  const onSelectBar = vi.fn(), onRangeChange = vi.fn(), onBarMenu = vi.fn();
  const { axis } = setup({ onSelectBar, onRangeChange, onBarMenu });
  press(axis, 250);
  const canvas = screen.getByRole('img', { name: 'Timeline' });
  fireEvent.pointerMove(canvas, point(250, { buttons: 0 }));
  flush();
  expect(screen.getByText(/Row · .*Bars/)).toBeTruthy();
  press(canvas, 250);
  expect(onSelectBar).toHaveBeenLastCalledWith('bar');
  fireEvent.contextMenu(canvas, point(250, { button: 2, buttons: 2 }));
  expect(onBarMenu).toHaveBeenCalledWith('bar', { x: 250, y: 12 });
  fireEvent.pointerDown(canvas, point(245));
  fireEvent.pointerMove(canvas, point(270));
  fireEvent.pointerUp(canvas, point(270));
  expect(onRangeChange).toHaveBeenLastCalledWith([69_000, 94_000]);
});

it('shows the focus ring for the keyboard and not for the hand that holds the label', () => {
  setup();
  press(document.querySelector('canvas[aria-hidden]')!, 300); flush();
  const byHand = () => slider().parentElement!.dataset.byHand;
  press(slider(), 300, 320); flush();
  expect(document.activeElement).toBe(slider());
  expect(byHand()).toBe('true');
  key(slider(), 'ArrowRight'); flush();
  expect(byHand()).toBeUndefined();
  press(slider(), 300, 320); flush();
  act(() => { slider().blur(); slider().focus(); });
  expect(byHand()).toBeUndefined();
});

it('restores the pre-drag mark when hidden and paints it again when reopened', () => {
  const view = new TimelineViewStore();
  const panel = (hidden = false) => <div hidden={hidden}>{tree(view, { timeMark: true })}</div>;
  const { container, rerender } = render(panel());
  flush();
  press(container.querySelector('canvas')!, 250);
  fireEvent.pointerDown(slider(), point(250));
  fireEvent.pointerMove(slider(), point(350));
  flush();
  expect(view.mark).toBe(174_000);
  rerender(panel(true));
  fireEvent.resize(window);
  flush();
  expect(view.mark).toBe(74_000);
  expect(line().style.visibility).toBe('hidden');
  rerender(panel());
  fireEvent.resize(window);
  flush();
  expect(line().style.visibility).toBe('inherit');
  expect(line().style.transform).toBe('translateX(250px)');
});

it('does not let the wheel or chart shortcuts move the view during a label hold', () => {
  const { axis, view } = setup();
  const original = view.get();
  press(axis, 250);
  fireEvent.pointerDown(slider(), point(250));
  fireEvent.pointerMove(slider(), point(350));
  const canvas = screen.getByRole('img', { name: 'Timeline' });
  fireEvent.wheel(canvas, { clientX: 300, clientY: 12, deltaY: -100, ctrlKey: true });
  key(slider(), 'Equal', { key: '+' });
  key(slider(), 'ArrowUp', { shiftKey: true });
  key(slider(), 'KeyZ', { key: 'z', ctrlKey: true });
  expect(view.get()).toEqual(original);
  fireEvent.pointerUp(slider(), point(350));
  flush();
  key(slider(), 'Equal', { key: '+' });
  expect(view.get().time).not.toBeNull();
});

it('keeps the previous mark when the component unmounts mid-drag and then returns', () => {
  const { axis, view, unmount } = setup();
  press(axis, 250);
  fireEvent.pointerDown(slider(), point(250));
  fireEvent.pointerMove(slider(), point(350));
  expect(view.mark).toBe(174_000);
  unmount();
  expect(view.mark).toBe(74_000);
  render(tree(view, { timeMark: true }));
  flush();
  expect(line().style.transform).toBe('translateX(250px)');
});

it('brings an out-of-view mark back to the nearer end before taking a step', () => {
  const { axis, view } = setup();
  press(axis, 250);
  act(() => view.set({ time: [100_000, 300_000] }));
  flush();
  expect(line().style.visibility).toBe('hidden');
  act(() => slider().focus());
  key(slider(), 'ArrowRight');
  expect(view.mark).toBe(100_000);
  expect(line().style.visibility).toBe('inherit');
});

it.each(['Escape', 'pointercancel', 'vertical travel'])('does not mark or zoom after a cancelled axis press (%s)', reason => {
  const { axis, view } = setup();
  const untouched = view.get();
  press(axis, 250);
  fireEvent.pointerDown(axis, point(350));
  if (reason === 'Escape') key(region(), reason);
  else if (reason === 'pointercancel') fireEvent.pointerCancel(axis, point(350));
  else fireEvent.pointerMove(axis, point(350, { clientY: 25 }));
  fireEvent.pointerUp(axis, point(350));
  flush();
  expect(view.mark).toBe(74_000);
  expect(view.get()).toEqual(untouched);
});

it.each(['resize', 'domain', 'clear'])('retires a label hold on %s before late input', reason => {
  const { axis, view, rerender } = setup();
  press(axis, 250);
  const knob = slider();
  fireEvent.pointerDown(knob, point(250));
  fireEvent.pointerMove(knob, point(350));
  flush();
  expect(view.mark).toBe(174_000);
  if (reason === 'resize') {
    width = 500;
    fireEvent.resize(window);
  } else if (reason === 'domain') {
    rerender(tree(view, { timeMark: true, data: { ...data, domain: [0, 400_000] } }));
  } else {
    fireEvent.click(screen.getByRole('button', { name: '지우기' }));
  }
  flush();
  fireEvent.pointerMove(knob, point(400));
  fireEvent.pointerUp(knob, point(400));
  flush();
  expect(view.mark).toBe(reason === 'clear' ? null : 74_000);
});

it.each(['Delete', 'Backspace'])('clears a held mark by %s and hears nothing more of the hand', code => {
  const { axis, view } = setup();
  press(axis, 250);
  const knob = slider();
  fireEvent.pointerDown(knob, point(250));
  fireEvent.pointerMove(knob, point(350));
  flush();
  key(knob, code);
  expect(view.mark).toBeNull();
  expect(document.activeElement).toBe(region());
  fireEvent.pointerMove(knob, point(400));
  fireEvent.pointerUp(knob, point(400));
  flush();
  expect(view.mark).toBeNull();
});

it.each(['label', 'strip'])('ends a held %s by Escape after Tab moved the focus to a tool', held => {
  const { axis, view } = setup({ overview: true });
  press(axis, 250);
  if (held === 'strip') act(() => { view.set({ time: [0, 200_000] }); });
  flush();
  const knob = held === 'label' ? slider() : region().querySelector('[data-timeline-window]')!;
  const before = view.get().time;
  fireEvent.pointerDown(knob, point(250));
  fireEvent.pointerMove(knob, point(300));
  flush();
  expect(held === 'label' ? view.mark : view.get().time).not.toEqual(held === 'label' ? 74_000 : before);
  const tool = region().querySelector('button')!;
  tool.focus();
  key(tool, 'Escape');
  fireEvent.pointerMove(knob, point(320));
  fireEvent.pointerUp(knob, point(320));
  flush();
  expect(view.mark).toBe(74_000);
  expect(view.get().time).toEqual(before);
});

it('dispatches Escape on the strip and consumes repeats after a focus transfer', () => {
  const onSelectBar = vi.fn();
  const { axis, view } = setup({ overview: true, onSelectBar });
  press(axis, 250);
  const strip = screen.getAllByRole('slider').find(node => node !== slider())!;
  strip.focus();
  key(strip, 'Escape');
  expect(view.mark).toBeNull();
  press(axis, 250);
  press(screen.getByRole('img', { name: 'Timeline' }), 250);
  slider().focus();
  key(slider(), 'Escape');
  expect(document.activeElement).toBe(region());
  key(region(), 'Escape', { repeat: true });
  expect(onSelectBar).toHaveBeenLastCalledWith('bar');
});

it('keeps the slider value in the domain and retires Clear when the mark leaves the plot', () => {
  const { axis, view } = setup();
  press(axis, 250);
  const button = screen.getByRole('button', { name: '지우기' });
  button.focus();
  act(() => view.set({ time: [150_000, 250_000] }));
  flush();
  expect(document.activeElement).toBe(region());
  expect(slider().getAttribute('aria-valuemin')).toBe('0');
  expect(slider().getAttribute('aria-valuemax')).toBe('424000');
  expect(slider().getAttribute('aria-valuenow')).toBe('74000');
});

it('fits the combined label and Clear at the narrow side transition and titles the clock', () => {
  width = 328;
  const { axis } = setup();
  press(axis, 251);
  const knob = slider(), box = knob.parentElement!;
  const left = parseFloat(box.style.transform.slice('translateX('.length));
  const buttonLeft = left + parseFloat(box.style.getPropertyValue('--timeline-mark-clear'));
  expect(buttonLeft).toBeGreaterThanOrEqual(176);
  expect(knob.title).toBe(knob.getAttribute('aria-valuetext'));
});

it.each(['query', 'other'])('carries the committed mark to the outgoing timeline on %s attachment', revision => {
  const view = new TimelineViewStore();
  const pair = (second = false) => <I18nProvider>
    <Timeline ariaLabel="First" data={data} rows={rows} paint={paint} view={view} timeMark overview />
    {second && <Timeline ariaLabel="Second" data={{ ...data, revision }} rows={rows} paint={paint} view={view} timeMark overview />}
  </I18nProvider>;
  const { rerender } = render(pair());
  flush();
  const first = screen.getByRole('region', { name: 'First' });
  const axis = first.querySelector('canvas')!;
  const knob = slider();
  press(axis, 250);
  fireEvent.pointerDown(knob, point(250));
  fireEvent.pointerMove(knob, point(350));
  flush();
  rerender(pair(true));
  flush();
  const main = first.querySelector<HTMLElement>('[data-timeline-mark-line]')!;
  const strip = first.querySelector<HTMLElement>('[data-timeline-overview-mark]')!;
  expect(main.style.transform).toBe('translateX(250px)');
  expect(strip.style.transform).toBe('translateX(74px)');
  expect(view.mark).toBe(revision === 'query' ? 74_000 : null);
  press(axis, 280);
  expect(main.style.transform).toBe('translateX(280px)');
  expect(strip.style.transform).toBe('translateX(104px)');
  knob.focus();
  act(() => { expect(escapeTimeline(view)).toBe(true); });
  flush();
  expect(main.style.visibility).toBe('hidden');
  expect(strip.style.visibility).toBe('hidden');
  expect(view.mark).toBe(revision === 'query' ? 74_000 : null);
});

it('ends the hand first, then dispatches a fresh Escape only to the focused timeline', () => {
  const view = new TimelineViewStore();
  const { rerender } = render(tree(view, { timeMark: true }));
  flush();
  press(region().querySelector('canvas')!, 250);
  rerender(<I18nProvider>
    <Timeline ariaLabel="Timeline" data={data} rows={rows} paint={paint} view={view} timeMark />
    <Timeline ariaLabel="Second" data={data} rows={rows} paint={paint} view={view} timeMark />
  </I18nProvider>);
  flush();
  const knob = region().querySelector('[role="slider"]')!;
  fireEvent.pointerDown(knob, point(250));
  fireEvent.pointerMove(knob, point(350));
  flush();
  const second = screen.getByRole('region', { name: 'Second' });
  second.focus();
  key(second, 'Escape');
  expect(view.mark).toBe(74_000);
  expect(line().style.transform).toBe('translateX(250px)');
  key(second, 'Escape', { repeat: true });
  expect(view.mark).toBe(74_000);
  fireEvent.keyUp(second, { key: 'Escape', code: 'Escape' });
  fireEvent.pointerUp(knob, point(350, { buttons: 0 }));
  key(second, 'Escape');
  expect(view.mark).toBeNull();
  expect(line().style.transform).toBe('translateX(250px)');
});

it.each(['query', 'domain', 'option'])('restores focus when a %s change retires Clear', reason => {
  const { axis, view, rerender } = setup();
  press(axis, 250);
  screen.getByRole('button', { name: '지우기' }).focus();
  const next = reason === 'query' ? { ...data, revision: 'replacement' }
    : reason === 'domain' ? { ...data, domain: [100_000, 424_000] as [number, number] } : data;
  rerender(tree(view, { data: next, timeMark: reason !== 'option' }));
  flush();
  expect(document.activeElement).toBe(region());
});

const toolsWithNameTags = ['확대', '축소', '전체 시간', '행 높게', '행 낮게', '모든 행 보기', '보기 되돌리기'];
const toolStops = ['조작 방법', ...toolsWithNameTags, '표로 보기'];
const focusStops = ['Timeline', '시각 선', '지우기', '전체 기간 띠', ...toolStops, '선택 구간 확대', '구간 지우기', 'Row header', 'Outside', 'body'];
const escapeOrders = [
  ...focusStops.map(stop => ({ held: 'window', stop, open: false })),
  ...focusStops.map(stop => ({ held: 'label', stop, open: false })),
  ...['window', 'label'].flatMap(held => ['조작 방법', ...toolsWithNameTags].map(stop => ({ held, stop, open: true }))),
  ...['start', 'end'].map(held => ({ held, stop: '조작 방법', open: true })),
  { held: 'arrow', stop: '전체 기간 띠', open: false },
];

it.each(escapeOrders)('owns Escape for $held at $stop (tooltip open: $open)', ({ held, stop, open }) => {
  const onSelectBar = vi.fn(), onRangeChange = vi.fn(), panel = vi.fn();
  const { axis, view } = setup({ overview: true, rowHeader: <button>Row header</button>, onSelectBar, onRangeChange });
  const outside = document.createElement('button');
  outside.textContent = 'Outside';
  document.body.append(outside);
  document.addEventListener('keydown', panel);
  try {
    act(() => { view.set({ time: [30_000, 230_000] }); });
    flush();
    press(axis, 280);
    const canvas = screen.getByRole('img', { name: 'Timeline' });
    press(canvas, 280);
    fireEvent.pointerDown(canvas, point(245));
    fireEvent.pointerMove(canvas, point(270));
    fireEvent.pointerUp(canvas, point(270));
    flush();
    expect(onSelectBar).toHaveBeenLastCalledWith('bar');
    expect(onRangeChange).toHaveBeenCalled();
    const range = onRangeChange.mock.lastCall;
    const strip = screen.getByRole('slider', { name: /^전체 기간 띠/ });
    const pointerTarget = held === 'label' ? slider() : held === 'window'
      ? strip.querySelector('[data-timeline-window]')! : strip.querySelector(`[data-timeline-edge="${held}"]`)!;
    const before = view.get().time, mark = view.mark;
    if (held === 'arrow') {
      act(() => strip.focus());
      key(strip, 'ArrowRight');
    } else {
      const x = held === 'start' ? 0 : held === 'end' ? 424 : 200;
      fireEvent.pointerDown(pointerTarget, point(x));
      fireEvent.pointerMove(pointerTarget, point(x + 40));
      flush();
    }
    expect(held === 'label' ? view.mark : view.get().time).not.toEqual(held === 'label' ? mark : before);

    const focus = stop === 'Timeline' ? region() : stop === '시각 선' ? slider() : stop === '전체 기간 띠' ? strip
      : stop === 'body' ? document.body : screen.getByRole('button', { name: stop });
    act(() => {
      if (open && toolsWithNameTags.includes(stop)) fireEvent.keyDown(document.activeElement!, { key: 'Tab', code: 'Tab' });
      if (focus === document.body) (document.activeElement as HTMLElement).blur();
      else focus.focus();
    });
    // Scrolling an ancestor dismisses Help while its trigger retains focus.
    if (stop === '조작 방법' && !open) fireEvent.scroll(region());
    expect(document.activeElement).toBe(focus);
    const tips = () => document.querySelectorAll('[data-fill-tip][data-state$="open"], [role="tooltip"][aria-hidden="true"]:not([hidden])');
    if (open && stop === '조작 방법') expect(tips().length).toBeGreaterThan(0);
    else if (open) expect(Array.from(tips(), tip => tip.textContent).some(text => text?.startsWith(stop))).toBe(true);
    else expect(tips()).toHaveLength(0);

    panel.mockClear();
    key(focus, 'Escape');
    expect(view.get().time).toEqual(before);
    expect(view.mark).toBe(mark);
    expect(document.activeElement).toBe(focus);
    if (open && stop === '조작 방법') expect(tips().length).toBeGreaterThan(0);
    if (held === 'arrow') {
      key(strip, 'ArrowRight', { repeat: true });
      fireEvent.keyUp(strip, { key: 'ArrowRight', code: 'ArrowRight' });
    } else {
      fireEvent.pointerMove(pointerTarget, point(320));
      fireEvent.pointerUp(pointerTarget, point(320));
    }
    act(() => outside.focus());
    key(outside, 'Escape', { repeat: true });
    act(() => region().focus());
    key(region(), 'Escape', { repeat: true });
    expect(panel.mock.calls.filter(([event]) => event.key === 'Escape')).toHaveLength(0);
    expect(onSelectBar).toHaveBeenLastCalledWith('bar');
    expect(onRangeChange.mock.lastCall).toBe(range);
    expect(view.mark).toBe(mark);
    expect(view.get().time).toEqual(before);

    fireEvent.keyUp(region(), { key: 'Escape', code: 'Escape' });
    key(region(), 'Escape');
    expect(onSelectBar).toHaveBeenLastCalledWith(null);
    expect(onRangeChange.mock.lastCall).toBe(range);
  } finally {
    fireEvent.keyUp(document.body, { key: 'Escape', code: 'Escape' });
    document.removeEventListener('keydown', panel);
    outside.remove();
  }
});

it.each(['label', 'window'])('leaves a new drag of the %s alone while an Escape that cleared a bar is still down', held => {
  const onSelectBar = vi.fn();
  const { axis, view } = setup({ overview: true, onSelectBar });
  press(axis, 250);
  press(screen.getByRole('img', { name: 'Timeline' }), 250);
  act(() => { view.set({ time: [0, 200_000] }); });
  flush();
  expect(onSelectBar).toHaveBeenLastCalledWith('bar');
  const now = () => held === 'label' ? view.mark : view.get().time;
  const target = held === 'label' ? slider() : region().querySelector('[data-timeline-window]')!;
  try {
    act(() => region().focus());
    key(region(), 'Escape');
    expect(onSelectBar).toHaveBeenLastCalledWith(null);
    const before = now();
    fireEvent.pointerDown(target, point(230));
    fireEvent.pointerMove(target, point(275));
    flush();
    const dragged = now();
    expect(dragged).not.toEqual(before);
    key(document.activeElement!, 'Escape', { repeat: true });
    expect(now()).toEqual(dragged);
    fireEvent.pointerUp(target, point(275));
    flush();
    expect(now()).toEqual(dragged);
    // Let go and pressed anew, Escape ends the next drag.
    fireEvent.keyUp(document.activeElement!, { key: 'Escape', code: 'Escape' });
    fireEvent.pointerDown(target, point(275));
    fireEvent.pointerMove(target, point(290));
    flush();
    expect(now()).not.toEqual(dragged);
    key(document.activeElement!, 'Escape');
    expect(now()).toEqual(dragged);
    fireEvent.pointerUp(target, point(290));
  } finally {
    fireEvent.keyUp(document.body, { key: 'Escape', code: 'Escape' });
  }
});

it.each(['label', 'window'])('releases the Escape press when the %s surface unmounts', held => {
  const { axis, view, rerender } = setup({ overview: true });
  press(axis, 250);
  act(() => { view.set({ time: [0, 200_000] }); });
  flush();
  const target = held === 'label' ? slider() : region().querySelector('[data-timeline-window]')!;
  fireEvent.pointerDown(target, point(230));
  fireEvent.pointerMove(target, point(275));
  try {
    key(document.activeElement!, 'Escape');
    const repeat = () => fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape', repeat: true });
    expect(repeat()).toBe(false);
    rerender(tree(view, { overview: held === 'label', timeMark: held === 'window' }));
    expect(repeat()).toBe(true);
  } finally {
    fireEvent.keyUp(document.body, { key: 'Escape', code: 'Escape' });
  }
});

it.each(['Delete', 'Backspace'])('keeps ordinary %s routing while the strip holds the view', code => {
  const { axis, view } = setup({ overview: true });
  press(axis, 250);
  act(() => { view.set({ time: [0, 200_000] }); });
  flush();
  const handle = region().querySelector('[data-timeline-window]')!;
  fireEvent.pointerDown(handle, point(200));
  fireEvent.pointerMove(handle, point(245));
  const draft = view.get().time, mark = view.mark;
  const strip = screen.getByRole('slider', { name: /^전체 기간 띠/ });
  expect(fireEvent.keyDown(strip, { key: code, code })).toBe(true);
  fireEvent.pointerUp(handle, point(245));
  expect(view.get().time).toEqual(draft);
  expect(view.mark).toBe(mark);
});

it('keeps an unmarked strip rollback and leaves a fresh Escape to the panel after a committed drag', () => {
  const { view } = setup({ overview: true, timeMark: false });
  act(() => { view.set({ time: [0, 200_000] }); });
  flush();
  const handle = region().querySelector('[data-timeline-window]')!;
  const before = view.get().time;
  fireEvent.pointerDown(handle, point(200));
  fireEvent.pointerMove(handle, point(240));
  try {
    expect(fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' })).toBe(false);
    expect(view.get().time).toEqual(before);
    fireEvent.pointerUp(handle, point(250, { buttons: 0 }));
    expect(fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape', repeat: true })).toBe(false);
    fireEvent.keyUp(document.body, { key: 'Escape', code: 'Escape' });
    fireEvent.pointerDown(handle, point(200));
    fireEvent.pointerMove(handle, point(240));
    fireEvent.pointerUp(handle, point(250, { buttons: 0 }));
    const committed = view.get().time;
    expect(committed).not.toEqual(before);
    expect(fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' })).toBe(true);
    expect(view.get().time).toEqual(committed);
  } finally {
    fireEvent.keyUp(document.body, { key: 'Escape', code: 'Escape' });
  }
});
