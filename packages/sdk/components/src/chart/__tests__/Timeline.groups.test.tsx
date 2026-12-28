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
    const ops = logs.get(this) ?? []; logs.set(this, ops);
    return new Proxy(recordingContext(ops) as object, {
      get: (target, key) => key === 'putImageData' ? () => {} : key === 'drawImage' ? (_: unknown, ...at: number[]) => { ops.push(['drawImage', ...at] as Op); } : key === 'getImageData' ? () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }) : Reflect.get(target, key) as unknown,
      set: (target, key, value) => Reflect.set(target, key, value),
    }) as never;
  } as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// A second is a pixel: the plot is 424 px wide.
const S = 1000, GUTTER = 176, chunk: TimelineChunk = {
  key: 'k', from: 0, to: 424 * S, carried: 0, start: Float64Array.of(10 * S, 50 * S, 60 * S, 200 * S), end: Float64Array.of(40 * S, 90 * S, 80 * S, 300 * S), barId: i => itemAt(['a', 'b', 'c', 'd'], i),
};
const data: TimelineData = { revision: 'one', domain: [0, 424 * S], chunks: [chunk] };
const paint: TimelinePaint = { palette: [{ colorToken: 'chart-remainder', label: 'Rest' }, { colorToken: 'chart-series-1', label: 'Late' }], colorOf: new Map([['k', Uint8Array.of(0, 1, 0, 0)]]) };
// PM holds a on PM1, b on PM1 and PM2, c on PM2. LL holds b on LL1 and d on LL2.
const plain: TimelineRows = {
  rows: [{ id: 'pm1', label: 'PM1', group: 'pm' }, { id: 'pm2', label: 'PM2', group: 'pm' }, { id: 'll1', label: 'LL1', group: 'll' }, { id: 'll2', label: 'LL2', group: 'll' }, { id: 'vtm1', label: 'VTM1' }],
  placements: new Map([['k', { bar: Uint32Array.of(0, 1, 1, 1, 2, 3), row: Uint32Array.of(0, 0, 1, 2, 1, 3) }]]),
};
const tree = (extra: Partial<TimelineProps> = {}) => <I18nProvider><Timeline ariaLabel="Bars" data={data} rows={plain} paint={paint} {...extra} /></I18nProvider>;
const shown = (extra?: Partial<TimelineProps>) => { const result = render(tree(extra)); flush(); return result; };
const canvas = () => screen.getByRole('img'), region = () => screen.getByRole('region', { name: 'Bars' });
const point = (second: number, row = 0) => ({ clientX: GUTTER + second, clientY: row * 24 + 12, pointerId: 1, button: 0 });
const tableLines = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map(row => row.textContent);

describe('without groups', () => {
  it('draws, names and lists as it always did, a row keeping its `group`', () => {
    shown({ data: { ...data, gaps: [{ from: 350 * S, to: 400 * S, rowIds: ['pm1'] }] }, selectedBarId: 'b' });
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    fireEvent.pointerMove(canvas(), point(60, 1));
    expect({
      rows: logs.get(canvas() as HTMLCanvasElement)?.map(op => op.join(' ')),
      names: region().querySelector('.pointer-events-none.overflow-hidden')?.innerHTML,
      contexts: logs.size, table: tableLines(), tooltip: screen.getByRole('tooltip').textContent, summary: screen.getByRole('region', { name: '선택 요약' }).textContent, buttons: within(region()).getAllByRole('button').map(button => button.getAttribute('aria-label')),
    }).toMatchSnapshot();
  });
});

const grouped: TimelineRows = { ...plain, groups: [{ id: 'pm', label: 'PM' }, { id: 'll', label: 'LL' }] };
const button = (name: 'PM' | 'LL') => screen.getByRole('button', { name: new RegExp(`^${name} 그룹`) });
const press = (name: 'PM' | 'LL') => { fireEvent.click(button(name)); flush(); };
const scroller = () => { const found = region().querySelector('.overflow-y-auto'); if (!(found instanceof HTMLElement)) throw new Error('no rows'); return found; };
const scrollTo = (top: number) => { scroller().scrollTop = top; fireEvent.scroll(scroller()); flush(); };
const ops = (on: Element | null) => itemAt([...logs.entries()].filter(([of]) => of === on), 0)[1];
const overlayOps = () => ops(region().querySelector('canvas.pointer-events-none'));
const outlines = () => overlayOps().filter(op => op[0] === 'strokeRect').map(op => Math.floor(Number(op[2]) / 24));
const status = () => screen.getByRole('status').textContent;
/** The headings and the names in sight, by where they stand. */
const names = () => [...region().querySelectorAll<HTMLElement>('.pointer-events-none .absolute.left-0.px-2')].filter(label => !label.hidden)
  .map(label => ({ top: parseFloat(label.style.top), high: parseFloat(label.style.height), name: label.querySelector('.sr-only')?.textContent ?? '', heading: label.querySelector('button') !== null })).sort((a, b) => a.top - b.top);
