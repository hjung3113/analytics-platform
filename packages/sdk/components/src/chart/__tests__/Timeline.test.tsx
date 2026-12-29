import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { itemAt } from '../../itemAt';
import { Timeline, type TimelineProps } from '../Timeline';
import { TimelineViewStore } from '../timeline/timelineView';
import { TIMELINE_NO_ROW, type TimelineChunk, type TimelineData, type TimelinePaint, type TimelineRows } from '../timelineTypes';
import { recordingContext, type Op } from './laneTimelineLod.helpers';

const logs = new Map<HTMLCanvasElement, Op[]>();
let queue: Map<number, FrameRequestCallback>; let counter: number;
function flush() { act(() => { for (let turn = 0; queue.size && turn < 5; turn++) { const tasks = [...queue.values()]; queue.clear(); tasks.forEach(run => { run(0); }); } }); }
beforeEach(() => {
  logs.clear(); counter = 0; queue = new Map();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { queue.set(++counter, run); return counter; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId: number; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; } });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ImageData', class { data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (!logs.has(this)) logs.set(this, []);
    return new Proxy(recordingContext(itemAt([...logs.entries()].filter(([canvas]) => canvas === this), 0)[1]) as object, {
      get: (target, key) => key === 'putImageData' || key === 'drawImage' ? () => {} : key === 'getImageData' ? () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }) : Reflect.get(target, key) as unknown,
      set: (target, key, value) => Reflect.set(target, key, value),
    }) as never;
  } as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// The plot is 424 px wide (600 less the names) and the whole of it is 424 seconds, so a second is a pixel.
const S = 1000, GUTTER = 176, chunk: TimelineChunk = {
  key: 'k', from: 0, to: 424 * S, carried: 0, start: Float64Array.of(10 * S, 50 * S, 200 * S), end: Float64Array.of(40 * S, 90 * S, 300 * S), barId: i => itemAt(['a', 'b', 'c'], i),
};
const data: TimelineData = { revision: 'one', domain: [0, 424 * S], chunks: [chunk] };
const rows: TimelineRows = { rows: [{ id: 'r0', label: 'Row 0' }, { id: 'r1', label: 'Row 1' }, { id: 'r2', label: 'Row 2' }], placements: new Map([['k', { bar: Uint32Array.of(0, 1, 1, 2), row: Uint32Array.of(0, 0, 2, 1) }]]) };
const paint: TimelinePaint = { palette: [{ colorToken: 'chart-remainder', label: 'Rest', emphasis: false }, { colorToken: 'chart-series-1', label: 'Late', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0, 1, 0)]]) };
const tree = (extra: Partial<TimelineProps> = {}) => <I18nProvider><Timeline ariaLabel="Bars" data={data} rows={rows} paint={paint} {...extra} /></I18nProvider>;
const shown = (extra?: Partial<TimelineProps>) => { const result = render(tree(extra)); flush(); return result; };
const canvas = () => screen.getByRole('img'), region = () => screen.getByRole('region', { name: 'Bars' });
const summary = () => screen.getByRole('region', { name: '선택 요약' }).textContent;
const point = (second: number, row = 0) => ({ clientX: GUTTER + second, clientY: row * 24 + 12, pointerId: 1, button: 0 });
const click = (second: number, row = 0) => { fireEvent.pointerDown(canvas(), point(second, row)); fireEvent.pointerUp(canvas(), point(second, row)); };
const drag = (from: number, to: number) => { fireEvent.pointerDown(canvas(), point(from)); fireEvent.pointerMove(canvas(), point(to)); fireEvent.pointerUp(canvas(), point(to)); };

describe('choosing a bar', () => {
  it('names every row the bar is on, with its time and colour', () => {
    const onSelectBar = vi.fn(); shown({ onSelectBar, describeBar: id => `about ${id}` });
    click(60);
    expect(onSelectBar).toHaveBeenCalledWith('b');
    expect(summary()).toContain('Row 0, Row 2 · '); expect(summary()).toContain(' · 40초 · Late'); expect(summary()).toContain('about b');
    click(120);
    expect(onSelectBar).toHaveBeenLastCalledWith(null); expect(summary()).toBe('선택 없음');
  });
  it('leaves the choice to a screen that holds it', () => {
    const onSelectBar = vi.fn(); shown({ selectedBarId: 'c', onSelectBar });
    click(60);
    expect(onSelectBar).toHaveBeenCalledWith('b'); expect(summary()).toContain('Row 1 · ');
  });
  it('goes by keyboard: arrows move, Enter chooses, Escape clears', () => {
    const onSelectBar = vi.fn(); shown({ onSelectBar }); const status = () => screen.getByRole('status').textContent;
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); expect(status()).toContain('Row 0 · '); expect(status()).toContain('Rest');
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); expect(status()).toContain('Late');
    fireEvent.keyDown(region(), { key: 'Enter' }); expect(onSelectBar).toHaveBeenLastCalledWith('b');
    fireEvent.keyDown(region(), { key: 'Escape' }); expect(onSelectBar).toHaveBeenLastCalledWith(null); expect(status()).toBe('');
  });
});

