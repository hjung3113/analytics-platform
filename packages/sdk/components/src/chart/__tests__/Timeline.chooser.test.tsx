import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { itemAt } from '../../itemAt';
import { Timeline, type TimelineProps } from '../Timeline';
import { TimelineViewStore } from '../timeline/timelineView';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { recordingContext } from './laneTimelineLod.helpers';

let queue: Map<number, FrameRequestCallback>;
let counter: number;
function flush() {
  act(() => {
    for (let turn = 0; queue.size && turn < 5; turn++) {
      const tasks = [...queue.values()];
      queue.clear();
      tasks.forEach(run => { run(0); });
    }
  });
}

beforeEach(() => {
  counter = 0;
  queue = new Map();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { queue.set(++counter, run); return counter; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerType: string;
    readonly pointerId: number;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? '';
      this.pointerId = init.pointerId ?? 0;
      this.isPrimary = init.isPrimary ?? true;
    }
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    readonly width: number;
    readonly height: number;
    constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
      this.width = typeof data === 'number' ? data : width;
      this.height = typeof data === 'number' ? width : height!;
      this.data = typeof data === 'number' ? new Uint8ClampedArray(data * width * 4) : data;
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => recordingContext([]) as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// Plot is 424 px wide (600 - 176 gutter), domain is 424 s -> 1 s = 1 px.
const S = 1000;
const GUTTER = 176;

/** Two short non-overlapping bars (`s1`, `s2`) sharing pixel 10 because least width is 2 px, plus a lone bar (`lone`) at 100..130. */
function makeSharedData(): { data: TimelineData; rows: TimelineRows; paint: TimelinePaint; chunk: TimelineChunk } {
  const ids = ['s1', 's2', 'lone'];
  const chunk: TimelineChunk = {
    key: 'k', from: 0, to: 424 * S, carried: 0,
    start: Float64Array.of(10 * S, 10.4 * S, 100 * S),
    end: Float64Array.of(10.3 * S, 10.8 * S, 130 * S),
    barId: i => itemAt(ids, i),
  };
  const data: TimelineData = { revision: 'v1', domain: [0, 424 * S], chunks: [chunk] };
  const rows: TimelineRows = {
    rows: [{ id: 'r0', label: 'Row 0' }, { id: 'r1', label: 'Row 1' }],
    placements: new Map([['k', { row: Uint32Array.of(0, 0, 0) }]]),
  };
  const paint: TimelinePaint = {
    palette: [
      { colorToken: 'chart-series-1', label: 'Motion A', emphasis: false },
      { colorToken: 'chart-series-2', label: 'Motion B', emphasis: false },
    ],
    colorOf: new Map([['k', Uint8Array.of(0, 1, 0)]]),
  };
  return { data, rows, paint, chunk };
}

const canvas = () => screen.getByRole('img');
const region = () => screen.getByRole('region', { name: 'Bars' });
const pt = (xPx: number, yPx = 12) => ({ clientX: GUTTER + xPx, clientY: yPx, pointerId: 1, button: 0 });
const pressAt = (xPx: number, yPx = 12) => {
  fireEvent.pointerDown(canvas(), pt(xPx, yPx));
  fireEvent.pointerUp(canvas(), pt(xPx, yPx));
};

function renderTimeline(extra: Partial<TimelineProps> = {}, base = makeSharedData()) {
  const makeTree = (overrides: Partial<TimelineProps> = {}) => (
    <I18nProvider>
      <Timeline ariaLabel="Bars" data={base.data} rows={base.rows} paint={base.paint} {...extra} {...overrides} />
    </I18nProvider>
  );
  const result = render(makeTree());
  flush();
  return { ...result, makeTree, base };
}

describe('Timeline bar chooser', () => {
  it('Case 1: one bar under pixel selects directly on press and opens menu directly on right-click', () => {
    const onSelectBar = vi.fn();
    const onAction = vi.fn();
    renderTimeline({
      onSelectBar,
      barActions: {
        label: '강조',
        title: id => `Bar ${id}`,
        items: id => [{ id: 'act', label: `Act ${id}`, onSelect: () => onAction(id) }],
      },
    });
    pressAt(110);
    expect(onSelectBar).toHaveBeenCalledWith('lone');
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();

    fireEvent.contextMenu(canvas(), pt(110));
    expect(screen.getByRole('menu', { name: 'Bar lone' })).toBeInTheDocument();
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
  });

  it('Case 2: press on two or more bars opens chooser and leaves selection and undo history unchanged until chosen', () => {
    const view = new TimelineViewStore();
    const onSelectBar = vi.fn();
    renderTimeline({ view, selectedBarId: 'lone', onSelectBar });
    expect(view.steps.canGoBack()).toBe(false);

    pressAt(10);
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    expect(within(menu).getByText('막대 2개 겹침')).toBeInTheDocument();
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(2);
    expect(onSelectBar).not.toHaveBeenCalled();
    expect(view.steps.canGoBack()).toBe(false);
  });

  it('Case 3: choosing an item from the press list selects that bar and returns focus to the timeline', async () => {
    const onSelectBar = vi.fn();
    renderTimeline({
      onSelectBar,
      describeBar: id => `Desc ${id}`,
      describeBarAsName: true,
    });
    region().focus();
    pressAt(10);
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    const item = within(menu).getByRole('menuitem', { name: /Desc s2/ });
    fireEvent.click(item);
    expect(onSelectBar).toHaveBeenCalledWith('s2');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await waitFor(() => expect(region()).toHaveFocus());
  });

  it('Case 4: Escape or press outside closes the list, keeps previous selection, and returns focus', async () => {
    const onSelectBar = vi.fn();
    renderTimeline({ selectedBarId: 'lone', onSelectBar });
    region().focus();
    pressAt(10);
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(onSelectBar).not.toHaveBeenCalled();
    await waitFor(() => expect(region()).toHaveFocus());

    // Open again and press outside (on the document body).
    pressAt(10);
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    fireEvent.pointerDown(document.body, { pointerId: 1, button: 0 });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(onSelectBar).not.toHaveBeenCalled();
    await waitFor(() => expect(region()).toHaveFocus());
  });

  it('Case 5: right-click with barActions opens chooser with submenus and runs onOpen only for the opened submenu', () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    const onAct = vi.fn();
    renderTimeline({
      describeBar: id => `Desc ${id}`,
      describeBarAsName: true,
      barActions: {
        label: '강조',
        onOpen,
        onClose,
        title: id => `Actions ${id}`,
        items: id => [{ id: 'hi', label: `Highlight ${id}`, onSelect: () => onAct(id) }],
      },
    });
    fireEvent.contextMenu(canvas(), pt(10));
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    expect(within(menu).getByText('막대 2개 겹침')).toBeInTheDocument();
    expect(onOpen).not.toHaveBeenCalled();

    const trigger = within(menu).getByRole('menuitem', { name: /Desc s2/ });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowRight' });

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ index: 1 }));
    const sub = screen.getByRole('menu', { name: 'Actions s2' });
    fireEvent.click(within(sub).getByRole('menuitem', { name: 'Highlight s2' }));
    expect(onAct).toHaveBeenCalledWith('s2');
    expect(onClose).toHaveBeenCalled();
  });

  it('Case 5 (onBarMenu only): right-click opens chooser and choosing an item calls onBarMenu for that bar', () => {
    const onBarMenu = vi.fn();
    renderTimeline({
      onBarMenu,
      describeBar: id => `Desc ${id}`,
      describeBarAsName: true,
    });
    fireEvent.contextMenu(canvas(), pt(10));
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    expect(onBarMenu).not.toHaveBeenCalled();
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Desc s2/ }));
    expect(onBarMenu).toHaveBeenCalledWith('s2', { x: GUTTER + 10, y: 12 });
  });

  it('Case 5 (C4): right-click lists every hit bar; a bar without barActions calls onBarMenu or is disabled without onOpen', () => {
    const onOpen = vi.fn();
    const onAct = vi.fn();
    const onBarMenu = vi.fn();

    // Without onBarMenu: bar with empty items is shown as a disabled entry, count includes all hit bars.
    const { rerender, makeTree } = renderTimeline({
      describeBar: id => `Desc ${id}`,
      describeBarAsName: true,
      barActions: {
        label: '강조',
        onOpen,
        title: id => `Actions ${id}`,
        items: id => (id === 's1' ? [{ id: 'hi', label: `Highlight ${id}`, onSelect: () => onAct(id) }] : []),
      },
    });
    fireEvent.contextMenu(canvas(), pt(10));
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    expect(within(menu).getByText('막대 2개 겹침')).toBeInTheDocument();
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(2);
    const s1Item = within(menu).getByRole('menuitem', { name: /Desc s1/ });
    const s2Item = within(menu).getByRole('menuitem', { name: /Desc s2/ });
    expect(s1Item).toHaveAttribute('aria-haspopup', 'menu');
    expect(s2Item).not.toHaveAttribute('aria-haspopup', 'menu');
    expect(s2Item).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(s2Item);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu', { name: 'Actions s2' })).not.toBeInTheDocument();

    // With onBarMenu: bar without barActions items calls onBarMenu instead of opening a submenu.
    fireEvent.keyDown(menu, { key: 'Escape' });
    rerender(makeTree({
      describeBar: id => `Desc ${id}`,
      describeBarAsName: true,
      onBarMenu,
      barActions: {
        label: '강조',
        onOpen,
        title: id => `Actions ${id}`,
        items: id => (id === 's1' ? [{ id: 'hi', label: `Highlight ${id}`, onSelect: () => onAct(id) }] : []),
      },
    }));
    fireEvent.contextMenu(canvas(), pt(10));
    const menuWithFallback = screen.getByRole('menu', { name: '막대 선택' });
    expect(within(menuWithFallback).getByText('막대 2개 겹침')).toBeInTheDocument();
    const fallbackItem = within(menuWithFallback).getByRole('menuitem', { name: /Desc s2/ });
    expect(fallbackItem).not.toHaveAttribute('aria-haspopup', 'menu');
    expect(fallbackItem).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(fallbackItem);
    expect(onBarMenu).toHaveBeenCalledWith('s2', { x: GUTTER + 10, y: 12 });
    expect(onOpen).not.toHaveBeenCalled();

    // If no bar has items and there is no onBarMenu, nothing opens.
    rerender(makeTree({
      barActions: {
        label: '강조',
        onOpen,
        title: id => `Actions ${id}`,
        items: () => [],
      },
    }));
    fireEvent.contextMenu(canvas(), pt(10));
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
  });

  it('Case 5 (highlighted bar): both lists say which bar has the emphasised colour, also when the description is the whole name', () => {
    const base = makeSharedData();
    const paint: TimelinePaint = {
      palette: [...base.paint.palette, { colorToken: 'chart-remainder', label: 'wafer W1', emphasis: true }],
      colorOf: new Map([['k', Uint8Array.of(0, 2, 0)]]),
    };
    const onBarMenu = vi.fn();
    renderTimeline({ paint, describeBar: id => `Desc ${id}`, describeBarAsName: true, onBarMenu }, base);
    const names = () => within(screen.getByRole('menu', { name: '막대 선택' })).getAllByRole('menuitem').map(item => item.textContent);
    const marked = () => names().map(name => name?.includes('강조: wafer W1'));

    pressAt(10);
    expect(names()[1]).toContain('Desc s2');
    expect(marked()).toEqual([false, true]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.contextMenu(canvas(), pt(10));
    expect(marked()).toEqual([false, true]);
  });

  it('Case 6: Escape from open submenu returns focus to the list item, second Escape closes chooser and returns focus', async () => {
    renderTimeline({
      describeBar: id => `Desc ${id}`,
      describeBarAsName: true,
      barActions: {
        label: '강조',
        title: id => `Actions ${id}`,
        items: id => [{ id: 'hi', label: `Highlight ${id}`, onSelect: vi.fn() }],
      },
    });
    region().focus();
    fireEvent.contextMenu(canvas(), pt(10));
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    const trigger = within(menu).getByRole('menuitem', { name: /Desc s1/ });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowRight' });
    const sub = screen.getByRole('menu', { name: 'Actions s1' });

    fireEvent.keyDown(sub, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Actions s1' })).not.toBeInTheDocument();
    const returnedTrigger = screen.getByRole('menuitem', { name: /Desc s1/ });
    expect(returnedTrigger).toHaveFocus();

    fireEvent.keyDown(returnedTrigger, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await waitFor(() => expect(region()).toHaveFocus());
  });

  it('Case 7 & Case 8: split lines select directly; low unsplit row opens chooser', () => {
    const ids = ['upper', 'lower'];
    const chunk: TimelineChunk = {
      key: 'k', from: 0, to: 424 * S, carried: 0,
      start: Float64Array.of(10 * S, 15 * S),
      end: Float64Array.of(40 * S, 35 * S),
      barId: i => itemAt(ids, i),
    };
    const base = {
      chunk,
      data: { revision: 'v1', domain: [0, 424 * S] as [number, number], chunks: [chunk] },
      rows: { rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) },
      paint: { palette: [{ colorToken: 'chart-series-1' as const, label: 'A', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0, 0)]]) },
    };

    // Case 7: rowHeight 24 -> split into 2 lines.
    const onSelectSplit = vi.fn();
    renderTimeline({ view: new TimelineViewStore({ rowHeight: 24 }), onSelectBar: onSelectSplit }, base);
    pressAt(20, 5);
    expect(onSelectSplit).toHaveBeenLastCalledWith('upper');
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
    pressAt(20, 18);
    expect(onSelectSplit).toHaveBeenLastCalledWith('lower');
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
    cleanup();

    // Case 8: rowHeight 7 -> too low to split (< 8 px for 2 lines).
    const onSelectLow = vi.fn();
    renderTimeline({ view: new TimelineViewStore({ rowHeight: 7 }), onSelectBar: onSelectLow }, base);
    pressAt(20, 3);
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();
    expect(onSelectLow).not.toHaveBeenCalled();
  });

  it('Case 9: list closes without selecting when data.revision changes or a listed chunk leaves data', () => {
    const onSelectBar = vi.fn();
    const { rerender, makeTree, base } = renderTimeline({ onSelectBar });
    pressAt(10);
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();

    // data.revision changes
    rerender(makeTree({ data: { ...base.data, revision: 'v2' } }));
    flush();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(onSelectBar).not.toHaveBeenCalled();

    // Reopen, then remove the listed bar's chunk from data.chunks
    pressAt(10);
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();
    rerender(makeTree({ data: { ...base.data, revision: 'v2', chunks: [] } }));
    flush();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(onSelectBar).not.toHaveBeenCalled();
  });

  it('Case 10: keyboard focus on a bar sharing a pixel uses that very bar on Enter and Shift+F10 without chooser', () => {
    const onSelectBar = vi.fn();
    renderTimeline({
      onSelectBar,
      barActions: {
        label: '강조',
        title: id => `Actions ${id}`,
        items: id => [{ id: 'hi', label: `Highlight ${id}`, onSelect: vi.fn() }],
      },
    });
    region().focus();
    fireEvent.keyDown(region(), { key: 'ArrowRight' });
    flush();
    fireEvent.keyDown(region(), { key: 'Enter' });
    expect(onSelectBar).toHaveBeenCalledWith('s1');
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();

    fireEvent.keyDown(region(), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu', { name: 'Actions s1' })).toBeInTheDocument();
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
  });

  it('Case 11: double-click on a shared pixel leaves the list open across both presses, with no zoom and no selection, while a later or other outside press closes it', async () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const view = new TimelineViewStore();
    const onSelectBar = vi.fn();
    renderTimeline({ view, onSelectBar });
    const plotCanvas = canvas();

    // First press opens the chooser.
    pressAt(10);
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    // Second press of a double-click at the same point within 500 ms hits outside the menu and must not close it.
    now += 150;
    fireEvent.pointerDown(document.body, pt(10));
    fireEvent.pointerUp(document.body, pt(10));
    fireEvent.doubleClick(plotCanvas, pt(10));
    flush();
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();
    expect(view.get().time).toBeNull();
    expect(onSelectBar).not.toHaveBeenCalled();

    // A later press (> 500 ms after opening) at the same point does close the chooser.
    now += 400;
    fireEvent.pointerDown(document.body, pt(10));
    fireEvent.pointerUp(document.body, pt(10));
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
    expect(onSelectBar).not.toHaveBeenCalled();

    // An outside press at another point (> 4 px away) within 500 ms closes immediately.
    pressAt(10);
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    now += 100;
    fireEvent.pointerDown(document.body, pt(20));
    fireEvent.pointerUp(document.body, pt(20));
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
  });

  it('Case 12: press that becomes a drag or press on empty pixel behaves as today', () => {
    const onSelectBar = vi.fn();
    const onRangeChange = vi.fn();
    renderTimeline({ selectedBarId: 'lone', onSelectBar, onRangeChange });

    // Drag starting on shared pixel
    fireEvent.pointerDown(canvas(), pt(10));
    fireEvent.pointerMove(canvas(), pt(60));
    fireEvent.pointerUp(canvas(), pt(60));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(onRangeChange).toHaveBeenCalled();

    // Press on empty pixel
    pressAt(200);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(onSelectBar).toHaveBeenCalledWith(null);
  });

  it('Case 13: touching bars at a rounded boundary select each bar directly on either side', () => {
    const ids = ['left', 'right'];
    const chunk: TimelineChunk = {
      key: 'k', from: 0, to: 424 * S, carried: 0,
      start: Float64Array.of(0, 4.4 * S),
      end: Float64Array.of(4.4 * S, 8 * S),
      barId: i => itemAt(ids, i),
    };
    const base = {
      chunk,
      data: { revision: 'v1', domain: [0, 424 * S] as [number, number], chunks: [chunk] },
      rows: { rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) },
      paint: { palette: [{ colorToken: 'chart-series-1' as const, label: 'A', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0, 0)]]) },
    };
    const onSelectBar = vi.fn();
    renderTimeline({ onSelectBar }, base);
    pressAt(3);
    expect(onSelectBar).toHaveBeenLastCalledWith('left');
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
    pressAt(4);
    expect(onSelectBar).toHaveBeenLastCalledWith('right');
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
  });

  it('Case 14: a bar belonging to several rows is listed once in the pressed row', () => {
    const ids = ['multi', 'other'];
    const chunk: TimelineChunk = {
      key: 'k', from: 0, to: 424 * S, carried: 0,
      start: Float64Array.of(10 * S, 10.4 * S),
      end: Float64Array.of(10.3 * S, 10.8 * S),
      barId: i => itemAt(ids, i),
    };
    const base = {
      chunk,
      data: { revision: 'v1', domain: [0, 424 * S] as [number, number], chunks: [chunk] },
      rows: {
        rows: [{ id: 'r0', label: 'R0', group: 'g' }, { id: 'r1', label: 'R1', group: 'g' }],
        groups: [{ id: 'g', label: 'Group' }],
        placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1), row: Uint32Array.of(0, 1, 0) }]]),
      },
      paint: { palette: [{ colorToken: 'chart-series-1' as const, label: 'A', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0, 0)]]) },
    };
    renderTimeline({ collapsedGroups: new Set(['g']), describeBar: id => `Desc ${id}`, describeBarAsName: true }, base);
    pressAt(10);
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    expect(within(menu).getByText('막대 2개 겹침')).toBeInTheDocument();
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(2);
  });

  it('Case 15: keeps chooser row fallback bound to row ID after rows swap and closes if an entry disappears', () => {
    const base = makeSharedData();
    const blankPaint: TimelinePaint = {
      ...base.paint,
      palette: base.paint.palette.map(entry => ({ ...entry, label: '' })),
    };
    const { rerender, makeTree } = renderTimeline({ paint: blankPaint }, base);
    pressAt(10);
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    for (const item of within(menu).getAllByRole('menuitem')) {
      expect(item.textContent).toContain('Row 0');
      expect(item.textContent).not.toContain('Row 1');
    }

    // Swap Row 0 and Row 1 while updating placements so s1 and s2 remain on Row 0 (now at index 1).
    const swappedRows: TimelineRows = {
      rows: [base.rows.rows[1]!, base.rows.rows[0]!],
      placements: new Map([['k', { row: Uint32Array.of(1, 1, 1) }]]),
    };
    rerender(makeTree({ paint: blankPaint, rows: swappedRows }));
    for (const item of within(screen.getByRole('menu', { name: '막대 선택' })).getAllByRole('menuitem')) {
      expect(item.textContent).toContain('Row 0');
      expect(item.textContent).not.toContain('Row 1');
    }

    // Removing s2's copy on r0 closes the chooser.
    const withoutS2: TimelineRows = {
      rows: swappedRows.rows,
      placements: new Map([['k', { bar: Uint32Array.of(0, 2), row: Uint32Array.of(1, 1) }]]),
    };
    rerender(makeTree({ paint: blankPaint, rows: withoutS2 }));
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
  });

  it('Case 16: closes press and right-click choosers when the source chunk is replaced even if the same IDs return', () => {
    const base = makeSharedData();
    const onSelectBar = vi.fn();
    const actions = {
      label: '강조',
      title: (id: string) => `Actions ${id}`,
      items: (id: string) => [{ id: 'act', label: `Act ${id}`, onSelect: vi.fn() }],
    };
    const { rerender, makeTree } = renderTimeline({ onSelectBar, barActions: actions }, base);

    const makeReplacement = (): TimelineChunk => {
      const ids = ['s1', 's2', 'lone'];
      return {
        key: 'k', from: 0, to: 424 * S, carried: 0,
        start: Float64Array.of(10 * S, 10.4 * S, 100 * S),
        end: Float64Array.of(10.3 * S, 10.8 * S, 130 * S),
        barId: i => itemAt(ids, i),
      };
    };

    // Press chooser closes when its source chunk is replaced, even with identical IDs.
    pressAt(10);
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();
    const chunk2 = makeReplacement();
    rerender(makeTree({ onSelectBar, barActions: actions, data: { ...base.data, chunks: [chunk2] } }));
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
    expect(onSelectBar).not.toHaveBeenCalled();

    // Right-click chooser also closes when its source chunk is replaced with identical IDs.
    flush();
    fireEvent.contextMenu(canvas(), pt(10));
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();
    const chunk3 = makeReplacement();
    rerender(makeTree({ onSelectBar, barActions: actions, data: { ...base.data, chunks: [chunk3] } }));
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
  });

  it('Case 17: calls barActions.onClose once when Escape closes a chooser submenu', () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    renderTimeline({
      describeBar: id => `Desc ${id}`,
      describeBarAsName: true,
      barActions: {
        label: '강조',
        title: id => `Actions ${id}`,
        items: id => [{ id: 'hi', label: `Highlight ${id}`, onSelect: vi.fn() }],
        onOpen,
        onClose,
      },
    });
    fireEvent.contextMenu(canvas(), pt(10));
    const menu = screen.getByRole('menu', { name: '막대 선택' });
    const trigger = within(menu).getByRole('menuitem', { name: /Desc s1/ });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowRight' });
    const sub = screen.getByRole('menu', { name: 'Actions s1' });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(0);

    fireEvent.keyDown(sub, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Actions s1' })).not.toBeInTheDocument();
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Case 18: reads zero bar IDs when a 360,000-bar chunk is replaced under an open chooser', () => {
    const count = 360_000;
    const makeBigChunk = (onRead?: () => void): TimelineChunk => {
      const start = new Float64Array(count);
      const end = new Float64Array(count);
      start.fill(200 * S);
      end.fill(201 * S);
      start[count - 2] = 10 * S; end[count - 2] = 10.3 * S;
      start[count - 1] = 10.4 * S; end[count - 1] = 10.8 * S;
      return {
        key: 'k', from: 0, to: 424 * S, carried: 0,
        start, end,
        barId: i => { onRead?.(); return `b-${i}`; },
      };
    };
    const chunk1 = makeBigChunk();
    const bigData: TimelineData = { revision: 'v-big', domain: [0, 424 * S], chunks: [chunk1] };
    const bigRows: TimelineRows = {
      rows: [{ id: 'r0', label: 'Row 0' }],
      placements: new Map([['k', { row: new Uint32Array(count) }]]),
    };
    const bigPaint: TimelinePaint = {
      palette: [{ colorToken: 'chart-series-1', label: 'Work', emphasis: false }],
      colorOf: new Map([['k', new Uint8Array(count)]]),
    };
    const { rerender, makeTree } = renderTimeline({}, { data: bigData, rows: bigRows, paint: bigPaint, chunk: chunk1 });

    pressAt(10);
    expect(screen.getByRole('menu', { name: '막대 선택' })).toBeInTheDocument();

    let replacedIdReads = 0;
    const chunk2 = makeBigChunk(() => { replacedIdReads += 1; });
    rerender(makeTree({ data: { ...bigData, chunks: [chunk2] } }));
    expect(screen.queryByRole('menu', { name: '막대 선택' })).not.toBeInTheDocument();
    expect(replacedIdReads).toBe(0);
  });
});
