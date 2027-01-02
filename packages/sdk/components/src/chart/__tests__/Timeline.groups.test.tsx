import { StrictMode, Suspense, use } from 'react';
import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { itemAt } from '../../itemAt';
import { CHART_MARKS } from '../chartMarks';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { HEADER_HEIGHT } from '../laneTimelineGeometry';
import { Timeline, type TimelineProps } from '../Timeline';
import { layoutTimeline } from '../timeline/timelineLayout';
import * as moving from '../timeline/timelineMoving';
import * as renderers from '../timeline/timelineRenderer';
import { barAt, barBox, drawStrip, type BarPlace } from '../timeline/timelineStrip';
import { TimelineViewStore, type TimelineViewState } from '../timeline/timelineView';
import * as strips from '../timeline/timelineStrip';
import * as windowSheets from '../timeline/timelineWindowSheets';
import { RESTING_LEVEL } from '../timeline/timelineWindows';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { recordingContext, type Op } from './laneTimelineLod.helpers';
import { installTimelineScrollBox } from './timelineScrollBox.helpers';

const logs = new Map<HTMLCanvasElement, Op[]>();
type Blit = { image: ImageData; source: number[]; destination: number[] };
const images = new Map<HTMLCanvasElement, ImageData>();
const blits = new Map<HTMLCanvasElement, Blit[]>();
let samplePlot = false;
let queue: Map<number, FrameRequestCallback>; let counter: number;
function flush() { act(() => { for (let turn = 0; queue.size && turn < 5; turn++) { const tasks = [...queue.values()]; queue.clear(); tasks.forEach(run => { run(0); }); } }); }
beforeEach(() => {
  logs.clear(); images.clear(); blits.clear(); samplePlot = false; counter = 0; queue = new Map();
  // Every name is wider than its gutter, so the canvas title carries it whole.
  setChartTextMeasurer(() => 400);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { queue.set(++counter, run); return counter; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId: number; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; } });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ImageData', class { data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const ops = logs.get(this) ?? []; logs.set(this, ops);
    return new Proxy(recordingContext(ops) as object, {
      get: (target, key) => {
        if (key === 'putImageData') return (image: ImageData) => { if (samplePlot) images.set(this, image); };
        if (key === 'drawImage') return (sheet: HTMLCanvasElement, ...at: number[]) => {
          ops.push(['drawImage', ...at] as Op);
          const image = images.get(sheet);
          if (image) {
            const calls = blits.get(this) ?? [];
            calls.push({ image, source: at.slice(0, 4), destination: at.slice(4) });
            blits.set(this, calls);
          }
        };
        return Reflect.get(target, key) as unknown;
      },
      set: (target, key, value) => Reflect.set(target, key, value),
    }) as never;
  } as never);
});
afterEach(() => { cleanup(); setChartTextMeasurer(undefined); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// A second is a pixel: the plot is 424 px wide.
const S = 1000, GUTTER = 176, chunk: TimelineChunk = {
  key: 'k', from: 0, to: 424 * S, carried: 0, start: Float64Array.of(10 * S, 50 * S, 60 * S, 200 * S), end: Float64Array.of(40 * S, 90 * S, 80 * S, 300 * S), barId: i => itemAt(['a', 'b', 'c', 'd'], i),
};
const data: TimelineData = { revision: 'one', domain: [0, 424 * S], chunks: [chunk] };
const paint: TimelinePaint = { palette: [{ colorToken: 'chart-remainder', label: 'Rest', emphasis: false }, { colorToken: 'chart-series-1', label: 'Late', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0, 1, 0, 0)]]) };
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
    setChartTextMeasurer(undefined);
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
  it('draws the plot note only while open and keeps the median and full heading name when folded', () => {
    const note = '2 of 3 · elapsed median 9 s', median = 'Median 3 s';
    shown({ rows: grouped, rowPresentation: { plotNotes: new Map([['group:pm', note], ['group:ll', 'Other note']]) },
      rowValues: { name: 'Duration', of: new Map([['group:pm', { text: median }]]) } });
    const texts = () => [...logs.values()].flat().filter(([op]) => op === 'fillText').map(([, text]) => text);
    expect(texts()).toEqual(expect.arrayContaining([note, median, 'Other note']));
    logs.forEach(log => { log.length = 0; });
    press('PM');
    expect(button('PM').getAttribute('aria-label')).toBe(`PM 그룹 펼치기 · ${note} · ${median}`);
    expect(texts()).toEqual(expect.arrayContaining([median, 'Other note']));
    expect(texts()).not.toContain(note);
    logs.forEach(log => { log.length = 0; });
    press('PM');
    expect(texts()).toContain(note);
  });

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
    fireEvent.pointerMove(canvas(), { ...point(55, 0), clientY: 6 }); expect(screen.getByRole('tooltip').textContent).toContain('PM1, PM2 · ');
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

describe('review fixes C1-C9', () => {
  it('C1: keeps the scrolled top row and part when folding or changing layout before a frame, and across two view.set calls', () => {
    const view = new TimelineViewStore(), rows = many(60, 10), { rerender } = shown({ view, rows, collapsedGroups: new Set() });
    // Scroll to row 25.5 (n22 + 0.5) WITHOUT flushing a frame, then fold g2.
    scroller().scrollTop = 25.5 * 24;
    rerender(tree({ view, rows, collapsedGroups: new Set(['g2']) })); flush();
    expect(view.get().topRowId).toBe('group:g2'); expect(scroller().scrollTop).toBe(22 * 24);

    // Same revision layout change where the scrolled row survives (before a frame).
    rerender(tree({ view, rows, collapsedGroups: new Set() })); flush();
    scroller().scrollTop = 25.5 * 24;
    rerender(tree({ view, rows, collapsedGroups: new Set(['g3']) })); flush();
    expect(view.get().topRowId).toBe('n22'); expect(scroller().scrollTop).toBe(25.5 * 24);

    // Two view.set calls before a frame: time + rowHeight preserves fractional scroll, then fold g4 before a frame.
    rerender(tree({ view, rows, collapsedGroups: new Set() })); flush();
    scroller().scrollTop = 25.5 * 24;
    view.set({ time: [50 * S, 200 * S] });
    view.set({ rowHeight: 36 });
    rerender(tree({ view, rows, collapsedGroups: new Set(['g4']) })); flush();
    expect(view.get().topRowId).toBe('n22'); expect(scroller().scrollTop).toBe(25.5 * 36);

    // Two view.set calls where the first sets topRowId: topPart resets to 0.
    scroller().scrollTop = 25.5 * 36;
    view.set({ topRowId: 'n10' });
    view.set({ rowHeight: 24 });
    rerender(tree({ view, rows, collapsedGroups: new Set(['g5']) })); flush();
    expect(view.get().topRowId).toBe('n10'); expect(scroller().scrollTop).toBe(12 * 24);
  });

  it('C2: hover, gap text and keyboard menu follow a fold in its own commit, and the stale bar tooltip goes', () => {
    const onBarMenu = vi.fn();
    const gapped: TimelineData = { ...data, gaps: [{ from: 320 * S, to: 360 * S, rowIds: ['pm1'] }] };
    const { rerender } = shown({ data: gapped, rows: grouped, collapsedGroups: new Set(), onBarMenu });

    // Focus LL1's bar b (row 4 -> y = 4 * 24 + 12 = 108).
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); // PM1 a
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); // PM1 b
    fireEvent.keyDown(region(), { key: 'ArrowDown' });  // PM2 b
    fireEvent.keyDown(region(), { key: 'ArrowDown' });  // LL1 b
    expect(status()).toMatch(/^LL1 · /);

    // PM1's gap, then its bar b (row 1).
    fireEvent.pointerMove(canvas(), point(340, 1));
    expect(screen.getByRole('tooltip').textContent).toMatch(/^데이터 없음/);
    // Hover PM1's bar b (row 1).
    fireEvent.pointerMove(canvas(), point(55, 1));
    expect(screen.getByRole('tooltip').textContent).toMatch(/^PM1 · /);

    rerender(tree({ data: gapped, rows: grouped, collapsedGroups: new Set(['pm']), onBarMenu }));

    // Without a frame in between: PM1's row is gone, so its tooltip is, and the place names nothing of it.
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerMove(canvas(), point(55, 1));
    expect(screen.queryByRole('tooltip')?.textContent ?? '').not.toContain('PM1');
    fireEvent.pointerMove(canvas(), point(340, 1));
    expect(screen.queryByRole('tooltip')).toBeNull();

    // The keyboard menu uses LL1's new drawn y (row 2 -> 60).
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('b', expect.objectContaining({ y: 60 }));
  });

  it('C3: rejects a heading id clash with an original row id, warns once and draws ungrouped', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const view = new TimelineViewStore();
    const clashing: TimelineRows = {
      rows: [{ id: 'group:pm', label: 'Orig' }, { id: 'pm1', label: 'PM1', group: 'pm' }, { id: 'pm2', label: 'PM2', group: 'pm' }],
      groups: [{ id: 'pm', label: 'PM' }],
      placements: new Map([['k', { row: Uint32Array.of(0, 1, 2, 1) }]]),
    };
    shown({ view, rows: clashing, collapsedGroups: new Set(['pm']) });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(names().map(({ name }) => name)).toEqual(['Orig', 'PM1', 'PM2']);
    view.set({ topRowId: 'group:pm' }); flush();
    expect(scroller().scrollTop).toBe(0);
  });

  it('C4: without groups does not re-read placements on hover, and with groups memoizes selected rows', () => {
    const getSpy = vi.fn((key: string) => plain.placements.get(key));
    const spyMap = new Map(plain.placements);
    spyMap.get = getSpy;
    const ungroupedRows: TimelineRows = { ...plain, placements: spyMap };
    shown({ rows: ungroupedRows, selectedBarId: 'b' });
    const callsAfterMount = getSpy.mock.calls.length;
    fireEvent.pointerMove(canvas(), point(55, 1));
    fireEvent.pointerMove(canvas(), point(15, 0));
    expect(getSpy.mock.calls.length).toBe(callsAfterMount);

    cleanup();
    const getGrouped = vi.fn((key: string) => grouped.placements.get(key));
    const groupedMap = new Map(grouped.placements);
    groupedMap.get = getGrouped;
    shown({ rows: { ...grouped, placements: groupedMap }, selectedBarId: 'b' });
    const callsAfterGroupedMount = getGrouped.mock.calls.length;
    // Hovering an open row triggers a React re-render for tooltip state, but must not re-scan selected bar's placements.
    fireEvent.pointerMove(canvas(), point(15, 1));
    expect(getGrouped.mock.calls.length).toBe(callsAfterGroupedMount);
  });

  it('C5: drops a fold button and returns focus to the timeline as soon as its own box leaves the visible area', () => {
    // 24px rows: button box is [0, 24). Scrolling to 24px moves it completely out of [24, 344).
    shown({ rows: many(60, 10) });
    const btn0 = screen.getByRole('button', { name: /^Group 0 그룹/ });
    btn0.focus(); expect(document.activeElement === btn0).toBe(true);
    scrollTo(23); expect(document.activeElement === btn0).toBe(true);
    scrollTo(24);
    expect(screen.queryByRole('button', { name: /^Group 0 그룹/ })).toBeNull();
    expect(document.activeElement === region()).toBe(true);

    // 5px low rows: button box is [0, 16). Scroll 15 -> 16 stays in the same row bucket but crosses the button edge.
    cleanup();
    const lowView = new TimelineViewStore({ rowHeight: 5 });
    shown({ view: lowView, rows: many(100, 10) });
    const lowBtn0 = screen.getByRole('button', { name: /^Group 0 그룹/ });
    lowBtn0.focus();
    scrollTo(15); expect(document.activeElement === lowBtn0).toBe(true);
    scrollTo(16);
    expect(screen.queryByRole('button', { name: /^Group 0 그룹/ })).toBeNull();
    expect(document.activeElement === region()).toBe(true);

    // 48px tall rows: centered 24px button box is [12, 36). Scrolling to 36px leaves the button out of view.
    cleanup();
    const tallView = new TimelineViewStore({ rowHeight: 48 });
    shown({ view: tallView, rows: many(40, 10) });
    const tallBtn0 = screen.getByRole('button', { name: /^Group 0 그룹/ });
    tallBtn0.focus();
    scrollTo(35); expect(document.activeElement === tallBtn0).toBe(true);
    scrollTo(36);
    expect(screen.queryByRole('button', { name: /^Group 0 그룹/ })).toBeNull();
    expect(document.activeElement === region()).toBe(true);
  });

  it('C6: low-row heading hover uses the drawn name box, including the pulled-up last heading', () => {
    const view = new TimelineViewStore({ rowHeight: 5 });
    const rows = many(12, 1);
    shown({ view, rows, collapsedGroups: new Set(rows.groups?.map(({ id }) => id)) });
    // First heading is drawn at [0, 16). Both y=2 and y=8 should show 'Group 0'.
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 2 }); expect(canvas().title).toBe('Group 0');
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 8 }); expect(canvas().title).toBe('Group 0');
    // 10 rows at 5px = 50px total (g0 open: heading 0 + 8 rows, g1 folded: heading 9).
    // Group 1 (row 9, logical 45..50) is pulled up to lowest = 50 - 16 = 34..50.
    cleanup();
    const rowsPulled = many(10, 8);
    shown({ view: new TimelineViewStore({ rowHeight: 5 }), rows: rowsPulled, collapsedGroups: new Set(['g1']) });
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 36 }); expect(canvas().title).toBe('Group 1');
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 48 }); expect(canvas().title).toBe('Group 1');
  });

  it('C7: keeps equal-start table order stable across folding with groups, while preserving ungrouped order', () => {
    const tiedChunk: TimelineChunk = {
      key: 'k', from: 0, to: 424 * S, carried: 0,
      start: Float64Array.of(50 * S, 50 * S), end: Float64Array.of(80 * S, 90 * S), barId: i => (i === 0 ? 'A' : 'B'),
    };
    const tiedData: TimelineData = { revision: 't', domain: [0, 424 * S], chunks: [tiedChunk] };
    const tiedPaint: TimelinePaint = { palette: [{ colorToken: 'chart-remainder', label: 'Rest', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0, 0)]]) };
    // A (bar 0) is on PM2 (row 1), B (bar 1) is on PM1 (row 0).
    const tiedPlain: TimelineRows = {
      rows: [{ id: 'pm1', label: 'PM1', group: 'pm' }, { id: 'pm2', label: 'PM2', group: 'pm' }],
      placements: new Map([['k', { row: Uint32Array.of(1, 0) }]]),
    };
    const tiedGrouped: TimelineRows = { ...tiedPlain, groups: [{ id: 'pm', label: 'PM' }] };

    // With groups: open order === folded order.
    shown({ data: tiedData, rows: tiedGrouped, paint: tiedPaint });
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const openOrder = tableLines();
    press('PM');
    expect(tableLines()).toEqual(openOrder);

    // Without groups: order stays row order (PM1's B before PM2's A).
    cleanup();
    shown({ data: tiedData, rows: tiedPlain, paint: tiedPaint });
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(tableLines().map(line => line?.split('1970')[0])).toEqual(['PM1', 'PM2']);
  });

  it('C8: warns once in StrictMode per valid-to-invalid transition, and re-arms after valid input', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = { ...grouped, groups: [{ id: 'pm', label: 'PM' }] };
    const { rerender } = render(<StrictMode>{tree({ rows: broken })}</StrictMode>);
    flush();
    expect(warn).toHaveBeenCalledTimes(1);

    rerender(<StrictMode>{tree({ rows: grouped })}</StrictMode>);
    flush();
    expect(warn).toHaveBeenCalledTimes(1);

    rerender(<StrictMode>{tree({ rows: { ...broken } })}</StrictMode>);
    flush();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('C9: no-op arrow key on a folded heading preserves the remembered original row when unfolded', () => {
    const singleChunk: TimelineChunk = {
      key: 'k', from: 0, to: 424 * S, carried: 0,
      start: Float64Array.of(50 * S), end: Float64Array.of(90 * S), barId: () => 'only',
    };
    const singleData: TimelineData = { revision: 's', domain: [0, 424 * S], chunks: [singleChunk] };
    const singlePaint: TimelinePaint = { palette: [{ colorToken: 'chart-remainder', label: 'Rest', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0)]]) };
    const singleRows: TimelineRows = {
      rows: [{ id: 'pm1', label: 'PM1', group: 'pm' }, { id: 'pm2', label: 'PM2', group: 'pm' }],
      groups: [{ id: 'pm', label: 'PM' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 1) }]]),
    };
    shown({ data: singleData, rows: singleRows, paint: singlePaint });
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); // PM1
    fireEvent.keyDown(region(), { key: 'ArrowDown' });  // PM2
    expect(status()).toMatch(/^PM2 · /);
    press('PM');
    fireEvent.keyDown(region(), { key: 'ArrowLeft' }); // no-op on folded heading
    press('PM');
    expect(status()).toMatch(/^PM2 · /);
  });
});

describe('review fixes C10, C11, C2, C6', () => {
  it('C10: keeps scroll at 0 for an explicit or initial top-of-list request when rows or headings arrive above before a frame', () => {
    const base = many(60, 10);
    const ungrouped: TimelineRows = { ...base, groups: undefined };
    const prepended: TimelineRows = {
      ...ungrouped,
      rows: [{ id: 'nPre', label: 'Row Pre' }, ...ungrouped.rows],
      placements: new Map([['k', { row: Uint32Array.of(1, 2, 3, 4) }]]),
    };

    // 1. Before the first frame, turn groups on.
    const view1 = new TimelineViewStore();
    const first = render(tree({ view: view1, rows: ungrouped }));
    first.rerender(tree({ view: view1, rows: base })); flush();
    expect(scroller().scrollTop).toBe(0);
    expect(view1.get().topRowId).toBe('group:g0');

    // 2. Before the first frame, prepend an original row without groups.
    cleanup();
    const view2 = new TimelineViewStore();
    const second = render(tree({ view: view2, rows: ungrouped }));
    second.rerender(tree({ view: view2, rows: prepended })); flush();
    expect(scroller().scrollTop).toBe(0);
    expect(view2.get().topRowId).toBe('nPre');

    // 3. After scrolling, view.set({ topRowId: null }) returns to 0px; prepending a row before the frame stays at 0px.
    cleanup();
    const view3 = new TimelineViewStore();
    const third = shown({ view: view3, rows: ungrouped });
    scrollTo(25.5 * 24);
    expect(view3.get().topRowId).toBe('n25');
    view3.set({ topRowId: null });
    third.rerender(tree({ view: view3, rows: prepended })); flush();
    expect(scroller().scrollTop).toBe(0);
    expect(view3.get().topRowId).toBe('nPre');
  });

  it('C11: keeps or renews the bar tooltip under a resting pointer across redraws without groups, and drops it on leave, drag or new revision', () => {
    const first = { ...chunk, to: 320 * S };
    const { rerender } = shown({ data: { ...data, chunks: [first] }, rows: plain });
    // Hover PM1 bar a (row 0, 10..40s).
    fireEvent.pointerMove(canvas(), point(20, 0));
    const initialTip = screen.getByRole('tooltip').textContent;
    expect(initialTip).toMatch(/^PM1 · .*Rest$/);

    // Next chunk adds a bar on another row (VTM1, row 4); PM1 bar a is unchanged.
    const chunk2: TimelineChunk = {
      key: 'k2', from: first.to, to: 424 * S, carried: 0,
      start: Float64Array.of(320 * S), end: Float64Array.of(360 * S), barId: () => 'e',
    };
    const data2: TimelineData = { ...data, chunks: [first, chunk2] };
    const rows2: TimelineRows = {
      ...plain,
      placements: new Map([...plain.placements, ['k2', { row: Uint32Array.of(4) }]]),
    };
    const paint2: TimelinePaint = {
      palette: [{ colorToken: 'chart-remainder', label: 'Rest', emphasis: false }, { colorToken: 'chart-series-1', label: 'Late', emphasis: false }],
      colorOf: new Map([['k', Uint8Array.of(0, 1, 0, 0)], ['k2', Uint8Array.of(0)]]),
    };
    rerender(tree({ data: data2, rows: rows2, paint: paint2 })); flush();
    expect(screen.getByRole('tooltip').textContent).toBe(initialTip);

    // Same data, new paint object with identical content.
    const paintSame: TimelinePaint = { palette: [...paint2.palette], colorOf: new Map(paint2.colorOf) };
    rerender(tree({ data: data2, rows: rows2, paint: paintSame })); flush();
    expect(screen.getByRole('tooltip').textContent).toBe(initialTip);

    // New paint object with updated palette label renews the tooltip text in place.
    const paintRenamed: TimelinePaint = {
      palette: [{ colorToken: 'chart-remainder', label: 'Idle', emphasis: false }, itemAt(paint2.palette, 1)],
      colorOf: new Map(paint2.colorOf),
    };
    rerender(tree({ data: data2, rows: rows2, paint: paintRenamed })); flush();
    expect(screen.getByRole('tooltip').textContent).toMatch(/^PM1 · .*Idle$/);

    // Leaving the plot ends the remembered pointer place.
    fireEvent.pointerLeave(canvas());
    expect(screen.queryByRole('tooltip')).toBeNull();
    rerender(tree({ data: data2, rows: rows2, paint: { ...paintRenamed } })); flush();
    expect(screen.queryByRole('tooltip')).toBeNull();

    // Starting a drag ends the remembered pointer place.
    fireEvent.pointerMove(canvas(), point(20, 0));
    expect(screen.getByRole('tooltip').textContent).toMatch(/^PM1 · .*Idle$/);
    fireEvent.pointerDown(canvas(), point(20, 0));
    fireEvent.pointerMove(canvas(), point(40, 0));
    rerender(tree({ data: data2, rows: rows2, paint: { ...paintRenamed } })); flush();
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerUp(canvas(), point(40, 0));

    // A new revision ends the remembered pointer place.
    fireEvent.pointerMove(canvas(), point(20, 0));
    expect(screen.getByRole('tooltip').textContent).toMatch(/^PM1 · .*Idle$/);
    rerender(tree({ data: { ...data2, revision: 'two' }, rows: rows2, paint: paintRenamed })); flush();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('C2: opens the keyboard menu at the drawn copy of a bar on two rows of one group before a fold and in its commit', () => {
    const onBarMenu = vi.fn();
    const { rerender } = shown({ rows: grouped, collapsedGroups: new Set(), onBarMenu });

    // Move focus to PM2's copy of bar b (row 2; overlaps c so line 0 of 2 -> y = 48 + 6 = 54).
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); // PM1 a
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); // PM1 b (y = 36)
    fireEvent.keyDown(region(), { key: 'ArrowDown' });  // PM2 b (y = 54)
    flush();
    expect(status()).toMatch(/^PM2 · /);

    // Before folding: menu opens on PM2's copy (y = 54).
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('b', expect.objectContaining({ y: 54 }));

    // Folded, without a frame in between: b overlaps c on the PM heading and takes the upper line (y = 6).
    rerender(tree({ rows: grouped, collapsedGroups: new Set(['pm']), onBarMenu }));
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('b', expect.objectContaining({ y: 6 }));
  });

  it('C6: hovering a heading name right after a fold reads the name written at that box', () => {
    const view = new TimelineViewStore({ rowHeight: 5 });
    const rows = many(60, 10);
    const { rerender } = shown({ view, rows, collapsedGroups: new Set() });

    // Group 1 heading is drawn at row 11 -> y = 55..71px.
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 58 });
    expect(canvas().title).toBe('Group 1');

    // Fold Group 0, without a frame in between.
    rerender(tree({ view, rows, collapsedGroups: new Set(['g0']) }));

    // Group 0 occupies 0..16px (skipping too-close Group 1), y = 58px is Row 19, and Group 2 is at 60..76px.
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 58 });
    expect(canvas().title).toBe('Row 19');
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 65 });
    expect(canvas().title).toBe('Group 2');
  });
});