describe('the time range', () => {
  it('follows the drag, can be zoomed to and cleared', () => {
    const onRangeChange = vi.fn(), view = new TimelineViewStore(); shown({ onRangeChange, view });
    drag(100, 300);
    expect(onRangeChange).toHaveBeenLastCalledWith([100 * S, 300 * S]); expect(summary()).toContain('3분 20초');
    fireEvent.click(screen.getByRole('button', { name: '선택 구간 확대' })); flush();
    expect(view.get().time).toEqual([100 * S, 300 * S]);
    fireEvent.click(screen.getByRole('button', { name: '구간 지우기' }));
    expect(onRangeChange).toHaveBeenLastCalledWith(null); expect(summary()).toBe('선택 없음');
  });
  it('is left alone by Escape once it is finished, and given back when Escape ends the drag', () => {
    const onRangeChange = vi.fn(); shown({ onRangeChange });
    drag(100, 300);
    fireEvent.pointerDown(canvas(), point(20)); fireEvent.pointerMove(canvas(), point(60));
    expect(onRangeChange).toHaveBeenLastCalledWith([20 * S, 60 * S]);
    fireEvent.keyDown(region(), { key: 'Escape' });
    expect(onRangeChange).toHaveBeenLastCalledWith([100 * S, 300 * S]);
    const calls = onRangeChange.mock.calls.length, outside = vi.fn(); document.addEventListener('keydown', outside);
    fireEvent.keyDown(region(), { key: 'Escape' }); document.removeEventListener('keydown', outside);
    expect(onRangeChange).toHaveBeenCalledTimes(calls); expect(summary()).toContain('3분 20초');
    expect(outside).toHaveBeenCalledTimes(1);
  });
});

describe('the menu of a bar', () => {
  it('opens for the bar under the pointer, and nowhere else', () => {
    const onBarMenu = vi.fn(); shown({ onBarMenu });
    expect(fireEvent.contextMenu(canvas(), point(60))).toBe(false);
    expect(onBarMenu).toHaveBeenCalledWith('b', { x: GUTTER + 60, y: 12 });
    expect(fireEvent.contextMenu(canvas(), point(120))).toBe(true); expect(onBarMenu).toHaveBeenCalledTimes(1);
  });
  it('opens with the menu key at the bar the keyboard is at', () => {
    const onBarMenu = vi.fn(); shown({ onBarMenu });
    expect(fireEvent.contextMenu(region())).toBe(true); expect(onBarMenu).not.toHaveBeenCalled();
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); flush();
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledWith('a', { x: GUTTER + 10 + 4, y: 12 });
  });
  it('ends a drag that is under way', () => {
    const onRangeChange = vi.fn(); shown({ onRangeChange });
    fireEvent.pointerDown(canvas(), point(20)); fireEvent.pointerMove(canvas(), point(60)); fireEvent.contextMenu(canvas(), point(60));
    expect(onRangeChange).toHaveBeenLastCalledWith(null);
  });
});