/** Many rows in groups of `size`, one bar on each of the first three. */
const many = (count: number, size: number): TimelineRows => ({
  rows: Array.from({ length: count }, (_, i) => ({ id: `n${i}`, label: `Row ${i}`, group: `g${Math.floor(i / size)}` })), groups: Array.from({ length: Math.ceil(count / size) }, (_, i) => ({ id: `g${i}`, label: `Group ${i}` })),
  placements: new Map([['k', { row: Uint32Array.of(0, 1, 2, 3) }]]),
});

describe('the heading of a group', () => {
  it('is a row with a button, the name and the row count, and folds to that row', () => {
    shown({ rows: grouped });
    expect(names().map(({ name }) => name)).toEqual(['PM', 'PM1', 'PM2', 'LL', 'LL1', 'LL2', 'VTM1']); expect(names().every(({ high }) => high === 24)).toBe(true);
    expect(button('PM').parentElement?.textContent).toContain('2행'); expect(button('PM').getAttribute('aria-expanded')).toBe('true');
    press('PM');
    expect(names().map(({ name }) => name)).toEqual(['PM', 'LL', 'LL1', 'LL2', 'VTM1']); expect(button('PM').getAttribute('aria-expanded')).toBe('false'); expect(button('PM').getAttribute('aria-label')).toBe('PM 그룹 펼치기');
    press('PM'); expect(names()).toHaveLength(7);
  });
  it('is not drawn for broken groups, with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), broken = { ...grouped, groups: [{ id: 'pm', label: 'PM' }] }, { rerender } = shown({ rows: broken });
    rerender(tree({ rows: { ...broken } })); flush();
    expect(names().map(({ name }) => name)).toEqual(['PM1', 'PM2', 'LL1', 'LL2', 'VTM1']); expect(warn).toHaveBeenCalledTimes(1);
  });
  it('looks like the heading of a table: its own weight and colour, the other names as before', () => {
    shown({ rows: grouped }); const label = button('PM').parentElement;
    expect(label?.className).toContain('font-medium'); expect(label?.className).toContain('text-text-primary');
    expect([...region().querySelectorAll<HTMLElement>('.absolute.left-0.text-text-secondary')].filter(name => !name.hidden)).toHaveLength(5);
  });
  it('gives its cut name on hover', () => {
    shown({ rows: grouped }); fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 12 }); expect(canvas().title).toBe('PM');
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 36 }); expect(canvas().title).toBe('PM1');
  });
});

describe('the texts of a folded group', () => {
  it('name the rows as given: table, summary, tooltip and screen reader', () => {
    const rowsOf = () => tableLines().map(line => line?.split('1970')[0]);
    shown({ rows: grouped, selectedBarId: 'b' }); fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const before = rowsOf(), summary = screen.getByRole('region', { name: '선택 요약' }).textContent; press('PM');
    expect(rowsOf()).toEqual(before); expect(before).toEqual(['PM1', 'PM1, PM2, LL1', 'PM2', 'LL2']);
    expect(screen.getByRole('region', { name: '선택 요약' }).textContent).toBe(summary); expect(summary).toContain('PM1, PM2, LL1 · ');
    fireEvent.pointerMove(canvas(), point(55, 0)); expect(screen.getByRole('tooltip').textContent).toContain('PM1, PM2 · ');
    fireEvent.pointerMove(canvas(), point(55, 2)); expect(screen.getByRole('tooltip').textContent).toMatch(/^LL1 · /);
    fireEvent.keyDown(region(), { key: 'End' }); fireEvent.keyDown(region(), { key: 'ArrowRight' }); expect(status()).toMatch(/^PM/); expect(status()).not.toContain('그룹');
  });
  it('list the gaps as given, while the heading shows only what its rows share', () => {
    shown({ rows: grouped, data: { ...data, gaps: [{ from: 320 * S, to: 360 * S, rowIds: ['pm1'] }, { from: 340 * S, to: 400 * S, rowIds: ['pm2'] }] } }); press('PM');
    const over = (second: number) => { fireEvent.pointerMove(canvas(), point(second)); return screen.queryByRole('tooltip')?.textContent ?? ''; };
    expect(over(330)).toBe(''); expect(over(350)).toContain('데이터 없음 · 1970-01-01 00:05:40 – 00:06:00'); expect(over(380)).toBe('');
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' })); const gaps = tableLines().filter(line => line?.includes('데이터 없음'));
    expect(gaps).toHaveLength(2); expect(gaps[0]).toMatch(/^PM1/); expect(gaps[1]).toMatch(/^PM2/);
  });
});