describe('review fixes C12, C13, C14', () => {
  it('C12: sends one bar id and its own drawn place to the keyboard menu across keys, folds, missing bars, and reordered rows', () => {
    const onBarMenu = vi.fn();
    const first = { ...chunk, to: 320 * S }, dataBefore = { ...data, chunks: [first] };
    const { rerender, unmount } = shown({ data: dataBefore, rows: grouped, collapsedGroups: new Set(), onBarMenu });

    // 1. Menu right after a key in an unchanged layout (before any frame).
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); // PM1 a (x = 176 + 10 + 4 = 190, y = 24 + 12 = 36)
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('a', { x: 190, y: 36 });

    // 2. Same bar (copy on two rows) before a fold and in its commit.
    fireEvent.keyDown(region(), { key: 'ArrowRight' }); // PM1 b
    fireEvent.keyDown(region(), { key: 'ArrowDown' });  // PM2 b (y = 54)
    flush();
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('b', { x: 230, y: 54 });

    // Fold PM without flushing: the same bar opens on the PM heading, on the upper of two lines.
    const folded = new Set(['pm']);
    rerender(tree({ data: dataBefore, rows: grouped, collapsedGroups: folded, onBarMenu }));
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('b', { x: 230, y: 6 });

    // 3. Home, then menu key: id and place both belong to bar a, drawn on the PM heading (row 0 -> y = 12).
    fireEvent.keyDown(region(), { key: 'Home' });
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('a', { x: 190, y: 12 });

    // The same rows with one more bar wait for the frame: a bar not present in the drawn frame opens no menu.
    const chunk2: TimelineChunk = {
      key: 'k2', from: first.to, to: 424 * S, carried: 0,
      start: Float64Array.of(320 * S), end: Float64Array.of(360 * S), barId: () => 'e',
    };
    const withNewBar: TimelineRows = {
      ...grouped,
      placements: new Map([...grouped.placements, ['k2', { row: Uint32Array.of(4) }]]),
    };
    fireEvent.keyDown(region(), { key: 'Escape' });
    rerender(tree({ data: { ...data, chunks: [first, chunk2] }, rows: withNewBar, collapsedGroups: folded, selectedBarId: 'e', onBarMenu }));
    const callsBeforeMissing = onBarMenu.mock.calls.length;
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledTimes(callsBeforeMissing);
    unmount();

    // 4. Without keyboard focus, the menu follows the first visible copy in the drawn frame (PM1, y = 12).
    const onReorderMenu = vi.fn();
    const reorderedView = shown({ rows: plain, selectedBarId: 'b', onBarMenu: onReorderMenu });
    const reordered: TimelineRows = {
      rows: [
        { id: 'll1', label: 'LL1', group: 'll' },
        { id: 'll2', label: 'LL2', group: 'll' },
        { id: 'pm1', label: 'PM1', group: 'pm' },
        { id: 'pm2', label: 'PM2', group: 'pm' },
        { id: 'vtm1', label: 'VTM1' },
      ],
      placements: new Map([['k', { bar: Uint32Array.of(0, 1, 1, 1, 2, 3), row: Uint32Array.of(2, 2, 3, 0, 3, 1) }]]),
    };
    reorderedView.rerender(tree({ rows: reordered, selectedBarId: 'b', onBarMenu: onReorderMenu }));
    fireEvent.contextMenu(region());
    expect(onReorderMenu).toHaveBeenLastCalledWith('b', expect.objectContaining({ y: 12 }));
  });

  it('C13: re-judges the resting pointer against the current canvas rect on resize, closing when moved off the bar and repositioning when still on it', () => {
    const { rerender } = shown({ rows: plain });
    let top = 100;
    vi.spyOn(canvas(), 'getBoundingClientRect').mockImplementation(() => ({
      left: 0, top, right: 600, bottom: top + 332, width: 600, height: 332, x: 0, y: top, toJSON: () => ({}),
    }));

    // Pointer at (196, 112) hits row 0 (y = 12, PM1 bar a).
    fireEvent.pointerMove(canvas(), { clientX: 196, clientY: 112, pointerId: 1, button: 0 });
    expect(screen.getByRole('tooltip').textContent).toMatch(/^PM1 · .*Rest$/);

    // Resize to height 200 while the canvas also moves up to top = 76 (y = 36 -> empty on PM2). No new pointer event.
    top = 76;
    rerender(tree({ rows: plain, height: 200 })); flush();
    expect(screen.queryByRole('tooltip')).toBeNull();

    // The remembered pointer ended, so a later redraw does not reopen the tooltip.
    rerender(tree({ rows: plain, height: 200, paint: { ...paint } })); flush();
    expect(screen.queryByRole('tooltip')).toBeNull();

    // Now hover PM1 bar a again at top = 76 (clientY = 88 -> y = 12), then resize with the bar still under the pointer and a narrower viewport.
    const innerWidth = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1000);
    fireEvent.pointerMove(canvas(), { clientX: 196, clientY: 88, pointerId: 1, button: 0 });
    const tip = screen.getByRole('tooltip');
    expect(tip.textContent).toMatch(/^PM1 · .*Rest$/);
    expect(parseFloat(tip.style.left)).toBe(208);

    // Viewport shrinks to 400px while canvas moves slightly (top = 80 -> y = 8, still on PM1 bar a).
    innerWidth.mockReturnValue(400);
    top = 80;
    rerender(tree({ rows: plain, height: 240 })); flush();
    expect(screen.getByRole('tooltip').textContent).toMatch(/^PM1 · .*Rest$/);
    expect(parseFloat(screen.getByRole('tooltip').style.left)).toBeLessThan(208);
  });

  it('C14: reads the live scroll position for gutter names before the next frame while keeping drawn scroll for bar hits', () => {
    const ungrouped60: TimelineRows = {
      rows: Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, label: `Row ${i}` })),
      placements: new Map([['k', { row: Uint32Array.of(0, 1, 2, 3) }]]),
    };
    shown({ rows: ungrouped60 });

    // Scroll from 0 to 24 without flushing the next frame.
    scroller().scrollTop = 24;
    fireEvent.scroll(scroller());

    // Gutter name reads live scrollTop -> Row 1 is at y = 12.
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 12 });
    expect(canvas().title).toBe('Row 1');

    // Bar hit still reads the drawn frame (scroll 0 -> Row 0 bar a is at y = 12).
    fireEvent.pointerMove(canvas(), { clientX: 196, clientY: 12, pointerId: 1, button: 0 });
    expect(screen.getByRole('tooltip').textContent).toMatch(/^Row 0 · /);
  });

  it('C15: opens the keyboard menu at an in-frame copy when the asked row is off-screen, and skips when no copy is in the frame', () => {
    const onBarMenu = vi.fn();
    const initial: TimelineRows = {
      rows: [{ id: 'r0', label: 'R0' }, { id: 'r1', label: 'R1' }, { id: 'r2', label: 'R2' }, { id: 'r3', label: 'R3' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 3) }]]),
    };
    const reordered: TimelineRows = {
      rows: [{ id: 'r3', label: 'R3' }, { id: 'r0', label: 'R0' }, { id: 'r1', label: 'R1' }, { id: 'r2', label: 'R2' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 1) }]]),
    };
    // The 36 px plot (76 minus the 40 px header) shows all of r0 and the first 12 px of r1. Rows r2 and r3 are off-screen.
    const { rerender, unmount } = shown({ rows: initial, selectedBarId: 'a', height: 76, onBarMenu });

    // Reorder without flushing the next frame: asked row r3 is off-screen in the drawn frame, so fall back to r0's visible copy.
    rerender(tree({ rows: reordered, selectedBarId: 'a', height: 76, onBarMenu }));
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledTimes(1);
    expect(onBarMenu).toHaveBeenLastCalledWith('a', { x: 190, y: 12 });
    unmount();

    // When no copy of the bar is in the drawn frame (both copies on r2 and r3, off-screen), the menu callback is not called.
    const onHiddenMenu = vi.fn();
    const offscreen: TimelineRows = {
      rows: initial.rows,
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(2, 3) }]]),
    };
    const offscreenReordered: TimelineRows = {
      rows: reordered.rows,
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 3) }]]),
    };
    const hiddenView = shown({ rows: offscreen, selectedBarId: 'a', height: 76, onBarMenu: onHiddenMenu });
    hiddenView.rerender(tree({ rows: offscreenReordered, selectedBarId: 'a', height: 76, onBarMenu: onHiddenMenu }));
    fireEvent.contextMenu(region());
    expect(onHiddenMenu).not.toHaveBeenCalled();
  });

  it('C17: skips copies clipped out of the plot and places the menu inside the visible part of a clipped copy', () => {
    const initial: TimelineRows = {
      rows: [{ id: 'r0', label: 'R0' }, { id: 'r1', label: 'R1' }, { id: 'r2', label: 'R2' }, { id: 'r3', label: 'R3' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 3) }]]),
    };
    const reordered: TimelineRows = {
      rows: [{ id: 'r3', label: 'R3' }, { id: 'r0', label: 'R0' }, { id: 'r1', label: 'R1' }, { id: 'r2', label: 'R2' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 1) }]]),
    };

    // 1. The carried copy on r0 ends before the view; the copy on r3 is below the plot.
    const clippedChunk: TimelineChunk = {
      key: 'k', from: 0, to: 424 * S, carried: 1,
      start: Float64Array.of(-10 * S), end: Float64Array.of(125), barId: () => 'a',
    };
    const clippedData: TimelineData = { revision: 'c17-left', domain: [0, 424 * S], chunks: [clippedChunk] };
    const clippedPaint: TimelinePaint = { palette: [{ colorToken: 'chart-remainder', label: 'Rest', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0)]]) };
    const onClippedMenu = vi.fn();
    // Component height 88 -> plot height 48 px (header is 40 px).
    const clippedProps = { data: clippedData, paint: clippedPaint, selectedBarId: 'a', height: 88, view: new TimelineViewStore({ time: [S, 424 * S] }), onBarMenu: onClippedMenu };
    const clippedView = shown({ ...clippedProps, rows: initial });
    clippedView.rerender(tree({ ...clippedProps, rows: reordered }));
    fireEvent.contextMenu(region());
    expect(onClippedMenu).not.toHaveBeenCalled();
    clippedView.unmount();

    // 2. Copy on r1 partially visible at the bottom of a 28 px plot (height 68 -> y = 25..28 px): menu opens inside the plot.
    const partialInitial: TimelineRows = {
      rows: initial.rows,
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(1, 3) }]]),
    };
    const partialReordered: TimelineRows = {
      rows: reordered.rows,
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 2) }]]),
    };
    const onPartialMenu = vi.fn();
    const partialView = shown({ rows: partialInitial, selectedBarId: 'a', height: 68, onBarMenu: onPartialMenu });
    partialView.rerender(tree({ rows: partialReordered, selectedBarId: 'a', height: 68, onBarMenu: onPartialMenu }));
    fireEvent.contextMenu(region());
    expect(onPartialMenu).toHaveBeenCalledTimes(1);
    expect(onPartialMenu).toHaveBeenLastCalledWith('a', { x: GUTTER + 14, y: 26.5 });
  });
});

it('starts keyboard focus at the first visible bar without moving the time view', () => {
  const left: TimelineChunk = {
    key: 'left', from: 0, to: 100 * S, carried: 0,
    start: Float64Array.of(80 * S), end: Float64Array.of(100 * S), barId: () => 'edge',
  };
  const right: TimelineChunk = {
    key: 'right', from: 100 * S, to: 200 * S, carried: 1,
    start: Float64Array.of(80 * S, 100 * S), end: Float64Array.of(100 * S, 120 * S), barId: i => itemAt(['edge', 'next'], i),
  };
  const rows: TimelineRows = {
    ...grouped,
    placements: new Map([['left', { row: Uint32Array.of(0) }], ['right', { row: Uint32Array.of(0, 1) }]]),
  };
  const time = [100 * S, 150 * S] as const, view = new TimelineViewStore({ time });
  const onBarMenu = vi.fn();
  shown({ data: { ...data, chunks: [left, right] }, rows, collapsedGroups: new Set(['pm']), view, onBarMenu });
  expect(view.get().time).toEqual(time);

  fireEvent.keyDown(region(), { key: 'ArrowRight' });
  flush();
  expect.soft(view.get().time).toEqual(time);
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledWith('next', expect.any(Object));
});

it.each([
  { place: 'ends at the left edge and shows by its least width', start: 99.9, end: 100, focus: 'other' },
  { place: 'has no length at the left edge', start: 100, end: 100, focus: 'edge' },
  { place: 'has no length at the right edge', start: 150, end: 150, focus: 'edge' },
  { place: 'ends less than half a px into the view and is not far enough in', start: 40, end: 100.05, focus: 'other' },
])('begins at a bar the plot shows and leaves the time alone: one that $place', ({ start, end, focus }) => {
  const other = { start: start < 150 ? 120 : 160, end: start < 150 ? 130 : 170 };
  const one: TimelineChunk = {
    key: 'k', from: 0, to: 200 * S, carried: 0,
    start: Float64Array.of(start * S, other.start * S), end: Float64Array.of(end * S, other.end * S), barId: i => itemAt(['edge', 'other'], i),
  };
  const rows: TimelineRows = { ...grouped, placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) };
  const time = [100 * S, 150 * S] as const, view = new TimelineViewStore({ time }), onBarMenu = vi.fn();
  shown({ data: { ...data, chunks: [one] }, rows, view, onBarMenu });
  fireEvent.keyDown(region(), { key: 'ArrowRight' });
  flush();
  expect.soft(view.get().time).toEqual(time);
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledWith(focus, expect.any(Object));
});

const oneRow = (count: number): TimelineRows => ({
  rows: [{ id: 'r0', label: 'R0' }],
  placements: new Map([['k', { row: new Uint32Array(count) }]]),
});
const edgeTime = [0, 424 * S] as const;
const edgeChunk: TimelineChunk = {
  key: 'k', from: -20 * S, to: 500 * S, carried: 0,
  start: Float64Array.of(-10 * S, 400), end: Float64Array.of(400, 490), barId: i => itemAt(['a', 'b'], i),
};
const edgeData: TimelineData = { revision: 'edge', domain: [edgeChunk.from, edgeChunk.to], chunks: [edgeChunk] };

it('C1: anchors the keyboard menu on the only pixel the bar owns outside its rounded box', () => {
  const overlap = {
    ...edgeChunk, start: Float64Array.of(0, 0, 19_400), end: Float64Array.of(20 * S, 20 * S, 20 * S),
    barId: (i: number) => itemAt(['a', 'b', 'c'], i),
  };
  const colors = {
    palette: [itemAt(paint.palette, 0), { ...itemAt(paint.palette, 1), emphasis: true }],
    colorOf: new Map([['k', Uint8Array.of(0, 1, 0)]]),
  };
  const onBarMenu = vi.fn();
  shown({ data: { ...edgeData, chunks: [overlap] }, rows: oneRow(3), paint: colors,
    view: new TimelineViewStore({ time: edgeTime, rowHeight: 4 }), selectedBarId: 'a', onBarMenu });
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: 195.5, y: 2 });
});

it.each([
  { scroll: 12, y: 6 },
  { scroll: 16, y: 4 },
])('C1: searches the visible part of a row when scroll $scroll cuts away the bar box', ({ scroll, y }) => {
  vi.stubGlobal('devicePixelRatio', 1);
  const draw = vi.spyOn(strips, 'drawStrip');
  const rows: TimelineRows = {
    rows: [{ id: 'r0', label: 'R0' }, { id: 'r1', label: 'R1' }, { id: 'r2', label: 'R2' }],
    placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 0) }]]),
  };
  const onBarMenu = vi.fn();
  shown({ rows, height: 78, view: new TimelineViewStore({ time: edgeTime, rowHeight: 24 }), selectedBarId: 'a', onBarMenu });
  scrollTo(scroll);
  const picture = draw.mock.results.at(-1)?.value;
  expect(barBox(picture.layout, picture.frame, { chunk, bar: 0, row: 0 })).toBeNull();
  fireEvent.contextMenu(canvas(), { clientX: 186.5, clientY: 2 });
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: 186.5, y: 2 });

  onBarMenu.mockClear();
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: 186.5, y });
});

it.each([
  { copy: 'in sight', row: 1, anchor: { x: 190, y: 12 } },
  { copy: 'out of sight', row: 4, anchor: null },
])('C1: checks the next copy $copy after the requested row scrolls out of sight', ({ row, anchor }) => {
  const rows: TimelineRows = {
    rows: Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, label: `R${i}` })),
    placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, row) }]]),
  };
  const onBarMenu = vi.fn();
  shown({ rows, height: 78, view: new TimelineViewStore({ time: edgeTime, rowHeight: 24 }), selectedBarId: 'a', onBarMenu });
  scrollTo(24);
  fireEvent.contextMenu(region());
  if (anchor) expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', anchor);
  else expect(onBarMenu).not.toHaveBeenCalled();
});

it('C36: updates the tooltip under a resting pointer when the device pixel ratio changes', () => {
  vi.stubGlobal('devicePixelRatio', 1);
  const adjacent = { ...edgeChunk, start: Float64Array.of(0, 400), end: Float64Array.of(400, 1000) };
  const rows = { rows: [{ id: 'r0', label: 'R0' }, { id: 'r1', label: 'R1' }],
    placements: new Map([['k', { row: Uint32Array.of(1, 1) }]]) };
  shown({ data: { ...edgeData, chunks: [adjacent] }, rows,
    view: new TimelineViewStore({ time: edgeTime, rowHeight: 2 }), describeBar: id => id });
  scrollTo(2);
  expect((canvas() as HTMLCanvasElement).width).toBe(600);
  fireEvent.pointerMove(canvas(), { clientX: 176.25, clientY: 0.75 });
  expect(screen.getByRole('tooltip').textContent).toMatch(/\nb$/);

  vi.stubGlobal('devicePixelRatio', 2);
  fireEvent(window, new Event('resize'));
  flush();
  expect((canvas() as HTMLCanvasElement).width).toBe(1200);
  expect(screen.getByRole('tooltip').textContent).toMatch(/\na$/);
});

it('C1: opens the menu on the owned split band with a fractional canvas offset', () => {
  vi.stubGlobal('devicePixelRatio', 1.25);
  const narrow = { ...edgeChunk, start: Float64Array.of(0, 0, 0, 0, 100, 100), end: Float64Array.of(100, 100, 100, 100, 200, 200), barId: (i: number) => `b${i}` };
  const colors = { palette: [{ ...itemAt(paint.palette, 0), emphasis: true }, itemAt(paint.palette, 1)], colorOf: new Map([['k', Uint8Array.of(0, 0, 0, 0, 1, 1)]]) };
  const onBarMenu = vi.fn<(id: string, at: { x: number; y: number }) => void>();
  shown({ data: { ...edgeData, chunks: [narrow] }, rows: oneRow(6), paint: colors, view: new TimelineViewStore({ time: edgeTime, rowHeight: 19.2 }), selectedBarId: 'b4', onBarMenu });
  vi.spyOn(canvas(), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100.1, 600, 24));
  fireEvent.contextMenu(canvas(), { clientX: 176.4, clientY: 105.3 });
  expect(onBarMenu).toHaveBeenLastCalledWith('b4', expect.any(Object));
  fireEvent.contextMenu(region());
  const anchor = onBarMenu.mock.lastCall?.[1];
  expect(anchor).toBeDefined();
  onBarMenu.mockClear();
  fireEvent.contextMenu(canvas(), { clientX: anchor?.x, clientY: anchor?.y });
  expect(onBarMenu).toHaveBeenCalledWith('b4', expect.any(Object));
});

it('C1: opens the menu on the only copy in sight also when it owns nothing', () => {
  const overlap = { ...edgeChunk, start: Float64Array.of(0, 0), end: Float64Array.of(20 * S, 21 * S) };
  const rows: TimelineRows = {
    rows: Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, label: `R${i}` })),
    placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1), row: Uint32Array.of(0, 4, 4) }]]),
  };
  const colors = { ...paint, colorOf: new Map([['k', Uint8Array.of(0, 1)]]) };
  const onBarMenu = vi.fn();
  shown({ data: { ...edgeData, chunks: [overlap] }, rows, paint: colors, height: 52, view: new TimelineViewStore({ time: edgeTime, rowHeight: 4 }), selectedBarId: 'a', onBarMenu, describeBar: (id: string) => id, describeBarAsName: true });
  scrollTo(16);
  fireEvent.pointerMove(canvas(), { clientX: GUTTER + 4, clientY: 2 });
  expect(screen.getByRole('tooltip').textContent).toMatch(/^b · /);
  fireEvent.contextMenu(canvas(), { clientX: GUTTER + 4, clientY: 2 });
  fireEvent.click(within(screen.getByRole('menu', { name: '막대 선택' })).getByRole('menuitem', { name: /^b\b/ }));
  expect(onBarMenu).toHaveBeenCalledWith('b', expect.any(Object));
  onBarMenu.mockClear();
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: GUTTER + 4, y: 2 });
});

it('opens the menu of a covered bar that the caller selected on its only row', () => {
  const overlap = { ...edgeChunk, start: Float64Array.of(0, 0), end: Float64Array.of(20 * S, 21 * S) };
  const rows: TimelineRows = {
    rows: Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, label: `R${i}` })),
    placements: new Map([['k', { bar: Uint32Array.of(0, 1), row: Uint32Array.of(4, 4) }]]),
  };
  const onBarMenu = vi.fn();
  shown({ data: { ...edgeData, chunks: [overlap] }, rows, paint: { ...paint, colorOf: new Map([['k', Uint8Array.of(0, 1)]]) }, height: 44, view: new TimelineViewStore({ time: edgeTime, rowHeight: 4 }), selectedBarId: 'a', onBarMenu });
  scrollTo(16);
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledWith('a', expect.any(Object));
});

it('opens the menu of a covered bar on its copy in sight also after a scroll cuts the upper one', () => {
  const overlap = { ...edgeChunk, start: Float64Array.of(0, 0), end: Float64Array.of(20 * S, 21 * S) };
  const rows: TimelineRows = {
    rows: Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, label: `R${i}` })),
    placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1, 1), row: Uint32Array.of(0, 1, 0, 1) }]]),
  };
  const onBarMenu = vi.fn();
  shown({ data: { ...edgeData, chunks: [overlap] }, rows, paint: { ...paint, colorOf: new Map([['k', Uint8Array.of(0, 1)]]) }, height: 100, view: new TimelineViewStore({ time: edgeTime, rowHeight: 4 }), selectedBarId: 'a', onBarMenu, describeBar: (id: string) => id, describeBarAsName: true });
  scrollTo(2);
  fireEvent.pointerMove(canvas(), { clientX: GUTTER + 4, clientY: 4 });
  expect(screen.getByRole('tooltip').textContent).toMatch(/^b · /);
  fireEvent.contextMenu(canvas(), { clientX: GUTTER + 4, clientY: 4 });
  fireEvent.click(within(screen.getByRole('menu', { name: '막대 선택' })).getByRole('menuitem', { name: /^b\b/ }));
  expect(onBarMenu).toHaveBeenLastCalledWith('b', expect.any(Object));
  onBarMenu.mockClear(); fireEvent.contextMenu(region());
  // The middle of the visible part of r0, the first copy in drawn order.
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: GUTTER + 4, y: 1 });
});

it('hands the menu of a pressed copy that is covered since to the copy that still shows', () => {
  // `a` owns a band of r1 at 24px a row; at 4px `b` covers it there, and only r0 still shows it.
  const overlap = { ...edgeChunk, start: Float64Array.of(0, 0), end: Float64Array.of(20 * S, 21 * S) };
  const rows: TimelineRows = {
    rows: [{ id: 'r0', label: 'R0' }, { id: 'r1', label: 'R1' }],
    placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1), row: Uint32Array.of(0, 1, 1) }]]),
  };
  const view = new TimelineViewStore({ time: edgeTime, rowHeight: 24 }), onBarMenu = vi.fn();
  shown({ data: { ...edgeData, chunks: [overlap] }, rows, paint: { ...paint, colorOf: new Map([['k', Uint8Array.of(0, 1)]]) }, view, onBarMenu, describeBar: (id: string) => id, describeBarAsName: true });
  const own = Array.from({ length: 24 }, (_, y) => 24.5 + y).find(y => {
    fireEvent.contextMenu(canvas(), { clientX: GUTTER + 4, clientY: y });
    return onBarMenu.mock.lastCall?.[0] === 'a';
  });
  fireEvent.pointerDown(canvas(), { clientX: GUTTER + 4, clientY: own, pointerId: 1, button: 0 });
  fireEvent.pointerUp(canvas(), { clientX: GUTTER + 4, clientY: own, pointerId: 1, button: 0 }); flush();
  act(() => { view.set({ rowHeight: 4 }); }); flush();
  fireEvent.pointerMove(canvas(), { clientX: GUTTER + 4, clientY: 6 });
  expect(screen.getByRole('tooltip').textContent).toMatch(/^b · /);
  fireEvent.contextMenu(canvas(), { clientX: GUTTER + 4, clientY: 6 });
  fireEvent.click(within(screen.getByRole('menu', { name: '막대 선택' })).getByRole('menuitem', { name: /^b\b/ }));
  expect(onBarMenu).toHaveBeenLastCalledWith('b', expect.any(Object));
  onBarMenu.mockClear(); fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: GUTTER + 4, y: 2 });
});

it('keeps a view that the screen set during a press that moves nothing, when Escape ends the press', () => {
  const view = new TimelineViewStore(), told = vi.fn();
  shown({ view, gestureOf: () => 'press' });
  fireEvent.pointerDown(canvas(), { clientX: GUTTER + 100, clientY: 12, pointerId: 1, button: 0, buttons: 1 });
  fireEvent.pointerMove(canvas(), { clientX: GUTTER + 160, clientY: 12, pointerId: 1, buttons: 1 });
  act(() => { view.set({ time: [10 * S, 100 * S], rowHeight: 30 }); }); flush();
  const set = view.get(); expect(set.time).toEqual([10 * S, 100 * S]);
  view.onMove(told);
  fireEvent.keyDown(region(), { key: 'Escape' }); flush();
  expect(view.get()).toEqual(set); expect(told).not.toHaveBeenCalled();
});

it.each([
  ['at the heading that holds its folded row', { folded: true, top: 0, time: edgeTime, y: 12 }],
  ['nowhere while its row is scrolled out of sight', { folded: false, top: 20 * 24, time: edgeTime, y: null }],
  ['nowhere while its time is out of sight', { folded: false, top: 0, time: [30 * S, 40 * S] as [number, number], y: null }],
])('opens the menu of a covered bar %s, and for that bar', (_, { folded, top, time, y }) => {
  // `b` lies over the whole of `a` on n1, which stands under the heading of g0.
  const overlap = { ...edgeChunk, start: Float64Array.of(0, 0), end: Float64Array.of(20 * S, 21 * S) };
  const rows: TimelineRows = { ...many(60, 10), placements: new Map([['k', { row: Uint32Array.of(1, 1) }]]) };
  const emphasised = { palette: [itemAt(paint.palette, 0), { ...itemAt(paint.palette, 1), emphasis: true }], colorOf: new Map([['k', Uint8Array.of(0, 1)]]) };
  const onBarMenu = vi.fn();
  shown({ data: { ...edgeData, chunks: [overlap] }, rows, paint: emphasised, collapsedGroups: new Set(folded ? ['g0'] : []), view: new TimelineViewStore({ time, rowHeight: 24 }), selectedBarId: 'a', onBarMenu });
  scrollTo(top);
  fireEvent.contextMenu(region());
  if (y === null) expect(onBarMenu).not.toHaveBeenCalled();
  else expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: GUTTER + 4, y: expect.any(Number) });
  if (y !== null) { expect(onBarMenu.mock.lastCall?.[1].y).toBeGreaterThanOrEqual(0); expect(onBarMenu.mock.lastCall?.[1].y).toBeLessThan(24); }
});

it('does not scroll to a cut copy of a bar while another copy is whole in sight', () => {
  const rows: TimelineRows = {
    rows: Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, label: `R${i}` })),
    placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 1) }]]),
  };
  const view = new TimelineViewStore({ rowHeight: 24 });
  shown({ data: { ...edgeData, chunks: [{ ...edgeChunk, start: Float64Array.of(0), end: Float64Array.of(20 * S) }] }, rows, view, height: 100 });
  scrollTo(22);
  act(() => { expect(view.revealBar('a', { by: 'person' })).toBe(true); }); flush();
  expect(scroller().scrollTop).toBe(22);
});