describe('the view', () => {
  it('goes to all rows and back to the height made by hand', () => {
    const view = new TimelineViewStore(); shown({ view }); const all = screen.getByRole('button', { name: '모든 행 보기' });
    fireEvent.keyDown(region(), { key: 'ArrowDown', altKey: true }); flush();
    const byHand = view.get().rowHeight; expect(byHand).toBeLessThan(24);
    fireEvent.click(all); flush(); expect(all.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(all); flush(); expect(all.getAttribute('aria-pressed')).toBe('false'); expect(view.get().rowHeight).toBe(byHand);
  });
  it('stays when rows, colours or chunks change, and starts again with another query', () => {
    const view = new TimelineViewStore(), { rerender } = shown({ view });
    view.set({ time: [100 * S, 200 * S] }); flush();
    rerender(tree({ view, rows: { ...rows, rows: [...rows.rows].reverse() }, paint: { ...paint }, data: { ...data } })); flush();
    expect(view.get().time).toEqual([100 * S, 200 * S]);
    rerender(tree({ view, data: { ...data, revision: 'two' } })); flush();
    expect(view.get().time).toEqual([0, 424 * S]);
  });
  it('says who moved it, from where to where: a held key is one move, a scroll or another place of the keyboard none', () => {
    const view = new TimelineViewStore(), moves: string[] = [], { rerender } = shown({ view });
    view.onMove(({ phase, by, state: { time, rowHeight } }) => { moves.push(`${phase} ${by} ${time ? Math.round((time[1] - time[0]) / S) : 'all'} ${rowHeight === 'all' ? rowHeight : Math.round(rowHeight)}`); });
    const said = () => moves.splice(0);
    fireEvent.click(screen.getByRole('button', { name: '확대' })); expect(said()).toEqual(['start person 424 24', 'end person 339 24']); flush();
    view.set({ time: [0, 100 * S] }); expect(said()).toEqual(['start code 339 24', 'end code 100 24']); flush();
    view.set({ rowHeight: 12 }, { by: 'person' }); expect(said()).toEqual(['start person 100 24', 'end person 100 12']); flush();
    for (let i = 0; i < 3; i++) fireEvent.keyDown(region(), { key: 'ArrowUp', altKey: true }); expect(said()).toEqual(['start person 100 12']);
    fireEvent.keyUp(region(), { key: 'ArrowUp' }); expect(said()).toEqual(['end person 100 18']); flush();
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); flush(); drag(20, 60); expect(said()).toEqual([]);
    rerender(tree({ view, data: { ...data, revision: 'two' } })); expect(said()).toEqual([]); expect(view.get()).toMatchObject({ time: [0, 424 * S], rowHeight: 24 });
  });
  it('moves to another holder of the view', () => {
    const first = new TimelineViewStore(), second = new TimelineViewStore({ time: [100 * S, 200 * S] }), { rerender } = shown({ view: first });
    rerender(tree({ view: second })); flush();
    expect(first.revealBar('a')).toBe(false); expect(second.revealBar('a')).toBe(true); expect(second.get().time?.[1]).not.toBe(424 * S);
  });
});

it('takes a held key as one move, whatever other key is let go meanwhile', () => {
  const view = new TimelineViewStore(), moves: string[] = []; shown({ view }); view.onMove(({ phase }) => { moves.push(phase); });
  fireEvent.keyDown(region(), { key: '-', code: 'Minus' }); fireEvent.keyDown(region(), { key: 'a', code: 'KeyA' }); fireEvent.keyUp(region(), { key: 'a', code: 'KeyA' });
  fireEvent.keyDown(region(), { key: '-', code: 'Minus' }); expect(moves).toEqual(['start']);
  fireEvent.keyUp(region(), { key: '-', code: 'Minus' }); expect(moves).toEqual(['start', 'end']);
  fireEvent.keyDown(region(), { key: '-', code: 'Minus' }); fireEvent.blur(region()); expect(moves).toEqual(['start', 'end', 'start', 'end']);
  // Another key that moves the view is another move, and the first one, let go later, does not end it.
  moves.length = 0; fireEvent.keyDown(region(), { key: '-', code: 'Minus' }); fireEvent.keyDown(region(), { key: '=', code: 'Equal' }); expect(moves).toEqual(['start', 'end', 'start']);
  fireEvent.keyUp(region(), { key: '-', code: 'Minus' }); expect(moves).toHaveLength(3); fireEvent.keyUp(region(), { key: '=', code: 'Equal' }); expect(moves).toEqual(['start', 'end', 'start', 'end']);
});

it('widens the view when the screen asks for a longer shortest time', () => {
  const view = new TimelineViewStore({ time: [100 * S, 110 * S] }), { rerender } = shown({ view, leastSpan: 1 });
  rerender(tree({ view, leastSpan: 50 * S })); flush(); expect(view.get().time).toEqual([80 * S, 130 * S]);
});

it('gives a colour past the 255th one name and one colour everywhere', () => {
  const palette = Array.from({ length: 256 }, (_, i) => ({ colorToken: i === 255 ? 'chart-series-1' as const : 'chart-remainder' as const, label: `c${i}`, emphasis: false }));
  shown({ paint: { palette, colorOf: new Map([['k', Uint8Array.of(255, 0, 0)]]) } }); click(20);
  expect(summary()).toContain('c254'); expect(within(region()).queryByText('c255')).toBeNull();
});

