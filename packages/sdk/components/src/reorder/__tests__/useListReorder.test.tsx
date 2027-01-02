import { Activity, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useListReorder } from '../useListReorder';

const pointer = (clientY: number, overrides: Partial<PointerEventInit> = {}) => ({
  button: 0,
  buttons: 1,
  clientX: 20,
  clientY,
  pointerId: 1,
  pointerType: 'mouse',
  isPrimary: true,
  ...overrides,
});

function setRowRects(rows: HTMLElement[], height = 30, offsetTop = 0) {
  rows.forEach((row, index) => {
    const top = offsetTop + index * height;
    row.getBoundingClientRect = () => ({
      top,
      bottom: top + height,
      left: 0,
      right: 200,
      width: 200,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
  });
}

function ReorderHarness({
  initial = ['a', 'b', 'c'],
  onMoveSpy,
  hideHandleFor,
  externalIds,
  renderedIds,
  onExposeCancel,
  withTextInput = false,
}: {
  initial?: string[];
  onMoveSpy?: (id: string, toIndex: number) => void;
  hideHandleFor?: string | null;
  externalIds?: string[];
  renderedIds?: string[];
  onExposeCancel?: (cancel: () => void) => void;
  withTextInput?: boolean;
}) {
  const [internalIds, setInternalIds] = useState(initial);
  const ids = externalIds ?? internalIds;
  const visibleIds = renderedIds ?? ids;
  const reorder = useListReorder({
    ids,
    onMove: (id, toIndex) => {
      onMoveSpy?.(id, toIndex);
      if (!externalIds) {
        setInternalIds(prev => {
          const from = prev.indexOf(id);
          if (from < 0 || from === toIndex) return prev;
          const next = prev.slice();
          const [item] = next.splice(from, 1);
          if (item === undefined) return prev;
          next.splice(toIndex, 0, item);
          return next;
        });
      }
    },
  });
  onExposeCancel?.(reorder.cancel);
  return (
    <div>
      <ul data-testid="list">
        {visibleIds.map(id => {
          const r = reorder.row(id);
          return (
            <li
              key={id}
              data-testid={`row-${id}`}
              data-dragging={r.dragging ? 'true' : 'false'}
              data-insertion={r.insertion ? 'true' : 'false'} data-side={r.insertion ?? undefined}
              {...r.rowProps}
            >
              {hideHandleFor !== id && (
                <span data-testid={`handle-${id}`} {...r.handleProps}>
                  drag
                </span>
              )}
              <input type="checkbox" aria-label={`check ${id}`} />
              {withTextInput && <input type="text" aria-label={`edit ${id}`} />}
              <span>{id}</span>
              <button type="button" aria-label={`up ${id}`} {...r.upProps}>
                up
              </button>
              <button type="button" aria-label={`down ${id}`} {...r.downProps}>
                down
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useListReorder', () => {
  it('ignores non-primary button and non-primary pointer on drag start', () => {
    const onMove = vi.fn();
    render(<ReorderHarness onMoveSpy={onMove} />);
    const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
    setRowRects(rows);
    const handle = screen.getByTestId('handle-a');

    fireEvent.pointerDown(handle, pointer(10, { button: 2 }));
    expect(rows[0]).toHaveAttribute('data-dragging', 'false');
    fireEvent.pointerMove(handle, pointer(70));
    fireEvent.pointerUp(handle, pointer(70));

    fireEvent.pointerDown(handle, pointer(10, { isPrimary: false }));
    expect(rows[0]).toHaveAttribute('data-dragging', 'false');
    fireEvent.pointerMove(handle, pointer(70, { isPrimary: false }));
    fireEvent.pointerUp(handle, pointer(70, { isPrimary: false }));

    expect(onMove).not.toHaveBeenCalled();
  });

  it('starts drag only after 4 px of movement and commits once on release', () => {
    const onMove = vi.fn();
    render(<ReorderHarness onMoveSpy={onMove} />);
    const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
    setRowRects(rows);
    const handle = screen.getByTestId('handle-a');

    // Start near bottom of row 0 (y=29), move 4px into row 1 (y=33): below threshold
    fireEvent.pointerDown(handle, pointer(29));
    fireEvent.pointerMove(handle, pointer(33));
    expect(rows[1]).toHaveAttribute('data-insertion', 'false');
    fireEvent.pointerUp(handle, pointer(33));
    expect(onMove).not.toHaveBeenCalled();

    // Move 5px into row 1 (y=34): crosses 4px threshold
    fireEvent.pointerDown(handle, pointer(29));
    fireEvent.pointerMove(handle, pointer(34));
    expect(rows[0]).toHaveAttribute('data-dragging', 'true');
    expect(rows[0]).toHaveAttribute('data-insertion', 'false');
    expect(rows[1]).toHaveAttribute('data-insertion', 'true');
    expect(onMove).not.toHaveBeenCalled();

    // Move further to row 2 (y=75)
    fireEvent.pointerMove(handle, pointer(75));
    expect(rows[1]).toHaveAttribute('data-insertion', 'false');
    expect(rows[2]).toHaveAttribute('data-insertion', 'true');
    expect(onMove).not.toHaveBeenCalled();

    fireEvent.pointerUp(handle, pointer(75));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith('a', 2);
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-dragging', 'false');
    expect(screen.getByTestId('row-c')).toHaveAttribute('data-insertion', 'false');
  });

  it('tracks only the pointer that started the drag and cancels on a second button', () => {
    const onMove = vi.fn();
    render(<ReorderHarness onMoveSpy={onMove} />);
    const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
    setRowRects(rows);
    const handle = screen.getByTestId('handle-a');

    fireEvent.pointerDown(handle, pointer(10, { pointerId: 1 }));
    // Foreign pointer moves and releases: ignored
    fireEvent.pointerMove(window, pointer(75, { pointerId: 2 }));
    fireEvent.pointerUp(window, pointer(75, { pointerId: 2 }));
    expect(rows[2]).toHaveAttribute('data-insertion', 'false');
    expect(onMove).not.toHaveBeenCalled();

    // Active pointer moves to row 2
    fireEvent.pointerMove(window, pointer(75, { pointerId: 1 }));
    expect(rows[2]).toHaveAttribute('data-insertion', 'true');

    // Second button pressed during drag cancels without commit
    fireEvent.pointerDown(window, pointer(75, { pointerId: 1, button: 2, buttons: 3 }));
    expect(rows[0]).toHaveAttribute('data-dragging', 'false');
    expect(rows[2]).toHaveAttribute('data-insertion', 'false');
    fireEvent.pointerUp(window, pointer(75, { pointerId: 1 }));
    expect(onMove).not.toHaveBeenCalled();
  });

  it.each(['Escape', 'blur', 'lostpointercapture', 'pointercancel'] as const)(
    'cancels drag on %s without committing',
    reason => {
      const onMove = vi.fn();
      const parentKeyDown = vi.fn();
      render(
        <div onKeyDown={parentKeyDown}>
          <ReorderHarness onMoveSpy={onMove} />
        </div>,
      );
      const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
      setRowRects(rows);
      const handle = screen.getByTestId('handle-a');

      fireEvent.pointerDown(handle, pointer(10));
      fireEvent.pointerMove(handle, pointer(75));
      expect(rows[2]).toHaveAttribute('data-insertion', 'true');

      if (reason === 'Escape') {
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(parentKeyDown).not.toHaveBeenCalled();
      } else if (reason === 'blur') {
        fireEvent.blur(window);
      } else if (reason === 'lostpointercapture') {
        fireEvent.lostPointerCapture(handle, pointer(75));
      } else {
        // Foreign pointercancel does not end the drag
        fireEvent.pointerCancel(window, pointer(75, { pointerId: 99 }));
        expect(rows[2]).toHaveAttribute('data-insertion', 'true');
        fireEvent.pointerCancel(window, pointer(75, { pointerId: 1 }));
      }

      expect(rows[0]).toHaveAttribute('data-dragging', 'false');
      expect(rows[2]).toHaveAttribute('data-insertion', 'false');
      fireEvent.pointerUp(handle, pointer(75));
      expect(onMove).not.toHaveBeenCalled();
    },
  );

  it('cancels drag when the handle is removed', () => {
    const onMove = vi.fn();
    const { rerender } = render(<ReorderHarness onMoveSpy={onMove} />);
    const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
    setRowRects(rows);
    const handle = screen.getByTestId('handle-a');

    fireEvent.pointerDown(handle, pointer(10));
    fireEvent.pointerMove(handle, pointer(75));
    expect(rows[2]).toHaveAttribute('data-insertion', 'true');

    rerender(<ReorderHarness onMoveSpy={onMove} hideHandleFor="a" />);
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-dragging', 'false');
    expect(screen.getByTestId('row-c')).toHaveAttribute('data-insertion', 'false');
    fireEvent.pointerUp(window, pointer(75));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('cancels drag and ignores late release when the dragged id disappears from ids', () => {
    const onMove = vi.fn();
    const { rerender } = render(
      <ReorderHarness externalIds={['a', 'b', 'c']} renderedIds={['a', 'b', 'c']} onMoveSpy={onMove} />,
    );
    const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
    setRowRects(rows);
    const handle = screen.getByTestId('handle-a');

    fireEvent.pointerDown(handle, pointer(10));
    fireEvent.pointerMove(window, pointer(75));
    expect(rows[2]).toHaveAttribute('data-insertion', 'true');

    // Remove 'a' from ids while its handle stays mounted (e.g. excluded item or recycled row)
    rerender(<ReorderHarness externalIds={['b', 'c']} renderedIds={['a', 'b', 'c']} onMoveSpy={onMove} />);
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-dragging', 'false');
    expect(screen.getByTestId('row-c')).toHaveAttribute('data-insertion', 'false');

    // Late release arrives after 'a' is gone from ids
    fireEvent.pointerUp(window, pointer(75));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('cancels drag without committing when parent changes the order of ids during drag', () => {
    const onMove = vi.fn();
    const { rerender } = render(
      <ReorderHarness externalIds={['a', 'b', 'c']} onMoveSpy={onMove} />,
    );
    const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
    setRowRects(rows);
    const handle = screen.getByTestId('handle-a');

    fireEvent.pointerDown(handle, pointer(10));
    fireEvent.pointerMove(window, pointer(75));
    expect(rows[0]).toHaveAttribute('data-dragging', 'true');
    expect(rows[2]).toHaveAttribute('data-insertion', 'true');

    // Same members in a different order -> drag belongs to the starting order, so it ends
    rerender(<ReorderHarness externalIds={['a', 'c', 'b']} onMoveSpy={onMove} />);
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-dragging', 'false');
    expect(screen.getByTestId('row-c')).toHaveAttribute('data-insertion', 'false');
    expect(screen.getByTestId('row-b')).toHaveAttribute('data-insertion', 'false');

    fireEvent.pointerUp(window, pointer(75));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('keeps an active drag and commits once when parent rerenders with an equal new ids array', () => {
    const onMove = vi.fn();
    const { rerender } = render(
      <ReorderHarness externalIds={['a', 'b', 'c']} onMoveSpy={onMove} />,
    );
    const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
    setRowRects(rows);
    const handle = screen.getByTestId('handle-a');

    fireEvent.pointerDown(handle, pointer(10));
    fireEvent.pointerMove(window, pointer(75));
    expect(rows[0]).toHaveAttribute('data-dragging', 'true');
    expect(rows[2]).toHaveAttribute('data-insertion', 'true');

    // Fresh array reference with identical ids -> drag continues
    rerender(<ReorderHarness externalIds={['a', 'b', 'c']} onMoveSpy={onMove} />);
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-dragging', 'true');
    expect(screen.getByTestId('row-c')).toHaveAttribute('data-insertion', 'true');

    fireEvent.pointerUp(window, pointer(75));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith('a', 2);
  });

  it('scrolls a scrolling list when the pointer is near its bottom or top edge', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    const onMove = vi.fn();
    function ScrollingHarness() {
      const [ids, setIds] = useState(['a', 'b', 'c', 'd', 'e', 'f']);
      const reorder = useListReorder({
        ids,
        onMove: (id, toIndex) => {
          onMove(id, toIndex);
          setIds(prev => {
            const from = prev.indexOf(id);
            const next = prev.slice();
            const [item] = next.splice(from, 1);
            if (item !== undefined) next.splice(toIndex, 0, item);
            return next;
          });
        },
      });
      return (
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <ul>
            {ids.map(id => {
              const r = reorder.row(id);
              return (
                <li key={id} data-testid={`row-${id}`} data-insertion={r.insertion ? 'true' : 'false'} {...r.rowProps}>
                  <span data-testid={`handle-${id}`} {...r.handleProps}>drag</span>
                  <span>{id}</span>
                </li>
              );
            })}
          </ul>
        </div>
      );
    }

    render(<ScrollingHarness />);
    const scroller = screen.getByTestId('scroller');
    let scrollTop = 0;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 240 });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.max(0, Math.min(140, value)); },
    });
    scroller.getBoundingClientRect = () => ({
      top: 0, bottom: 100, left: 0, right: 200, width: 200, height: 100, x: 0, y: 0, toJSON: () => ({}),
    });
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    ids.forEach((id, index) => {
      const row = screen.getByTestId(`row-${id}`);
      row.getBoundingClientRect = () => {
        const top = index * 40 - scrollTop;
        return { top, bottom: top + 40, left: 0, right: 200, width: 200, height: 40, x: 0, y: top, toJSON: () => ({}) };
      };
    });

    const handle = screen.getByTestId('handle-a');
    fireEvent.pointerDown(handle, pointer(20));
    // Near bottom edge (y = 95, within 32px of bottom=100)
    fireEvent.pointerMove(window, pointer(95));
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(scrollTop).toBeGreaterThan(0);
    const afterDown = scrollTop;
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(scrollTop).toBeGreaterThan(afterDown);

    // Move near top edge (y = 5, within 32px of top=0)
    fireEvent.pointerMove(window, pointer(5));
    const beforeUp = scrollTop;
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(scrollTop).toBeLessThan(beforeUp);

    // Release stops auto-scroll
    fireEvent.pointerUp(window, pointer(5));
    const atRelease = scrollTop;
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(scrollTop).toBe(atRelease);
  });

  it('does not scroll the page or an outer scroller when the list fits', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    function FittingListHarness({ withInnerScroller }: { withInnerScroller: boolean }) {
      const [ids] = useState(['a', 'b', 'c']);
      const reorder = useListReorder({ ids, onMove: vi.fn() });
      const list = (
        <ul>
          {ids.map(id => {
            const r = reorder.row(id);
            return (
              <li key={id} data-testid={`row-${id}`} {...r.rowProps}>
                <span data-testid={`handle-${id}`} {...r.handleProps}>drag</span>
                <span>{id}</span>
              </li>
            );
          })}
        </ul>
      );
      return withInnerScroller
        ? <div data-testid="inner" style={{ overflowY: 'auto' }}>{list}</div>
        : list;
    }

    const page = document.documentElement;
    const savedClientHeight = Object.getOwnPropertyDescriptor(page, 'clientHeight');
    const savedScrollHeight = Object.getOwnPropertyDescriptor(page, 'scrollHeight');
    const savedScrollTop = Object.getOwnPropertyDescriptor(page, 'scrollTop');
    const savedOverflowY = page.style.overflowY;
    const savedGetRect = page.getBoundingClientRect;
    let pageScrollTop = 790;
    page.style.overflowY = 'auto';
    Object.defineProperty(page, 'clientHeight', { configurable: true, value: 800 });
    Object.defineProperty(page, 'scrollHeight', { configurable: true, value: 1600 });
    Object.defineProperty(page, 'scrollTop', {
      configurable: true,
      get: () => pageScrollTop,
      set: (value: number) => { pageScrollTop = Math.max(0, Math.min(800, value)); },
    });
    page.getBoundingClientRect = () => ({
      top: 0, bottom: 800, left: 0, right: 1200, width: 1200, height: 800, x: 0, y: 0, toJSON: () => ({}),
    });

    try {
      for (const withInnerScroller of [true, false]) {
        pageScrollTop = 790;
        const view = render(<FittingListHarness withInnerScroller={withInnerScroller} />);
        if (withInnerScroller) {
          const inner = screen.getByTestId('inner');
          Object.defineProperty(inner, 'clientHeight', { configurable: true, value: 90 });
          Object.defineProperty(inner, 'scrollHeight', { configurable: true, value: 90 });
          inner.getBoundingClientRect = () => ({
            top: 700, bottom: 790, left: 0, right: 200, width: 200, height: 90, x: 0, y: 700, toJSON: () => ({}),
          });
        }
        const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
        setRowRects(rows, 30, 700);

        const handle = screen.getByTestId('handle-a');
        fireEvent.pointerDown(handle, pointer(710));
        fireEvent.pointerMove(window, pointer(795));
        act(() => { vi.advanceTimersToNextFrame(); });
        expect(pageScrollTop).toBe(790);

        fireEvent.pointerUp(window, pointer(795));
        view.unmount();
      }
    } finally {
      page.style.overflowY = savedOverflowY;
      page.getBoundingClientRect = savedGetRect;
      if (savedClientHeight) Object.defineProperty(page, 'clientHeight', savedClientHeight);
      else Reflect.deleteProperty(page, 'clientHeight');
      if (savedScrollHeight) Object.defineProperty(page, 'scrollHeight', savedScrollHeight);
      else Reflect.deleteProperty(page, 'scrollHeight');
      if (savedScrollTop) Object.defineProperty(page, 'scrollTop', savedScrollTop);
      else Reflect.deleteProperty(page, 'scrollTop');
    }
  });

  it('moves up and down by button and keeps focus on the same button or opposite when disabled', () => {
    render(<ReorderHarness />);

    // Move 'b' up to index 0 -> 'up b' becomes disabled, focus moves to 'down b'
    const upB = screen.getByRole('button', { name: 'up b' });
    upB.focus();
    fireEvent.click(upB);
    expect(screen.getByRole('button', { name: 'up b' })).toBeDisabled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'down b' }));

    // Move 'b' down to index 1 -> 'down b' still enabled, focus stays on 'down b'
    fireEvent.click(screen.getByRole('button', { name: 'down b' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'down b' }));

    // Move 'b' down to index 2 (last) -> 'down b' becomes disabled, focus moves to 'up b'
    fireEvent.click(screen.getByRole('button', { name: 'down b' }));
    expect(screen.getByRole('button', { name: 'down b' })).toBeDisabled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'up b' }));
  });

  it('keeps the moved row in sight when a move by key leaves the focus on it (#4694)', () => {
    render(<ReorderHarness />);
    const checkB = screen.getByRole('checkbox', { name: 'check b' });
    const reveal = vi.fn();
    checkB.scrollIntoView = reveal;
    checkB.focus();
    fireEvent.keyDown(checkB, { key: 'ArrowUp', altKey: true });
    expect(document.activeElement).toBe(checkB);
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
  });

  describe('a new order that the list did not ask for, in a 33 px scroll area (#4694)', () => {
    /** Rows of their own heights, laid out from the DOM order; `scrollIntoView` scrolls as little as the browser does. */
    function renderPane(heights: Record<string, number>, first: readonly string[]) {
      function Rows({ ids }: { ids: readonly string[] }) {
        const reorder = useListReorder({ ids, onMove: () => {} });
        return <ul data-testid="pane" style={{ overflowY: 'auto' }}>{ids.map(id => {
          const row = reorder.row(id);
          return <li key={id} ref={row.rowProps.ref} onKeyDown={row.rowProps.onKeyDown} tabIndex={0} aria-label={id} />;
        })}</ul>;
      }
      const { rerender } = render(<Rows ids={first} />);
      const pane = screen.getByTestId('pane');
      Object.defineProperty(pane, 'clientHeight', { value: 33 });
      pane.getBoundingClientRect = () => new DOMRect(0, 0, 200, 33);
      const rows = screen.getAllByRole('listitem');
      const heightOf = (row: Element) => heights[row.getAttribute('aria-label')!]!;
      const boxOf = (row: Element) => {
        const above = [...pane.children].slice(0, [...pane.children].indexOf(row)).reduce((sum, each) => sum + heightOf(each), 0);
        return new DOMRect(0, above - pane.scrollTop, 200, heightOf(row));
      };
      for (const row of rows) {
        row.getBoundingClientRect = () => boxOf(row);
        row.scrollIntoView = () => {
          const { top, bottom } = boxOf(row);
          if (top < 0) pane.scrollTop += top;
          else if (bottom > 33) pane.scrollTop += bottom - 33;
        };
      }
      const row = (id: string) => screen.getByRole('listitem', { name: id });
      return { pane, row, order: (ids: readonly string[]) => rerender(<Rows ids={ids} />), box: (id: string) => boxOf(row(id)) };
    }

    it('keeps a focused row in sight whose place in the order changes', () => {
      const { pane, row, order, box } = renderPane({ a: 32, b: 32, c: 32 }, ['b', 'c', 'a']);
      row('a').focus();
      pane.scrollTop = 64;
      order(['b', 'a', 'c']);
      expect(document.activeElement).toBe(row('a'));
      expect(box('a')).toMatchObject({ top: 0, bottom: 32 });
      order(['a', 'b', 'c']);
      expect(box('a')).toMatchObject({ top: 0, bottom: 32 });
    });

    it('keeps a focused row in sight that taller rows push down at the same place in the order', () => {
      const { pane, row, order, box } = renderPane({ a: 32, b: 32, c: 80 }, ['a', 'b', 'c']);
      row('b').focus();
      pane.scrollTop = 32;
      order(['c', 'b', 'a']);
      expect(document.activeElement).toBe(row('b'));
      expect(box('b')).toMatchObject({ top: 1, bottom: 33 });
    });

    it('leaves the scroll alone when the person had scrolled the focused row away', () => {
      const { pane, row, order } = renderPane({ a: 32, b: 32, c: 80 }, ['a', 'b', 'c']);
      row('b').focus();
      pane.scrollTop = 95;
      order(['b', 'a', 'c']);
      expect(document.activeElement).toBe(row('b'));
      expect(pane.scrollTop).toBe(95);
    });
  });

  it('moves up and down by Alt+ArrowUp / Alt+ArrowDown with focus retention and ignores text inputs', () => {
    const onMove = vi.fn();
    render(<ReorderHarness onMoveSpy={onMove} withTextInput />);

    // Alt+ArrowUp on 'b' checkbox keeps focus on checkbox
    const checkB = screen.getByRole('checkbox', { name: 'check b' });
    checkB.focus();
    fireEvent.keyDown(checkB, { key: 'ArrowUp', altKey: true });
    expect(onMove).toHaveBeenLastCalledWith('b', 0);
    expect(document.activeElement).toBe(checkB);

    // Alt+ArrowUp at index 0 is a no-op
    fireEvent.keyDown(checkB, { key: 'ArrowUp', altKey: true });
    expect(onMove).toHaveBeenCalledTimes(1);

    // Alt+ArrowDown while focused on 'down b' reaching last index moves focus to 'up b'
    const downB = screen.getByRole('button', { name: 'down b' });
    downB.focus();
    fireEvent.keyDown(downB, { key: 'ArrowDown', altKey: true });
    expect(document.activeElement).toBe(downB);
    fireEvent.keyDown(downB, { key: 'ArrowDown', altKey: true });
    expect(onMove).toHaveBeenLastCalledWith('b', 2);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'up b' }));

    // Text input ignores Alt+ArrowUp
    const editB = screen.getByRole('textbox', { name: 'edit b' });
    editB.focus();
    fireEvent.keyDown(editB, { key: 'ArrowUp', altKey: true });
    expect(onMove).toHaveBeenCalledTimes(3);
  });

  it('shows the line where the row will land: after the row on the way down, before it on the way up', () => {
    const onMove = vi.fn();
    render(<ReorderHarness onMoveSpy={onMove} />);
    const rows = ['a', 'b', 'c'].map(id => screen.getByTestId(`row-${id}`));
    setRowRects(rows);
    fireEvent.pointerDown(screen.getByTestId('handle-b'), pointer(45));
    fireEvent.pointerMove(window, pointer(75));
    expect(rows[2]).toHaveAttribute('data-side', 'after');
    fireEvent.pointerMove(window, pointer(10));
    expect(rows[0]).toHaveAttribute('data-side', 'before');
    expect(rows[2]).not.toHaveAttribute('data-side');
    fireEvent.pointerUp(window, pointer(10));
    expect(onMove).toHaveBeenCalledExactlyOnceWith('b', 0);
  });

  it.each(['button', 'key'] as const)('never takes focus back after a move by %s that the caller declined', how => {
    const onMove = vi.fn();
    const tree = (ids: string[]) => <><ReorderHarness externalIds={ids} onMoveSpy={onMove} /><button type="button">Elsewhere</button></>;
    const { rerender } = render(tree(['a', 'b', 'c']));
    const down = screen.getByRole('button', { name: 'down a' });
    act(() => down.focus());
    if (how === 'button') fireEvent.click(down);
    else fireEvent.keyDown(down, { key: 'ArrowDown', altKey: true });
    expect(onMove).toHaveBeenCalledExactlyOnceWith('a', 1);
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    act(() => elsewhere.focus());
    rerender(tree(['a', 'b', 'c']));
    expect(elsewhere).toHaveFocus();
    // The late answer moves the row, but the person has gone on.
    rerender(tree(['b', 'a', 'c']));
    expect(elsewhere).toHaveFocus();
  });

  it('never claims a later order that happens to match a declined move', () => {
    const tree = (ids: string[], elsewhere = true) => <><ReorderHarness externalIds={ids} />{elsewhere && <button type="button">Elsewhere</button>}</>;
    const { rerender } = render(tree(['a', 'b', 'c']));
    act(() => screen.getByRole('button', { name: 'down a' }).focus());
    fireEvent.click(screen.getByRole('button', { name: 'down a' }));
    act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus());
    rerender(tree(['a', 'c', 'b']));
    rerender(tree(['a', 'c', 'b'], false));
    expect(document.body).toHaveFocus();
    rerender(tree(['b', 'a', 'c'], false));
    expect(document.body).toHaveFocus();
  });

  it('does not take focus again when a hidden list is shown again', () => {
    const tree = (mode: 'visible' | 'hidden', elsewhere = true) => <>
      <Activity mode={mode}><ReorderHarness /></Activity>{elsewhere && <button type="button">Elsewhere</button>}</>;
    const { rerender } = render(tree('visible'));
    act(() => screen.getByRole('button', { name: 'up b' }).focus());
    fireEvent.click(screen.getByRole('button', { name: 'up b' }));
    expect(screen.getByRole('button', { name: 'down b' })).toHaveFocus();
    act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus());
    rerender(tree('hidden'));
    rerender(tree('hidden', false));
    rerender(tree('visible', false));
    expect(document.body).toHaveFocus();
  });

  it('drops the plan of a move that hides the list in the same commit', () => {
    function Hiding({ shown }: { shown: boolean }) {
      const [hidden, setHidden] = useState(false);
      return <Activity mode={hidden && !shown ? 'hidden' : 'visible'}><ReorderHarness onMoveSpy={() => setHidden(true)} /></Activity>;
    }
    const { rerender } = render(<Hiding shown={false} />);
    act(() => screen.getByRole('button', { name: 'up b' }).focus());
    fireEvent.click(screen.getByRole('button', { name: 'up b' }));
    act(() => (document.activeElement as HTMLElement).blur());
    rerender(<Hiding shown />);
    expect(screen.getByRole('button', { name: 'up b' })).toBeDisabled();
    expect(document.body).toHaveFocus();
  });

  it('leaves focus where a caller put it when it declines the move', () => {
    render(<ReorderHarness externalIds={['a', 'b', 'c']} onMoveSpy={() => { (document.activeElement as HTMLElement).blur(); }} />);
    act(() => screen.getByRole('button', { name: 'down a' }).focus());
    fireEvent.click(screen.getByRole('button', { name: 'down a' }));
    expect(document.body).toHaveFocus();
  });

  it('treats controls in an iframe like those of its own document', () => {
    const onMove = vi.fn();
    const frame = document.body.appendChild(document.createElement('iframe'));
    try {
      const doc = frame.contentDocument!;
      const list = render(<ReorderHarness onMoveSpy={onMove} withTextInput />, { container: doc.body.appendChild(doc.createElement('div')) });
      fireEvent.keyDown(list.getByLabelText('edit a'), { key: 'ArrowDown', altKey: true });
      expect(onMove).not.toHaveBeenCalled();
      fireEvent.keyDown(list.getByLabelText('check a'), { key: 'ArrowDown', altKey: true });
      expect(onMove).toHaveBeenCalledExactlyOnceWith('a', 1);
      const down = list.getByLabelText('down a');
      act(() => down.focus());
      fireEvent.click(down);
      expect(down).toBeDisabled();
      expect(doc.activeElement).toBe(list.getByLabelText('up a'));
    } finally { cleanup(); frame.remove(); }
  });
});