it('C6: opens the menu after bounded row reads with 50,000 ordinary overlapping bars', () => {
  const count = 50_000, time: [number, number] = [0, 1_264 * S];
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(GUTTER + 1_264);
  const dense = { ...edgeChunk, to: time[1], start: Float64Array.from({ length: count }, (_, i) => Math.max(0, i - 1) * 25), end: Float64Array.from({ length: count }, (_, i) => i ? 1_254 * S : time[1]), barId: (i: number) => i ? `b${i}` : 'a' };
  const colors = { ...paint, colorOf: new Map([['k', Uint8Array.from({ length: count }, (_, i) => Number(i > 0))]]) };
  const draws = vi.spyOn(strips, 'drawStrip');
  const onBarMenu = vi.fn();
  shown({ data: { ...edgeData, domain: time, chunks: [dense] }, rows: oneRow(count), paint: colors, view: new TimelineViewStore({ time, rowHeight: 4 }), selectedBarId: 'a', onBarMenu });
  const row = strips.rowBars(draws.mock.lastCall![0], 0), starts = row.start;
  let reads = 0;
  Object.defineProperty(row, 'start', { get() { reads++; return starts; } });
  fireEvent.contextMenu(region());
  expect.soft(onBarMenu).toHaveBeenCalledWith('a', { x: GUTTER + 1_254.5, y: 2 });
  expect(reads).toBeLessThan(10);
});

it('C7: reads changed emphasis from a new paint with the same palette', () => {
  const overlap = { ...edgeChunk, start: Float64Array.of(0, 4 * S), end: Float64Array.of(20 * S, 5 * S) };
  const colors = { palette: paint.palette.map(color => ({ ...color })), colorOf: new Map([['k', Uint8Array.of(0, 1)]]) };
  const draws = vi.spyOn(strips, 'drawStrip');
  const props = {
    data: { ...edgeData, chunks: [overlap] }, rows: oneRow(2), paint: colors,
    view: new TimelineViewStore({ time: edgeTime, rowHeight: 4 }), describeBar: (id: string) => id, describeBarAsName: true,
  };
  const { rerender } = shown(props);
  fireEvent.pointerMove(canvas(), { clientX: GUTTER + 5.5, clientY: 2 });
  expect(screen.getByRole('tooltip').textContent).toMatch(/^a · /);
  itemAt(colors.palette, 1).emphasis = true;
  rerender(tree({ ...props, paint: { ...colors } })); flush();
  expect.soft(draws.mock.results.at(-1)?.value.pixels[5]).toBe(2);
  fireEvent.pointerMove(canvas(), { clientX: GUTTER + 5.5, clientY: 2 });
  expect(screen.getByRole('tooltip').textContent).toMatch(/^b · /);
});

const sampledTokens = ['chart-series-1', 'chart-series-2', 'chart-series-3'] as const;
// Ground and the three token fallbacks have distinct red bytes.
const sampledRed = [255, 46, 11, 200];
const sampledPaint: TimelinePaint = { ...paint, palette: sampledTokens.slice(0, 2).map((colorToken, i) => ({ colorToken, label: `Color ${i}`, emphasis: false })) };

function drawnPixels(on: HTMLCanvasElement) {
  const pixels = new Uint8Array(on.width * on.height).fill(itemAt(sampledRed, 0));
  for (const { image, source: [sx = 0, sy = 0, sw = 0, sh = 0], destination: [dx = 0, dy = 0, dw = 0, dh = 0] } of blits.get(on) ?? []) {
    for (let y = Math.max(0, dy); y < Math.min(on.height, dy + dh); y++) {
      const row = Math.floor(sy + (y + 0.5 - dy) * sh / dh);
      for (let x = dx; x < Math.min(on.width, dx + dw); x++) {
        const column = Math.floor(sx + (x + 0.5 - dx) * sw / dw);
        pixels[y * on.width + x] = image.data[4 * (row * image.width + column)] ?? 0;
      }
    }
  }
  return pixels;
}

it('uses the stretched picture for pointer ownership and settles to the exact strip', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('devicePixelRatio', 2);
  const create = moving.createTimelineMoving;
  vi.spyOn(moving, 'createTimelineMoving').mockImplementation(() => create(1));
  const render = vi.spyOn(renderers, 'createTimelineRenderer');
  const view = new TimelineViewStore();
  samplePlot = true;
  shown({ view, height: 78, paint: sampledPaint });
  const on = canvas() as HTMLCanvasElement, renderer = render.mock.results.at(-1)?.value;
  blits.delete(on);
  act(() => { view.set({ time: [0, 320 * S] }); });
  flush();
  expect(blits.get(on)?.[0]?.source[2]).toBe(1024);

  function compare() {
    const image = drawnPixels(on);
    let mismatch: { x: number; y: number; actual: number; expected: number } | undefined;
    for (let y = 0; y < on.height && !mismatch; y++) for (let x = GUTTER * 2; x < on.width; x++) {
      const owner = renderer.barAtPoint((x + 0.5) / 2, (y + 0.5) / 2);
      const actual = owner ? itemAt([1, 2, 1, 1], owner.bar) : 0;
      const expected = sampledRed.indexOf(itemAt(image, y * on.width + x));
      if (actual !== expected) { mismatch = { x, y, actual, expected }; break; }
    }
    expect(mismatch).toBeUndefined();
  }

  compare();
  blits.delete(on);
  act(() => { vi.advanceTimersByTime(120); });
  flush();
  expect(blits.get(on)?.[0]?.source[2]).toBe(848);
  compare();
});

it('recolors retained moving windows on a theme change without weighing bars', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('devicePixelRatio', 2);
  const create = moving.createTimelineMoving;
  const plans = vi.fn<ReturnType<typeof create>['plan']>();
  vi.spyOn(moving, 'createTimelineMoving').mockImplementation(() => {
    const planner = create(1);
    return { ...planner, plan: plans.mockImplementation(planner.plan) };
  });
  const draws = vi.spyOn(strips, 'drawStrip');
  const view = new TimelineViewStore();
  samplePlot = true;
  shown({ view, height: 78, paint: sampledPaint });
  const on = canvas() as HTMLCanvasElement;
  act(() => { view.set({ time: [0, 320 * S] }); });
  flush();
  const before = plans.mock.results.at(-1)?.value;
  if (before?.kind !== 'windows') throw new Error('Expected moving windows');
  const previous = drawnPixels(on);

  draws.mockClear();
  blits.delete(on);
  await act(async () => { region().style.setProperty('--chart-series-1', '1 2 3'); });
  flush();

  expect(blits.get(on)?.[0]?.source[2]).toBe(1024);
  expect(plans.mock.results.at(-1)?.value).toBe(before);
  expect(draws).not.toHaveBeenCalled();
  expect(drawnPixels(on)).not.toEqual(previous);
});

describe('moving windows without bar names', () => {
  /** Mounts, moves the time and returns what the moving frame did, apart from weighing the windows themselves. */
  function move(colors: TimelinePaint, extra: Partial<TimelineProps> = {}, view = new TimelineViewStore()) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const create = moving.createTimelineMoving;
    const plans = vi.fn<ReturnType<typeof create>['plan']>(), updates = vi.fn<ReturnType<typeof create>['update']>();
    vi.spyOn(moving, 'createTimelineMoving').mockImplementation(() => {
      const planner = create(1);
      return { ...planner, plan: plans.mockImplementation(planner.plan), update: updates.mockImplementation(planner.update) };
    });
    const draws = vi.spyOn(strips, 'drawStrip');
    samplePlot = true;
    shown({ view, height: 78, paint: colors, ...extra });
    act(() => { view.set({ time: [0, 320 * S] }); });
    flush();
    // The same frame again: its windows are kept, so a strip drawn now is work the frame does on its own.
    logs.forEach(ops => { ops.length = 0; });
    draws.mockClear();
    act(() => { view.set({ time: [0, 321 * S] }); });
    flush();
    expect(plans.mock.results.at(-1)?.value.kind).toBe('windows');
    return { draws, owners: updates.mock.calls.some(call => call[5]), strokes: strokes(canvas()), outlines: strokes(region().querySelector('canvas.pointer-events-none')) };
  }
  /** The colour of each stroked box. */
  function strokes(target: Element | null) {
    let color: unknown;
    return ops(target).flatMap(([op, value]) => { if (op === '=strokeStyle') color = value; return op === 'strokeRect' ? [color] : []; });
  }
  const filled = (...fills: `#${string}`[]): TimelinePaint => ({ ...sampledPaint, palette: fills.map((colorHex, i) => ({ colorToken: 'chart-remainder', colorHex, label: `Color ${i}`, emphasis: i > 0 })) });
  const outline = 'rgb(20,40,160)', card = 'rgb(255,255,255)';

  it.each([
    ['#ffffff', '#ffffff', [outline]],
    ['#9cc9fa', '#00b4ff', [outline]],
    ['#1428a0', '#00b4ff', [outline, card]],
    ['#00b4ff', '#1428a0', [outline, card]],
  ] as const)('reads nothing more for %s under %s, and strokes only the outline of the chosen bar', (own, cover, expected) => {
    const both = { ...chunk, start: Float64Array.of(10 * S, 10 * S), end: Float64Array.of(200 * S, 200 * S), barId: (i: number) => itemAt(['under', 'over'], i) };
    const moved = move({ ...filled(own, cover), colorOf: new Map([['k', Uint8Array.of(0, 1)]]) }, {
      data: { ...data, chunks: [both] }, rows: { rows: plain.rows, placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) },
      selectedBarId: 'under',
    }, new TimelineViewStore({ rowHeight: 7 }));
    expect(moved.strokes).toEqual([]);
    expect(moved.outlines).toEqual(expected);
    expect(moved.owners).toBe(false);
    expect(moved.draws).not.toHaveBeenCalled();
  });

  it.each([[[0, 424 * S], 'exact'], [[0, 320 * S], 'windows']] as const)('shows at every pixel the fill of the bar the pointer finds there (view %j, %s)', (time, kind) => {
    const create = moving.createTimelineMoving, plans = vi.fn<ReturnType<typeof create>['plan']>();
    vi.spyOn(moving, 'createTimelineMoving').mockImplementation(() => {
      const planner = create(1);
      return { ...planner, plan: plans.mockImplementation(planner.plan) };
    });
    const render = vi.spyOn(renderers, 'createTimelineRenderer'), view = new TimelineViewStore({ rowHeight: 20 });
    // A white bar stands just before two emphasised bars that overlap, all within the two columns of a shortest bar.
    const near = { ...chunk, start: Float64Array.of(10 * S, 10.1 * S, 10.15 * S), end: Float64Array.of(10.1 * S, 10.3 * S, 10.4 * S) };
    samplePlot = true;
    shown({ view, height: 78, paint: { ...filled('#ffffff', '#00b4ff'), colorOf: new Map([['k', Uint8Array.of(0, 1, 1)]]) },
      data: { ...data, chunks: [near] }, rows: { rows: plain.rows, placements: new Map([['k', { row: Uint32Array.of(0, 0, 0) }]]) } });
    const on = canvas() as HTMLCanvasElement;
    if (kind === 'windows') {
      blits.delete(on);
      act(() => { view.set({ time }); }); flush();
      expect(plans.mock.results.at(-1)?.value.kind).toBe('windows');
    }
    const renderer = render.mock.results.at(-1)?.value, image = drawnPixels(on), found = new Set<number>();
    for (let y = 0; y < 20; y++) for (let x = GUTTER; x < GUTTER + 40; x++) {
      const owner = renderer.barAtPoint(x + 0.5, y + 0.5);
      // Red bytes: the card, the white bar as it is painted, the emphasised bars.
      expect(image[y * on.width + x], `${x},${y}`).toBe(owner ? itemAt([205, 0, 0], owner.bar) : 255);
      if (owner) found.add(owner.bar);
    }
    expect([...found]).toEqual(expect.arrayContaining([1, 2]));
    expect(strokes(on)).toEqual([]);
  });
});

/** The seed after `draws` more draws, so each case of a split sweep keeps the scenes it had as one run. */
function seedAfter(seed: number, draws: number) {
  for (let i = 0; i < draws; i++) seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed;
}

const sampledHeights = [1.5, 2.01, 4, 4.2, 8.4, 24], sampledModes = ['plain', 'open', 'folded'], sampledBars = 100;
// One case for each height: all of them in one test pass the time limit on a slow machine.
it.each([1, 1.25, 2].flatMap(dpr => sampledHeights.map((rowHeight, at) => ({ dpr, rowHeight, at }))))('C32: samples the canvas picture against the pointer at DPR $dpr, row height $rowHeight', ({ dpr, rowHeight, at }) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('devicePixelRatio', dpr);
  const render = vi.spyOn(renderers, 'createTimelineRenderer');
  let seed = seedAfter(4934, at * sampledModes.length * sampledBars);
  for (const mode of sampledModes) {
    const bars = Array.from({ length: sampledBars }, (_, i) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const start = itemAt([0, 1, 2, 14, 15], Math.floor(i / 20)) * S;
      return { start, end: start + (3 + seed % 7) * S, row: i % 20, color: 1 + (i % 3) };
    });
    const chunk = { ...edgeChunk, start: Float64Array.from(bars, b => b.start), end: Float64Array.from(bars, b => b.end), barId: (i: number) => `b${i}` };
    const rows: TimelineRows = {
      rows: Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, label: `R${i}`, group: i < 2 ? 'g' : undefined })),
      groups: mode === 'plain' ? undefined : [{ id: 'g', label: 'Group' }],
      placements: new Map([['k', { row: Uint32Array.from(bars, b => b.row) }]]),
    };
    const palette = sampledTokens.map((colorToken, i) => ({ colorToken, label: `Color ${i}`, emphasis: false }));
    const colors = { palette, colorOf: new Map([['k', Uint8Array.from(bars, b => b.color - 1)]]) };
    samplePlot = true;
    const props = { data: { ...edgeData, chunks: [chunk] }, rows, paint: colors, height: 52, view: new TimelineViewStore({ time: edgeTime, rowHeight }), collapsedGroups: new Set(mode === 'folded' ? ['g'] : []) };
    const app = shown(props);
    const on = canvas() as HTMLCanvasElement, renderer = render.mock.results.at(-1)?.value;
    function compare(stage: string) {
      expect(blits.get(on)?.length, stage).toBeGreaterThan(0);
      const pixels = drawnPixels(on), ratio = on.width / 600;
      const left = Math.round(GUTTER * ratio);
      let mismatch: object | undefined;
      for (let y = 0; y < on.height && !mismatch; y++) for (let x = left; x < on.width; x++) {
        const owner = renderer.barAtPoint((x + 0.5) / ratio, (y + 0.5) / ratio);
        const hit = owner ? itemAt(bars, owner.bar).color : 0, drawn = sampledRed.indexOf(itemAt(pixels, y * on.width + x));
        if (hit !== drawn) { mismatch = { stage, mode, rowHeight, ratio, x, y, hit, drawn }; break; }
      }
      expect.soft(mismatch).toBeUndefined();
    }
    compare('initial');
    blits.delete(on); scrollTo(rowHeight + 0.1);
    compare('scrolled');
    if (rowHeight < 4) {
      vi.advanceTimersByTime(120);
      vi.advanceTimersByTime(30); flush();
      compare('resting');
    }
    blits.delete(on); itemAt(palette, 1).emphasis = true;
    app.rerender(tree({ ...props, paint: { ...colors } })); flush();
    compare('changed paint');
    app.unmount();
  }
});

it('moves time to reveal a left-edge sliver and begins keyboard focus at the bar far enough in', () => {
  const view = new TimelineViewStore({ time: edgeTime }), onSelectBar = vi.fn();
  shown({ data: edgeData, rows: oneRow(2), view, onSelectBar });
  expect(view.revealBar('a')).toBe(true);
  flush();
  expect.soft(view.get().time).toEqual([-20 * S, 404 * S]);
  view.set({ time: edgeTime });
  flush();
  fireEvent.keyDown(region(), { key: 'ArrowRight' });
  fireEvent.keyDown(region(), { key: 'Enter' });
  expect(onSelectBar).toHaveBeenCalledWith('b');
});

it('opens the menu on the pixel the left-clipped bar wins inside its rounded span', () => {
  const onBarMenu = vi.fn();
  shown({ data: edgeData, rows: oneRow(2), view: new TimelineViewStore({ time: edgeTime }), selectedBarId: 'a', onBarMenu, describeBar: (id: string) => id, describeBarAsName: true });
  fireEvent.pointerMove(canvas(), point(0.5));
  expect(screen.getByRole('tooltip').textContent).toMatch(/^a · /);
  fireEvent.contextMenu(canvas(), point(0.5));
  fireEvent.click(within(screen.getByRole('menu', { name: '막대 선택' })).getByRole('menuitem', { name: /^a\b/ }));
  expect(onBarMenu).toHaveBeenLastCalledWith('a', { x: GUTTER + 0.5, y: 12 });
  onBarMenu.mockClear();
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: GUTTER + 0.5, y: 12 });
});

it('outlines the left-clipped bar at its minimum rounded span', () => {
  shown({ data: edgeData, rows: oneRow(2), view: new TimelineViewStore({ time: edgeTime }), selectedBarId: 'a' });
  const stroke = overlayOps().filter(op => op[0] === 'strokeRect').at(-1);
  expect(Number(stroke?.[1]) + Number(stroke?.[3]) + CHART_MARKS.rangeOutlineWidth / 2).toBeGreaterThanOrEqual(GUTTER + 1);
});

it('moves the menu to the nearest pixel of the focused bar when an emphasis covers its usual place', () => {
  const overlap = { ...edgeChunk, start: Float64Array.of(0, 4 * S), end: Float64Array.of(20 * S, 5 * S) };
  const overlapPaint = {
    palette: [{ ...itemAt(paint.palette, 0), emphasis: true }, itemAt(paint.palette, 1)],
    colorOf: new Map([['k', Uint8Array.of(1, 0)]]),
  };
  const onBarMenu = vi.fn<(id: string, at: { x: number; y: number }) => void>();
  shown({ data: { ...edgeData, chunks: [overlap] }, rows: oneRow(2), paint: overlapPaint, view: new TimelineViewStore({ time: edgeTime, rowHeight: 4 }), onBarMenu, describeBar: (id: string) => id, describeBarAsName: true });
  fireEvent.pointerMove(canvas(), { clientX: GUTTER + 4, clientY: 2 });
  expect(screen.getByRole('tooltip').textContent).toMatch(/^b · /);
  fireEvent.contextMenu(canvas(), { clientX: GUTTER + 4, clientY: 2 });
  fireEvent.click(within(screen.getByRole('menu', { name: '막대 선택' })).getByRole('menuitem', { name: /^b\b/ }));
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('b', { x: GUTTER + 4, y: 2 });
  onBarMenu.mockClear();
  fireEvent.keyDown(region(), { key: 'ArrowRight' });
  flush();
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: GUTTER + 3.5, y: 2 });
});

it('begins focus at the bar far enough in even when an earlier bar touches the view', () => {
  const onSelectBar = vi.fn();
  const alone = { ...edgeChunk, start: Float64Array.of(-60 * S, 20 * S), end: Float64Array.of(50, 30 * S), from: -70 * S };
  shown({ data: { ...edgeData, domain: [alone.from, alone.to], chunks: [alone] }, rows: oneRow(2), view: new TimelineViewStore({ time: edgeTime }), onSelectBar });
  fireEvent.keyDown(region(), { key: 'ArrowRight' });
  fireEvent.keyDown(region(), { key: 'Enter' });
  expect(onSelectBar).toHaveBeenCalledWith('b');
});

it('opens the menu on a later copy that wins a pixel, with a fallback for a fully covered bar', () => {
  const short = { ...edgeChunk, start: Float64Array.of(0, 100), end: Float64Array.of(100, 5 * S) };
  const rows: TimelineRows = {
    rows: [...oneRow(2).rows, { id: 'r1', label: 'R1' }],
    placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1), row: Uint32Array.of(0, 1, 0) }]]),
  };
  const onBarMenu = vi.fn();
  const props = { data: { ...edgeData, chunks: [short] }, rows, view: new TimelineViewStore({ time: edgeTime, rowHeight: 4 }), onBarMenu };
  const { rerender } = shown(props);
  fireEvent.keyDown(region(), { key: 'ArrowRight' });
  flush();
  fireEvent.contextMenu(region());
  expect.soft(onBarMenu).toHaveBeenLastCalledWith('a', { x: GUTTER + 1, y: 6 });
  onBarMenu.mockClear();
  rerender(tree({ ...props, rows: oneRow(2) }));
  flush();
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: GUTTER + 1, y: 2 });
});

// The four scenes of one ratio take 303 draws.
it.each([[1, 0], [1.25, 303], [2, 606]])('anchors each bar that wins a visible pixel at a point barAt gives to the same bar in seeded scenes at DPR %s', (dpr, drawn) => {
  let seed = seedAfter(0x4934c, drawn);
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  vi.stubGlobal('devicePixelRatio', dpr);
  for (let trial = 0; trial < 4; trial++) {
    const rowHeight = trial === 0 ? 4 : 4 + random() * 20;
    const bars = Array.from({ length: 18 }, () => {
      const start = Math.round((random() * 34 - 6) * S);
      return { start, end: start + Math.round(random() * (random() < 0.5 ? 800 : 18 * S)), color: Math.floor(random() * 3) };
    });
    bars.push({ start: 423.9 * S, end: 430 * S, color: 0 }, { start: 424 * S, end: 430 * S, color: 2 });
    // Keep a trimmed column lit beyond a covered bar's box, away from the random cluster.
    bars.push({ start: 100 * S, end: 120 * S, color: 3 }, { start: 100 * S, end: 120 * S, color: 4 },
      { start: 119_400, end: 120 * S, color: 3 });
    bars.sort((a, b) => a.start - b.start);
    const chunk = { ...edgeChunk, start: Float64Array.from(bars, b => b.start), end: Float64Array.from(bars, b => b.end), barId: (i: number) => `bar-${i}` };
    const data = { ...edgeData, chunks: [chunk] }, rows = oneRow(bars.length), layout = layoutTimeline(data, rows);
    const paint: TimelinePaint = {
      palette: [
        ...Array.from({ length: 3 }, (_, i) => ({ colorToken: 'chart-series-1' as const, label: `Color ${i}`, emphasis: random() < 0.35 })),
        { colorToken: 'chart-series-1', label: 'Color 3', emphasis: false },
        { colorToken: 'chart-series-1', label: 'Color 4', emphasis: true },
      ],
      colorOf: new Map([['k', Uint8Array.from(bars, b => b.color)]]),
    };
    const frame = { view: edgeTime, width: 424, columns: Math.round(424 * dpr), height: 40, scroll: 0, rowHeight, dpr };
    const strip = drawStrip(layout, paint, frame);
    const winners = new Map<string, { place: BarPlace; pixels: { x: number; y: number }[] }>();
    const find = (x: number, y: number) => { const hit = barAt(strip, x, y); return hit?.chunk.barId(hit.bar); };
    for (let y = 0.5; y / dpr < frame.height; y++) {
      for (let x = 0.5; x / dpr < frame.width; x++) {
        const place = barAt(strip, x / dpr, y / dpr);
        if (!place) continue;
        const id = place.chunk.barId(place.bar);
        let winner = winners.get(id);
        if (!winner) winners.set(id, winner = { place, pixels: [] });
        winner.pixels.push({ x: x / dpr, y: y / dpr });
      }
    }
    expect(winners.size).toBeGreaterThan(0);
    const onBarMenu = vi.fn<(id: string, at: { x: number; y: number }) => void>();
    const props = { data, rows, paint, view: new TimelineViewStore({ time: edgeTime, rowHeight }), height: 80, onBarMenu };
    const { rerender, unmount } = shown(props);
    for (const [selectedBarId, { place, pixels }] of winners) {
      rerender(tree({ ...props, selectedBarId }));
      flush();
      onBarMenu.mockClear();
      fireEvent.contextMenu(region());
      const anchor = onBarMenu.mock.lastCall?.[1];
      expect(anchor && find(anchor.x - GUTTER, anchor.y), `DPR ${dpr}, scene ${trial}, ${selectedBarId}`).toBe(selectedBarId);
      const box = barBox(layout, frame, place)!;
      const left = Math.max(0, box.x), right = Math.min(frame.width, box.x + box.width);
      const x = right - left > 4 ? left + 4 : (left + right) / 2, y = (Math.max(0, box.y) + Math.min(frame.height, box.y + box.height)) / 2;
      if (find(x, y) === selectedBarId) expect(anchor).toEqual({ x: GUTTER + x, y });
      else expect(Math.abs(anchor!.x - GUTTER - x)).toBeCloseTo(Math.min(...pixels.map(pixel => Math.abs(pixel.x - x))));
    }
    unmount();
  }
});

it.each([
  { place: 'only touches the view', start: 99.9, end: 100, moved: [74.95, 124.95] },
  { place: 'runs so little into the view that a narrow plot leaves it out', start: 80, end: 100.2, moved: [65.1, 115.1] },
  { place: 'runs into the view', start: 80, end: 110, moved: [100, 150] },
  { place: 'starts in the view with a sliver', start: 149.9, end: 180, moved: [139.95, 189.95] },
])('brings a bar into sight on request also before the width is known: one that $place', ({ start, end, moved }) => {
  const one: TimelineChunk = { key: 'k', from: 0, to: 200 * S, carried: 0, start: Float64Array.of(start * S), end: Float64Array.of(end * S), barId: () => 'left' };
  const view = new TimelineViewStore({ time: [100 * S, 150 * S] });
  // jsdom has no layout: this is a panel that is hidden, or not measured yet.
  shown({ data: { ...data, chunks: [one] }, rows: { ...grouped, placements: new Map([['k', { row: Uint32Array.of(0) }]]) }, view });
  expect(view.revealBar('left')).toBe(true);
  flush();
  expect(view.get().time?.map(Math.round)).toEqual(moved.map(second => Math.round(second * S)));
});