describe('gestures the screen gives', () => {
  const axis = () => { const found = region().querySelector('canvas[aria-hidden]'); if (!(found instanceof HTMLCanvasElement)) throw new Error('no axis'); return found; };
  const pull = (on: HTMLElement, from: { clientX: number; clientY: number }, byX: number, byY: number) => {
    fireEvent.pointerDown(on, { ...from, pointerId: 1, button: 0 }); fireEvent.pointerMove(on, { clientX: from.clientX + byX, clientY: from.clientY + byY, pointerId: 1 }); fireEvent.pointerUp(on, { clientX: from.clientX + byX, clientY: from.clientY + byY, pointerId: 1 }); flush();
  };
  it('zooms by the axis and by the names, and keeps its own where the screen says nothing', () => {
    const view = new TimelineViewStore(), onRangeChange = vi.fn(), gestureOf: TimelineProps['gestureOf'] = (event, part) => event.type === 'wheel' || part === 'plot' ? undefined : part === 'axis' ? 'time.zoom' : 'rows.zoom';
    shown({ view, onRangeChange, gestureOf });
    pull(axis(), { clientX: GUTTER + 100, clientY: 5 }, 50, 0); expect(view.get().time?.[1]).toBeLessThan(424 * S); expect(view.get().rowHeight).toBe(24);
    const { time } = view.get(); pull(canvas(), { clientX: 20, clientY: 12 }, 0, 40); expect(view.get().rowHeight).toBeCloseTo(24 * Math.exp(0.4)); expect(view.get().time).toEqual(time);
    expect(onRangeChange).not.toHaveBeenCalled(); drag(100, 300); expect(onRangeChange).toHaveBeenCalled();
  });
  it('zooms by the wheel over the names as over the bars, unless the screen gives it back', () => {
    const view = new TimelineViewStore(), { rerender } = shown({ view }), turn = () => fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: -80, clientX: 20, clientY: 12 });
    expect(turn()).toBe(false); flush(); const { time } = view.get(); expect(time?.[1]).toBeLessThan(424 * S);
    rerender(tree({ view, gestureOf: () => null })); expect(turn()).toBe(true); flush(); expect(view.get().time).toEqual(time);
  });
  it('leaves the axis and the names alone without them, and an event the screen gives back to the page', () => {
    const view = new TimelineViewStore(), onRangeChange = vi.fn(), { rerender } = shown({ view, onRangeChange }), before = view.get();
    pull(axis(), { clientX: GUTTER + 100, clientY: 5 }, 50, 0); pull(canvas(), { clientX: 20, clientY: 12 }, 0, 40); expect(view.get()).toEqual(before);
    rerender(tree({ view, onRangeChange, gestureOf: () => null })); drag(100, 300); expect(onRangeChange).not.toHaveBeenCalled();
  });
});

