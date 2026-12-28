import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { itemAt } from '../../itemAt';
import { Timeline, type TimelineProps } from '../Timeline';
import { TimelineViewStore } from '../timeline/timelineView';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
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
const paint: TimelinePaint = { palette: [{ colorToken: 'chart-remainder', label: 'Rest' }, { colorToken: 'chart-series-1', label: 'Late' }], colorOf: new Map([['k', Uint8Array.of(0, 1, 0)]]) };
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
    rerender(tree({ view, data: { ...data, revision: 'two' } })); expect(said()).toEqual(['start code 100 18', 'end code 424 24']);
  });
  it('moves to another holder of the view', () => {
    const first = new TimelineViewStore(), second = new TimelineViewStore({ time: [100 * S, 200 * S] }), { rerender } = shown({ view: first });
    rerender(tree({ view: second })); flush();
    expect(first.revealBar('a')).toBe(false); expect(second.revealBar('a')).toBe(true); expect(second.get().time?.[1]).not.toBe(424 * S);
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
  it('is drawn in four ways that differ without their colours', () => {
    shown({ data: partial, rows: placed }); const ops = itemAt([...logs.entries()].filter(([of]) => of === canvas()), 0)[1].map(op => op.join('|'));
    expect(ops.some(op => op.startsWith('setLineDash|'))).toBe(true);
    const legend = region().textContent; expect(legend).toContain('데이터 없음'); expect(legend).toContain('읽지 못함');
  });
});

it('lists each bar once as a table, however many rows it is on', () => {
  shown(); fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const lines = within(screen.getByRole('table')).getAllByRole('row').slice(1).map(row => row.textContent);
  expect(lines).toHaveLength(3); expect(lines[1]).toContain('Row 0, Row 2');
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