it.each(['reveal', 'first key', 'later key'])('leaves both ends of the view exactly as they are for a point on its right edge: %s', move => {
  // The middle of these ends, less half their distance, is not the same number again.
  const base = 1798502400000, from = 1798502400000.0002, to = 1798502450000, later = move === 'later key', only = move === 'first key';
  const points: TimelineChunk = {
    key: 'k', from: base - S, to: to + S, carried: 0,
    start: only ? Float64Array.of(to) : Float64Array.of(base + 10 * S, to), end: only ? Float64Array.of(to) : Float64Array.of(base + 20 * S, to),
    barId: bar => !only && bar === 0 ? 'inside' : 'point',
  };
  const rows: TimelineRows = { rows: [{ id: 'r0', label: 'Row 0' }, { id: 'r1', label: 'Row 1' }], placements: new Map([['k', { row: only ? Uint32Array.of(0) : Uint32Array.of(later ? 0 : 1, later ? 0 : 1) }]]) };
  const view = new TimelineViewStore({ time: [from, to] }), onBarMenu = vi.fn();
  shown({ data: { ...data, domain: [base - S, to + S], chunks: [points] }, rows, view, onBarMenu, selectedBarId: move === 'reveal' ? 'point' : null, paint: { ...paint, colorOf: new Map() } });
  if (move === 'reveal') act(() => { expect(view.revealBar('point')).toBe(true); });
  else fireEvent.keyDown(region(), { key: 'ArrowRight' });
  if (later) fireEvent.keyDown(region(), { key: 'ArrowRight' });
  flush();
  expect(view.get().time).toEqual([from, to]);
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenLastCalledWith('point', { x: expect.any(Number), y: expect.any(Number) });
});

it.each([
  { request: 'reveal', from: 0, to: 144 }, { request: 'key', from: 0, to: 144 }, { request: 'Home', from: 0, to: 144 }, { request: 'End', from: 0, to: 144 },
  { request: 'reveal', from: 240, to: 192 }, { request: 'reveal', from: 168, to: 168 },
])('scrolls the least that shows the row whole for $request from $from', ({ request, from, to }) => {
  const rows = { ...many(15, 15), groups: undefined, placements: new Map([['k', { row: Uint32Array.of(8, 9, 10, 11) }]]) };
  const view = new TimelineViewStore();
  shown({ rows, view, height: 112 });
  if (from) scrollTo(from);
  if (request === 'reveal') act(() => { expect(view.revealBar('a')).toBe(true); });
  else fireEvent.keyDown(region(), { key: request === 'key' ? 'ArrowRight' : request });
  flush();
  expect(scroller().scrollTop).toBe(to);
});

describe('C18: keyboard menu anchor', () => {
  it.each([
    { clip: 'at the top', scroll: 34, from: 0, bar: 'a', visible: { left: 186, right: 215, top: 0, bottom: 1 } },
    { clip: 'at the bottom', scroll: 0, from: 0, bar: 'b', visible: { left: 194, right: 211, top: 36, bottom: 38 } },
    { clip: 'at the left', scroll: 0, from: 38, bar: 'a', visible: { left: 176, right: 178, top: 24, bottom: 35 } },
    { clip: 'at the right', scroll: 0, from: -413, bar: 'a', visible: { left: 598, right: 600, top: 24, bottom: 35 } },
    { clip: 'fully above', scroll: 35, from: 0, bar: 'a', visible: null },
    { clip: 'at the left edge', scroll: 0, from: 40, bar: 'a', visible: { left: 176, right: 178, top: 24, bottom: 35 } },
    { clip: 'fully left', scroll: 0, from: 41, bar: 'a', visible: null },
  ])('uses only the visible bar when it is clipped $clip', ({ scroll, from, bar, visible }) => {
    const onBarMenu = vi.fn<(id: string, point: { x: number; y: number }) => void>();
    const overlapping = { ...chunk, start: Float64Array.of(10 * S, 18 * S), end: Float64Array.of(40 * S, 36 * S) };
    const rows: TimelineRows = {
      rows: [{ id: 'r0', label: 'R0' }, { id: 'r1', label: 'R1', group: 'g' }, { id: 'r2', label: 'R2', group: 'g' }, { id: 'r3', label: 'R3' }, { id: 'r4', label: 'R4' }],
      groups: [{ id: 'g', label: 'Group' }],
      placements: new Map([['k', { row: Uint32Array.of(1, 2) }]]),
    };
    const view = new TimelineViewStore({ time: [from * S, (from + 424) * S] });
    shown({ data: { ...data, domain: [-500 * S, 500 * S], chunks: [overlapping] }, rows, collapsedGroups: new Set(['g']), height: 78, view, selectedBarId: bar, onBarMenu });
    scrollTo(scroll);
    fireEvent.contextMenu(region());
    if (!visible) {
      expect(onBarMenu).not.toHaveBeenCalled();
      return;
    }
    expect(onBarMenu).toHaveBeenCalledTimes(1);
    const [id, anchor] = itemAt(onBarMenu.mock.calls, 0);
    expect(id).toBe(bar);
    expect(anchor.x).toBeGreaterThanOrEqual(visible.left);
    expect(anchor.x).toBeLessThan(visible.right);
    expect(anchor.y).toBeGreaterThan(visible.top);
    expect(anchor.y).toBeLessThan(visible.bottom);
  });
});

describe.each([176, 424].flatMap(width => [false, true].flatMap(folded =>
  [false, true].map(measured => ({ width, folded, measured })),
)))('bar sight at $width px (folded $folded, measured $measured)', ({ width, folded, measured }) => {
  const cases = [
    { bar: 'left of view', start: 60, end: 80, to: 95, px: [0, 0] },
    { bar: 'long ending on left', start: 40, end: 100, to: 95, px: [2, 2] },
    { bar: 'short ending on left', start: 99.9, end: 100, to: 124.95, px: [2, 2] },
    { bar: 'less than 1/50 in on left', start: 40, end: 100.2, to: 95.1, px: [2, 2] },
    { bar: 'at least 1/50 in on left', start: 40, end: 101, to: 150, px: [3, 7] },
    { bar: 'point on left', start: 100, end: 100, to: 150, px: [2, 2] },
    { bar: 'inside', start: 110, end: 120, to: 150, px: [34, 84] },
    { bar: 'wider than view', start: 60, end: 200, to: 150, px: [176, 424] },
    { bar: 'wider than domain', start: -20, end: 450, to: 150, px: [176, 424] },
    { bar: 'sliver on right', start: 149.9, end: 180, to: 189.95, px: [2, 2] },
    { bar: 'starts on right', start: 150, end: 180, to: 190, px: [2, 2] },
    { bar: 'point on right', start: 150, end: 150, to: 150, px: [2, 2] },
    { bar: 'right of view', start: 200, end: 220, to: 235, px: [0, 0] },
    { bar: 'carried ends at domain start', start: -40, end: 0, to: 50, px: [0, 0], after: 2 },
    { bar: 'carried ends 1 ms into domain', start: -40, end: 0.001, to: 50, px: [0, 0], after: 2 },
    { bar: 'starts at domain end', start: 424, end: 440, to: 424, px: [0, 0], after: 2 },
    { bar: 'runs past domain end', start: 423.999, end: 450, to: 424, px: [0, 0], after: 2 },
  ];

  it.each(cases)('$bar through reveal, first key and later key', ({ start, end, to, px, after }) => {
    let known = measured;
    let resize: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => known ? GUTTER + width : 0);
    const strip = vi.spyOn(strips, 'drawStrip');
    const initial = [100 * S, 150 * S] as const;
    const expected = [Math.round((to - 50) * S), Math.round(to * S)];
    const count = () => {
      const last = strip.mock.results.at(-1)?.value as strips.Strip | undefined;
      if (!last) throw new Error('No strip drawn');
      return last.pixels.subarray(0, last.lines.length * last.width).filter(pixel => pixel === 1).length;
    };
    for (const move of ['reveal', 'first key', 'later key'] as const) {
      known = measured;
      const later = move === 'later key';
      const own: TimelineChunk = {
        key: 'own', from: 0, to: 425 * S, carried: Number(start < 0),
        start: Float64Array.of(start * S), end: Float64Array.of(end * S), barId: () => 'target',
      };
      const seed: TimelineChunk = {
        key: 'seed', from: 0, to: 424 * S, carried: 0,
        start: Float64Array.of(120 * S), end: Float64Array.of(125 * S), barId: () => 'seed',
      };
      const rows: TimelineRows = {
        rows: [{ id: 'seed', label: 'Seed' }, { id: 'target', label: 'Target', group: 'g' }],
        groups: [{ id: 'g', label: 'Group' }],
        placements: new Map([['own', { row: Uint32Array.of(1) }], ...(later ? [['seed', { row: Uint32Array.of(0) }] as const] : [])]),
      };
      const view = new TimelineViewStore({ time: initial });
      const onBarMenu = vi.fn();
      const app = render(tree({
        data: { ...data, chunks: later ? [seed, own] : [own] }, rows, view, onBarMenu,
        selectedBarId: move === 'reveal' ? 'target' : null,
        paint: { ...paint, colorOf: new Map([['seed', Uint8Array.of(1)], ['own', Uint8Array.of(0)]]) },
        collapsedGroups: new Set(folded ? ['g'] : []),
      }));
      if (measured) {
        flush();
        expect.soft(count(), move).toBe(px[width === 176 ? 0 : 1]);
      }
      if (later) {
        fireEvent.keyDown(region(), { key: 'ArrowRight' });
        flush();
        fireEvent.contextMenu(region());
        expect(onBarMenu).toHaveBeenLastCalledWith('seed', expect.any(Object));
        expect(view.get().time).toEqual(initial);
      }
      if (move === 'reveal') {
        act(() => { expect(view.revealBar('target')).toBe(true); });
      } else fireEvent.keyDown(region(), { key: later ? 'ArrowDown' : 'ArrowRight' });
      flush();
      expect.soft(view.get().time?.map(Math.round), move).toEqual(expected);
      known = true;
      act(() => { resize?.([], {} as ResizeObserver); });
      flush();
      fireEvent.contextMenu(region());
      expect.soft(onBarMenu, move).toHaveBeenLastCalledWith('target', { x: expect.any(Number), y: expect.any(Number) });
      if (after === undefined) expect.soft(count(), move).toBeGreaterThanOrEqual(2);
      else expect.soft(count(), move).toBe(after);
      if (!measured) {
        act(() => { view.set({ time: initial }); });
        flush();
        expect.soft(count(), move).toBe(px[width === 176 ? 0 : 1]);
      }
      app.unmount();
    }
  });
});

const keptRows = (ids = Array.from({ length: 40 }, (_, i) => `r${i}`), target = 'r8'): TimelineRows => ({
  rows: ids.map(id => ({ id, label: id })),
  placements: new Map([['k', { bar: Uint32Array.of(0), row: Uint32Array.of(ids.indexOf(target)) }]]),
});

describe('a timeline behind a Suspense fallback goes on as in a hidden panel', () => {
  let box: ReturnType<typeof installTimelineScrollBox>;
  beforeEach(() => { box = installTimelineScrollBox(element => {
    for (let at: Element | null = element; at; at = at.parentElement) if (at instanceof HTMLElement && at.style.display === 'none') return false;
    return true;
  }); });
  afterEach(() => { box.restore(); vi.useRealTimers(); });

  function mount(extra: Partial<TimelineProps> = {}) {
    const view = new TimelineViewStore();
    let props = { rows: keptRows(), height: 112, view, ...extra }, late = false, ready = () => {};
    let later = new Promise<void>(() => {});
    const Late = () => { use(later); return null; };
    const page = () => <Suspense fallback={<p>loading</p>}>{tree(props)}{late && <Late />}</Suspense>;
    const { container, rerender } = render(page()); flush();
    const scroll = () => { const node = container.querySelector<HTMLElement>('.overflow-y-auto'); if (!node) throw new Error('Expected timeline scroll box'); return node; };
    return {
      view, scroll,
      async hide(drawn = true) {
        later = new Promise(resolve => { ready = resolve; }); late = true;
        await act(async () => { rerender(page()); await Promise.resolve(); }); if (drawn) flush();
        expect(screen.getByText('loading')).toBeInTheDocument();
      },
      /** Leaves from where it is, visible or behind the fallback, and opens the same view again. */
      reopen() { rerender(<p>gone</p>); late = false; rerender(page()); flush(); },
      async show(next: Partial<TimelineProps> = {}) {
        props = { ...props, ...next }; late = false;
        await act(async () => { rerender(page()); ready(); await later; });
        expect(screen.queryByText('loading')).toBeNull();
        fireEvent(window, new Event('resize')); flush();
      },
    };
  }

  it('keeps the part of the top row and the pressed copy of a bar', async () => {
    const twice: TimelineRows = { rows: keptRows().rows, placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(1, 2) }]]) };
    const onBarMenu = vi.fn(), t = mount({ rows: twice, onBarMenu });
    t.scroll().scrollTop = 7; fireEvent.scroll(t.scroll()); flush();
    const lower = { ...point(20, 2), clientY: 53 };
    fireEvent.pointerDown(canvas(), lower); fireEvent.pointerUp(canvas(), lower); flush();
    fireEvent.contextMenu(region());
    await t.hide(); await t.show();
    expect(t.scroll().scrollTop).toBe(7);
    fireEvent.contextMenu(region());
    const [before] = onBarMenu.mock.calls;
    expect(before).toEqual(['a', expect.objectContaining({ y: 53 })]); expect(onBarMenu.mock.calls).toEqual([before, before]);
  });

  it.each([true, false])('closes the tooltip, and keeps it closed on the way back (a frame behind the fallback: %s)', async drawn => {
    const t = mount({ rows: keptRows(undefined, 'r1') });
    fireEvent.pointerMove(canvas(), point(20, 1));
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await t.hide(drawn); await t.show();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('opens again at the start of the top row when it was left in sight', () => {
    const t = mount();
    t.scroll().scrollTop = 79; fireEvent.scroll(t.scroll()); flush();
    t.reopen();
    expect(t.scroll().scrollTop).toBe(72);
  });

  it('opens again at the same place, or at the bar asked for, when it was left behind the fallback', async () => {
    const t = mount();
    t.scroll().scrollTop = 79; fireEvent.scroll(t.scroll()); flush();
    await t.hide(); fireEvent(window, new Event('resize')); flush(); t.reopen();
    expect(t.scroll().scrollTop).toBe(79);
    act(() => { t.view.set({ topRowId: null }); }); flush();
    await t.hide(); act(() => { expect(t.view.revealBar('a')).toBe(true); }); t.reopen();
    expect(t.scroll().scrollTop).toBe(144);
  });

  it('aligns a row asked for behind the fallback, also the one at the top', async () => {
    const t = mount();
    t.scroll().scrollTop = 24 * 3 + 7; fireEvent.scroll(t.scroll()); flush();
    await t.hide(); act(() => { t.view.set({ topRowId: 'r3' }); }); await t.show();
    expect(t.scroll().scrollTop).toBe(24 * 3);
  });

  it('finds a row that only comes with the reveal', async () => {
    const t = mount();
    await t.hide(); act(() => { t.view.set({ topRowId: 'added' }); });
    await t.show({ rows: keptRows(['r0', 'r1', 'r2', 'added', ...Array.from({ length: 37 }, (_, i) => `r${i + 3}`)]) });
    expect(t.view.get().topRowId).toBe('added'); expect(t.scroll().scrollTop).toBe(24 * 3);
  });

  it('keeps the turns of a wheel before, behind and after the fallback one step', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const t = mount(), moves = vi.fn(), before = t.view.get().time;
    t.view.onMove(moves);
    const turn = (from: number, to: number) => { act(() => { t.view.set({ time: [from * S, to * S] }, { by: 'person', run: 'wheel' }); }); };
    turn(100, 300); await t.hide(); turn(120, 280); await t.show(); turn(140, 260);
    act(() => { vi.advanceTimersByTime(150); });
    expect(moves.mock.calls.map(([move]) => (move as { phase: string }).phase)).toEqual(['start', 'end']);
    fireEvent.keyDown(region(), { ctrlKey: true, code: 'KeyZ', key: 'z' }); flush();
    expect(t.view.get().time).toEqual(before);
  });
});