describe('the end of a drag', () => {
  it('does not give the range of one query to the next', () => {
    const first = vi.fn(), second = vi.fn(), view = new TimelineViewStore(), moves = vi.fn(), { rerender } = shown({ view, range: [100 * S, 200 * S], onRangeChange: first });
    view.onMove(moves);
    fireEvent.pointerDown(canvas(), point(20)); fireEvent.pointerMove(canvas(), point(60)); first.mockClear();
    rerender(tree({ view, data: { ...data, revision: 'two' }, range: null, onRangeChange: second })); flush();
    fireEvent.pointerMove(canvas(), point(90)); fireEvent.pointerUp(canvas(), point(90));
    expect(first).not.toHaveBeenCalled(); expect(second).not.toHaveBeenCalled(); expect(moves).not.toHaveBeenCalled();
  });
  it('says nothing when the timeline goes away, and ends a move where it stood', () => {
    const onRangeChange = vi.fn(), view = new TimelineViewStore(), moves: string[] = [], { unmount } = shown({ view, onRangeChange });
    fireEvent.pointerDown(canvas(), point(20)); fireEvent.pointerMove(canvas(), point(60)); onRangeChange.mockClear(); unmount(); expect(onRangeChange).not.toHaveBeenCalled();
    view.onMove(({ phase, state }) => { moves.push(`${phase} ${state.time?.map(Math.round).join('-') ?? ''}`); });
    const again = shown({ view, onRangeChange }); fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: -80, clientX: GUTTER }); again.unmount();
    expect(moves).toHaveLength(2); expect(moves[1]).toMatch(/^end 0-/); expect(moves[1]).not.toBe(moves[0]?.replace('start', 'end'));
  });
  it.each([['range', false], ['view', true]])('comes with another button, which gives the %s back', (_, shiftKey) => {
    const onRangeChange = vi.fn(), view = new TimelineViewStore({ time: [100 * S, 200 * S] }); shown({ view, range: [120 * S, 140 * S], onRangeChange });
    fireEvent.pointerDown(canvas(), { ...point(100), buttons: 1, shiftKey }); fireEvent.pointerMove(canvas(), { ...point(160), buttons: 1, shiftKey }); fireEvent.pointerMove(canvas(), { ...point(170), buttons: 5, shiftKey }); flush();
    expect(view.get().time).toEqual([100 * S, 200 * S]); if (!shiftKey) expect(onRangeChange).toHaveBeenLastCalledWith([120 * S, 140 * S]);
    const calls = onRangeChange.mock.calls.length; fireEvent.pointerMove(canvas(), { ...point(300), buttons: 5, shiftKey }); fireEvent.pointerUp(canvas(), { ...point(300), shiftKey }); flush();
    expect(onRangeChange).toHaveBeenCalledTimes(calls); expect(view.get().time).toEqual([100 * S, 200 * S]);
  });
  it('is not the key let go before the button', () => {
    const view = new TimelineViewStore({ time: [100 * S, 200 * S] }), moves: string[] = []; shown({ view }); view.onMove(({ phase, state }) => { moves.push(`${phase} ${Math.round((state.time?.[0] ?? 0) / S)}`); });
    fireEvent.pointerDown(canvas(), { ...point(212), shiftKey: true }); fireEvent.pointerMove(canvas(), { ...point(170), shiftKey: true }); fireEvent.keyUp(region(), { key: 'Shift' });
    expect(moves).toEqual(['start 100']);
    fireEvent.pointerMove(canvas(), point(0)); fireEvent.pointerUp(canvas(), point(0)); expect(moves).toEqual(['start 100', 'end 150']);
  });
});