describe('the place when a group is folded', () => {
  it('keeps the row at the top, the time and the row height', () => {
    const view = new TimelineViewStore({ time: [50 * S, 200 * S] }); shown({ view, rows: many(60, 10), collapsedGroups: undefined });
    // The top is row 25 of the picture and a half: group 2 starts at 22.
    scrollTo(25.5 * 24); expect(view.get().topRowId).toBe('n22');
    fireEvent.click(screen.getByRole('button', { name: /^Group 3 그룹/ })); flush();
    expect(view.get()).toEqual({ time: [50 * S, 200 * S], topRowId: 'n22', rowHeight: 24 }); expect(scroller().scrollTop).toBe(25.5 * 24);
  });
  it('goes to the heading when the row at the top is folded away, and the rows open under it', () => {
    const view = new TimelineViewStore(), rows = many(60, 10), { rerender } = shown({ view, rows, collapsedGroups: new Set() });
    scrollTo(25.5 * 24);
    rerender(tree({ view, rows, collapsedGroups: new Set(['g0', 'g2']) })); flush();
    expect(view.get().topRowId).toBe('group:g2'); expect(scroller().scrollTop).toBe(12 * 24);
    rerender(tree({ view, rows, collapsedGroups: new Set(['g0']) })); flush();
    expect(view.get().topRowId).toBe('group:g2'); expect(scroller().scrollTop).toBe(12 * 24); expect(names()[1]?.name).toBe('Row 20');
  });
  it('goes to the first row of the group when the groups go away', () => {
    const view = new TimelineViewStore(), rows = many(60, 10), { rerender } = shown({ view, rows, collapsedGroups: new Set(['g2']) });
    scrollTo(22 * 24); expect(view.get().topRowId).toBe('group:g2');
    rerender(tree({ view, rows: { ...rows, groups: undefined } })); flush(); expect(view.get().topRowId).toBe('n20');
  });
  it('makes «all rows» as high as the rows that are left allow', () => {
    const view = new TimelineViewStore(), rows = many(60, 10), { rerender } = shown({ view, rows, collapsedGroups: new Set() }); fireEvent.click(screen.getByRole('button', { name: '모든 행 보기' })); flush();
    const high = () => parseFloat(scroller().querySelector<HTMLElement>('.overflow-hidden')?.style.height ?? '') ; expect(high()).toBeCloseTo(320);
    rerender(tree({ view, rows, collapsedGroups: new Set(['g0', 'g1', 'g2', 'g3', 'g4', 'g5']) })); flush(); expect(view.get().rowHeight).toBe('all'); expect(high()).toBe(6 * 24);
  });
  it('is the heading for a row that is asked for, and opens nothing', () => {
    const view = new TimelineViewStore({ topRowId: 'n35' }), onCollapsedGroupsChange = vi.fn(); shown({ view, rows: many(60, 10), collapsedGroups: new Set(['g0', 'g3']), onCollapsedGroupsChange });
    expect(view.get().topRowId).toBe('group:g3');
    view.set({ topRowId: 'n25' }); flush(); expect(view.get().topRowId).toBe('n25'); view.set({ topRowId: 'n31' }); flush(); expect(view.get().topRowId).toBe('group:g3');
    expect(view.revealBar('b')).toBe(true); flush(); expect(view.get().topRowId).toBe('group:g0'); expect(onCollapsedGroupsChange).not.toHaveBeenCalled();
  });
});

