import { I18nProvider } from '@ap/kernel';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderedIntervalTrack } from '../OrderedIntervalTrack';
import type { OrderedTrackItem } from '../orderedIntervalTypes';
import * as denseBins from '../denseIntervalBins';

type Call = [string, ...unknown[]];
let calls: Call[];

const states = {
  active: { label: '활성', colorToken: 'chart-series-1' as const },
  waiting: { label: '대기', colorToken: 'chart-series-2' as const },
};

function makeDenseItems(laneKey: string, count: number, start = 0, step = 2, len = 1, state = 'active'): OrderedTrackItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${laneKey}-${i}`,
    laneKey,
    orderStart: start + i * step,
    orderEnd: start + i * step + len,
    state,
    label: `항목 ${i}`,
  }));
}

function makeCtx(log: Call[]) {
  return new Proxy(
    {},
    {
      get: (_t, name) => {
        if (name === 'roundRect') return undefined;
        return (...args: unknown[]) => {
          log.push([String(name), ...args]);
          return name === 'measureText' ? { width: 30 } : undefined;
        };
      },
      set: (_t, name, value) => {
        log.push([`=${String(name)}`, value]);
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  calls = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 1; });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeCtx(calls));
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 600, bottom: 288, width: 600, height: 288, x: 0, y: 0, toJSON: () => {},
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('OrderedIntervalTrack dense bins (#4560)', () => {
  // Outcome #2, #16: Dense row shows bins + legend key «묶음: 가장 긴 상태»; sparse row in same chart stays individual.
  it('bins a dense row while drawing a sparse row individually, and shows the dense legend key only while dense', () => {
    const lanes = [
      { laneKey: 'dense', label: 'Dense Lane' },
      { laneKey: 'sparse', label: 'Sparse Lane' },
    ];
    // width=600 -> plotWidth=488. domain=[0, 1000] -> 1 unit ≈ 0.488 px.
    // dense: length 2 -> ~0.98 px (< 4 px). sparse: length 100 -> ~48.8 px (>= 4 px).
    const items: OrderedTrackItem[] = [
      ...makeDenseItems('dense', 200, 0, 4, 2, 'active'),
      { id: 'sp-1', laneKey: 'sparse', orderStart: 100, orderEnd: 200, state: 'waiting', label: 'Sparse 1' },
      { id: 'sp-2', laneKey: 'sparse', orderStart: 300, orderEnd: 400, state: 'waiting', label: 'Sparse 2' },
    ];
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 1000]} />
      </I18nProvider>,
    );
    expect(screen.getByText('묶음: 가장 긴 상태')).toBeInTheDocument();
    // Sparse row items are drawn individually with 1px outline (strokeRect for width >= 4px).
    const strokeRects = calls.filter((c) => c[0] === 'strokeRect');
    expect(strokeRects.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the room of the legend key when zooming ends the bins', () => {
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={[{ laneKey: 'dense', label: 'Dense Lane' }]} items={makeDenseItems('dense', 200, 0, 4, 2)} states={states} domain={[0, 1000]} />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    const key = screen.getByText('묶음: 가장 긴 상태');
    expect(key).not.toHaveClass('invisible');
    fireEvent.pointerDown(canvas, { button: 0, clientX: 300, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 300, clientY: 12, pointerId: 1 });
    expect(screen.getByText('묶음: 가장 긴 상태')).toHaveClass('invisible');
    expect(screen.getByText('묶음: 가장 긴 상태')).toHaveAttribute('aria-hidden', 'true');
  });

  it('selects the item of the latest data when a refresh changes only its name and nothing is painted again', () => {
    const onSelect = vi.fn();
    const track = (label: string) => (
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={[{ laneKey: 'sparse', label: 'Sparse Lane' }]} states={states} domain={[0, 1000]} onSelect={onSelect}
          items={[{ id: 'one', laneKey: 'sparse', orderStart: 100, orderEnd: 900, state: 'active', label }]} />
      </I18nProvider>
    );
    const { rerender } = render(track('Old name'));
    rerender(track('New name'));
    const canvas = screen.getByRole('img', { name: 'Track' });
    fireEvent.pointerDown(canvas, { button: 0, clientX: 356, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 356, clientY: 12, pointerId: 1 });
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'one', label: 'New name' }));
  });

  // Outcome #9: Point events are excluded from median/bins and still drawn & hit above the bins.
  it('excludes point events from dense bins and hits a point event above a dense bin', () => {
    const onSelect = vi.fn();
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items: OrderedTrackItem[] = [
      ...makeDenseItems('dense', 200, 0, 4, 2, 'active'),
      { id: 'pt-1', laneKey: 'dense', kind: 'point', orderStart: 500, state: 'waiting', label: 'Point 1' },
    ];
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 1000]} onSelect={onSelect} />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    // orderStart = 500 -> x = 112 + (500/1000) * 488 = 356, y = 12 (row 0 middle).
    fireEvent.pointerDown(canvas, { button: 0, clientX: 356, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 356, clientY: 12, pointerId: 1 });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'pt-1', kind: 'point' }));
  });

  // Outcome #11: Carryover and open-end marks are suppressed inside a dense row, while legend keys stay.
  it('suppresses carryover and open-end strokes inside a dense row while keeping their legend keys', () => {
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items: OrderedTrackItem[] = [
      ...makeDenseItems('dense', 150, 0, 4, 2, 'active'),
      { id: 'co', laneKey: 'dense', orderStart: 700, orderEnd: 702, state: 'active', label: 'Carry', carryover: true },
      { id: 'op', laneKey: 'dense', orderStart: 800, state: 'active', label: 'Open' },
    ];
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 1000]} />
      </I18nProvider>,
    );
    // Legend keys remain present.
    expect(screen.getByText('종료 미확인 · 불완전')).toBeInTheDocument();
    expect(screen.getByText('파일 경계 이월 · 불완전')).toBeInTheDocument();
    // No dashed open-end stroke ([2, 2]) or carryover chevron stroke in the dense row.
    expect(calls.some((c) => c[0] === 'setLineDash' && JSON.stringify(c[1]) === '[2,2]')).toBe(false);
  });

  // Outcome #12: Selected interval and keyboard focus outline are still drawn above the bins.
  it('draws selected interval outline above dense bins', () => {
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items = makeDenseItems('dense', 200, 0, 4, 2, 'active');
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 1000]} selectedId="dense-10" />
      </I18nProvider>,
    );
    // Selection outline uses lineWidth 2 + strokeRect.
    expect(calls.some((c) => c[0] === '=lineWidth' && c[1] === 2)).toBe(true);
    expect(calls.some((c) => c[0] === 'strokeRect')).toBe(true);
  });

  // Outcome #13 & #14: Hover shows bin tooltip; click zooms to bin without selecting or clearing selection; brush mode ignores click.
  it('shows bin hover tooltip and clicks to zoom without calling onSelect or clearing selection', () => {
    const onSelect = vi.fn();
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items = makeDenseItems('dense', 200, 0, 4, 2, 'active');
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 1000]} selectedId="dense-0" onSelect={onSelect} />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    // Hover over x = 130 (inside plot, near order ~37), y = 12 (row 0).
    fireEvent.pointerMove(canvas, { clientX: 130, clientY: 12 });
    expect(screen.getByText(/확대하면 하나씩 보임/)).toBeInTheDocument();
    expect(screen.getByText(/구간 \d+개/)).toBeInTheDocument();

    // Click zooms to the bin's range and does NOT call onSelect.
    fireEvent.pointerDown(canvas, { button: 0, clientX: 130, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 130, clientY: 12, pointerId: 1 });
    expect(onSelect).not.toHaveBeenCalled();
    // View zoomed in (summary range no longer 0–1,000).
    expect(screen.queryByText(/0–1,000/)).not.toBeInTheDocument();
    // Existing selection summary stays intact.
    expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('항목 0');
  });

  // Outcome #13 (brush mode): click on a bin does nothing when range selection toggle is on.
  it('does not zoom on bin click when range-selection toggle is on', () => {
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items = makeDenseItems('dense', 200, 0, 4, 2, 'active');
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 1000]} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    const canvas = screen.getByRole('img', { name: 'Track' });
    fireEvent.pointerDown(canvas, { button: 0, clientX: 130, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 130, clientY: 12, pointerId: 1 });
    expect(screen.getByText(/0–1,000/)).toBeInTheDocument();
  });

  // Outcome #15: Range-loaded track clips bins to the loaded view.
  it('uses only the loaded view range for bins when onRangeRequest is provided', async () => {
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items = makeDenseItems('dense', 200, 0, 4, 2, 'active');
    const loader = vi.fn(async (from: number, to: number) =>
      items.filter((it) => it.orderStart <= to && (it.orderEnd ?? to) >= from),
    );
    render(
      <I18nProvider>
        <OrderedIntervalTrack
          ariaLabel="Track"
          lanes={lanes}
          items={[]}
          states={states}
          domain={[0, 1000]}
          initialView={[100, 900]}
          onRangeRequest={loader}
        />
      </I18nProvider>,
    );
    await waitFor(() => expect(screen.getByText('묶음: 가장 긴 상태')).toBeInTheDocument());
    const canvas = screen.getByRole('img', { name: 'Track' });
    // Hover at the very left edge of view (order = 100 -> x = 112).
    fireEvent.pointerMove(canvas, { clientX: 113, clientY: 12 });
    // Bin range starts at 100 (clipped to view[0]), not below 100.
    expect(screen.getByText(/Dense Lane · 100–/)).toBeInTheDocument();
  });

  // Outcome #18: Table view shows every individual interval unchanged.
  it('keeps table view showing every individual interval unchanged', () => {
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items = makeDenseItems('dense', 200, 0, 4, 2, 'active');
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 1000]} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(screen.getByText('항목 0')).toBeInTheDocument();
    // Dense bin legend key is hidden in table view.
    expect(screen.queryByText('묶음: 가장 긴 상태')).not.toBeInTheDocument();
  });

  // C2: Range-loaded track keeps the accepted response's range while pending or rejected, then updates on success.
  it('counts kept items only against their accepted range while a new request is pending or failed, then updates on success (C2)', async () => {
    // width=600 -> plotWidth=488, view span=488 -> 1 unit = 1 px, bin size = 8.
    let resolveNext!: (items: OrderedTrackItem[]) => void;
    let rejectNext!: (err: Error) => void;
    let callCount = 0;
    const firstItems: OrderedTrackItem[] = [
      { id: 'a1', laneKey: 'dense', orderStart: 4, orderEnd: 6, state: 'active', label: 'A1' },
      { id: 'a2', laneKey: 'dense', orderStart: 6, orderEnd: 8, state: 'active', label: 'A2' },
      ...makeDenseItems('dense', 40, 20, 10, 2, 'active'),
    ];
    const secondItems: OrderedTrackItem[] = [
      { id: 'a0', laneKey: 'dense', orderStart: 0, orderEnd: 2, state: 'active', label: 'A0' },
      ...firstItems,
    ];
    const loader = vi.fn(async () => {
      callCount++;
      if (callCount === 1) return firstItems;
      if (callCount === 2) {
        return new Promise<OrderedTrackItem[]>((resolve, reject) => {
          resolveNext = resolve;
          rejectNext = reject;
        });
      }
      return secondItems;
    });
    render(
      <I18nProvider>
        <OrderedIntervalTrack
          ariaLabel="Track"
          lanes={[{ laneKey: 'dense', label: 'Dense Lane' }]}
          items={[]}
          states={states}
          domain={[0, 600]}
          initialView={[4, 492]}
          onRangeRequest={loader}
        />
      </I18nProvider>,
    );
    await waitFor(() => expect(screen.getByText('묶음: 가장 긴 상태')).toBeInTheDocument());
    const canvas = screen.getByRole('img', { name: 'Track' });

    // Pan left by 4 px (from [4, 492] to [0, 488]) -> triggers 2nd request which stays pending.
    fireEvent.pointerDown(canvas, { button: 0, clientX: 200, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 204, clientY: 12, pointerId: 1 });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));

    // Pending: bin 0 is [0, 8), known part is [4, 8) (100% covered by [4, 6] + [6, 8]).
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 12 });
    let tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('Dense Lane · 4–8');
    expect(tip).toContain('활성 100%');
    expect(tip).not.toContain('구간 없음');

    // Reject 2nd request: kept items still count only against [4, 8).
    await act(async () => {
      rejectNext(new Error('network'));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument());
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 12 });
    tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('Dense Lane · 4–8');
    expect(tip).toContain('활성 100%');
    expect(tip).not.toContain('구간 없음');

    // Retry and succeed with [0, 2], [4, 6], [6, 8] -> known range is now [0, 488], bin 0 is [0, 8) at 75%.
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument());
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 12 });
    tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('Dense Lane · 0–8');
    expect(tip).toContain('활성 75%');
    expect(tip).toContain('구간 없음 25%');
    void resolveNext;
  });

  // F5 (C3): Adding data only in the offscreen part of an edge bin repaints and updates hover.
  it('repaints and updates hover when data changes only in the offscreen part of an edge bin (F5)', () => {
    // width=600 -> plotWidth=488, initialView=[4, 492] -> 1 unit = 1 px, bin 0 is [0, 8).
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const baseItems: OrderedTrackItem[] = [
      { id: 'a1', laneKey: 'dense', orderStart: 4, orderEnd: 6, state: 'active', label: 'A1' },
      { id: 'a2', laneKey: 'dense', orderStart: 9, orderEnd: 11, state: 'active', label: 'A2' },
      ...makeDenseItems('dense', 40, 20, 10, 2, 'active'),
    ];
    const { rerender } = render(
      <I18nProvider>
        <OrderedIntervalTrack
          ariaLabel="Track"
          lanes={lanes}
          items={baseItems}
          states={states}
          domain={[0, 600]}
          initialView={[4, 492]}
        />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    // Before: bin [0, 8) has only A1 [4, 6] -> count 1, 활성 25%.
    fireEvent.pointerMove(canvas, { clientX: 113, clientY: 12 });
    let tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('구간 1개');
    expect(tip).toContain('활성 25%');

    // Add offscreen B interval [0, 3] (outside view [4, 492], inside edge bin [0, 8)).
    const updatedItems: OrderedTrackItem[] = [
      { id: 'b0', laneKey: 'dense', orderStart: 0, orderEnd: 3, state: 'waiting', label: 'B0' },
      ...baseItems,
    ];
    rerender(
      <I18nProvider>
        <OrderedIntervalTrack
          ariaLabel="Track"
          lanes={lanes}
          items={updatedItems}
          states={states}
          domain={[0, 600]}
          initialView={[4, 492]}
        />
      </I18nProvider>,
    );
    fireEvent.pointerMove(canvas, { clientX: 113, clientY: 12 });
    tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('구간 2개');
    expect(tip).toContain('대기 38%');
    expect(tip).toContain('활성 25%');
  });

  // C4: Undeclared state ties follow first appearance in input `data`, not `sortedData`.
  it('orders ties between undeclared states by first appearance in input data, not sorted order (C4)', () => {
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    // Input order: stateB at [4, 6] appears BEFORE stateA at [0, 2]. Both have 25% in [0, 8).
    const items: OrderedTrackItem[] = [
      { id: 'b1', laneKey: 'dense', orderStart: 4, orderEnd: 6, state: 'stateB', label: 'B1' },
      { id: 'a1', laneKey: 'dense', orderStart: 0, orderEnd: 2, state: 'stateA', label: 'A1' },
      ...makeDenseItems('dense', 40, 20, 10, 2, 'active'),
    ];
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 488]} />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 12 });
    const tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('stateB 25%');
    expect(tip).toContain('stateA 25%');
    expect(tip.indexOf('stateB')).toBeLessThan(tip.indexOf('stateA'));
  });

  // F6 (C6): Open bin tooltip closes when dense rows repaint from new data or width, stays on selection or theme repaint.
  it('closes an open bin tooltip on data or width repaint and keeps it on selection or theme repaint (F6)', async () => {
    let resizeCb: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { resizeCb = cb; }
      observe() {}
      disconnect() {}
    });
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const itemsA = makeDenseItems('dense', 200, 0, 4, 2, 'active');
    const itemsB = makeDenseItems('dense', 200, 0, 4, 2, 'waiting');
    const { rerender } = render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={itemsA} states={states} domain={[0, 1000]} />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    fireEvent.pointerMove(canvas, { clientX: 130, clientY: 12 });
    expect(screen.getByText(/확대하면 하나씩 보임/)).toBeInTheDocument();

    // Selection change -> tooltip stays open.
    rerender(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={itemsA} states={states} domain={[0, 1000]} selectedId="dense-1" />
      </I18nProvider>,
    );
    expect(screen.getByText(/확대하면 하나씩 보임/)).toBeInTheDocument();

    // Theme change -> tooltip stays open.
    await act(async () => {
      document.documentElement.setAttribute('data-theme', 'violet');
      await Promise.resolve();
    });
    expect(screen.getByText(/확대하면 하나씩 보임/)).toBeInTheDocument();
    document.documentElement.removeAttribute('data-theme');

    // Data change -> tooltip closes.
    rerender(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={itemsB} states={states} domain={[0, 1000]} selectedId="dense-1" />
      </I18nProvider>,
    );
    expect(screen.queryByText(/확대하면 하나씩 보임/)).not.toBeInTheDocument();

    // Reopen tooltip, then width change -> tooltip closes.
    fireEvent.pointerMove(canvas, { clientX: 130, clientY: 12 });
    expect(screen.getByText(/확대하면 하나씩 보임/)).toBeInTheDocument();
    const scroller = document.querySelector('[data-ordered-scroll]') as HTMLDivElement;
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 480 });
    act(() => resizeCb?.([], {} as ResizeObserver));
    expect(screen.queryByText(/확대하면 하나씩 보임/)).not.toBeInTheDocument();
  });

  // F7 (OrderedIntervalTrack): pointer-up zooms without formatting a bin tooltip.
  it('does not format a bin tooltip on pointer-up (F7)', () => {
    const formatSpy = vi.spyOn(denseBins, 'formatDenseBinTooltip');
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items = makeDenseItems('dense', 200, 0, 4, 2, 'active');
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 1000]} />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    formatSpy.mockClear();

    fireEvent.pointerDown(canvas, { button: 0, clientX: 130, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 130, clientY: 12, pointerId: 1 });
    expect(formatSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/0–1,000/)).not.toBeInTheDocument();
  });

  // F4 (OrderedIntervalTrack): pointer event between zoom/scroll change and paint reads the painted frame.
  it('reads the painted frame when a pointer event arrives between zoom/scroll and the next paint (F4)', async () => {
    const lanes = [
      { laneKey: 'l0', label: 'LaneZero' },
      { laneKey: 'l1', label: 'LaneOne' },
    ];
    const items: OrderedTrackItem[] = [
      ...makeDenseItems('l0', 200, 0, 4, 2, 'active'),
      ...makeDenseItems('l1', 200, 0, 4, 2, 'waiting'),
    ];
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 1000]} height={48} />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    fireEvent.pointerMove(canvas, { clientX: 300, clientY: 12 });
    const paintedTip = screen.getByText(/확대하면 하나씩 보임/).textContent!;
    expect(paintedTip).toContain('LaneZero · 377–393');

    // Observe the summary text: its DOM mutation fires on the microtask right after React commits the new view,
    // BEFORE the macrotask paint useEffect runs. Deliver pointerMove in that exact window.
    const summaryEl = screen.getByText(/0–1,000/);
    const callsBefore = calls.length;
    let callsAtPointer = -1;
    const pointerDelivered = new Promise<void>((resolve) => {
      const mo = new MutationObserver(() => {
        mo.disconnect();
        callsAtPointer = calls.length;
        canvas.dispatchEvent(createEvent.pointerMove(canvas, { clientX: 300, clientY: 12 }));
        resolve();
      });
      mo.observe(summaryEl, { characterData: true, childList: true, subtree: true });
    });

    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prevAct = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: 200, bubbles: true }));
      await pointerDelivered;
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
    // Confirm the canvas had NOT repainted yet when pointerMove was delivered after the view commit.
    expect(callsAtPointer).toBe(callsBefore);
    await act(async () => {});
    expect(screen.getByText(/확대하면 하나씩 보임/).textContent).toBe(paintedTip);
  });

  // Review gap: front rule end-to-end in OrderedIntervalTrack (later item in start-sorted order wins overlap).
  it('applies later-item front priority end to end in OrderedIntervalTrack dense bins', () => {
    // width=600 -> plotWidth=488, domain=[0, 488] -> 1 unit = 1 px, bin 0 is [0, 8).
    // Earlier item covers [0, 8) (active), later item covers [0, 6) (waiting) -> 75% waiting, 25% active.
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items: OrderedTrackItem[] = [
      { id: 'early', laneKey: 'dense', orderStart: 0, orderEnd: 8, state: 'active', label: 'Early' },
      { id: 'late', laneKey: 'dense', orderStart: 0, orderEnd: 6, state: 'waiting', label: 'Late' },
      ...makeDenseItems('dense', 40, 20, 10, 2, 'active'),
    ];
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 488]} />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 12 });
    const tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('활성 25%');
    expect(tip).toContain('대기 75%');
    expect(tip).not.toContain('구간 없음');
  });
});