describe('kept Timeline row', () => {
  let box: ReturnType<typeof installTimelineScrollBox>;
  beforeEach(() => { box = installTimelineScrollBox(); });
  afterEach(() => { box.restore(); vi.useRealTimers(); });

  function mount(extra: Partial<TimelineProps> = {}, initialHidden = false) {
    const view = new TimelineViewStore();
    let props = { rows: keptRows(), height: 112, view, ...extra }, hidden = initialHidden, present = true;
    const element = () => <div hidden={hidden}>{present && tree(props)}</div>;
    const result = render(element());
    const scroll = () => {
      const node = result.container.querySelector<HTMLElement>('.overflow-y-auto');
      if (!node) throw new Error('Expected timeline scroll box');
      return node;
    };
    const update = (next: Partial<TimelineProps>) => { props = { ...props, ...next }; result.rerender(element()); };
    const resize = (plot: number) => { update({ height: 40 + plot }); flush(); };
    const hide = (notify = true) => { hidden = true; result.rerender(element()); if (notify) fireEvent.scroll(scroll()); };
    const show = (notify = true) => { hidden = false; result.rerender(element()); if (notify) fireEvent(window, new Event('resize')); };
    const leave = () => { present = false; result.rerender(element()); };
    const remount = () => { present = true; result.rerender(element()); };
    const event = () => { fireEvent.scroll(scroll()); };
    const ask = () => { act(() => { expect(view.revealBar('a')).toBe(true); }); };
    const top = (topRowId: string) => { act(() => { view.set({ topRowId }); }); };
    flush();
    return { view, scroll, update, resize, hide, show, leave, remount, event, ask, top, unmount: result.unmount };
  }

  const undo = () => { fireEvent.click(screen.getByRole('button', { name: '보기 되돌리기', hidden: true })); flush(); };

  it('ends a detached wheel at rest after opening on a frame', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore({ time: data.domain }), moves = vi.fn();
    view.onMove(moves);
    view.set({ time: [50 * S, 250 * S] }, { run: 'wheel' });
    const t = mount({ view }, true);
    const panel = t.scroll().closest<HTMLElement>('[hidden]');
    if (!panel) throw new Error('Expected a hidden panel');
    panel.hidden = false;
    fireEvent(window, new Event('resize')); flush();
    expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start']);
    act(() => { vi.advanceTimersByTime(150); });
    expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start', 'end']);
  });

  it('keeps both undo steps when a linked wheel crosses opening', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore({ time: [0, 45 * S] }), t = mount({ view });
    act(() => { view.set({ time: [45 * S, 90 * S] }, { by: 'person' }); });
    t.hide();
    const moves = vi.fn(); view.onMove(moves);
    act(() => { view.set({ time: [0, 45 * S] }, { by: 'person', run: 'wheel' }); });
    t.show(); flush();
    act(() => { vi.advanceTimersByTime(150); });
    expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start', 'end']);
    undo(); expect(view.get().time).toEqual([45 * S, 90 * S]);
    undo(); expect(view.get().time).toEqual([0, 45 * S]);
  });

  it('keeps thirty real steps after an ineffective linked wheel while hidden', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore({ time: [0, 45 * S] }), t = mount({ view });
    for (let i = 1; i <= 30; i++) act(() => { view.set({ time: [i * S, (45 + i) * S] }, { by: 'person' }); });
    t.hide();
    act(() => { view.set({ time: [30 * S, 75 * S] }, { by: 'person', run: 'wheel' }); });
    act(() => { vi.advanceTimersByTime(150); });
    t.show(); flush();
    for (let i = 29; i >= 0; i--) {
      undo(); expect(view.get().time, `step ${i}`).toEqual([i * S, (45 + i) * S]);
    }
  });

  it('counts a real hidden reveal toward thirty after code returns to its origin', () => {
    const view = new TimelineViewStore({ time: [0, 45 * S] });
    const t = mount({ view });
    for (let i = 1; i <= 30; i++) act(() => { view.set({ time: [i * S, (45 + i) * S] }, { by: 'person' }); });
    t.hide();
    act(() => { expect(view.revealBar('a', { by: 'person' })).toBe(true); });
    act(() => { view.set({ topRowId: 'r0' }); });
    t.show(); flush();
    for (let i = 29; i >= 1; i--) {
      undo(); expect(view.get().time, `step ${i}`).toEqual([i * S, (45 + i) * S]);
    }
    expect(view.steps.canGoBack()).toBe(false);
  });

  it('matches a reference history across seeded view orders', () => {
    type Event = 'hide' | 'open' | 'leave' | 'mount' | 'rest' | 'undo' | 'key' | 'up' | 'wheel' | 'query'
      | 'drag' | 'release' | 'escape' | 'arrow' | 'revealA' | 'revealD' | 'scroll' | 'resize' | 'rows'
      | ['set' | 'linked', number, 'person' | 'code'];
    type Picture = { left: number; span: number; top: number };
    type Step = { time?: Pick<Picture, 'left' | 'span'>; top?: number };
    const orderings: Event[][] = [
      ['hide', 'leave', ['linked', 45, 'code'], 'mount', 'open', 'rest'],
      [['set', 45, 'person'], 'hide', ['linked', 0, 'person'], 'open', 'rest', 'undo', 'undo'],
      [...Array.from({ length: 30 }, (_, index): Event => ['set', index + 1, 'person']),
        'hide', ['linked', 30, 'person'], 'rest', 'open', ...Array<Event>(30).fill('undo')],
      ['arrow', 'revealD', 'arrow', 'revealA', 'undo', 'key', 'key', 'up', 'drag', 'release', 'undo'],
      [['set', 20, 'person'], ['set', 30, 'person'], 'query', 'undo',
        ['set', 40, 'person'], 'wheel', 'query', 'rest', 'undo'],
      ['drag', 'leave', 'rest', 'mount', 'undo'],
    ];
    const actions: Event[] = [
      'hide', 'open', 'leave', 'mount', 'rest', 'undo', 'key', 'up', 'wheel', 'drag', 'release', 'escape',
      'arrow', 'revealA', 'revealD', 'scroll', 'resize', 'rows',
      ['set', 20, 'person'], ['set', 40, 'code'], ['linked', 100, 'person'], ['linked', 20, 'code'],
    ];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (const [index, order] of orderings.entries()) {
      const seed = 1979 + index;
      let random = seed;
      const generated = Array.from({ length: 20 }, () => {
        random = (random * 48271) % 2147483647;
        return itemAt(actions, random % actions.length);
      });
      const view = new TimelineViewStore({ time: [0, 45 * S], topRowId: 'r0' });
      const placements = (count: number): TimelineRows => ({
        ...keptRows(Array.from({ length: count }, (_, n) => `r${n}`)),
        placements: new Map([['k', { bar: Uint32Array.of(0, 3), row: Uint32Array.of(8, 8) }]]),
      });
      const t = mount({ view, rows: placements(40) });
      let mounted = true, hidden = false, rows = 40, tall = 3, wanted = false, focused = false;
      let revision = 0, leavingDrag = false;
      let picture: Picture = { left: 0, span: 45, top: 0 };
      let run: { kind: string; by: 'person' | 'code'; origin: Picture } | undefined;
      const history: Step[] = [], phases: string[] = [], heard: string[] = [];
      const expectedViews: Picture[] = [], heardViews: TimelineViewState[] = [];
      view.onMove(({ phase, by, state }) => {
        heard.push(`${phase} ${by}`);
        heardViews.push(state);
        if (leavingDrag && phase === 'end' && by === 'person') {
          view.set({ time: [60 * S, 105 * S] }, { run: 'wheel' });
        }
      });
      const notice = (phase: 'start' | 'end', by: 'person' | 'code') => {
        phases.push(`${phase} ${by}`);
        expectedViews.push({ ...picture });
      };
      const clampTop = (top: number) => Math.min(top, Math.max(0, rows - tall));
      const projected = () => ({ ...picture, top: clampTop(wanted ? Math.max(9 - tall, Math.min(8, picture.top)) : picture.top) });
      const differs = (saved: Picture, now: Picture, top = true) => (
        Math.abs(saved.left - now.left) > 0.0001 || Math.abs(saved.span - now.span) > 0.0001
        || (top && clampTop(saved.top) !== now.top)
      );
      const changes = (step: Step, now: Picture) =>
        (step.time !== undefined && differs({ ...step.time, top: now.top }, now, false))
        || (step.top !== undefined && clampTop(step.top) !== now.top);
      const end = (record = true) => {
        if (!run) return;
        if (run.kind !== 'reveal') notice('end', run.by);
        const now = projected(), ownsTop = run.kind === 'reveal' || run.kind === 'set';
        if (record && run.by === 'person' && differs(run.origin, now, ownsTop)) {
          const { left, span, top } = run.origin;
          history.push({
            ...(differs(run.origin, now, false) && { time: { left, span } }),
            ...((ownsTop || run.kind === 'drag') && clampTop(top) !== now.top && { top }),
          });
          if (history.length > 30) history.shift();
        }
        run = undefined;
      };
      const begin = (kind: string, by: 'person' | 'code' = 'person') => {
        if (run?.kind === kind && run.by === by) return;
        end();
        run = { kind, by, origin: projected() };
        if (kind !== 'reveal') notice('start', by);
      };
      const time = (left: number, span: number) => {
        picture = { ...picture, left: Math.max(0, Math.min(424 - span, left)), span };
      };
      const reveal = (last: boolean) => {
        wanted = true;
        if (!hidden) picture = projected();
        const start = last ? 200 : 10, finish = last ? 300 : 40, { left, span } = picture;
        if (Math.min(finish, left + span) - Math.max(start, left) < span / 50) time((start + finish - span) / 2, span);
      };
      const key = { key: '=', code: 'Equal' };
      const attempted: Event[] = [];
      try {
        for (const event of [...order, ...generated]) {
          attempted.push(event);
          const previousNotices = expectedViews.length;
          if (Array.isArray(event)) {
            const [kind, left, by] = event;
            act(() => { view.set({ time: [left * S, (left + 45) * S] }, { by, ...(kind === 'linked' && { run: 'wheel' }) }); });
            if (kind === 'set' || run?.kind !== 'drag') {
              if (run?.kind === 'drag') picture = run.origin;
              begin(kind === 'linked' ? 'wheel' : 'set', by);
              time(left, 45);
              if (kind === 'set') end();
            }
          } else if (event === 'rest') {
            act(() => { vi.advanceTimersByTime(150); });
            if (run?.kind === 'wheel') end();
          } else if (event === 'hide' && mounted && !hidden && run?.kind !== 'drag') {
            t.hide(); hidden = true;
          } else if (event === 'open' && mounted && hidden) {
            const panel = t.scroll().closest<HTMLElement>('[hidden]');
            if (!panel) throw new Error('Expected a hidden panel');
            panel.hidden = false;
            fireEvent(window, new Event('resize')); flush();
            t.show(); hidden = false; picture = projected();
          } else if (event === 'leave' && mounted) {
            leavingDrag = run?.kind === 'drag';
            end();
            t.leave(); mounted = false; focused = false;
            if (!hidden) wanted = false;
            if (leavingDrag) {
              begin('wheel', 'code');
              time(60, 45);
              leavingDrag = false;
            }
          } else if (event === 'mount' && !mounted) {
            t.remount(); mounted = true;
            if (!hidden) picture = projected();
          } else if (event === 'query' && mounted) {
            end(false);
            history.length = 0;
            picture = { left: 0, span: 45, top: 0 };
            wanted = focused = false;
            t.update({ data: { ...data, revision: `query-${++revision}` } });
          } else if (mounted && event === 'undo' && run?.kind !== 'drag') {
            undo(); end();
            while (history.length) {
              const saved = history.pop();
              if (!saved || !changes(saved, projected())) continue;
              notice('start', 'person');
              const top = saved.top ?? projected().top;
              wanted = false;
              picture = { ...picture, ...saved.time, top };
              if (!hidden) picture = projected();
              notice('end', 'person');
              break;
            }
          } else if (mounted && event === 'resize' && run?.kind !== 'drag') {
            tall = tall === 3 ? 40 : 3;
            t.resize(tall * 24);
            if (!hidden) picture = projected();
          } else if (mounted && event === 'rows' && run?.kind !== 'drag') {
            rows = rows === 40 ? 20 : 40; t.update({ rows: placements(rows) });
            if (!hidden) picture = projected();
          } else if (mounted && !hidden && event === 'scroll' && run?.kind !== 'drag') {
            picture.top = clampTop(4); wanted = false;
            t.scroll().scrollTop = picture.top * 24; t.event();
          } else if (mounted && !hidden && event === 'wheel' && run?.kind !== 'drag') {
            begin('wheel');
            fireEvent.wheel(canvas(), { clientX: GUTTER, ctrlKey: true, deltaY: -100 });
            time(picture.left, picture.span * Math.exp(-0.2));
          } else if (mounted && !hidden && event === 'key' && run?.kind !== 'drag') {
            fireEvent.keyDown(region(), key);
            begin('key');
            time(picture.left + picture.span / 10, picture.span * 0.8);
          } else if (mounted && event === 'up') {
            fireEvent.keyUp(region(), key);
            if (run?.kind === 'key') end();
          } else if (mounted && !hidden && event === 'drag' && run?.kind !== 'drag') {
            const axis = t.scroll().parentElement?.querySelector('canvas');
            if (!axis) throw new Error('Expected a time axis');
            fireEvent.pointerDown(axis, { ...point(0), buttons: 1 });
            fireEvent.pointerMove(axis, { ...point(60), buttons: 1 });
            begin('drag');
            time(picture.left, picture.span * Math.exp(-0.6));
          } else if (mounted && (event === 'escape' || event === 'release') && run?.kind === 'drag') {
            if (event === 'escape') {
              fireEvent.keyDown(region(), { key: 'Escape' });
              picture = run.origin; wanted = false;
            } else {
              const axis = t.scroll().parentElement?.querySelector('canvas');
              if (!axis) throw new Error('Expected a time axis');
              fireEvent.pointerUp(axis, point(60));
            }
            end();
          } else if (mounted && !hidden && event === 'arrow' && run?.kind !== 'drag') {
            fireEvent.keyDown(region(), { key: focused ? 'End' : 'ArrowRight' });
            end();
            reveal(focused || picture.left >= 120);
            focused = true;
          } else if (mounted && (event === 'revealA' || event === 'revealD') && run?.kind !== 'drag') {
            act(() => { expect(view.revealBar(event === 'revealA' ? 'a' : 'd', { by: 'person' })).toBe(true); });
            begin('reveal');
            notice('start', 'person');
            reveal(event === 'revealD');
            notice('end', 'person');
          }
          flush();
          const now = projected();
          expect(heard).toEqual(phases);
          expect(heardViews).toHaveLength(expectedViews.length);
          for (let i = previousNotices; i < expectedViews.length; i++) {
            const expected = itemAt(expectedViews, i), actual = itemAt(heardViews, i);
            expect(actual.time?.[0]).toBeCloseTo(expected.left * S, 2);
            expect(actual.time?.[1]).toBeCloseTo((expected.left + expected.span) * S, 2);
            expect(actual.topRowId).toBe(`r${expected.top}`);
            expect(actual.rowHeight).toBe(24);
          }
          expect(view.steps.canGoBack()).toBe(history.some(saved => changes(saved, now))
            || (run?.by === 'person' && run.kind !== 'drag' && differs(run.origin, now, run.kind === 'reveal')));
          const actual = view.get();
          expect(actual.time?.[0]).toBeCloseTo(picture.left * S, 2);
          expect(actual.time?.[1]).toBeCloseTo((picture.left + picture.span) * S, 2);
          if (mounted && !hidden) expect(actual.topRowId).toBe(`r${now.top}`);
        }
      } catch (cause) {
        throw new Error(`Seed ${seed}, shortest failing prefix seen: ${JSON.stringify(attempted)}`, { cause });
      } finally { t.unmount(); }
    }
  });

  it('keeps an asked row after dragging the time axis', () => {
    const t = mount();
    t.ask(); flush();
    const axis = t.scroll().closest('section')?.querySelector('canvas');
    if (!axis) throw new Error('Expected time axis');
    fireEvent.pointerDown(axis, { ...point(100), buttons: 1 });
    fireEvent.pointerMove(axis, { ...point(150), buttons: 1 });
    fireEvent.pointerUp(axis, point(150)); flush();
    expect(t.view.get().time).not.toEqual(data.domain);
    t.resize(48);
    expect(t.scroll().scrollTop).toBe(9 * 24 - 48);
  });

  it.each(['release', 'Escape'])('keeps the row and part at the correct place after row drag and %s', end => {
    const t = mount();
    t.scroll().scrollTop = 104; t.event(); flush();
    const start = { ...point(0), clientX: 50, clientY: 20, buttons: 1 };
    fireEvent.pointerDown(canvas(), start);
    fireEvent.pointerMove(canvas(), { ...start, clientY: 60 }); flush();
    const high = Number(t.view.get().rowHeight);
    expect(high).toBeGreaterThan(24);
    expect((t.scroll().scrollTop + 20) / high).toBeCloseTo(124 / 24, 1);
    if (end === 'Escape') {
      fireEvent.keyDown(region(), { key: 'Escape' }); flush();
      expect(t.view.get().rowHeight).toBe(24);
      expect(t.view.get().topRowId).toBe('r4');
      expect(t.scroll().scrollTop).toBe(104);
    } else {
      fireEvent.pointerUp(canvas(), { ...start, buttons: 0, clientY: 60 }); flush();
      expect((t.scroll().scrollTop + 20) / high).toBeCloseTo(124 / 24, 1);
    }
  });

  it('keeps the fitted row in sight when the plot shrinks', () => {
    const t = mount();
    t.top('r6'); flush();
    fireEvent.doubleClick(canvas(), point(20, 2)); flush();
    expect(t.view.get().time).toEqual([8500, 41500]);
    t.resize(48);
    expect(t.scroll().scrollTop).toBe(9 * 24 - 48);
  });

  it('undoes by row and time while hidden without adding a step on reopen', () => {
    const t = mount();
    t.top('r4'); flush();
    act(() => { t.view.set({ topRowId: 'r10', time: [50 * S, 250 * S] }, { by: 'person' }); }); flush();
    act(() => { t.view.set({ topRowId: 'r16', time: [75 * S, 175 * S] }, { by: 'person' }); }); flush();
    t.hide(); undo(); t.show(); flush();
    expect(t.view.get()).toEqual({ topRowId: 'r10', time: [50 * S, 250 * S], rowHeight: 24 });
    expect(t.scroll().scrollTop).toBe(10 * 24);
    t.hide(); t.show(); flush();
    undo();
    expect(t.view.get()).toEqual({ topRowId: 'r4', time: null, rowHeight: 24 });
    expect(screen.getByRole('button', { name: '보기 되돌리기' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps the projected top of a hidden row request when undo restores only time', () => {
    const t = mount();
    t.top('r6');
    act(() => { t.view.set({ time: [10 * S, 55 * S] }, { by: 'person' }); });
    t.top('r0'); t.hide(); t.ask();
    undo(); t.show(); flush();
    expect(t.view.get()).toEqual({ time: null, rowHeight: 24, topRowId: 'r6' });
    t.resize(48);
    expect(t.scroll().scrollTop).toBe(6 * 24);
  });

  it('preserves a row-only undo step when mounted hidden with a larger plot', () => {
    const t = mount();
    t.top('r4'); flush();
    act(() => { t.view.set({ topRowId: null }, { by: 'person' }); }); flush();
    t.hide(); t.leave(); t.resize(1000); t.remount(); flush();
    t.resize(72); t.show(); flush();
    undo();
    expect(t.view.get().topRowId).toBe('r4');
    expect(t.scroll().scrollTop).toBe(4 * 24);
    expect(screen.getByRole('button', { name: '보기 되돌리기' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('skips an ineffective row step before opening with all rows in sight', () => {
    const t = mount();
    t.top('r4'); flush();
    act(() => { t.view.set({ topRowId: null }, { by: 'person' }); }); flush();
    t.hide(); t.leave(); t.resize(1000); t.remount(); flush();
    expect(t.view.steps.canGoBack()).toBe(false);
    t.show(); flush();
    expect(t.scroll().scrollTop).toBe(0);
    expect(t.view.steps.canGoBack()).toBe(false);
  });

  it('FIX10 preserves a step across hide, open and undo without another move', () => {
    const t = mount();
    t.top('r4'); flush();
    act(() => { t.view.set({ topRowId: 'r10' }, { by: 'person' }); }); flush();
    t.hide(); t.show(); flush();
    expect(t.view.get().topRowId).toBe('r10');
    undo();
    expect(t.view.get().topRowId).toBe('r4');
    expect(t.view.steps.canGoBack()).toBe(false);
  });

  it.each(['open', 'discard', 'undo while hidden'] as const)('FIX10 records a hidden row-only reveal before %s', end => {
    const t = mount();
    t.hide();
    act(() => { expect(t.view.revealBar('a', { by: 'person' })).toBe(true); });
    expect(t.view.steps.canGoBack()).toBe(true);
    act(() => { expect(t.view.revealBar('a', { by: 'person' })).toBe(true); });
    if (end === 'discard') t.top('r0');
    if (end === 'undo while hidden') undo();
    t.show(); flush();
    expect(t.view.get().time).toBeNull();
    expect(t.view.movingTime).toEqual(data.domain);
    if (end === 'open') {
      expect(t.scroll().scrollTop).toBe(144);
      undo();
    }
    expect(t.scroll().scrollTop).toBe(0);
    expect(t.view.get().topRowId).toBe('r0');
    expect(t.view.steps.canGoBack()).toBe(false);
  });

  it('FIX10 restores the next surviving start row when a row drag is cancelled', () => {
    const t = mount();
    t.scroll().scrollTop = 104; t.event(); flush();
    const start = { ...point(0), clientX: 50, clientY: 20, buttons: 1 };
    fireEvent.pointerDown(canvas(), start);
    fireEvent.pointerMove(canvas(), { ...start, clientY: 60 }); flush();
    expect(Number(t.view.get().rowHeight)).toBeGreaterThan(24);
    t.update({ rows: keptRows(Array.from({ length: 40 }, (_, i) => `r${i}`).filter(id => id !== 'r4')) });
    fireEvent.keyDown(region(), { key: 'Escape' }); flush();
    expect(t.view.get().rowHeight).toBe(24);
    expect(t.view.get().topRowId).toBe('r5');
    expect(t.scroll().scrollTop).toBe(96);
  });

  it('FIX10 keeps keyboard focus and Enter on a surviving visible copy', () => {
    const copies = (...indices: number[]): TimelineRows => ({
      ...keptRows(),
      placements: new Map([['k', { bar: Uint32Array.from(indices, () => 0), row: Uint32Array.from(indices) }]]),
    });
    const t = mount({ rows: copies(0, 11, 12), selectedBarId: 'a' });
    t.top('r10'); flush();
    fireEvent.keyDown(region(), { key: 'ArrowRight' });
    fireEvent.keyDown(region(), { key: 'ArrowDown' }); flush();
    expect(screen.getByRole('status').textContent).toContain('r12');
    t.update({ rows: copies(0, 11) }); flush();
    expect.soft(screen.getByRole('status').textContent).toContain('r11');
    fireEvent.keyDown(region(), { key: 'Enter' }); flush();
    expect(t.scroll().scrollTop).toBe(240);
  });

  it('does not finish an unmounted wheel run by mounting hidden', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore({ time: data.domain }), moves = vi.fn();
    view.onMove(moves);
    view.set({ time: [50 * S, 250 * S] }, { by: 'person', run: 'wheel' });
    const t = mount({ view }, true);
    expect(view.steps.canGoBack()).toBe(true);
    expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start']);
    act(() => { vi.advanceTimersByTime(150); });
    expect(view.steps.canGoBack()).toBe(true);
    expect(moves.mock.calls.map(([move]) => move.phase)).toEqual(['start', 'end']);
    t.show(); flush();
    undo();
    expect(view.get().time).toEqual(data.domain);
  });

  it('undoes a reveal and ends its row request', () => {
    const t = mount();
    act(() => { t.view.set({ topRowId: 'r6', time: [50 * S, 250 * S] }); }); flush();
    act(() => { expect(t.view.revealBar('a', { by: 'person' })).toBe(true); }); flush();
    expect(t.view.get().time).not.toEqual([50 * S, 250 * S]);
    undo();
    expect(t.view.get()).toEqual({ topRowId: 'r6', time: [50 * S, 250 * S], rowHeight: 24 });
    t.resize(48);
    expect(t.scroll().scrollTop).toBe(6 * 24);
  });

  it('C43 opens on the same picture across bounded scroll, change and remount orders', () => {
    const ids = Array.from({ length: 18 }, (_, i) => `r${i}`);
    // A picture is a top row and the part of that row above the box. Inserting below it
    // does not change the picture's starting point. An opening with no intervening
    // request or change must reproduce that point, regardless of event delivery.
    for (const [caseNo, delivery] of (['early', 'late', 'none'] as const).entries()) {
      const t = mount({ rows: keptRows(ids), height: 100 });
      t.ask(); flush();
      const start = 8 * 24 + 24 - 60;
      const pause = 1 + caseNo * 4;
      const reopen = (offset: number, remount = false) => {
        for (let repeat = 0; repeat < 2; repeat++) {
          t.hide(false); fireEvent(window, new Event('resize')); flush();
          if (remount && repeat === 0) { t.leave(); t.remount(); flush(); }
          t.show(false); fireEvent(window, new Event('resize')); flush();
          expect.soft(t.scroll().scrollTop, `${delivery}, opening ${repeat} at ${offset}`).toBe(offset);
        }
      };
      for (let step = 1; step <= 14; step++) {
        t.scroll().scrollTop = start - step;
        t.event(); flush();
        if (step === pause) reopen(start - step);
      }
      t.ask(); flush();
      const offset = 79 + caseNo;
      t.scroll().scrollTop = offset;
      if (delivery === 'early') t.event();
      t.update({ rows: keptRows([...ids.slice(0, 8), 'added', ...ids.slice(8)]) });
      flush();
      if (delivery === 'late') { t.event(); flush(); }
      reopen(offset, true);
      t.unmount();
    }
  });

  it.each([
    { caseId: 'C41', covered: false, expected: { x: 190, y: 60 } },
    { caseId: 'C42', covered: true, expected: { x: 180, y: 3 } },
  ])('$caseId uses the opened child as the keyboard menu home', ({ covered, expected }) => {
    const onBarMenu = vi.fn();
    const ids = covered ? ['outside', 'r1', 'r2', 'r3', 'r4', 'child', 'r6'] : ['outside', 'child'];
    const child = ids.indexOf('child');
    const rows: TimelineRows = {
      rows: ids.map(id => ({ id, label: id, ...(id === 'child' ? { group: 'g' } : {}) })),
      groups: [{ id: 'g', label: 'Group' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 0, ...(covered ? [1, 1] : [])), row: Uint32Array.of(0, child, ...(covered ? [0, child] : [])) }]]),
    };
    const overlap = { ...edgeChunk, start: Float64Array.of(0, 0), end: Float64Array.of(20 * S, 20 * S) };
    const t = mount({
      rows, onBarMenu, collapsedGroups: new Set(['g']), height: covered ? 64 : 240,
      ...(covered ? { data: { ...edgeData, chunks: [overlap] }, paint: {
        palette: [itemAt(paint.palette, 0), { ...itemAt(paint.palette, 1), emphasis: true }],
        colorOf: new Map([['k', Uint8Array.of(0, 1)]]),
      } } : {}),
    });
    if (covered) act(() => { t.view.set({ rowHeight: 6, time: edgeTime }); });
    flush();
    fireEvent.keyDown(region(), { key: 'ArrowRight' });
    fireEvent.keyDown(region(), { key: 'ArrowDown' });
    t.update({ collapsedGroups: new Set() }); flush();
    if (covered) { t.top('outside'); flush(); }
    onBarMenu.mockClear(); fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', expected);
  });

  it('C44 closes the tooltip when a full-range drag leaves time unchanged', () => {
    const t = mount({ rows: keptRows(undefined, 'r0') });
    const surface = canvas();
    fireEvent.pointerMove(surface, { clientX: 196, clientY: 12, pointerId: 1 });
    expect(screen.getByRole('tooltip').textContent).toMatch(/Rest$/);
    fireEvent.pointerDown(surface, { clientX: 196, clientY: 12, pointerId: 1, button: 0, buttons: 1, shiftKey: true });
    fireEvent.pointerMove(surface, { clientX: 341, clientY: 12, pointerId: 1, buttons: 1, shiftKey: true });
    flush();
    expect(t.view.get().time).toBeNull();
    expect(t.view.movingTime).toEqual(data.domain);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it.each([
    { input: 'keyboard', folded: 36, opened: 60, reordered: 36 },
    { input: 'chosen bar', folded: 12, opened: 12, reordered: 36 },
  ])('uses drawn copies for $input menus in the commit that changes the rows', ({ input, folded, opened, reordered }) => {
    const rows = (ids: string[]): TimelineRows => ({
      rows: ids.map(id => ({ id, label: id, ...(id === 'child' ? { group: 'g' } : {}) })),
      groups: [{ id: 'g', label: 'Group' }],
      placements: new Map([['k', { bar: new Uint32Array(ids.length), row: Uint32Array.from(ids.keys()) }]]),
    });
    const onBarMenu = vi.fn(), t = mount({
      rows: rows(['outside', 'child']), collapsedGroups: new Set(['g']), selectedBarId: 'a', onBarMenu,
    });
    if (input === 'keyboard') {
      fireEvent.keyDown(region(), { key: 'ArrowRight' });
      fireEvent.keyDown(region(), { key: 'ArrowDown' });
      flush();
    }
    const menuAt = (y: number) => {
      onBarMenu.mockClear(); fireEvent.contextMenu(region());
      expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: 190, y });
    };
    menuAt(folded);
    for (const { update, after } of [
      { update: { collapsedGroups: new Set<string>() }, after: opened },
      { update: { rows: rows(['child', 'outside']) }, after: reordered },
      { update: { rows: rows(['outside']) }, after: 12 },
    ]) {
      t.update(update); menuAt(after); flush(); menuAt(after);
    }
  });

  it('a hidden timeline keeps no name of rows that changed, and names the new ones when it opens', () => {
    const t = mount(), first = names().map(({ name }) => name).find(name => name !== '') ?? '';
    expect(first).not.toBe('');
    t.hide();
    t.update({ rows: { rows: Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, label: `Other ${i}` })), placements: new Map() } });
    expect(screen.getByRole('region', { name: 'Bars', hidden: true }).textContent).not.toContain(first);
    t.show(); flush();
    expect(names().map(({ name }) => name)).toContain('Other 0');
  });

  it('P1 hidden frames do not read, write or report and retain the fractional drawn place', () => {
    const t = mount();
    t.scroll().scrollTop = 151; t.event(); flush();
    const frames = vi.fn(); t.view.subscribe(frames, { when: 'frame' });
    t.hide();
    box.reads.mockClear(); box.writes.mockClear();
    flush();
    expect(box.reads.mock.contexts.includes(t.scroll())).toBe(false);
    expect(box.writes.mock.contexts.includes(t.scroll())).toBe(false);
    expect(frames).not.toHaveBeenCalled();
    expect(t.view.get().topRowId).toBe('r6');
    t.show(); flush();
    expect(t.scroll().scrollTop).toBe(151);
  });

  it('P1 hidden requests and geometry changes do not touch scrollTop', () => {
    const t = mount({}, true);
    box.reads.mockClear(); box.writes.mockClear();
    t.top('r4'); t.ask();
    act(() => { t.view.set({ rowHeight: 36 }); });
    t.resize(48);
    expect(box.reads.mock.contexts.includes(t.scroll())).toBe(false);
    expect(box.writes.mock.contexts.includes(t.scroll())).toBe(false);
    t.show(); flush();
    expect(t.scroll().scrollTop).toBe(276);
  });

  it.each(['visible', 'hidden'] as const)('sets a top row and ends the kept row while %s', mode => {
    const t = mount(); t.ask(); flush();
    if (mode === 'hidden') { t.hide(); flush(); }
    t.top('r5');
    if (mode === 'hidden') { flush(); t.show(); }
    flush();
    expect(t.scroll().scrollTop).toBe(120);
    t.resize(24);
    expect(t.scroll().scrollTop).toBe(120);
  });

  it.each(['reveal', 'ArrowRight', 'Home', 'End'])('keeps the row moved to with %s on resize', request => {
    const t = mount();
    if (request === 'reveal') t.ask(); else fireEvent.keyDown(region(), { key: request });
    expect(t.scroll().scrollTop).toBe(144);
    t.resize(48);
    expect(t.scroll().scrollTop).toBe(168);
  });

  it.each(['ArrowRight', 'Home', 'End'])('resolves a hidden %s request at opening', key => {
    const t = mount({}, true);
    const chart = t.scroll().closest('section');
    if (!chart) throw new Error('Expected Timeline');
    fireEvent.keyDown(chart, { key }); t.resize(48); t.show(); flush();
    expect(t.scroll().scrollTop).toBe(168);
  });

  it('P2/C26 write, hide, ask, show, event', () => {
    const t = mount(); t.top('r4'); t.hide(); t.ask(); t.show(); t.event(); flush();
    expect(t.scroll().scrollTop).toBe(144);
    expect(t.view.get().topRowId).toBe('r6');
  });

  it('P2 show, event, frame restores the request before reading the box', () => {
    const t = mount({}, true); t.top('r7'); flush();
    box.reads.mockClear();
    t.show(false); t.event(); flush();
    expect(box.reads.mock.results[0]?.value).toBe(168);
    expect(t.scroll().scrollTop).toBe(168);
  });

  it('C46 opens at the place End wrote before hiding and removing the requested row', () => {
    const ids = Array.from({ length: 18 }, (_, i) => `r${i}`);
    const t = mount({ rows: keptRows(ids, 'r10'), height: 106 });
    t.scroll().scrollTop = 61.5; flush();
    fireEvent.keyDown(region(), { key: 'End' });
    expect(t.scroll().scrollTop).toBe(198);
    t.hide(false);
    t.update({ rows: keptRows(ids.filter(id => id !== 'r10'), 'r11') });
    flush();
    t.show(); flush();
    expect(t.scroll().scrollTop).toBe(198);
  });

  it('C46 notes a native scroll in its listener, before a frame', () => {
    const t = mount();
    const scroll = t.scroll();
    scroll.scrollTop = 42.25; t.event(); flush();
    scroll.scrollTop = 109.5; t.event(); flush();
    expect(t.view.get().topRowId).toBe('r4');
    scroll.scrollTop = 153.5; t.event();
    t.hide(false); flush();
    t.show(); flush();
    expect(scroll.scrollTop).toBe(153.5);
  });

  it('P2 draws the restored place on opening without a scroll event or a size change', () => {
    const t = mount(); t.ask(); flush();
    const ids = keptRows().rows.map(row => row.id); ids.splice(8, 0, 'added');
    t.update({ rows: keptRows(ids) }); flush();
    t.hide(false);
    act(() => { expect(t.view.revealBar('missing')).toBe(false); });
    t.show(); flush();
    expect(t.scroll().scrollTop).toBe(144);
    expect(t.view.get().topRowId).toBe('r6');
  });

  it('P2/C25 ask, rows change, height change, show', () => {
    const t = mount(); t.top('r6'); flush(); t.hide(); t.ask();
    const ids = keptRows().rows.map(row => row.id); ids.splice(8, 0, 'added');
    t.update({ rows: keptRows(ids) }); t.resize(48);
    t.show(); flush();
    expect(t.scroll().scrollTop).toBe(192);
  });

  it('keeps the top after visible rows push the target out and later move back', () => {
    const t = mount(); t.ask(); flush();
    const ids = keptRows().rows.map(row => row.id);
    t.update({ rows: keptRows([...ids.slice(0, 8), 'added', ...ids.slice(8)]) }); flush();
    t.update({ rows: keptRows(ids) }); t.resize(48);
    expect(t.scroll().scrollTop).toBe(144);
  });

  it('retains a visible request across a row height change made while hidden', () => {
    const t = mount(); t.ask(); flush();
    t.hide(); flush();
    act(() => { t.view.set({ rowHeight: 36 }); });
    t.show(); flush();
    expect(t.scroll().scrollTop).toBe(252);
  });

  it('does not move a taller row that already fills the box when asked for', () => {
    const t = mount();
    act(() => { t.view.set({ rowHeight: 48 }); }); t.resize(24);
    t.scroll().scrollTop = 395; t.event(); flush();
    t.ask(); flush(); t.hide(); flush(); t.show(); flush();
    expect(t.scroll().scrollTop).toBe(395);
  });

  it('C25 resolves a hidden top request against opening height', () => {
    const t = mount({ rows: keptRows(Array.from({ length: 12 }, (_, i) => `r${i}`)) });
    t.hide(); t.top('r10'); flush(); t.resize(24); t.show(); flush();
    expect(t.scroll().scrollTop).toBe(240);
  });

  it('ask, leave, mount hidden, show resolves a request that never opened', () => {
    const t = mount({}, true); t.ask(); t.leave(); t.remount(); flush(); t.show(); flush();
    expect(t.scroll().scrollTop).toBe(144);
    t.resize(24);
    expect(t.scroll().scrollTop).toBe(192);
  });

  it('clears an unopened request if its row was removed during the remount', () => {
    const t = mount({}, true); t.ask(); t.leave();
    t.update({ rows: keptRows(keptRows().rows.map(row => row.id).filter(id => id !== 'r8'), 'r9') });
    t.remount(); t.update({ rows: keptRows() }); t.show(); flush();
    expect(t.scroll().scrollTop).toBe(0);
  });

  it('opening a detached box uses the drawn row and part after the browser loses the offset', () => {
    const t = mount(); const scroll = t.scroll(), parent = scroll.parentElement;
    if (!parent) throw new Error('Expected a parent');
    scroll.scrollTop = 151; t.event(); flush();
    scroll.remove(); box.detached(scroll); fireEvent.scroll(scroll); flush();
    parent.append(scroll); t.event(); flush();
    expect(scroll.scrollTop).toBe(151);
  });

  it('a remount after opening restores the top row and ends the kept row', () => {
    const t = mount(); t.ask(); flush(); t.leave(); t.remount(); flush(); t.resize(24);
    expect(t.scroll().scrollTop).toBe(144);
  });

  it.each(['early', 'late', 'none'])('P3/C26 foreign scroll, height change, event %s while the row still fits', delivery => {
    const t = mount(); t.ask(); flush();
    t.scroll().scrollTop = 156;
    if (delivery === 'early') { t.event(); flush(); }
    t.resize(48);
    if (delivery === 'late') { t.event(); flush(); }
    expect(t.scroll().scrollTop).toBe(168);
  });

  it('P3/C26 foreign scroll, height change, event after cutting the row', () => {
    const t = mount(); t.ask(); flush(); t.scroll().scrollTop = 72;
    t.resize(48); t.event(); flush();
    expect(t.scroll().scrollTop).toBe(72);
    t.scroll().scrollTop = 168; t.resize(24);
    expect(t.scroll().scrollTop).toBe(168);
  });

  it.each(['reveal', 'keyboard', 'opening'])('P5 aligns a taller row at its top on %s', move => {
    const t = mount({}, move === 'opening');
    act(() => { t.view.set({ rowHeight: 48 }); }); t.resize(24);
    if (move === 'keyboard') fireEvent.keyDown(region(), { key: 'End' }); else t.ask();
    if (move === 'opening') t.show();
    flush();
    expect(t.scroll().scrollTop).toBe(384);
  });

  it('P5 clamps the old picture across a shrink and grows back to the whole row', () => {
    const t = mount(); act(() => { t.view.set({ rowHeight: 48 }); });
    t.ask(); flush();
    expect(t.scroll().scrollTop).toBe(360);
    t.resize(24);
    expect(t.scroll().scrollTop).toBe(384);
    t.scroll().scrollTop = 395; t.event(); flush();
    t.resize(30);
    expect(t.scroll().scrollTop).toBe(395);
    t.resize(48);
    expect(t.scroll().scrollTop).toBe(384);
  });

  it('P5 ends a taller kept row once the old picture no longer fills the box', () => {
    const t = mount(); act(() => { t.view.set({ rowHeight: 48 }); }); t.resize(24); t.ask(); flush();
    t.scroll().scrollTop = 420; t.resize(48);
    expect(t.scroll().scrollTop).toBe(420);
    t.scroll().scrollTop = 384; t.resize(72); t.scroll().scrollTop = 360; t.resize(48);
    expect(t.scroll().scrollTop).toBe(360);
  });

  it('P5 tolerates a one-pixel shortfall before clamping to the new range', () => {
    const t = mount(); t.ask(); flush(); t.scroll().scrollTop = 143;
    t.resize(48);
    expect(t.scroll().scrollTop).toBe(168);
  });

  it('hidden row-height changes keep a request made there', () => {
    const t = mount({}, true); t.ask();
    act(() => { t.view.set({ rowHeight: 36 }); });
    t.show(); flush();
    expect(t.scroll().scrollTop).toBe(252);
  });

  it('visible row-height changes preserve the top and end the kept row', () => {
    const t = mount(); t.ask(); flush();
    act(() => { t.view.set({ rowHeight: 36 }); }); t.resize(24);
    expect(t.scroll().scrollTop).toBe(216);
  });

  it.each(['visible', 'hidden'])('keeps row IDs across removal of another row while %s', mode => {
    const t = mount(); t.ask(); flush();
    if (mode === 'hidden') { t.hide(); flush(); }
    t.update({ rows: keptRows(keptRows().rows.map(row => row.id).slice(1)) });
    if (mode === 'visible') { flush(); expect(t.scroll().scrollTop).toBe(120); }
    t.resize(24);
    if (mode === 'hidden') { t.show(); flush(); }
    expect(t.scroll().scrollTop).toBe(168);
  });

  it.each(['visible', 'hidden'])('ends the kept row when its ID goes away while %s', mode => {
    const t = mount(); t.ask(); flush();
    if (mode === 'hidden') { t.hide(); flush(); }
    t.update({ rows: keptRows(keptRows().rows.map(row => row.id).filter(id => id !== 'r8'), 'r9') });
    t.update({ rows: keptRows() }); t.resize(24);
    if (mode === 'hidden') { t.show(); flush(); }
    expect(t.scroll().scrollTop).toBe(144);
  });

  it.each(['visible', 'hidden'])('retains the kept ID when another group folds while %s', mode => {
    const source = keptRows();
    const rows = { ...source, rows: source.rows.map((row, i) => i < 3 ? { ...row, group: 'g' } : row), groups: [{ id: 'g', label: 'Group' }] };
    const t = mount({ rows }); t.ask(); flush();
    if (mode === 'hidden') { t.hide(); flush(); }
    t.update({ collapsedGroups: new Set(['g']) }); t.resize(24);
    if (mode === 'hidden') { t.show(); flush(); }
    expect(t.scroll().scrollTop).toBe(144);
  });

  it.each(['visible', 'hidden'])('ends the kept ID when its own group folds while %s', mode => {
    const source = keptRows();
    const rows = { ...source, rows: source.rows.map((row, i) => i >= 8 && i <= 10 ? { ...row, group: 'g' } : row), groups: [{ id: 'g', label: 'Group' }] };
    const t = mount({ rows }); t.ask(); flush();
    if (mode === 'hidden') { t.hide(); flush(); }
    t.update({ collapsedGroups: new Set(['g']) }); t.update({ collapsedGroups: new Set() }); t.resize(24);
    if (mode === 'hidden') { t.show(); flush(); }
    expect(t.scroll().scrollTop).toBe(168);
  });

  it.each([false, true])('P6 tests the new rows at the old box height, separate updates %s', split => {
    const t = mount(); t.ask(); flush();
    const ids = keptRows().rows.map(row => row.id); ids.splice(8, 0, 'added');
    const rows = keptRows(ids);
    if (split) t.update({ rows });
    t.update({ rows, height: 88 }); flush();
    expect(t.scroll().scrollTop).toBe(144);
    t.scroll().scrollTop = 168; t.resize(24);
    expect(t.scroll().scrollTop).toBe(168);
  });

  it('uses the old all-rows height to judge the old picture', () => {
    const t = mount();
    act(() => { t.view.set({ rowHeight: 'all' }); });
    const ids = Array.from({ length: 40 }, (_, i) => `r${i}`);
    t.update({ rows: keptRows(ids, 'r38') }); t.ask(); flush();
    expect(t.scroll().scrollTop).toBe(0);
    t.resize(48);
    expect(t.scroll().scrollTop).toBe(10.5);
    t.resize(72);
    expect(t.scroll().scrollTop).toBe(0);
  });

  it.each(['time', 'zoom', 'pan', 'showAll', 'bars', 'paint', 'chunks'])('keeps the row through %s', change => {
    const t = mount(); t.ask(); flush();
    if (change === 'time') act(() => { t.view.set({ time: [0, 100 * S] }); });
    if (change === 'zoom') fireEvent.keyDown(region(), { key: '+' });
    if (change === 'pan') fireEvent.wheel(canvas(), { shiftKey: true, deltaY: 100, clientX: 210, clientY: 12 });
    if (change === 'showAll') fireEvent.click(screen.getByRole('button', { name: '전체 시간' }));
    if (change === 'bars') t.update({ selectedBarId: 'a' });
    if (change === 'paint') t.update({ paint: { ...paint, colorOf: new Map() } });
    if (change === 'chunks') t.update({ data: { ...data, chunks: [{ ...chunk, end: Float64Array.of(41 * S, 90 * S, 80 * S, 300 * S) }] } });
    t.resize(48);
    expect(t.scroll().scrollTop).toBe(168);
  });

  it.each(['visible', 'hidden', 'unmounted'])('another revision clears keep while %s', mode => {
    const t = mount({}, mode !== 'visible'); t.ask(); flush();
    if (mode === 'unmounted') t.leave();
    t.update({ data: { ...data, revision: 'two' } });
    if (mode === 'unmounted') t.remount();
    if (mode !== 'visible') t.show();
    t.resize(24);
    expect(t.scroll().scrollTop).toBe(0);
  });

  // With nothing mounted there is no frame to wait for: a request is what stands, and the listeners hear of it.
  it.each([{ when: 'before', told: 'r2' }, { when: 'after', told: 'r7' }])('C27 settles $told with a row request $when leaving', ({ when, told }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const t = mount(), settled = vi.fn();
    t.view.subscribe(settled, { when: 'settled' });
    t.top('r2'); t.event(); flush();
    if (when === 'before') t.top('r7');
    t.leave();
    if (when === 'after') t.top('r7');
    act(() => { vi.advanceTimersByTime(150); });
    expect(settled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ topRowId: told }), when === 'before' ? [0, 424_000] : null,
    );
    t.remount(); flush();
    expect(t.view.get().topRowId).toBe('r7');
  });

  it('C59 a listener that moves the view again has the last word, on every listener and once settled', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore(), later = vi.fn(), settled = vi.fn();
    view.subscribe(state => { if (state.topRowId === 'r2') view.set({ topRowId: 'r7' }); }, { when: 'frame' });
    view.subscribe(state => { later(state.topRowId); }, { when: 'frame' });
    view.subscribe(state => { settled(state.topRowId); }, { when: 'settled' });
    view.set({ topRowId: 'r2' });
    expect(view.get().topRowId).toBe('r7');
    expect(later.mock.calls).toEqual([['r7']]);
    vi.advanceTimersByTime(150);
    expect(settled.mock.calls).toEqual([['r7']]);
  });

  it('C59 a listener that changes the query leaves nothing of the old one to settle', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore(), settled = vi.fn();
    view.subscribe(() => { view.revision = 'next'; }, { when: 'frame' });
    view.subscribe(settled, { when: 'settled' });
    view.set({ topRowId: 'r2' });
    vi.advanceTimersByTime(150);
    expect(settled).not.toHaveBeenCalled();
  });

  it('C60 a settled listener that sets a newer view ends the settled notice under way', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore(), later = vi.fn();
    view.subscribe(state => { if (state.topRowId === 'r2') view.set({ topRowId: 'r7' }); }, { when: 'settled' });
    view.subscribe(state => { later(state.topRowId); }, { when: 'settled' });
    view.set({ topRowId: 'r2' });
    vi.advanceTimersByTime(150);
    expect(later).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(later.mock.calls).toEqual([['r7']]);
  });

  it('C60 a settled listener that changes the query ends the notice and reports the same place again', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore(), frames = vi.fn(), later = vi.fn();
    view.subscribe(state => { frames(state.topRowId); }, { when: 'frame' });
    view.subscribe(() => { if (view.revision !== 'next') view.revision = 'next'; }, { when: 'settled' });
    view.subscribe(state => { later(state.topRowId); }, { when: 'settled' });
    view.set({ topRowId: 'r2' });
    vi.advanceTimersByTime(150);
    expect(later).not.toHaveBeenCalled();
    frames.mockClear();
    view.set({ topRowId: 'r2' });
    expect(frames.mock.calls).toEqual([['r2']]);
    vi.advanceTimersByTime(150);
    expect(later.mock.calls).toEqual([['r2']]);
  });

  it('C61 a throwing frame listener does not stop other listeners, settled, move end, or the all-rows button', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = new TimelineViewStore(), later = vi.fn(), settled = vi.fn(), moves = vi.fn();
    view.subscribe(() => { throw new Error('boom'); }, { when: 'frame' });
    view.subscribe(state => { later(state.topRowId); }, { when: 'frame' });
    view.subscribe(state => { settled(state.topRowId); }, { when: 'settled' });
    view.onMove(move => { moves(move.phase); });
    view.set({ topRowId: 'r2' });
    expect(later.mock.calls).toEqual([['r2']]);
    expect(moves.mock.calls).toEqual([['start'], ['end']]);
    expect(() => { vi.advanceTimersByTime(0); }).toThrow('boom');
    vi.advanceTimersByTime(150);
    expect(settled.mock.calls).toEqual([['r2']]);

    const mountedView = new TimelineViewStore();
    mountedView.subscribe(state => { if (state.rowHeight === 'all') throw new Error('mounted boom'); }, { when: 'frame' });
    mount({ view: mountedView });
    const allRowsButton = screen.getByRole('button', { name: '모든 행 보기' });
    expect(allRowsButton.getAttribute('aria-pressed')).toBe('false');
    act(() => { mountedView.set({ rowHeight: 'all' }); });
    flush();
    expect(allRowsButton.getAttribute('aria-pressed')).toBe('true');
    expect(() => { vi.advanceTimersByTime(0); }).toThrow('mounted boom');
  });

  it.each(['mounted', 'unmounted'])('C64 a move made inside a move notice keeps no start or end from a later listener while %s', mode => {
    const view = new TimelineViewStore(), later = vi.fn();
    if (mode === 'mounted') mount({ view });
    view.onMove(move => { if (move.phase === 'start' && move.by === 'person') view.set({ topRowId: 'r7' }); });
    view.onMove(move => { later(`${move.by} ${move.phase}`); });
    act(() => { view.set({ topRowId: 'r2' }, { by: 'person' }); });
    // Which of the two moves is told first is not promised.
    expect(later.mock.calls.flat().sort()).toEqual(['code end', 'code start', 'person end', 'person start']);
  });

  it('C62 a listener that removes a later one and adds one during a notice skips the removed one and tells the added one next', () => {
    const view = new TimelineViewStore(), removed = vi.fn(), added = vi.fn();
    let stopLater = () => {};
    view.subscribe(state => {
      if (state.topRowId === 'r2') {
        stopLater();
        view.subscribe(next => { added(next.topRowId); }, { when: 'frame' });
      }
    }, { when: 'frame' });
    stopLater = view.subscribe(state => { removed(state.topRowId); }, { when: 'frame' });
    view.set({ topRowId: 'r2' });
    expect(removed).not.toHaveBeenCalled();
    expect(added).not.toHaveBeenCalled();
    view.set({ topRowId: 'r7' });
    expect(removed).not.toHaveBeenCalled();
    expect(added.mock.calls).toEqual([['r7']]);
  });

  it('a set on a mounted timeline inside a notice does not cut the drawn view notice', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const t = mount(), laterFrame = vi.fn(), laterSettled = vi.fn();
    t.view.subscribe(state => { if (state.topRowId === 'r2') t.view.set({ topRowId: 'r7' }); }, { when: 'frame' });
    t.view.subscribe(state => { laterFrame(state.topRowId); }, { when: 'frame' });
    t.view.subscribe(state => { if (state.topRowId === 'r7') t.view.set({ topRowId: 'r9' }); }, { when: 'settled' });
    t.view.subscribe(state => { laterSettled(state.topRowId); }, { when: 'settled' });
    t.top('r2'); flush();
    expect(laterFrame.mock.calls).toEqual([['r2'], ['r7']]);
    act(() => { vi.advanceTimersByTime(150); });
    expect(laterSettled.mock.calls).toEqual([['r7']]);
    flush();
    act(() => { vi.advanceTimersByTime(150); });
    expect(laterSettled.mock.calls).toEqual([['r7'], ['r9']]);
  });

  it('C28 keyboard menu uses the visible copy or the keyboard row', () => {
    const rows = { ...keptRows(), placements: new Map([['k', { bar: Uint32Array.of(0, 0, 0), row: Uint32Array.of(0, 8, 9) }]]) };
    const onBarMenu = vi.fn(), t = mount({ rows, onBarMenu, selectedBarId: 'a' });
    t.top('r7'); flush();
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('a', expect.objectContaining({ y: 36 }));
    fireEvent.keyDown(region(), { key: 'ArrowRight' });
    fireEvent.keyDown(region(), { key: 'ArrowDown' });
    flush(); fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('a', expect.objectContaining({ y: 60 }));
    expect(onBarMenu).toHaveBeenCalledTimes(2);
  });

  it('C29 pointer uses the rounded top pixel of a fractional row', () => {
    const rows = keptRows(undefined, 'r1'), onBarMenu = vi.fn(), t = mount({ rows, onBarMenu });
    act(() => { t.view.set({ rowHeight: 4.2 }); }); flush();
    fireEvent.contextMenu(canvas(), { clientX: GUTTER + 20, clientY: 4 });
    expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: GUTTER + 20, y: 4 });
  });

  it('C31 resolves the newly keyed row by ID right after the rows changed', () => {
    const overlap = { ...edgeChunk, start: Float64Array.of(0, 4 * S), end: Float64Array.of(20 * S, 5 * S) };
    const colors = {
      palette: [itemAt(paint.palette, 0), { ...itemAt(paint.palette, 1), emphasis: true }],
      colorOf: new Map([['k', Uint8Array.of(0, 1)]]),
    };
    const rows = (ids: string[], copies: number[]): TimelineRows => ({
      rows: ids.map(id => ({ id, label: id })),
      placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1), row: Uint32Array.from(copies) }]]),
    });
    const onBarMenu = vi.fn();
    const t = mount({ rows: rows(['r0', 'r1'], [0, 1, 1]), data: { ...edgeData, chunks: [overlap] }, paint: colors, onBarMenu });
    act(() => { t.view.set({ rowHeight: 4, time: edgeTime }); });
    flush();
    fireEvent.keyDown(region(), { key: 'ArrowRight' });
    flush();
    t.update({ rows: rows(['added', 'r0', 'r1'], [1, 2, 2]) });
    fireEvent.keyDown(region(), { key: 'ArrowDown' });
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: GUTTER + 3.5, y: 10 });
  });

  it('C33 draws selection at the sampled scroll before a frame subscriber hides the box', () => {
    const t = mount({ selectedBarId: 'a' });
    const scroll = t.scroll(), wrapper = scroll.closest('[role="region"]')?.parentElement;
    if (!wrapper) throw new Error('Expected timeline wrapper');
    const overlay = overlayOps();
    overlay.length = 0;
    let strokesAtNotice: number[] = [];
    let readsAtNotice = 0;
    const listener = vi.fn(() => {
      strokesAtNotice = outlines();
      readsAtNotice = box.reads.mock.contexts.filter(target => target === scroll).length;
      wrapper.hidden = true;
    });
    t.view.subscribe(listener, { when: 'frame' });
    const readsOfScroll = () => box.reads.mock.contexts.filter(target => target === scroll).length;
    scroll.scrollTop = 192;
    box.reads.mockClear();
    t.event();
    // The notice of the scroll reads it once itself; the frame has one read for all its layers.
    expect.soft(readsOfScroll()).toBe(1);
    box.reads.mockClear();
    flush();
    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ topRowId: 'r8' }), [0, 424_000]);
    expect.soft(strokesAtNotice).toEqual([0]);
    expect.soft(readsAtNotice).toBe(1);
    expect.soft(box.reads.mock.contexts.filter(target => target === scroll)).toHaveLength(readsAtNotice);
  });

  it('C35 redraws a bar already in time without dropping resolution or sharpening again', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('devicePixelRatio', 2);
    const t = mount({ selectedBarId: 'a' });
    act(() => { t.view.set({ rowHeight: 'all' }); });
    flush();
    const surface = canvas() as HTMLCanvasElement;
    const time = t.view.get().time;
    expect(surface.width).toBe(1200);
    t.ask();
    flush();
    expect.soft(surface.width).toBe(1200);
    expect(t.view.get().time).toEqual(time);
    const painted = ops(surface).length;
    act(() => { vi.advanceTimersByTime(120); });
    flush();
    expect(ops(surface)).toHaveLength(painted);
  });

  it('C31 resolves a folded keyboard row in the drawn layout after an input-only update', () => {
    const rows: TimelineRows = {
      rows: [{ id: 'r0', label: 'R0' }, { id: 'r1', label: 'R1', group: 'g' }],
      groups: [{ id: 'g', label: 'Group' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 0), row: Uint32Array.of(0, 1) }]]),
    };
    const onBarMenu = vi.fn(), t = mount({ rows, onBarMenu });
    fireEvent.keyDown(region(), { key: 'ArrowRight' });
    fireEvent.keyDown(region(), { key: 'ArrowDown' });
    const collapsedGroups = new Set(['g']);
    t.update({ collapsedGroups }); flush();
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('a', { x: 190, y: 36 });
    t.update({ rows: { ...rows, rows: rows.rows.map(row => ({ ...row })) } });
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenLastCalledWith('a', { x: 190, y: 36 });
    expect(onBarMenu).toHaveBeenCalledTimes(2);
  });

  it('C35 compares time after clamping a reveal to the domain', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('devicePixelRatio', 2);
    const left = { ...chunk, carried: 1, start: Float64Array.of(-20 * S), end: Float64Array.of(300), barId: () => 'a' };
    const t = mount({ data: { ...data, chunks: [left] } });
    act(() => { t.view.set({ rowHeight: 'all', time: [0, 50 * S] }); });
    flush();
    act(() => { vi.advanceTimersByTime(120); }); flush();
    const surface = canvas() as HTMLCanvasElement;
    expect(surface.width).toBe(1200);
    t.ask(); flush();
    expect(t.view.get().time).toEqual([0, 50 * S]);
    expect.soft(surface.width).toBe(1200);
    const painted = ops(surface).length;
    act(() => { vi.advanceTimersByTime(120); }); flush();
    expect(ops(surface)).toHaveLength(painted);
  });

  it('C37 reopens at the last drawn user scroll after an earlier reveal', () => {
    const t = mount();
    t.ask(); flush();
    expect(t.scroll().scrollTop).toBe(144);
    t.scroll().scrollTop = 96; t.event(); flush();
    t.hide(); flush(); t.show(); flush();
    expect(t.scroll().scrollTop).toBe(96);
  });

  it('C38 uses the first drawn copy when every copy is covered', () => {
    const overlap = { ...edgeChunk, start: Float64Array.of(0, 0), end: Float64Array.of(20 * S, 20 * S) };
    const colors = {
      palette: [itemAt(paint.palette, 0), { ...itemAt(paint.palette, 1), emphasis: true }],
      colorOf: new Map([['k', Uint8Array.of(0, 1)]]),
    };
    const rows = (ids: string[]): TimelineRows => ({
      rows: ids.map(id => ({ id, label: id })),
      placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1, 1), row: Uint32Array.of(0, 1, 0, 1) }]]),
    });
    const onBarMenu = vi.fn();
    const t = mount({ rows: rows(['r0', 'r1']), data: { ...edgeData, chunks: [overlap] }, paint: colors, selectedBarId: 'a', onBarMenu });
    act(() => { t.view.set({ rowHeight: 4, time: edgeTime }); }); flush();
    t.update({ rows: rows(['r1', 'r0']) });
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('a', { x: 180, y: 2 });
  });

  it('C39 discards stale tooltip text when the panel’s picture is discarded', () => {
    const t = mount({ rows: keptRows(undefined, 'r0') });
    const pointer = () => fireEvent.pointerMove(canvas(), { clientX: 196, clientY: 12, pointerId: 1 });
    pointer();
    expect(screen.getByRole('tooltip').textContent).toMatch(/Rest$/);
    t.hide(false); fireEvent(window, new Event('resize')); flush();
    t.update({ paint: { ...paint, palette: [{ ...itemAt(paint.palette, 0), label: 'Replacement' }, itemAt(paint.palette, 1)] } });
    t.show(); flush();
    expect(screen.queryByRole('tooltip', { hidden: true })?.textContent ?? '').not.toMatch(/Rest$/);
    pointer();
    expect(screen.getByRole('tooltip').textContent).toMatch(/Replacement$/);
  });

  it('matches the table across seeded orders and scroll delivery times', () => {
    let seed = 5002;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 8) % max;
    };
    const initial = keptRows().rows.map(row => row.id);
    const rowsFor = (ids: string[]) => {
      const source = keptRows(ids, ids.includes('r8') ? 'r8' : 'r9');
      return { ...source, rows: source.rows.map(row => ['r1', 'r2', 'r3'].includes(row.id) ? { ...row, group: 'g' } : row), groups: [{ id: 'g', label: 'Group' }] };
    };
    const onBarMenu = vi.fn(), t = mount({ rows: rowsFor(initial), selectedBarId: 'a', onBarMenu });
    const tooltip = () => document.body.querySelector<HTMLElement>('[role="tooltip"]');
    let sourceIds = initial, folded = false, timeEnd = 424 * S;
    const shownIds = () => ['r0', 'group:g', ...sourceIds.slice(folded ? 4 : 1)];
    let ids = shownIds(), height = 72, rowHeight = 24, hidden = false, scroll = 0, revision = 0;
    let anchor = { id: 'r0', part: 0 }, kept = false;
    const anchorOffset = () => (ids.indexOf(anchor.id) + anchor.part) * rowHeight;
    const picture = () => {
      const start = ids.indexOf('r8') * rowHeight;
      const visible = Math.min(scroll + height, start + rowHeight) - Math.max(scroll, start);
      return { start, visible };
    };
    const bring = (openingOrMove: boolean) => {
      const { start, visible } = picture();
      if (openingOrMove && visible >= Math.min(rowHeight, height) - 1) return;
      if (rowHeight > height) {
        if (openingOrMove || scroll < start) scroll = start;
        else if (scroll + height > start + rowHeight) scroll = start + rowHeight - height;
      } else if (scroll > start) scroll = start;
      else if (scroll + height < start + rowHeight) scroll = start + rowHeight - height;
    };
    const resize = (next: number) => {
      if (!hidden && kept && next !== height) kept = picture().visible >= Math.min(rowHeight, height) - 1;
      const changed = height !== next; height = next;
      if (!hidden && kept && changed) bring(false);
      t.update({ height: 40 + height });
    };
    const actions = ['hide/show', 'ask', 'top', 'rows', 'height', 'row height', 'scroll and resize', 'time', 'remount', 'revision', 'scroll', 'fold'] as const;
    const first = ['ask', 'scroll', 'hide/show', 'hide/show', 'ask', 'fold', 'fold'] as const;
    for (let step = 0; step < 72; step++) {
      const action = first[step] ?? itemAt(actions, random(actions.length)), delivery = random(3);
      const nextHeight = itemAt([24, 36, 48, 72], random(4));
      switch (action) {
        case 'hide/show':
          hidden = !hidden;
          if (hidden) {
            t.hide(false); fireEvent(window, new Event('resize'));
          } else {
            scroll = anchorOffset(); if (kept) bring(true);
            t.show(delivery === 2);
          }
          break;
        case 'ask':
          if (!ids.includes('r8')) break;
          kept = true; if (!hidden) bring(true);
          t.ask();
          break;
        case 'top':
          anchor = { id: itemAt(['r4', 'r6', 'r9'], random(3)), part: 0 };
          kept = false;
          if (!hidden) scroll = anchorOffset();
          t.top(anchor.id);
          break;
        case 'rows': {
          const shape = random(3);
          sourceIds = shape === 0 ? initial : shape === 1 ? [...initial.slice(0, 8), 'added', ...initial.slice(8)] : initial.filter(id => id !== 'r8');
          ids = shownIds();
          if (!ids.includes(anchor.id)) anchor = { id: 'r9', part: 0 };
          if (!ids.includes('r8')) kept = false;
          if (!hidden) scroll = anchorOffset();
          t.update({ rows: rowsFor(sourceIds) });
          break;
        }
        case 'fold':
          folded = !folded; ids = shownIds();
          if (folded && ['r1', 'r2', 'r3'].includes(anchor.id)) anchor = { id: 'group:g', part: 0 };
          if (!hidden) scroll = anchorOffset();
          t.update({ collapsedGroups: new Set(folded ? ['g'] : []) });
          break;
        case 'height': resize(nextHeight); break;
        case 'row height': {
          const next = random(2) ? 24 : 48;
          if (next !== rowHeight && !hidden) kept = false;
          rowHeight = next;
          if (!hidden) scroll = anchorOffset();
          act(() => { t.view.set({ rowHeight }); });
          break;
        }
        case 'scroll and resize':
          if (!hidden) {
            scroll = 96 + random(140); t.scroll().scrollTop = scroll;
            if (delivery === 0) t.event();
            resize(nextHeight === height ? height === 24 ? 72 : 24 : nextHeight);
          }
          break;
        case 'scroll':
          if (!hidden) {
            scroll = step === 1 ? 96 : 48 + random(155);
            t.scroll().scrollTop = scroll; t.event();
          }
          break;
        case 'time':
          timeEnd = random(2) ? 100 * S : 424 * S;
          act(() => { t.view.set({ time: timeEnd === 424 * S ? null : [0, timeEnd] }); });
          break;
        case 'remount':
          if (!hidden) { anchor.part = 0; kept = false; scroll = anchorOffset(); }
          t.leave(); t.remount();
          break;
        case 'revision':
          kept = false; rowHeight = 24; scroll = 0;
          timeEnd = 424 * S;
          anchor = { id: 'r0', part: 0 };
          t.update({ data: { ...data, revision: `query-${++revision}` } });
          break;
      }
      // A resize notification always accompanies a box opening, with or without a scroll event.
      if (action === 'hide/show' && !hidden) fireEvent(window, new Event('resize'));
      if (delivery === 0 && action !== 'scroll and resize') t.event();
      flush();
      if (delivery === 1) { t.event(); flush(); }
      expect(t.scroll().scrollTop, `step ${step}: ${action} with delivery ${delivery}`).toBeCloseTo(hidden ? 0 : scroll);
      if (!hidden) {
        const index = Math.floor(scroll / rowHeight);
        anchor = { id: itemAt(ids, index), part: scroll / rowHeight - index };
        if (picture().visible < Math.min(rowHeight, height) - 1) kept = false;
        const target = ids.includes('r8') ? 'r8' : 'r9';
        const rowTop = ids.indexOf(target) * rowHeight - scroll;
        const inset = Math.round(rowHeight * CHART_MARKS.timelineRowGapRatio / 2);
        const top = Math.max(0, Math.round(rowTop) + inset), bottom = Math.min(height, Math.round(rowTop + rowHeight) - inset);
        const x = GUTTER + Math.round(10 * S * 424 / timeEnd) + 4;
        const panel = t.scroll().closest('[role="region"]'), surface = t.scroll().querySelector('canvas[role="img"]');
        if (!panel || !surface) throw new Error('Expected a timeline plot');
        onBarMenu.mockClear(); fireEvent.contextMenu(panel);
        if (top < bottom) {
          const y = (top + bottom) / 2;
          expect(onBarMenu, `step ${step}: menu`).toHaveBeenCalledExactlyOnceWith('a', { x, y });
          fireEvent.pointerMove(surface, { clientX: x, clientY: y, pointerId: 1 });
          const tip = tooltip();
          expect(tip?.hidden).toBe(false);
          expect(tip?.textContent).toMatch(new RegExp(`^${target} · .*Rest$`));
        } else {
          expect(onBarMenu, `step ${step}: menu`).not.toHaveBeenCalled();
          fireEvent.pointerMove(surface, { clientX: x, clientY: 0, pointerId: 1 });
          expect(tooltip()?.hidden).toBe(true);
        }
      } else expect(tooltip()?.textContent ?? '').toBe('');
    }
    t.unmount();
  });
});

