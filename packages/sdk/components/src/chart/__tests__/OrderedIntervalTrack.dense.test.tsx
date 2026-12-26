import { I18nProvider } from '@ap/kernel';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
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
    const formatSpy = vi.spyOn(denseBins, 'formatDenseBinTooltip');
    formatSpy.mockClear();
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
    // Confirm the canvas had NOT repainted yet when pointerMove was delivered after the view commit,
    // and that before paint it read the old painted range.
    expect(callsAtPointer).toBe(callsBefore);
    expect(formatSpy).toHaveReturnedWith(paintedTip);
    // After the paint effect flushes with the new view, the stale bin tooltip closes (G4 / C6).
    await act(async () => {});
    expect(screen.queryByText(/확대하면 하나씩 보임/)).not.toBeInTheDocument();
  });

  // C1 (G5): Partly visible bottom row in OrderedIntervalTrack exposes no target for a bin clipped below the viewport.
  it('does not hover or zoom a bin whose track is wholly clipped below a partly visible bottom row (C1)', () => {
    let resizeCb: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { resizeCb = cb; }
      observe() {}
      disconnect() {}
    });
    const lanes = [
      { laneKey: 'r0', label: 'Row 0' },
      { laneKey: 'r1', label: 'Row 1' },
    ];
    const items: OrderedTrackItem[] = [
      { id: 'r1-a', laneKey: 'r1', orderStart: 0, orderEnd: 2, state: 'active', label: 'A' },
      { id: 'r1-b', laneKey: 'r1', orderStart: 12, orderEnd: 14, state: 'active', label: 'B' },
    ];
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 240]} height={34} />
      </I18nProvider>,
    );
    const scroller = document.querySelector('[data-ordered-scroll]') as HTMLDivElement;
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 352 }); // plotWidth = 240
    act(() => resizeCb?.([], {} as ResizeObserver));
    const canvas = screen.getByRole('img', { name: 'Track' });

    // Second row's [0, 8] bin has 25% coverage -> track starts at y=41.5, wholly below height=34.
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 30 });
    expect(screen.queryByText(/확대하면 하나씩 보임/)).not.toBeInTheDocument();

    fireEvent.pointerDown(canvas, { button: 0, clientX: 114, clientY: 30, pointerId: 1 });
    fireEvent.pointerUp(canvas, { button: 0, clientX: 114, clientY: 30, pointerId: 1 });
    expect(screen.getByText(/0–240/)).toBeInTheDocument();
  });

  // C2 (G6): Seed items with partialGaps through first pending, first rejected, then answered; and partialGaps without a loader.
  it.each(['pending', 'rejected'] as const)('keeps the extent of the seed items when the domain changes before the first answer: %s (C2)', async (request) => {
    let resizeCb: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { resizeCb = cb; }
      observe() {}
      disconnect() {}
    });
    const loader = vi.fn(() => request === 'pending' ? new Promise<OrderedTrackItem[]>(() => {}) : Promise.reject(new Error('network')));
    const track = (domain: [number, number]) => (
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={[{ laneKey: 'dense', label: 'Dense Lane' }]} states={states} domain={domain} initialView={[0, 160]} onRangeRequest={loader}
          items={[{ id: 'seed', laneKey: 'dense', orderStart: 157, orderEnd: 159, state: 'active', label: 'Seed' }]} />
      </I18nProvider>
    );
    const { rerender } = render(track([0, 400]));
    Object.defineProperty(document.querySelector('[data-ordered-scroll]'), 'clientWidth', { configurable: true, value: 272 }); // plotWidth = 160
    act(() => resizeCb?.([], {} as ResizeObserver));
    // The view moves to [44, 204], one px per unit; the items were still given for [0, 160].
    rerender(track([44, 400]));
    if (request === 'rejected') await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument());
    fireEvent.pointerMove(screen.getByRole('img', { name: 'Track' }), { clientX: 112 + 158 - 44, clientY: 12 });
    const tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('Dense Lane · 156–160');
    expect(tip).toContain('활성 50% · 구간 없음 50%');
  });

  it('hides the legend key while no bin is painted, and shows it again once an answer paints one', async () => {
    let resizeCb: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { resizeCb = cb; }
      observe() {}
      disconnect() {}
    });
    let answer!: (items: OrderedTrackItem[]) => void;
    const loader = vi.fn(() => new Promise<OrderedTrackItem[]>(resolve => { answer = resolve; }));
    const item = (orderEnd: number, orderStart = 159): OrderedTrackItem => ({ id: 'seed', laneKey: 'dense', orderStart, orderEnd, state: 'active', label: 'Seed' });
    const items = [item(162)];
    const track = (domain: [number, number]) => (
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={[{ laneKey: 'dense', label: 'Dense Lane' }]} states={states} domain={domain} initialView={[0, 160]} onRangeRequest={loader} items={items} />
      </I18nProvider>
    );
    const { rerender } = render(track([0, 400]));
    Object.defineProperty(document.querySelector('[data-ordered-scroll]'), 'clientWidth', { configurable: true, value: 272 }); // plotWidth = 160
    act(() => resizeCb?.([], {} as ResizeObserver));
    const key = () => screen.getByText('묶음: 가장 긴 상태');
    expect(key()).not.toHaveClass('invisible');
    // The view moves to [161, 321]: the item reaches into it, but its known part ends at 160.
    rerender(track([161, 400]));
    expect(key()).toHaveClass('invisible');
    await act(async () => { answer([item(163, 161)]); await Promise.resolve(); });
    expect(key()).not.toHaveClass('invisible');
    fireEvent.pointerMove(screen.getByRole('img', { name: 'Track' }), { clientX: 114, clientY: 12 });
    expect(screen.getByText(/확대하면 하나씩 보임/).textContent).toContain('Dense Lane · 161–169');
  });

  it('excludes partialGaps from uncovered shares on seed items through first pending, rejected and answered, and without a loader (C2)', async () => {
    let resizeCb: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { resizeCb = cb; }
      observe() {}
      disconnect() {}
    });
    let rejectFirst!: (err: Error) => void;
    let callCount = 0;
    const seedItems: OrderedTrackItem[] = [
      { id: 's1', laneKey: 'dense', orderStart: 4, orderEnd: 6, state: 'active', label: 'S1' },
      { id: 's2', laneKey: 'dense', orderStart: 6, orderEnd: 8, state: 'active', label: 'S2' },
      ...makeDenseItems('dense', 20, 20, 10, 2, 'active'),
    ];
    const answeredItems: OrderedTrackItem[] = [
      { id: 's0', laneKey: 'dense', orderStart: 0, orderEnd: 2, state: 'active', label: 'S0' },
      ...seedItems,
    ];
    const loader = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Promise<OrderedTrackItem[]>((_resolve, reject) => {
          rejectFirst = reject;
        });
      }
      return answeredItems;
    });
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const { rerender } = render(
      <I18nProvider>
        <OrderedIntervalTrack
          ariaLabel="Track"
          lanes={lanes}
          items={seedItems}
          states={states}
          domain={[0, 480]}
          initialView={[0, 240]}
          partialGaps={[{ orderStart: 0, orderEnd: 4 }]}
          onRangeRequest={loader}
        />
      </I18nProvider>,
    );
    const scroller = document.querySelector('[data-ordered-scroll]') as HTMLDivElement;
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 352 }); // plotWidth = 240
    act(() => resizeCb?.([], {} as ResizeObserver));
    const canvas = screen.getByRole('img', { name: 'Track' });

    // First request pending: [0, 4] is a declared partialGap -> bin [0, 8) is 100% active, no «구간 없음».
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 12 });
    let tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('Dense Lane · 0–8');
    expect(tip).toContain('활성 100%');
    expect(tip).not.toContain('구간 없음');

    // First request rejected: still 100% active, no «구간 없음».
    await act(async () => {
      rejectFirst(new Error('network'));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument());
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 12 });
    tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('Dense Lane · 0–8');
    expect(tip).toContain('활성 100%');
    expect(tip).not.toContain('구간 없음');

    // Retry succeeds and clears partialGaps -> bin [0, 8) now has [0, 2], [4, 6], [6, 8] = 75% active, 25% uncovered.
    rerender(
      <I18nProvider>
        <OrderedIntervalTrack
          ariaLabel="Track"
          lanes={lanes}
          items={seedItems}
          states={states}
          domain={[0, 480]}
          initialView={[0, 240]}
          partialGaps={[]}
          onRangeRequest={loader}
        />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument());
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 12 });
    tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('Dense Lane · 0–8');
    expect(tip).toContain('활성 75%');
    expect(tip).toContain('구간 없음 25%');

    // Without a loader: partialGaps on settled data still excludes gap length from «구간 없음».
    rerender(
      <I18nProvider>
        <OrderedIntervalTrack
          ariaLabel="Track"
          lanes={lanes}
          items={seedItems}
          states={states}
          domain={[0, 240]}
          partialGaps={[{ orderStart: 0, orderEnd: 4 }]}
        />
      </I18nProvider>,
    );
    fireEvent.pointerMove(canvas, { clientX: 114, clientY: 12 });
    tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('Dense Lane · 0–8');
    expect(tip).toContain('활성 100%');
    expect(tip).not.toContain('구간 없음');
  });

  // C6 step 3 (G4): Changing only a lane label closes an open bin tooltip.
  it('closes an open bin tooltip when only the lane label changes (C6)', () => {
    const items = makeDenseItems('dense', 200, 0, 4, 2, 'active');
    const { rerender } = render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={[{ laneKey: 'dense', label: 'Old lane' }]} items={items} states={states} domain={[0, 1000]} />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    fireEvent.pointerMove(canvas, { clientX: 130, clientY: 12 });
    expect(screen.getByRole('tooltip')).toHaveTextContent(/Old lane ·/);

    rerender(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={[{ laneKey: 'dense', label: 'New lane' }]} items={items} states={states} domain={[0, 1000]} />
      </I18nProvider>,
    );
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  // C8 (G2): Data replaced at the same coordinates before repaint exposes neither bin nor incoming exact item on move or pointer-up.
  it('hits neither bin nor incoming exact item during the committed-before-paint window after data replacement (C8)', async () => {
    const onSelect = vi.fn();
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const itemsA: OrderedTrackItem[] = Array.from({ length: 100 }, (_, i) => ({
      id: `a-${i}`,
      laneKey: 'dense',
      orderStart: i * 4,
      orderEnd: i * 4 + 2,
      state: 'active',
      label: `Old ${i}`,
    }));
    const itemsB: OrderedTrackItem[] = Array.from({ length: 100 }, (_, i) => ({
      id: `b-${i}`,
      laneKey: 'dense',
      orderStart: i * 4,
      orderEnd: i * 4 + 2,
      state: 'waiting',
      label: `Incoming ${i}`,
    }));
    let swap!: () => void;
    function Harness() {
      const [items, setItems] = useState(itemsA);
      swap = () => setItems(itemsB);
      return (
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 488]} onSelect={onSelect} />
      );
    }
    render(
      <I18nProvider>
        <Harness />
      </I18nProvider>,
    );
    const canvas = screen.getByRole('img', { name: 'Track' });
    const summaryEl = screen.getByRole('status');
    const callsBefore = calls.length;
    let callsAtPointer = -1;

    // Press down on the painted dense row at x = 113 (order 1, inside item 0 [0, 2]).
    fireEvent.pointerDown(canvas, { button: 0, clientX: 113, clientY: 12, pointerId: 1 });

    // Trigger data replacement without act so we can fire pointerMove & pointerUp after commit and before paint useEffect.
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prevAct = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false;
    const delivered = new Promise<void>((resolve) => {
      const mo = new MutationObserver(() => {
        mo.disconnect();
        callsAtPointer = calls.length;
        canvas.dispatchEvent(createEvent.pointerMove(canvas, { clientX: 113, clientY: 12 }));
        canvas.dispatchEvent(createEvent.pointerUp(canvas, { button: 0, clientX: 113, clientY: 12, pointerId: 1 }));
        resolve();
      });
      mo.observe(summaryEl, { characterData: true, childList: true, subtree: true });
    });
    try {
      swap();
      await delivered;
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
    expect(callsAtPointer).toBe(callsBefore);
    await act(async () => {});
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    // Neither bin nor exact item was hit: view must not have zoomed to a bin range.
    expect(screen.getByText(/0–488/)).toBeInTheDocument();
  });

  // C9 (G3): A drag that starts between view commit and repaint keeps the pointer-down transform for pan and range selection.
  it('keeps the pointer-down coordinate transform across a repaint for pan and range selection (C9)', async () => {
    let resizeCb: ResizeObserverCallback | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { resizeCb = cb; }
      observe() {}
      disconnect() {}
    });
    const lanes = [{ laneKey: 'dense', label: 'Dense Lane' }];
    const items = makeDenseItems('dense', 100, 0, 4, 2, 'active');
    render(
      <I18nProvider>
        <OrderedIntervalTrack ariaLabel="Track" lanes={lanes} items={items} states={states} domain={[0, 480]} initialView={[0, 240]} />
      </I18nProvider>,
    );
    const scroller = document.querySelector('[data-ordered-scroll]') as HTMLDivElement;
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 352 }); // plotWidth = 240
    act(() => resizeCb?.([], {} as ResizeObserver));
    const canvas = screen.getByRole('img', { name: 'Track' });

    // 1. Pan: zoom in around left edge -> new view [0, 192] commits; press at plot x=100 (clientX=212) before paint,
    // let repaint run, then release at plot x=120 (clientX=232). Must NOT pan right to [4, 196].
    const summaryEl = screen.getByText(/0–240/);
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const prevAct = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false;
    const pressedBeforePaint = new Promise<void>((resolve) => {
      const mo = new MutationObserver(() => {
        mo.disconnect();
        canvas.dispatchEvent(createEvent.pointerDown(canvas, { button: 0, clientX: 212, clientY: 12, pointerId: 1 }));
        resolve();
      });
      mo.observe(summaryEl, { characterData: true, childList: true, subtree: true });
    });
    try {
      canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: 112, bubbles: true }));
      await pressedBeforePaint;
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
    // Flush repaint to [0, 192], then release at plot x=120 (clientX=232).
    await act(async () => {});
    fireEvent.pointerUp(canvas, { button: 0, clientX: 232, clientY: 12, pointerId: 1 });
    expect(screen.queryByText(/4–196/)).not.toBeInTheDocument();
    expect(screen.getByText(/0–240/)).toBeInTheDocument();

    // 2. Range selection: enable brush mode, zoom around left edge, press at plot x=100 before paint,
    // let repaint run, release at plot x=120 -> selects 100–120 (not 96–100).
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    const summaryEl2 = screen.getByText(/0–240/);
    g.IS_REACT_ACT_ENVIRONMENT = false;
    const brushPressedBeforePaint = new Promise<void>((resolve) => {
      const mo = new MutationObserver(() => {
        mo.disconnect();
        canvas.dispatchEvent(createEvent.pointerDown(canvas, { button: 0, clientX: 212, clientY: 12, pointerId: 2 }));
        resolve();
      });
      mo.observe(summaryEl2, { characterData: true, childList: true, subtree: true });
    });
    try {
      canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: 112, bubbles: true }));
      await brushPressedBeforePaint;
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
    await act(async () => {});
    fireEvent.pointerUp(canvas, { button: 0, clientX: 232, clientY: 12, pointerId: 2 });
    expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent(/100–120/);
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