describe('what stays', () => {
  it('a view set just before the timeline goes away', () => {
    const view = new TimelineViewStore(), { unmount } = shown({ view }); view.set({ time: [100 * S, 200 * S] }); unmount();
    expect(view.get().time).toEqual([100 * S, 200 * S]);
    const frames = vi.fn(); view.subscribe(frames, { when: 'frame' }); shown({ view }); expect(view.get().time).toEqual([100 * S, 200 * S]); expect(frames).toHaveBeenCalledTimes(1);
  });
  it('the place of the keyboard, by the ids of its bar and its row', () => {
    const { rerender } = shown(), status = () => screen.getByRole('status').textContent;
    fireEvent.keyDown(region(), { key: 'End' }); fireEvent.keyDown(region(), { key: 'End' }); expect(status()).toContain('Row 0 · '); expect(status()).toContain('Late');
    // Bar b is on the first and the last row, which change places.
    const [r0, r1, r2] = rows.rows; if (!r0 || !r1 || !r2) throw new Error('rows'); const placed = (...row: number[]) => new Map([['k', { bar: Uint32Array.of(0, 1, 1, 2), row: Uint32Array.from(row) }]]), log = () => itemAt([...logs.entries()].filter(([of]) => of === region().querySelector('canvas.pointer-events-none')), 0)[1];
    log().length = 0; rerender(tree({ rows: { rows: [r2, r1, r0], placements: placed(2, 2, 0, 1) } })); flush();
    expect(status()).toContain('Row 0 · '); const outlined = log().filter(op => op[0] === 'strokeRect').map(op => Number(op[2])); // Its row is the last one now, and still the top one in sight.
    expect(outlined).toEqual([2]); expect(region().querySelector('.overflow-y-auto')?.scrollTop).toBe(48);
    rerender(tree({ rows: { rows: [r2, r1, { ...r0, label: 'Renamed' }], placements: placed(2, 2, 0, 1) } })); flush(); expect(status()).toContain('Renamed · ');
    rerender(tree({ rows: { rows: [r2, r1, r0], placements: placed(2, TIMELINE_NO_ROW, TIMELINE_NO_ROW, 1) } })); flush(); expect(status()).toBe('');
  });
  it('the row at the top, when the timeline goes away before the frame that would show it', () => {
    const many: TimelineRows = { rows: Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, label: `Row ${i}` })), placements: new Map([['k', { row: Uint32Array.of(0, 1, 2) }]]) };
    const view = new TimelineViewStore(), { unmount } = shown({ view, rows: many });
    fireEvent.wheel(canvas(), { ctrlKey: true, shiftKey: true, deltaY: -100, clientX: GUTTER + 100, clientY: 200 });
    const box = region().querySelector('.overflow-y-auto'), top = Math.floor((box?.scrollTop ?? 0) / (24 * 1.15)); expect(top).toBeGreaterThan(0);
    unmount(); expect(view.get().topRowId).toBe(`n${top}`);
    const again = shown({ view, rows: many }), scrolled = region().querySelector('.overflow-y-auto'); if (scrolled) scrolled.scrollTop = 20 * 24 * 1.15 + 1;
    again.unmount(); expect(view.get().topRowId).toBe('n20');
  });
  it.each([['on screen', false], ['away', true]])('no settled view of a query that another one replaced while the timeline was %s', (_, away) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), settled: unknown[] = []; view.subscribe(({ time }) => { settled.push(time); }, { when: 'settled' });
      const { rerender, unmount } = shown({ view }), next = { view, data: { ...data, revision: 'two', domain: [0, 300 * S] as [number, number] } }; vi.advanceTimersByTime(140);
      if (away) { unmount(); render(tree(next)); } else rerender(tree(next));
      vi.advanceTimersByTime(20); expect(settled).toEqual([]); flush(); vi.advanceTimersByTime(200); expect(settled).toEqual([[0, 300 * S]]);
    } finally { vi.useRealTimers(); }
  });
  it('the news of the first view of another query, also when it is the same view', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), told: string[] = []; view.subscribe(() => { told.push('frame'); }, { when: 'frame' }); view.subscribe(() => { told.push('settled'); }, { when: 'settled' });
      const { rerender } = shown({ view }), before = view.get(); vi.advanceTimersByTime(140); told.length = 0;
      rerender(tree({ view, data: { ...data, revision: 'two' } })); vi.advanceTimersByTime(20); expect(told).toEqual([]);
      flush(); expect(told).toEqual(['frame']); vi.advanceTimersByTime(200); expect(told).toEqual(['frame', 'settled']); expect(view.get()).toEqual(before);
    } finally { vi.useRealTimers(); }
  });
  it('the settled view, when another one was set and never drawn', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const view = new TimelineViewStore(), frame: unknown[] = [], settled: unknown[] = []; view.subscribe(({ time }) => { frame.push(time); }, { when: 'frame' }); view.subscribe(({ time }) => { settled.push(time); }, { when: 'settled' });
      const { unmount } = shown({ view }); vi.advanceTimersByTime(100); view.set({ time: [100 * S, 200 * S] }); unmount(); vi.advanceTimersByTime(500);
      expect(settled).toEqual(frame); expect(settled).toHaveLength(1);
      shown({ view }); vi.advanceTimersByTime(500); expect(settled.at(-1)).toEqual([100 * S, 200 * S]);
    } finally { vi.useRealTimers(); }
  });
  it('the focus, on the timeline, when the button that clears the range goes with it', () => {
    shown(); drag(100, 300); const clear = screen.getByRole('button', { name: '구간 지우기' }); clear.focus(); fireEvent.click(clear);
    expect(document.activeElement).toBe(region());
  });
});