describe('the history of the view and folded groups', () => {
  const undo = () => { fireEvent.click(screen.getByRole('button', { name: '보기 되돌리기' })); flush(); };
  it('takes the wheel over a fold button as one told move that undo gives back', () => {
    const view = new TimelineViewStore(), moved = vi.fn(); view.onMove(moved); shown({ rows: grouped, view });
    const before = view.get();
    fireEvent.wheel(button('PM'), { ctrlKey: true, deltaY: -80, clientX: 14, clientY: 12 });
    const afterFirst = view.get().time;
    expect(afterFirst).not.toBeNull();
    expect(afterFirst![1] - afterFirst![0]).toBeLessThan(424 * S);
    expect(moved.mock.calls.map(([move]) => (move as { phase: string }).phase)).toEqual(['start']);
    fireEvent.wheel(button('PM'), { ctrlKey: true, deltaY: -80, clientX: 14, clientY: 12 }); flush();
    const afterSecond = view.get().time;
    expect(afterSecond).not.toBeNull();
    expect(afterSecond![1] - afterSecond![0]).toBeLessThan(afterFirst![1] - afterFirst![0]);
    expect(afterSecond![1]).toBeLessThan(424 * S);
    undo(); expect(view.get()).toEqual(before);
    expect(moved.mock.calls.map(([move]) => {
      const m = move as { phase: string; by: string; state: { time: readonly [number, number] | null } };
      return [m.phase, m.by, m.state.time];
    })).toEqual([
      ['start', 'person', before.time],
      ['end', 'person', afterSecond],
      ['start', 'person', afterSecond],
      ['end', 'person', before.time],
    ]);
  });
  it('goes back to the heading of a row that was folded away since', () => {
    const view = new TimelineViewStore(), rows = many(60, 10), { rerender } = shown({ view, rows, collapsedGroups: new Set() });
    act(() => { view.set({ topRowId: 'n25' }); }); flush();
    act(() => { view.set({ topRowId: 'n5', time: [50 * S, 200 * S] }, { by: 'person' }); }); flush();
    rerender(tree({ view, rows, collapsedGroups: new Set(['g2']) })); flush(); expect(view.get().topRowId).toBe('n5');
    undo(); expect(view.get()).toEqual({ time: null, topRowId: 'group:g2', rowHeight: 24 });
  });
  it('fits a bar pressed twice on its row of now, also before the fold is drawn', () => {
    const view = new TimelineViewStore({ rowHeight: 48 }), rows: TimelineRows = { ...many(60, 10), placements: new Map([['k', { row: Uint32Array.of(0, 0, 0, 45) }]]) };
    const { rerender } = shown({ view, rows, collapsedGroups: new Set() });
    // Row 45 stands at 50 with the five headings above it.
    scrollTo(50 * 48);
    rerender(tree({ view, rows, collapsedGroups: new Set(['g0', 'g1', 'g2']) }));
    const at = scroller().scrollTop;
    fireEvent.doubleClick(canvas(), { clientX: GUTTER + 250, clientY: 24 });
    expect(view.get().time).toEqual([195 * S, 305 * S]); expect(scroller().scrollTop).toBe(at); expect(at).toBe(20 * 48);
  });
  it('waits for a row that is asked for before there are rows, and does not move for one that the rows lack', () => {
    const view = new TimelineViewStore(), rows = many(60, 10), { rerender } = shown({ view, rows: { rows: [], placements: new Map() } });
    act(() => { view.set({ topRowId: 'n25' }); }); flush();
    rerender(tree({ view, rows })); flush(); expect(view.get().topRowId).toBe('n25');
    const top = scroller().scrollTop; act(() => { view.set({ topRowId: 'gone' }); });
    expect(view.get().topRowId).toBe('n25'); expect(scroller().scrollTop).toBe(top);
  });
});