describe('what stays when a group is folded', () => {
  it('the chosen bar, outlined on the heading once, and the range', () => {
    const { rerender } = shown({ rows: grouped }); fireEvent.pointerDown(canvas(), point(55, 1)); fireEvent.pointerUp(canvas(), point(55, 1)); flush();
    overlayOps().length = 0; press('PM'); expect(outlines()).toEqual([0, 2]);
    rerender(tree({ rows: grouped, range: [100 * S, 200 * S] })); press('LL');
    expect(screen.getByRole('region', { name: '선택 요약' }).textContent).toContain('선택 구간');
  });
  it('the place of the keyboard, on the heading and back on its row', () => {
    shown({ rows: grouped }); for (const key of ['ArrowRight', 'ArrowDown']) fireEvent.keyDown(region(), { key }); expect(status()).toMatch(/^PM2 · /);
    fireEvent.keyDown(region(), { key: 'Home' }); expect(status()).toMatch(/^PM2 · .*Late$/);
    overlayOps().length = 0; press('PM'); expect(outlines()).toEqual([0]); expect(status()).toMatch(/^PM1, PM2 · /);
    overlayOps().length = 0; press('PM'); expect(outlines()).toEqual([2]); expect(status()).toMatch(/^PM2 · /);
  });
  it('a place put on a heading stays in its group when that opens', () => {
    shown({ rows: grouped }); press('LL'); fireEvent.keyDown(region(), { key: 'End' }); fireEvent.keyDown(region(), { key: 'End' });
    fireEvent.keyDown(region(), { key: 'ArrowDown' }); fireEvent.keyDown(region(), { key: 'ArrowDown' }); fireEvent.keyDown(region(), { key: 'Home' }); expect(status()).toMatch(/^LL1 · .*Late$/);
    press('LL'); expect(status()).toMatch(/^LL1 · .*Late$/);
  });
  it('a mark on a row, drawn on the heading', () => {
    const overlays: TimelineProps['overlays'] = [{ kind: 'range', id: 'r', start: 100 * S, end: 200 * S, laneId: 'll2' }, { kind: 'segments', id: 's', segmentIds: ['d'], style: 'outline' }];
    shown({ rows: grouped, overlays }); press('LL'); overlayOps().length = 0; press('PM');
    expect(overlayOps().filter(op => op[0] === 'fillRect').map(op => op[2])).toEqual([24]); expect(outlines()).toEqual([1, 1]);
  });
  it('the folded groups over another query, and the ids of groups that are not there', () => {
    const onCollapsedGroupsChange = vi.fn(), { rerender } = shown({ rows: grouped, onCollapsedGroupsChange }); press('PM');
    expect(onCollapsedGroupsChange).toHaveBeenLastCalledWith(new Set(['pm']));
    rerender(tree({ rows: { ...grouped }, data: { ...data, revision: 'two' }, onCollapsedGroupsChange })); flush(); expect(button('PM').getAttribute('aria-expanded')).toBe('false');
    rerender(tree({ rows: grouped, collapsedGroups: new Set(['gone', 'll']), onCollapsedGroupsChange })); flush(); expect(button('LL').getAttribute('aria-expanded')).toBe('false');
    press('PM'); expect(onCollapsedGroupsChange).toHaveBeenLastCalledWith(new Set(['gone', 'll', 'pm'])); expect(button('PM').getAttribute('aria-expanded')).toBe('true');
  });
  it('both of two presses before a render', () => {
    const onCollapsedGroupsChange = vi.fn(); shown({ rows: grouped, onCollapsedGroupsChange }); act(() => { button('PM').click(); button('LL').click(); }); flush();
    expect(onCollapsedGroupsChange).toHaveBeenLastCalledWith(new Set(['pm', 'll'])); expect(names().map(({ name }) => name)).toEqual(['PM', 'LL', 'VTM1']);
  });
});