describe('time without bars', () => {
  const part: TimelineChunk = { ...chunk, to: 100 * S, start: Float64Array.of(10 * S, 50 * S), end: Float64Array.of(40 * S, 90 * S) };
  const partial: TimelineData = { ...data, chunks: [part], failed: [{ from: 200 * S, to: 300 * S }], gaps: [{ from: 92 * S, to: 98 * S }] };
  const placed: TimelineRows = { ...rows, placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) };
  it('says on hover which of the four it is', () => {
    shown({ data: partial, rows: placed });
    const over = (second: number) => { fireEvent.pointerMove(canvas(), point(second)); return screen.queryByRole('tooltip')?.textContent ?? ''; };
    expect(over(45)).toBe(''); expect(over(95)).toContain('데이터 없음 · '); expect(over(150)).toContain('불러오는 중 · '); expect(over(250)).toContain('읽지 못함 · ');
  });
  it('says and shows the later of two at one place: no data over a time still loading', () => {
    shown({ data: { ...partial, gaps: [{ from: 120 * S, to: 140 * S }] }, rows: placed });
    const over = (second: number) => { fireEvent.pointerMove(canvas(), point(second)); return screen.queryByRole('tooltip')?.textContent ?? ''; };
    expect(over(130)).toContain('데이터 없음 · '); expect(over(150)).toContain('불러오는 중 · ');
  });
  // Each alone, so no look stands in for another.
  const whole = { from: 100 * S, to: 424 * S }, filled: TimelineChunk = { ...part, key: 'l', from: 100 * S, to: 424 * S, start: new Float64Array(), end: new Float64Array() };
  const both: TimelineRows = { ...rows, placements: new Map([...placed.placements, ['l', { row: new Uint32Array() }]]) };
  it.each([
    ['불러오는 중', { ...data, chunks: [part] }, { dots: true, lines: false, frame: false }],
    ['읽지 못함', { ...data, chunks: [part], failed: [whole] }, { dots: false, lines: false, frame: true }],
    ['데이터 없음', { ...data, chunks: [part, filled], gaps: [whole] }, { dots: false, lines: true, frame: false }],
  ])('draws «%s» in its own way without its colour, and names it in the legend', (name, of, look) => {
    shown({ data: of, rows: both });
    const drawn = itemAt([...logs.entries()].filter(([on]) => on === canvas()), 0)[1], sheets = [...logs.entries()].filter(([on]) => !on.isConnected).map(([, ops]) => ops);
    const has = (ops: Op[], what: string, least: number) => ops.filter(op => op[0] === what).length > least;
    expect({ dots: sheets.some(ops => has(ops, 'rect', 100)), lines: sheets.some(ops => has(ops, 'moveTo', 10)), frame: has(drawn, 'setLineDash', 0) }).toEqual(look);
    const names = ['불러오는 중', '읽지 못함', '데이터 없음'];
    expect(names.filter(each => within(region()).queryAllByText(each).length > 0)).toEqual([name]);
  });
  it('writes its name only where nothing is drawn over it', () => {
    const texts = (gaps: TimelineData['gaps']) => { logs.clear(); shown({ data: { ...data, chunks: [part], ...(gaps && { gaps }) }, rows: placed }); const found = itemAt([...logs.entries()].filter(([on]) => on === canvas()), 0)[1].filter(op => op[0] === 'fillText' && op[1] === '불러오는 중').map(op => Number(op[2])); cleanup(); return found; };
    // The time that loads is 100 to 424 and its middle 262.
    const [free] = texts([]); expect(free).toBeGreaterThan(GUTTER + 200);
    const [beside] = texts([{ from: 240 * S, to: 290 * S }]); expect(beside).toBeDefined(); expect(Math.abs((beside ?? 0) - (free ?? 0))).toBeGreaterThan(50);
    expect(texts([{ from: 105 * S, to: 420 * S }])).toEqual([]);
    // The first of two leaves the right side the wider one, and the second takes it.
    const [left] = texts([{ from: 230 * S, to: 240 * S }, { from: 240 * S, to: 424 * S }]); expect(left).toBeDefined(); expect(left).toBeLessThan(GUTTER + 230);
  });
  // The lowest plot there is, 24 px, and the default one.
  it.each([[64, 24], [360, 320]])('shows a dot in every place it can be, however narrow, at a height of %i', (height, plot) => {
    shown({ data: { ...data, chunks: [part] }, rows: both, height }); const dots = [...logs.entries()].filter(([on]) => !on.isConnected).flatMap(([, ops]) => ops.filter(op => op[0] === 'rect' && Number(op[2]) + Number(op[4]) <= plot));
    const empty = Array.from({ length: 400 }, (_, x) => x / 2).filter(x => !dots.some(([, left, , width]) => Number(left) <= x && Number(left) + Number(width) >= x + 0.5));
    expect(dots.length).toBeGreaterThan(100); expect(empty).toEqual([]);
  });
  it('is in the table with the bars, by start', () => {
    shown({ data: { ...partial, gaps: [{ from: 92 * S, to: 98 * S, rowIds: ['r1', 'r2'] }] }, rows: placed });
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const lines = within(screen.getByRole('table')).getAllByRole('row').slice(1).map(row => row.textContent ?? '');
    expect(lines.map(line => /Rest|Late|데이터 없음|불러오는 중|읽지 못함/.exec(line)?.[0])).toEqual(['Rest', 'Late', '데이터 없음', '불러오는 중', '읽지 못함', '불러오는 중']);
    expect(lines[2]).toContain('Row 1, Row 2'); expect(lines[3]).toContain('모든 행');
  });
  it('is not called no data where it could not be read', () => {
    shown({ data: { ...data, chunks: [], failed: [{ from: 0, to: 424 * S }] }, rows: { rows: [], placements: new Map() } });
    expect(region().textContent).toContain('읽지 못함'); expect(region().textContent).not.toContain('데이터 없음');
  });
});

