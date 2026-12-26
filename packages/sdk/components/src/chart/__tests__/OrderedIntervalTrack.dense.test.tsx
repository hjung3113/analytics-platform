import { I18nProvider } from '@ap/kernel';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderedIntervalTrack } from '../OrderedIntervalTrack';
import type { OrderedTrackItem } from '../orderedIntervalTypes';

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
});