describe('the fold button', () => {
  it('starts no drag, range or choice, also where the screen drags the names', () => {
    const onSelectBar = vi.fn(), onRangeChange = vi.fn(), gestureOf = vi.fn(() => 'rows.zoom' as const), view = new TimelineViewStore(); shown({ rows: grouped, view, onSelectBar, onRangeChange, gestureOf });
    const on = button('PM'); for (const [type, y] of [['pointerDown', 12], ['pointerMove', 90], ['pointerUp', 90]] as const) fireEvent[type](on, { clientX: 14, clientY: y, pointerId: 1, button: 0 }); flush();
    expect(gestureOf).not.toHaveBeenCalled(); expect(onSelectBar).not.toHaveBeenCalled(); expect(onRangeChange).not.toHaveBeenCalled(); expect(view.get().rowHeight).toBe(24);
    expect(canvas().contains(on)).toBe(false); expect(on.className).toContain('pointer-events-auto');
  });
  it('turns the wheel as a name does', () => {
    const view = new TimelineViewStore(), parts: string[] = []; shown({ rows: grouped, view, gestureOf: (_, part) => { parts.push(part); return undefined; } });
    expect(fireEvent.wheel(button('PM'), { ctrlKey: true, deltaY: -80, clientX: 14, clientY: 12 })).toBe(false); flush(); expect(parts).toEqual(['names']); expect(view.get().time?.[1]).toBeLessThan(424 * S);
    expect(fireEvent.wheel(button('PM'), { deltaY: -80, clientX: 14, clientY: 12 })).toBe(true);
  });
  it('keeps the focus while it is in sight, and leaves it to the timeline when it goes', () => {
    shown({ rows: many(100, 10) }); const third = () => screen.getByRole('button', { name: /^Group 1 그룹/ }), own = third(); own.focus();
    fireEvent.click(own); flush(); expect(document.activeElement).toBe(third()); expect(third()).toBe(own);
    fireEvent.click(screen.getByRole('button', { name: /^Group 0 그룹/ })); flush(); expect(document.activeElement).toBe(own); scrollTo(24); expect(document.activeElement).toBe(own);
    scrollTo(40 * 24); expect(document.activeElement).toBe(region());
  });
  it('comes in the order of the rows, also after scrolling back and when the groups change places', () => {
    const rows = many(60, 5), { rerender } = shown({ rows }), order = () => [...region().querySelectorAll('.pointer-events-none button')].map(each => /\d+/.exec(each.getAttribute('aria-label') ?? '')?.[0]);
    expect(order()).toEqual(['0', '1', '2']); scrollTo(20 * 24); scrollTo(6 * 24); expect(order()).toEqual(['1', '2', '3']);
    scrollTo(0); const last = screen.getByRole('button', { name: /^Group 1 그룹/ }); last.focus();
    rerender(tree({ rows: { ...rows, rows: [...rows.rows.slice(0, 5), ...rows.rows.slice(10, 15), ...rows.rows.slice(5, 10), ...rows.rows.slice(15)] } })); flush();
    expect(order()).toEqual(['0', '2', '1']); expect(document.activeElement).toBe(last);
  });
  it('is walked past by the arrow keys', () => {
    shown({ rows: grouped }); fireEvent.keyDown(region(), { key: 'ArrowRight' }); expect(status()).toMatch(/^PM1 · /);
    for (const row of ['PM2', 'LL1', 'LL2']) { fireEvent.keyDown(region(), { key: 'ArrowDown' }); expect(status()?.startsWith(row)).toBe(true); }
  });
});

describe('low rows', () => {
  it.each([4, 5.5, 7, 12, 15])('name the headings first and nothing over another, at %s px', rowHeight => {
    const view = new TimelineViewStore({ rowHeight }); shown({ view, rows: many(300, 7) });
    for (const top of [0, 37, 400]) {
      scrollTo(top); const all = names(); expect(all.length).toBeGreaterThan(3); expect(all.some(({ heading }) => heading)).toBe(true);
      for (const [i, { top: at, high }] of all.entries()) { const next = all[i + 1]; if (next) expect(next.top).toBeGreaterThanOrEqual(at + high - 0.02); }
      expect(all.filter(({ heading, name }) => !heading && name.startsWith('Group'))).toEqual([]);
      if (rowHeight * 8 >= 16) expect(all.filter(({ heading }) => heading).map(({ top: at }) => Math.round(at / rowHeight) % 8)).toEqual(all.filter(({ heading }) => heading).map(() => 0));
    }
  });
  it('keep the first of headings that are too close, and a button for the last where there is room', () => {
    const view = new TimelineViewStore({ rowHeight: 5 }), rows = many(12, 1); shown({ view, rows, collapsedGroups: new Set(rows.groups?.map(({ id }) => id)) });
    expect(names().map(({ name }) => name)).toEqual(['Group 0', 'Group 4', 'Group 8']); expect(screen.getByRole('button', { name: 'Group 4 그룹 펼치기' }).getAttribute('aria-expanded')).toBe('false');
    cleanup(); shown({ view: new TimelineViewStore({ rowHeight: 6 }), rows: { ...grouped, rows: grouped.rows.slice(0, 4) }, collapsedGroups: new Set(['ll']) });
    expect(names().filter(({ heading }) => heading).map(({ name }) => name)).toEqual(['PM']);
  });
});