describe('remembering the row a bar was picked on', () => {
  const twoCopies = (first: number, second: number): TimelineRows => ({
    ...many(60, 10),
    placements: new Map([['k', { bar: Uint32Array.of(0, 1, 2, 3, 3), row: Uint32Array.of(0, 1, 2, first, second) }]]),
  });
  const clickBar = (second: number, y: number) => {
    fireEvent.pointerDown(canvas(), { clientX: GUTTER + second, clientY: y, pointerId: 1, button: 0 });
    fireEvent.pointerUp(canvas(), { clientX: GUTTER + second, clientY: y, pointerId: 1, button: 0 });
    flush();
  };

  it.each([true, false])('uses the remembered copy for the menu when pressed is %s', pressed => {
    const rows = twoCopies(5, 6), onBarMenu = vi.fn();
    shown({ rows, onBarMenu, ...(pressed ? {} : { selectedBarId: 'd' }) });
    if (pressed) clickBar(250, 7 * 24 + 12);
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledExactlyOnceWith('d', expect.objectContaining({ y: (pressed ? 7 : 6) * 24 + 12 }));
  });

  it('C1: Enter fits the folded heading copy that was pressed instead of jumping to an earlier row', () => {
    const view = new TimelineViewStore(), rows = twoCopies(0, 45);
    shown({ view, rows, collapsedGroups: new Set(['g4']) });
    // g0..g3 open (44 rows with headings), group:g4 folded at index 44.
    scrollTo(44 * 24);
    expect(view.get().topRowId).toBe('group:g4');
    clickBar(250, 12);
    fireEvent.keyDown(region(), { key: 'Enter' }); flush();
    expect(view.get().time).toEqual([195 * S, 305 * S]);
    expect(view.get().topRowId).toBe('group:g4');
    expect(scroller().scrollTop).toBe(44 * 24);
  });

  it('C1: the menu key opens at the folded heading copy that was pressed', () => {
    const view = new TimelineViewStore(), rows = twoCopies(35, 45), onBarMenu = vi.fn();
    shown({ view, rows, collapsedGroups: new Set(['g4']), onBarMenu });
    // n35 is at index 39 (y = 12) and group:g4 is at index 44 (y = 132); both are in sight.
    scrollTo(39 * 24);
    clickBar(250, 5 * 24 + 12);
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledWith('d', expect.objectContaining({ y: 5 * 24 + 12 }));
  });

  it('C1: when the caller selects a multi-row bar, Enter and the menu key use the copy in sight', () => {
    const view = new TimelineViewStore(), rows = twoCopies(0, 45), onBarMenu = vi.fn();
    shown({ view, rows, collapsedGroups: new Set(['g4']), selectedBarId: 'd', onBarMenu });
    scrollTo(44 * 24);
    fireEvent.contextMenu(region());
    expect(onBarMenu).toHaveBeenCalledWith('d', expect.objectContaining({ y: 12 }));
    fireEvent.keyDown(region(), { key: 'Enter' }); flush();
    expect(view.get().time).toEqual([195 * S, 305 * S]);
    expect(view.get().topRowId).toBe('group:g4');
    expect(scroller().scrollTop).toBe(44 * 24);
  });

  it('C3: double press before a fold is drawn follows the painted row ID to its folded heading', () => {
    const view = new TimelineViewStore({ rowHeight: 48 }), rows = twoCopies(25, 45);
    const { rerender } = shown({ view, rows, collapsedGroups: new Set() });
    // n25 stands at displayed index 28 while all groups are open.
    scrollTo(28 * 48);
    rerender(tree({ view, rows, collapsedGroups: new Set(['g0', 'g1', 'g2']) }));
    // Without flush, drawn still has n25 at index 28; current layout folds n25 into group:g2 (index 2) and puts n45 at index 20.
    fireEvent.doubleClick(canvas(), { clientX: GUTTER + 250, clientY: 24 });
    expect(view.get().time).toEqual([195 * S, 305 * S]);
    expect(view.get().topRowId).toBe('group:g2');
    expect(scroller().scrollTop).toBe(2 * 48);
  });

  it('C1: after pressing a bar on a folded heading and unfolding it, Enter fits the row inside that group', () => {
    const view = new TimelineViewStore(), rows = twoCopies(0, 45);
    const { rerender } = shown({ view, rows, collapsedGroups: new Set(['g4']) });
    scrollTo(44 * 24);
    clickBar(250, 12);
    rerender(tree({ view, rows, collapsedGroups: new Set() })); flush();
    // Scroll to the top so n0 is visible and n45 (index 50) is offscreen below.
    scrollTo(0);
    fireEvent.keyDown(region(), { key: 'Enter' }); flush();
    expect(view.get().time).toEqual([195 * S, 305 * S]);
    // n45 is at index 50 (y = 1200..1224); with plot height 320, minimal scroll to show it is 1224 - 320 = 904.
    expect(scroller().scrollTop).toBe(51 * 24 - 320);
  });
});

it.each([1.1, 1.25, 1.5, 2])('uses drawn device columns for pointer and menu anchors at DPR %s', dpr => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('devicePixelRatio', dpr);
  const create = moving.createTimelineMoving;
  vi.spyOn(moving, 'createTimelineMoving').mockImplementation(() => create(1));
  const render = vi.spyOn(renderers, 'createTimelineRenderer');
  const onSelectBar = vi.fn(), onBarMenu = vi.fn(), view = new TimelineViewStore({ time: edgeTime });
  const chunk = { ...edgeChunk, start: Float64Array.of(19 * S, 25 * S), end: Float64Array.of(25 * S, 31 * S) };
  const colors = { ...sampledPaint, colorOf: new Map([['k', Uint8Array.of(0, 1)]]) };
  samplePlot = true;
  const app = shown({ data: { ...edgeData, chunks: [chunk] }, rows: oneRow(2), paint: colors, view, onSelectBar, onBarMenu, describeBar: id => id, describeBarAsName: true });
  const on = canvas() as HTMLCanvasElement, renderer = render.mock.results.at(-1)!.value;
  for (const stage of ['standing', 'moving']) {
    const pixels = drawnPixels(on), y = 12;
    const py = Math.floor(y * dpr);
    const origin = Math.round(GUTTER * dpr);
    const checked = new Map<string, number>();
    for (let col = origin + 1; col < on.width - 1; col++) {
      const color = sampledRed.indexOf(itemAt(pixels, py * on.width + col));
      const id = color === 1 ? 'a' : color === 2 ? 'b' : undefined;
      for (const fraction of [0.01, 0.99]) {
        const x = (col + fraction) / dpr;
        const hit = renderer.barAtPoint(x, y);
        expect.soft(hit?.chunk.barId(hit.bar), `${stage} ${col}+${fraction}`).toBe(id);
      }
      if (id) checked.set(id, (col + 0.99) / dpr);
    }
    expect(checked.size, stage).toBe(2);
    for (const [id, x] of checked) {
      const at = { clientX: x, clientY: y, pointerId: 1, button: 0 };
      fireEvent.pointerMove(on, at);
      expect(screen.getByRole('tooltip').textContent).toMatch(new RegExp(`^${id} · `));
      fireEvent.pointerDown(on, at);
      fireEvent.pointerUp(on, at);
      expect(onSelectBar).toHaveBeenLastCalledWith(id);
      fireEvent.contextMenu(on, at);
      expect(onBarMenu).toHaveBeenLastCalledWith(id, expect.any(Object));
      fireEvent.contextMenu(region());
      expect(onBarMenu).toHaveBeenLastCalledWith(id, expect.any(Object));
      const anchor = onBarMenu.mock.lastCall![1];
      expect(sampledRed.indexOf(itemAt(pixels, Math.floor(anchor.y * dpr) * on.width + Math.floor(anchor.x * dpr)))).toBe(id === 'a' ? 1 : 2);
    }
    if (stage === 'standing') {
      blits.delete(on);
      act(() => { view.set({ time: [0, 320 * S] }); });
      flush();
      expect(blits.get(on)?.[0]?.source[2]).toBe(1024);
    }
  }
  app.unmount();
});

it('releases moving sheets when an exact frame replaces the picture', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const create = moving.createTimelineMoving;
  vi.spyOn(moving, 'createTimelineMoving').mockImplementation(() => create(1));
  const makeSheets = windowSheets.createWindowSheets;
  const retain = vi.fn<ReturnType<typeof makeSheets>['retain']>();
  vi.spyOn(windowSheets, 'createWindowSheets').mockImplementation(() => {
    const sheets = makeSheets();
    return { ...sheets, retain: retain.mockImplementation(sheets.retain) };
  });
  const view = new TimelineViewStore();
  shown({ view, height: 78 });
  act(() => { view.set({ time: [0, 320 * S] }); });
  flush();
  expect(retain.mock.lastCall?.[0].length).toBeGreaterThan(0);
  act(() => { vi.advanceTimersByTime(120); });
  flush();
  expect(retain).toHaveBeenLastCalledWith([]);
});

it.each(['theme', 'tokens', 'overlay'])('continues the exact strip across a %s redraw between settling slices', async change => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const create = moving.createTimelineMoving, draw = strips.drawStrip;
  vi.spyOn(moving, 'createTimelineMoving').mockImplementation(() => create(1));
  const slices: { row: number | undefined; weighed: number }[] = [];
  vi.spyOn(strips, 'drawStrip').mockImplementation((layout, paint, frame, past, enough, row) => {
    let checks = 0;
    const result = draw(layout, paint, frame, past, enough ? () => ++checks >= 1 : undefined, row);
    if (enough && row === undefined) slices.push({ row: past?.lines[0]?.row, weighed: result.weighed });
    return result;
  });
  const view = new TimelineViewStore();
  const props = { view, height: 78, paint };
  const app = shown(props);
  act(() => { view.set({ time: [0, 320 * S] }); });
  flush();
  act(() => { vi.advanceTimersByTime(120); });
  expect(slices).toHaveLength(1);
  if (change === 'theme') await act(async () => { region().setAttribute('data-theme', 'dark'); });
  else if (change === 'tokens') app.rerender(tree({ ...props, paint: { ...paint, palette: paint.palette.map(entry => ({ ...entry, colorToken: 'chart-series-3' })) } }));
  else app.rerender(tree({ ...props, selectedBarId: 'a' }));
  flush();
  act(() => { vi.advanceTimersByTime(1); });
  expect(slices[1]?.row).toBe(0);
});

it('keeps the resting scale over a hidden panel and releases it on unmount', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const create = moving.createTimelineMoving, planner = create(1);
  const plans = vi.spyOn(planner, 'plan'), warm = vi.spyOn(planner, 'warm');
  vi.spyOn(moving, 'createTimelineMoving').mockReturnValue(planner);
  const view = new TimelineViewStore({ time: [0, 318 * S] });
  const app = shown({ view, height: 78, gestureOf: (_, part) => part === 'plot' ? 'time.pan' : undefined });
  const scroll = canvas().parentElement!.parentElement!;
  let visible = true;
  Object.defineProperty(scroll, 'checkVisibility', { value: () => visible });
  act(() => { vi.advanceTimersByTime(10); });
  expect(warm).toHaveBeenCalled();
  const step = 750;
  act(() => { view.set({ time: [step, 318 * S + step] }); });
  flush();
  const first = plans.mock.results.at(-1)?.value;
  if (first?.kind !== 'windows') throw new Error('Expected a moving picture');
  expect(first.level).toBe(RESTING_LEVEL);
  visible = false;
  fireEvent(window, new Event('resize'));
  flush();
  const before = planner.size();
  warm.mockClear();
  act(() => { vi.advanceTimersByTime(200); });
  expect(warm).not.toHaveBeenCalled();
  expect(planner.size()).toBe(before);
  visible = true;
  fireEvent(window, new Event('resize'));
  flush();
  expect(plans.mock.results.at(-1)?.value.kind).toBe('exact');
  act(() => { vi.advanceTimersByTime(10); });
  act(() => { view.set({ time: [2 * step, 318 * S + 2 * step] }); });
  flush();
  const reopened = plans.mock.results.at(-1)?.value;
  if (reopened?.kind !== 'windows') throw new Error('Expected a moving picture after reopening');
  expect(reopened.windows[0]?.records).toBe(first.windows[0]?.records);
  const on = canvas();
  const pointer = { clientX: 300, clientY: 12, pointerId: 1, button: 0, buttons: 1 };
  fireEvent.pointerDown(on, pointer);
  fireEvent.pointerMove(on, { ...pointer, clientX: 292 });
  flush();
  expect(plans.mock.results.at(-1)?.value).toMatchObject({ kind: 'windows', level: RESTING_LEVEL });
  act(() => { vi.advanceTimersByTime(120); });
  flush();
  expect(plans.mock.results.at(-1)?.value.kind).toBe('exact');
  app.unmount();
  expect(planner.size()).toBe(0);
  warm.mockClear();
  act(() => { vi.advanceTimersByTime(200); });
  expect(warm).not.toHaveBeenCalled();
});

function displayedCanvas(on: HTMLCanvasElement) {
  return new DOMRect(0.125, 0.375, Number.parseFloat(on.style.width), Number.parseFloat(on.style.height));
}

it.each([1, 1.25, 1.5, 2])('shares the raster edge with the value column at a fractional width and DPR %s', dpr => {
  vi.stubGlobal('devicePixelRatio', dpr);
  const width = 600.55;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(601);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(601);
  const bounds = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('overflow-y-auto') ? new DOMRect(0, 0, width, 100) : bounds.call(this);
  });
  const edge = (Math.floor(width * dpr) - 144 * dpr) / dpr;
  const left = Math.round(GUTTER * dpr) / dpr, span = edge - left;
  const { revision, domain } = data;
  const atEnd = { ...chunk, start: Float64Array.of(domain[1] - 800), end: Float64Array.of(domain[1]) };
  const onSelectBar = vi.fn(), onBarMenu = vi.fn();
  shown({ data: { revision, domain, chunks: [atEnd] }, rows: oneRow(1), overview: true, onSelectBar, onBarMenu, range: domain,
    rowValues: { name: 'Score', of: new Map([['r0', { text: 'Value' }]]) },
    ticks: () => [{ time: domain[1], text: 'End' }] });
  const on = canvas() as HTMLCanvasElement;
  expect.soft(on.width).toBe(Math.floor(width * dpr));
  expect.soft(ops(on)).toContainEqual(['rect', left, 0, expect.closeTo(span), expect.any(Number)]);
  expect.soft(ops(on)).toContainEqual(['fillRect', edge, 0, 1 / dpr, expect.any(Number)]);
  expect.soft(overlayOps()).toContainEqual(['fillRect', left, 0, expect.closeTo(span), expect.any(Number)]);
  expect.soft([...logs.values()].flat()).toContainEqual(['fillText', 'Score', edge + 24, 14, 112]);
  const track = screen.getByRole('slider').querySelector('[data-timeline-track]')!;
  expect.soft(parseFloat(track.parentElement!.style.getPropertyValue('--timeline-plot-width'))).toBeCloseTo(span);
  expect.soft(track.querySelector('canvas')?.width).toBe(Math.round(span * dpr));
  const last = { clientX: edge - 0.25 / dpr, clientY: 12, pointerId: 1, button: 0 };
  fireEvent.pointerMove(on, last);
  expect(screen.getByRole('tooltip').textContent).toContain('Rest');
  fireEvent.contextMenu(on, last);
  expect(onBarMenu).toHaveBeenCalledWith('a', expect.any(Object));
  fireEvent.pointerDown(on, last); fireEvent.pointerUp(on, last);
  expect(onSelectBar).toHaveBeenCalledWith('a');
  const right = { ...last, clientX: edge };
  fireEvent.pointerMove(on, right);
  expect(screen.getByRole('tooltip').textContent).toBe('Score · Value');
  fireEvent.contextMenu(on, right);
  fireEvent.pointerDown(on, right); fireEvent.pointerUp(on, right);
  expect(onBarMenu).toHaveBeenCalledTimes(1);
  expect(onSelectBar).toHaveBeenCalledTimes(1);
});