it('lists each bar once as a table, however many rows it is on', () => {
  shown(); fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const lines = within(screen.getByRole('table')).getAllByRole('row').slice(1).map(row => row.textContent);
  expect(lines).toHaveLength(3); expect(lines[1]).toContain('Row 0, Row 2');
});

it('tells two bars of one second apart, and gives a long range without the milliseconds a drag ends at', () => {
  const near: TimelineChunk = { ...chunk, start: Float64Array.of(10 * S + 5, 10 * S + 250, 200 * S), end: Float64Array.of(10 * S + 200, 10 * S + 900, 300 * S) };
  shown({ data: { ...data, chunks: [near] }, range: [100 * S + 123, 300 * S + 456] });
  expect(summary()).not.toContain('.123'); cleanup();
  shown({ data: { ...data, chunks: [near] }, range: [100 * S + 123, 101 * S] }); expect(summary()).toContain('.123');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = screen.getByRole('table').textContent; expect(table).toContain('10.005'); expect(table).toContain('10.250');
});

it('gives the whole name of a row to a screen reader', () => {
  shown(); expect(region().textContent).toContain('Row 0');
});
it('keeps its frame where a canvas cannot be drawn on', () => {
  vi.stubGlobal('ResizeObserver', undefined); vi.spyOn(console, 'error').mockImplementation(() => {});
  render(tree()); expect(region().textContent).toContain('차트를 그릴 수 없습니다');
});

it('draws the lines over missing data anew in another theme', async () => {
  shown({ data: { ...data, gaps: [{ from: 100 * S, to: 150 * S }] } }); const before = logs.size;
  act(() => { fireEvent.wheel(canvas(), { ctrlKey: true, deltaY: -80, clientX: GUTTER + 120 }); }); flush(); expect(logs.size).toBe(before);
  document.documentElement.dataset.theme = 'violet'; await act(async () => { await Promise.resolve(); }); flush();
  delete document.documentElement.dataset.theme;
  expect(logs.size).toBe(before + 1);
});

it('reads the colours anew when a part of the theme is scoped', async () => {
  shown({ data: { ...data, gaps: [{ from: 100 * S, to: 150 * S }] } }); const before = logs.size;
  document.documentElement.dataset.themeScope = 'charts'; await act(async () => { await Promise.resolve(); }); flush();
  delete document.documentElement.dataset.themeScope;
  expect(logs.size).toBe(before + 1);
});

it('writes the axis anew, and not the rows, when the screen writes its ticks in another way', () => {
  const { rerender } = shown({ formatTick: () => 'before' }), axis = region().querySelector('canvas[aria-hidden]');
  const ops = (on: Element | null) => itemAt([...logs.entries()].filter(([of]) => of === on), 0)[1];
  ops(axis).length = 0; ops(canvas()).length = 0;
  rerender(tree({ formatTick: () => 'after' })); flush();
  expect(ops(axis).some(op => op[0] === 'fillText' && op[1] === 'after')).toBe(true); expect(ops(canvas())).toHaveLength(0);
});

it('shows the colours of the bars in the legend', () => {
  shown(); const samples = [...region().querySelectorAll('[data-legend-sample="rect"]')].map(sample => sample.getAttribute('style'));
  expect(samples).toHaveLength(2); expect(samples[1]).toContain('var(--chart-series-1)');
});
it('says the day of a bar and of the range once, and never breaks a day over two lines', () => {
  shown({ selectedBarId: 'b', range: [100 * S, 300 * S] }); expect(summary()).toContain('1970-01-01 00:01:40 – 00:05:00'); expect(summary()).toContain('1970-01-01 00:00:50 – 00:01:30');
  fireEvent.pointerMove(canvas(), point(60)); const days = [...screen.getByRole('tooltip').querySelectorAll('.whitespace-nowrap')].map(day => day.textContent);
  expect(screen.getByRole('tooltip').textContent).toContain('1970-01-01 00:00:50 – 00:01:30'); expect(days).toEqual(['1970-01-01']);
});
it('gives a long range to the second it is in, also before 1970, and keeps a long year whole', () => {
  shown({ range: [-0.25, 60_000] }); expect(summary()).toContain('1970-01-01 00:00:00 – 00:01:00'); cleanup();
  const far = Date.UTC(10_000, 0, 1); shown({ range: [far, far + 90_000] });
  expect(summary()).toContain('+010000-01-01 00:00:00 – 00:01:30'); expect(screen.getByRole('region', { name: '선택 요약' }).querySelector('.whitespace-nowrap')?.textContent).toBe('+010000-01-01');
});