it('puts natural names and values on the moving window picture without repainting bars for labels', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const planner = moving.createTimelineMoving(1), plans = vi.spyOn(planner, 'plan');
  vi.spyOn(moving, 'createTimelineMoving').mockReturnValue(planner);
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  const colors = { ...sampledPaint, colorOf: new Map([['k', Uint8Array.of(0, 1)]]) };
  const bars = { ...edgeChunk, from: 0, to: 471, start: Float64Array.of(15, 235), end: Float64Array.of(235, 455) };
  const view = new TimelineViewStore({ rowHeight: 48 });
  samplePlot = true;
  shown({ data: { ...edgeData, domain: [0, 471], chunks: [bars] }, rows: oneRow(2), paint: colors, view,
    height: 80, selectedBarId: 'a', barLabels: ['Left', 'Right'], rowValues: { name: 'Score', of: new Map([['r0', { text: 'Value', share: 0.5 }]]) } });
  const on = canvas() as HTMLCanvasElement;
  act(() => { vi.advanceTimersByTime(30); }); flush();
  ops(on).length = 0; blits.delete(on);
  const draws = vi.spyOn(strips, 'drawStrip');
  width.mockReturnValue(637);
  fireEvent.resize(window); flush();
  const plan = plans.mock.results.at(-1)?.value;
  expect(plan?.kind).toBe('windows');
  const pixels = drawnPixels(on);
  const plotEdge = 637 - 144;
  for (const [name, color] of [['Left', sampledRed[1]], ['Right', sampledRed[2]]] as const) {
    const text = ops(on).find(([op, value]) => op === 'fillText' && value === name);
    expect.soft(text?.[1]).toBe(name);
    if (!text) continue;
    const y = Math.floor(Number(text[3]));
    const columns = Array.from({ length: plotEdge - GUTTER }, (_, i) => i + GUTTER).filter(x => pixels[y * on.width + x] === color);
    expect(columns.length).toBeGreaterThan(40);
    expect.soft(text[2]).toBe((columns[0]! + columns.at(-1)! + 1) / 2);
    expect.soft(text).toHaveLength(4);
    if (name === 'Left') {
      const outline = overlayOps().filter(([op]) => op === 'strokeRect').at(-1);
      // The selection stroke is inset by one CSS pixel from the painted bar.
      expect.soft(outline?.[1]).toBe(columns[0]! + 1);
      expect.soft(Number(outline?.[1]) + Number(outline?.[3])).toBe(columns.at(-1));
    }
  }
  expect(ops(on)).toContainEqual(['fillText', 'Value', plotEdge + 24, 24, 112]);
  expect(ops(on)).toContainEqual(['fillRect', plotEdge, 0, 72, 48]);
  const turns = draws.mock.results.reduce((sum, result) => sum + (result.type === 'return' ? result.value.weighed : 0), 0);
  expect(turns).toBe(plan.weighed);
});

it.each([1, 1.1, 1.25, 1.5, 1.75, 2, 2.2])('matches every backing column over 40 widths at DPR %s', dpr => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('devicePixelRatio', dpr);
  const create = moving.createTimelineMoving;
  const planner = create(1);
  const plans = vi.spyOn(planner, 'plan');
  vi.spyOn(moving, 'createTimelineMoving').mockReturnValue(planner);
  const render = vi.spyOn(renderers, 'createTimelineRenderer');
  let width = 351;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  const edge = { ...edgeChunk, from: 0, to: 471, start: Float64Array.of(0, 235), end: Float64Array.of(235, 471) };
  const colors = { ...sampledPaint, colorOf: new Map([['k', Uint8Array.of(0, 1)]]) };
  samplePlot = true;
  const props: Partial<TimelineProps> = { data: { ...edgeData, domain: [0, 471], chunks: [edge] }, rows: oneRow(2), paint: colors, view: new TimelineViewStore({ rowHeight: 48 }), height: 64 };
  const app = shown(props);
  const on = canvas() as HTMLCanvasElement, renderer = render.mock.results.at(-1)!.value;
  const origin = Math.round(GUTTER * dpr);
  vi.spyOn(on, 'getBoundingClientRect').mockImplementation(() => displayedCanvas(on));
  function compare(stage: 'windows' | 'exact') {
    const label = `${stage} at width ${width}`;
    expect(plans.mock.results.at(-1)?.value.kind, label).toBe(stage);
    const box = on.getBoundingClientRect();
    const pixels = drawnPixels(on);
    let mismatch: string | undefined;
    const owners = new Map<number, BarPlace>();
    function comparePixel(col: number, line: number, within = 0.5) {
      const color = sampledRed.indexOf(itemAt(pixels, line * on.width + col));
      const hit = renderer.barAtPoint(box.left + (col + within) * box.width / on.width,
        box.top + (line + within) * box.height / on.height);
      if ((hit ? hit.bar + 1 : 0) !== color) mismatch ??= `${col},${line}`;
      if (hit) owners.set(hit.bar, hit);
    }
    const middle = Math.floor(on.height / 2);
    for (let col = origin; col < on.width; col++) comparePixel(col, middle);
    for (let line = 0; line < on.height; line++) {
      comparePixel(origin, line, 0.99);
      comparePixel(on.width - 1, line, 0.99);
    }
    expect.soft(on.width, label).toBe(Math.floor(width * dpr));
    expect.soft(on.height, label).toBe(Math.floor((height - HEADER_HEIGHT) * dpr));
    expect.soft(mismatch, label).toBeUndefined();
    expect.soft(owners.size, label).toBe(2);
    for (const [bar, owner] of owners) {
      const anchor = renderer.pointOf(owner);
      const hit = anchor && renderer.barAtPoint(anchor.x, anchor.y);
      expect.soft(hit?.bar, `${label} anchor for bar ${bar}`).toBe(bar);
    }
    const x = box.left + box.width * 0.75, y = box.top + box.height / 2;
    for (const [outsideX, outsideY] of [[box.left - 0.01, y], [box.right + 0.01, y], [x, box.top - 0.01], [x, box.bottom + 0.01]] as const) {
      expect.soft(renderer.barAtPoint(outsideX, outsideY), label).toBeNull();
    }
  }
  let height = 64;
  for (let i = 0; i < 40; i++) {
    width = Math.round(352 + (1500 - 352) * i / 39);
    height = 64 + i % 10;
    blits.delete(on);
    app.rerender(tree({ ...props, height }));
    fireEvent(window, new Event('resize')); flush();
    compare('windows');
    blits.delete(on);
    act(() => { vi.advanceTimersByTime(120); }); flush();
    compare('exact');
  }
});

it.each(['exact', 'windows'])('C1: the last painted column at 604 CSS px and DPR 1.1 owns hover, press and both menus (%s)', stage => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const dpr = 1.1;
  vi.stubGlobal('devicePixelRatio', dpr);
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(stage === 'exact' ? 604 : 605);
  const planner = moving.createTimelineMoving(1), plans = vi.spyOn(planner, 'plan');
  vi.spyOn(moving, 'createTimelineMoving').mockReturnValue(planner);
  const onSelectBar = vi.fn(), onBarMenu = vi.fn();
  const edge = { ...edgeChunk, from: 0, to: 471, start: Float64Array.of(468, 469), end: Float64Array.of(470, 471) };
  const colors = { ...sampledPaint, colorOf: new Map([['k', Uint8Array.of(1, 0)]]) };
  samplePlot = true;
  shown({ data: { ...edgeData, domain: [0, 471], chunks: [edge] }, rows: oneRow(2), paint: colors,
    view: new TimelineViewStore({ rowHeight: 4 }), onSelectBar, onBarMenu, describeBar: id => id, describeBarAsName: true });
  const on = canvas() as HTMLCanvasElement;
  vi.spyOn(on, 'getBoundingClientRect').mockImplementation(() => displayedCanvas(on));
  if (stage === 'windows') {
    blits.delete(on); width.mockReturnValue(604);
    fireEvent(window, new Event('resize')); flush();
  }
  expect(plans.mock.results.at(-1)?.value.kind).toBe(stage);
  const pixels = drawnPixels(on);
  const box = on.getBoundingClientRect();
  const colorAt = (x: number, y: number) => pixels[Math.floor((y - box.top) * on.height / box.height) * on.width
    + Math.floor((x - box.left) * on.width / box.width)];
  const x = box.right - 0.01, y = box.top + 2, last = colorAt(x, y);
  expect([sampledRed[1], sampledRed[2]]).toContain(last);
  const id = last === sampledRed[2] ? 'a' : 'b';
  const at = { clientX: x, clientY: y, pointerId: 1, button: 0 };
  fireEvent.pointerMove(on, at);
  expect(screen.getByRole('tooltip').textContent).toMatch(new RegExp(`^${id} · `));
  fireEvent.pointerDown(on, at); fireEvent.pointerUp(on, at);
  expect(onSelectBar).toHaveBeenLastCalledWith(id);
  fireEvent.contextMenu(on, at);
  expect(onBarMenu).toHaveBeenLastCalledWith(id, expect.any(Object));
  fireEvent.contextMenu(region());
  expect(onBarMenu).toHaveBeenCalledTimes(2);
  const anchor = onBarMenu.mock.lastCall![1];
  expect(anchor.x).toBeLessThan(box.right);
  expect(colorAt(anchor.x, anchor.y)).toBe(colorAt(x, y));
  const outside = { ...at, clientX: box.right + 0.01 };
  fireEvent.pointerMove(on, outside);
  expect.soft(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.pointerDown(on, outside); fireEvent.pointerUp(on, outside);
  expect.soft(onSelectBar).toHaveBeenCalledTimes(1);
  fireEvent.contextMenu(on, outside);
  expect(onBarMenu).toHaveBeenCalledTimes(2);
});

it.each([40_001, 10])('rechecks a resting pointer on exact frames during resize with %s bars', count => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  let width = 600;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  const draws = vi.spyOn(strips, 'drawStrip');
  const hits = vi.spyOn(strips, 'barAtColumn');
  const time: [number, number] = [0, count * 10];
  const dense = { ...edgeChunk, to: time[1], from: 0, start: Float64Array.from({ length: count }, (_, i) => i * 10),
    end: Float64Array.from({ length: count }, (_, i) => (i + 1) * 10), barId: (i: number) => `bar-${i}` };
  const describeBar = vi.fn((id: string) => id);
  shown({ data: { ...edgeData, domain: time, chunks: [dense] }, rows: oneRow(count), paint: { ...paint, colorOf: new Map([[dense.key, new Uint8Array(count)]]) },
    view: new TimelineViewStore({ rowHeight: 4 }), describeBar, describeBarAsName: true });
  act(() => { vi.advanceTimersByTime(10); }); flush();
  const at = { clientX: 400, clientY: 2 };
  fireEvent.pointerMove(canvas(), at);
  expect(screen.getByRole('tooltip').textContent).toMatch(/^bar-/);
  for (const px of [601, 602, 601]) {
    width = px;
    draws.mockClear(); hits.mockClear(); describeBar.mockClear();
    fireEvent(window, new Event('resize')); flush();
    const turns = draws.mock.results.reduce((sum, result) => sum + (result.type === 'return' ? result.value.weighed : 0), 0);
    expect.soft(turns).toBeLessThanOrEqual(40_000);
    if (count > 40_000) expect.soft(screen.queryByRole('tooltip')).toBeNull();
    else {
      expect(screen.getByRole('tooltip').textContent).toMatch(/^bar-/);
      expect(hits).toHaveBeenCalledTimes(1);
      expect(describeBar).not.toHaveBeenCalled();
    }
  }
  describeBar.mockClear();
  act(() => { vi.advanceTimersByTime(120); }); flush();
  const restored = screen.getByRole('tooltip').textContent;
  if (count > 40_000) expect(describeBar).toHaveBeenCalledTimes(1);
  fireEvent.pointerMove(canvas(), at);
  expect(screen.getByRole('tooltip').textContent).toBe(restored);
  if (count === 10) {
    // When a resize shifts which bar occupies the resting pixel, the tooltip switches to that exact winning bar.
    const beforeResize = screen.getByRole('tooltip').textContent;
    width = 480;
    fireEvent(window, new Event('resize')); flush();
    const afterResize = screen.getByRole('tooltip').textContent;
    expect(afterResize).toMatch(/^bar-/);
    expect(afterResize).not.toBe(beforeResize);
    // Plot width is 480 - 176 = 304; clientX 400 -> plot x = 224 -> 224/304 * 10 = 7.36 -> bar-7.
    expect(afterResize).toContain('bar-7');
  }
});


it.each([false, true])('C6: resize during an active press retires hover (dragged: %s)', dragged => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  const count = 40_501, time: [number, number] = [0, count * 10];
  const dense = { ...edgeChunk, from: 0, to: time[1], start: Float64Array.from({ length: count }, (_, i) => i * 10),
    end: Float64Array.from({ length: count }, (_, i) => (i + 1) * 10), barId: String };
  const planner = moving.createTimelineMoving(1), plans = vi.spyOn(planner, 'plan');
  vi.spyOn(moving, 'createTimelineMoving').mockReturnValue(planner);
  const view = new TimelineViewStore({ time: [1000, time[1] - 1000], rowHeight: 4 });
  shown({ data: { ...edgeData, domain: time, chunks: [dense] }, rows: oneRow(count),
    paint: { ...paint, colorOf: new Map([[dense.key, new Uint8Array(count)]]) },
    view, gestureOf: dragged ? (_, part) => part === 'plot' ? 'time.pan' : undefined : undefined,
    describeBar: id => id, describeBarAsName: true });
  act(() => { vi.advanceTimersByTime(10); }); flush();
  const on = canvas(), at = { clientX: 400, clientY: 2, pointerId: 1, button: 0 };
  fireEvent.pointerMove(on, at);
  expect(screen.getByRole('tooltip')).toBeVisible();
  fireEvent.pointerDown(on, { ...at, buttons: 1 });
  if (dragged) {
    const before = view.get().time;
    fireEvent.pointerMove(on, { ...at, clientX: 410, buttons: 1 });
    expect(view.get().time).not.toEqual(before);
  }
  width.mockReturnValue(601);
  fireEvent(window, new Event('resize')); flush();
  expect(plans.mock.results.at(-1)?.value.kind).toBe('windows');
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.pointerUp(on, at);
  if (!dragged) fireEvent.keyDown(screen.getByRole('menu', { name: '막대 선택' }), { key: 'Escape' });
  act(() => { vi.advanceTimersByTime(120); }); flush();
  expect(plans.mock.results.at(-1)?.value.kind).toBe('exact');
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.pointerMove(on, at);
  expect(screen.getByRole('tooltip')).toBeVisible();
});

it('C13: orders legend as base, then gap and read states, then emphasis top-first', () => {
  const legendPaint: TimelinePaint = {
    palette: [
      { colorToken: 'chart-remainder', label: '전체', emphasis: false },
      { colorToken: 'chart-series-1', label: 'Lower HL', emphasis: true },
      { colorToken: 'chart-series-2', label: 'Upper HL', emphasis: true },
    ],
    colorOf: new Map([['k', Uint8Array.of(0, 1, 2, 0)]]),
  };
  const { container } = shown({
    data: {
      ...data,
      domain: [0, 500 * S],
      gaps: [{ from: 100 * S, to: 150 * S }],
      failed: [{ from: 430 * S, to: 460 * S }],
    },
    paint: legendPaint,
  });
  const legendRow = container.querySelector('[data-legend-sample]')?.parentElement?.parentElement;
  const labels = [...(legendRow?.children ?? [])].map(el => el.textContent?.trim() ?? '');
  expect(labels).toEqual(['전체', '데이터 없음', '읽지 못함', '불러오는 중', 'Upper HL', 'Lower HL']);
});

it('C4: TimelineView.undo steps back recorded consumer actions and view moves directly', () => {
  const view = new TimelineViewStore();
  shown({ view });
  const before = view.get();
  act(() => { view.set({ time: [10 * S, 100 * S] }, { by: 'person' }); });
  flush();
  const undone = vi.fn();
  const controller = new AbortController();
  view.recordUndo(undone, controller.signal);

  expect((view as { undo?: () => boolean }).undo?.()).toBe(true);
  expect(undone).toHaveBeenCalledTimes(1);
  expect(view.get().time).toEqual([10 * S, 100 * S]);

  expect((view as { undo?: () => boolean }).undo?.()).toBe(true);
  flush();
  expect(view.get()).toEqual(before);
  expect((view as { undo?: () => boolean }).undo?.()).toBe(false);
});

it('writes other names of rows and headings in the commit that brings them, and leaves the others', () => {
  const { rerender } = shown({ rows: grouped });
  const kept = button('LL');
  kept.focus();
  const next: TimelineRows = {
    ...grouped,
    rows: grouped.rows.filter(row => row.id !== 'pm1').map(row => row.id === 'll1' ? { ...row, label: 'LL1 new' } : row),
    groups: [{ id: 'pm', label: 'PM new' }, { id: 'll', label: 'LL' }],
    placements: new Map([['k', { row: Uint32Array.of(0, 0, 0, 2) }]]),
  };
  const seen = () => names().map(({ name }) => name);
  rerender(tree({ rows: next }));
  expect(seen()).toEqual(['PM new', 'PM2', 'LL', 'LL1 new', 'LL2', 'VTM1']);
  expect(document.activeElement).toBe(kept);
  expect(button('LL')).toBe(kept);
});

describe('words of the last picture', () => {
  const long = 'PM1 ' + 'long name '.repeat(35);
  const renamed = (label: string): TimelineRows => ({ ...plain, rows: plain.rows.map(row => row.id === 'pm1' ? { ...row, label } : row) });

  it('a pointer that moves right after the rows changed finds no name of the last picture', () => {
    const { rerender } = shown({ rows: renamed(long) });
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 12 });
    expect(canvas().title).toBe(long);
    rerender(tree({ rows: renamed('New') }));
    expect(canvas().title).not.toContain('PM1');
    fireEvent.pointerMove(canvas(), { clientX: 61, clientY: 12 });
    expect(canvas().title).not.toContain('PM1');
    expect(region().textContent).not.toContain(long);
  });

  it('a heading and the right column give other values in the commit that brings them', () => {
    const value = (text: string) => ({ name: 'Score', of: new Map([['group:pm', { text }], ['pm1', { text }]]) });
    const note = (text: string) => ({ plotNotes: new Map([['group:pm', text]]) });
    const { rerender } = shown({ rows: grouped, rowValues: value('Old value'), rowPresentation: note('Old note') });
    const heading = button('PM'); heading.focus();
    const column = { clientX: 545, clientY: 36, pointerId: 1 };
    fireEvent.pointerMove(canvas(), column);
    expect(screen.getByRole('tooltip').textContent).toContain('Old value');
    rerender(tree({ rows: grouped, rowValues: { name: 'Score', of: new Map() }, rowPresentation: { plotNotes: new Map() } }));
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerMove(canvas(), column);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(heading.getAttribute('aria-label')).not.toContain('Old');
    expect(document.activeElement).toBe(heading);
  });

  it('a heading that went away gives its focus to the timeline in the same commit', () => {
    const { rerender } = shown({ rows: grouped });
    button('PM').focus();
    rerender(tree({ rows: plain }));
    expect(document.activeElement).toBe(region());
    expect(screen.queryByRole('button', { name: /^PM 그룹/ })).toBeNull();
  });

  it('a timeline of another view keeps no name of the last one', () => {
    const { rerender } = shown({ rows: renamed(long), view: new TimelineViewStore() });
    rerender(tree({ rows: renamed('New'), view: new TimelineViewStore() }));
    expect(region().textContent).not.toContain(long);
    flush();
    expect(names().map(({ name }) => name)).toContain('New');
  });

  it('a view that another timeline took over is left alone when the first one only renames a row', () => {
    const view = new TimelineViewStore();
    const far: TimelineData = { revision: 'far', domain: [500 * S, 900 * S], chunks: [{ ...chunk, from: 500 * S, to: 900 * S }] };
    const both = (label: string) => <I18nProvider>
      <Timeline ariaLabel="First" data={data} rows={renamed(label)} paint={paint} view={view} />
      <Timeline ariaLabel="Second" data={far} rows={plain} paint={paint} view={view} />
    </I18nProvider>;
    const { rerender } = render(both('PM1')); flush();
    act(() => { view.set({ time: [600 * S, 610 * S] }); }); flush();
    expect(view.get().time).toEqual([600 * S, 610 * S]);
    rerender(both('New')); flush();
    expect(view.get().time).toEqual([600 * S, 610 * S]);
  });

  it('two timelines that swap their views in one commit leave the time of each view alone', () => {
    const view = new TimelineViewStore();
    const far: TimelineData = { revision: 'far', domain: [500 * S, 900 * S], chunks: [{ ...chunk, from: 500 * S, to: 900 * S }] };
    const other = new TimelineViewStore();
    const both = (label: string, swapped: boolean) => <I18nProvider>
      <Timeline ariaLabel="First" data={swapped ? far : data} rows={renamed(label)} paint={paint} view={swapped ? other : view} />
      <Timeline ariaLabel="Second" data={swapped ? data : far} rows={plain} paint={paint} view={swapped ? view : other} />
    </I18nProvider>;
    const { rerender } = render(both('PM1', false)); flush();
    act(() => { other.set({ time: [600 * S, 610 * S] }); }); flush();
    rerender(both('New', true)); flush();
    expect(other.get().time).toEqual([600 * S, 610 * S]);
    expect(view.get().time).toBeNull();
  });

  it('a title goes with its view, and stays while its row does', () => {
    const { rerender } = shown({ rows: renamed(long), view: new TimelineViewStore() });
    const other = plain.rows.map(row => row.id === 'pm1' ? { ...row, label: long } : row.id === 'll2' ? { ...row, label: 'LL2 new' } : row);
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 12 });
    const view = new TimelineViewStore();
    rerender(tree({ rows: renamed('New'), view }));
    expect(canvas().title).toBe('');
    flush();
    rerender(tree({ rows: renamed(long), view }));
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 12 });
    expect(canvas().title).toBe(long);
    rerender(tree({ rows: { ...plain, rows: other }, view }));
    expect(canvas().title).toBe(long);
  });

  it('a title under a pointer at rest follows the note of its row', () => {
    const noted = (note: string) => ({ nameNotes: new Map([['pm1', note]]) });
    const { rerender } = shown({ rows: plain, rowPresentation: noted('Old note') });
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 12 });
    expect(canvas().title).toBe('PM1 · Old note');
    rerender(tree({ rows: plain, rowPresentation: noted('New note') }));
    expect(canvas().title).toBe('PM1 · New note');
    rerender(tree({ rows: plain, rowPresentation: { nameNotes: new Map() } }));
    expect(canvas().title).toBe('PM1');
  });

  it('a title under a pointer at rest is the name of the row that stands there after a change of height', () => {
    const view = new TimelineViewStore();
    shown({ rows: { ...plain, rows: plain.rows.map(row => ({ ...row, label: `${row.label} ${long}` })) }, view });
    act(() => { view.set({ rowHeight: 24 }); }); flush();
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 36 });
    const second = canvas().title;
    act(() => { view.set({ rowHeight: 48 }); }); flush();
    expect(second).not.toBe('');
    expect(canvas().title).not.toBe(second);
    expect(canvas().title).toContain(plain.rows[0]!.label);
  });

  it('the words of a gap under a pointer at rest are the present ones', () => {
    const gapped: TimelineData = { ...data, gaps: [{ from: 320 * S, to: 360 * S, rowIds: ['pm1'] }] };
    const at = (gapName: string, unit: string) => tree({ data: gapped, rows: plain, gapName, formatTick: () => unit });
    const { rerender } = render(at('Old gap', 'old')); flush();
    fireEvent.pointerMove(canvas(), point(340, 0));
    expect(screen.getByRole('tooltip').textContent).toBe('Old gap · old – old');
    rerender(at('New gap', 'old'));
    expect(screen.getByRole('tooltip').textContent).toBe('New gap · old – old');
    rerender(at('New gap', 'new'));
    expect(screen.getByRole('tooltip').textContent).toBe('New gap · new – new');
    flush();
    fireEvent.pointerMove(canvas(), point(341, 0));
    expect(screen.getByRole('tooltip').textContent).toBe('New gap · new – new');
  });

  it.each(['another selection', 'Escape'])('a title under a pointer at rest follows the dense label that %s moves away', how => {
    const view = new TimelineViewStore();
    const rowValues = { name: 'Measure', of: new Map(plain.rows.map(row => [row.id, { text: `value ${row.id}` }])) };
    const rowPresentation = { restingNames: new Map() };
    const at = (selectedBarId: string | null) => tree({ rows: plain, view, rowValues, rowPresentation, selectedBarId });
    const { rerender } = render(at(how === 'Escape' ? null : 'b')); flush();
    act(() => { view.set({ rowHeight: 10 }); }); flush();
    if (how === 'Escape') { fireEvent.keyDown(region(), { key: 'ArrowRight' }); flush(); }
    // PM1's label stands over the first rows, so that of the pointed row is pushed below its own row.
    const rest = () => { fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 17 }); };
    rest(); flush(); rest();
    expect(canvas().title).toBe('PM2 · Measure · value pm2');
    if (how === 'Escape') fireEvent.keyDown(region(), { key: 'Escape' }); else rerender(at(null));
    flush();
    expect(canvas().title).toBe('PM2');
    rest();
    expect(canvas().title).toBe('PM2');
  });

  it('a title is read again also when the canvas above the rows cannot be drawn', () => {
    const noted = (note: string) => ({ nameNotes: new Map([['pm1', note]]) });
    const { rerender, container } = shown({ rows: plain, rowPresentation: noted('Old note'), selectedBarId: 'a' });
    fireEvent.pointerMove(canvas(), { clientX: 60, clientY: 12 });
    expect(canvas().title).toBe('PM1 · Old note');
    // On this canvas alone: a spy here would change the shared one of the prototype.
    Object.defineProperty(container.querySelectorAll('canvas')[2]!, 'getContext', { value: () => null });
    rerender(tree({ rows: plain, rowPresentation: noted('New note'), selectedBarId: 'a' }));
    expect(canvas().title).toBe('PM1 · New note');
  });
});
