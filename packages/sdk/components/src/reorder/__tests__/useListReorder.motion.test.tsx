import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMotionPreference } from '@ap/ui';
import { useListReorder } from '../useListReorder';

type FakeAnimation = {
  el: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  progress: number;
  playState: AnimationPlayState;
  cancel: ReturnType<typeof vi.fn>;
};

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

function installRowRects(heights: Record<string, number>, getOrder: () => string[], offsetTop = 0, getScrollTop = () => 0) {
  const apply = () => {
    const order = getOrder();
    let cursor = offsetTop - getScrollTop();
    for (const id of order) {
      const node = screen.queryByTestId(`row-${id}`);
      const h = heights[id] ?? 32;
      if (node) {
        const top = cursor;
        node.getBoundingClientRect = () => ({
          top,
          bottom: top + h,
          left: 0,
          right: 280,
          width: 280,
          height: h,
          x: 0,
          y: top,
          toJSON: () => ({}),
        });
      }
      cursor += h;
    }
  };
  apply();
  return apply;
}

function MotionHarness({
  initial = ['a', 'b', 'c', 'd'],
  externalIds,
  onMoveSpy,
  onOrderChange,
}: {
  initial?: string[];
  externalIds?: string[];
  onMoveSpy?: (id: string, toIndex: number) => void;
  onOrderChange?: (ids: string[]) => void;
}) {
  const [internalIds, setInternalIds] = useState(initial);
  const ids = externalIds ?? internalIds;
  const move = (id: string, toIndex: number) => {
    onMoveSpy?.(id, toIndex);
    if (!externalIds) {
      setInternalIds(prev => {
        const from = prev.indexOf(id);
        if (from < 0 || from === toIndex) return prev;
        const next = prev.slice();
        const [item] = next.splice(from, 1);
        if (item === undefined) return prev;
        next.splice(toIndex, 0, item);
        onOrderChange?.(next);
        return next;
      });
    }
  };
  const reorder = useListReorder({ ids, onMove: move, animate: true });
  return (
    <div>
      <ul data-testid="list">
        {ids.map(id => {
          const r = reorder.row(id);
          return (
            <li
              key={id}
              tabIndex={0}
              data-testid={`row-${id}`}
              data-dragging={r.dragging ? 'true' : 'false'}
              data-insertion={r.insertion ?? 'none'}
              {...r.rowProps}
            >
              <span data-testid={`handle-${id}`} {...r.handleProps}>drag</span>
              <span>{id}</span>
              <button type="button" aria-label={`top ${id}`} onClick={() => move(id, 0)}>top</button>
              <button type="button" aria-label={`bottom ${id}`} onClick={() => move(id, ids.length - 1)}>bottom</button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

let animations: FakeAnimation[] = [];
const originalAnimate = HTMLElement.prototype.animate;

beforeEach(() => {
  animations = [];
  applyMotionPreference('follow');
  document.documentElement.style.setProperty('--motion-duration-base', '200ms');
  document.documentElement.style.setProperty('--motion-ease-standard', 'cubic-bezier(0.2, 0, 0, 1)');
  HTMLElement.prototype.animate = function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ) {
    const entry: FakeAnimation = {
      el: this,
      keyframes: Array.isArray(keyframes) ? keyframes : [],
      options: typeof options === 'object' && options !== null ? options : { duration: options },
      progress: 0,
      playState: 'running',
      cancel: vi.fn(() => { entry.playState = 'idle'; }),
    };
    animations.push(entry);
    return {
      get playState() { return entry.playState; },
      cancel: entry.cancel,
      effect: {
        getComputedTiming: () => ({ progress: entry.progress }),
      },
    } as unknown as Animation;
  };
});

afterEach(() => {
  cleanup();
  applyMotionPreference('follow');
  document.documentElement.style.removeProperty('--motion-duration-base');
  document.documentElement.style.removeProperty('--motion-ease-standard');
  HTMLElement.prototype.animate = originalAnimate;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useListReorder (animate: true)', () => {
  it('lifts the dragged row, slides variable-height siblings aside without insertion lines, and calls onMove once on drop', () => {
    const heights = { a: 32, b: 60, c: 32, d: 44 };
    let order = ['a', 'b', 'c', 'd'];
    const onMove = vi.fn();
    render(<MotionHarness onMoveSpy={onMove} onOrderChange={next => { order = next; }} />);
    const syncRects = installRowRects(heights, () => order);

    const handleA = screen.getByTestId('handle-a');
    fireEvent.pointerDown(handleA, pointer(10));
    // Below threshold: not lifted yet
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-dragging', 'false');

    // Drag 'a' down by 70px (past b's midpoint of 30px and c's midpoint of 76px? slot 0=0, slot 1=60, slot 2=92 -> 70 is closest to slot 1 (60))
    fireEvent.pointerMove(window, pointer(80));
    expect(onMove).not.toHaveBeenCalled();

    const rowA = screen.getByTestId('row-a');
    const rowB = screen.getByTestId('row-b');
    const rowC = screen.getByTestId('row-c');
    expect(rowA).toHaveAttribute('data-dragging', 'true');
    expect(rowA).toHaveAttribute('data-insertion', 'none');
    expect(rowB).toHaveAttribute('data-insertion', 'none');
    expect(rowC).toHaveAttribute('data-insertion', 'none');
    expect(rowA.style.transform).toBe('translate3d(0px, 70px, 0px)');
    expect(rowA.style.zIndex).toBe('10');
    // 'b' slides up by -32px (height of 'a') using base/standard motion tokens
    expect(rowB.style.transform).toBe('translate3d(0px, -32px, 0px)');
    expect(rowB.style.transition).toBe('transform 200ms cubic-bezier(0.2, 0, 0, 1)');
    expect(rowC.style.transform).toBe('translate3d(0px, 0px, 0px)');

    // Move further down past slot 2 (92px): pointerOffset = 100px -> targetIndex 2
    fireEvent.pointerMove(window, pointer(110));
    expect(onMove).not.toHaveBeenCalled();
    expect(rowB.style.transform).toBe('translate3d(0px, -32px, 0px)');
    expect(rowC.style.transform).toBe('translate3d(0px, -32px, 0px)');

    // Drop commits once and settles row 'a' into the gap (from 100px to 92px => dy = +8px)
    fireEvent.pointerUp(window, pointer(110));
    syncRects();
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith('a', 2);
    // No inline drag transforms left behind after drop
    expect(screen.getByTestId('row-a').style.transform).toBe('');
    expect(screen.getByTestId('row-b').style.transform).toBe('');
    expect(screen.getByTestId('row-c').style.transform).toBe('');
    // Settle animation was launched on 'a' without requiring any timer or transitionend for state
    const settleA = animations.find(a => a.el === screen.getByTestId('row-a'));
    expect(settleA).toBeDefined();
    expect(settleA?.options.duration).toBe(200);
    expect(settleA?.options.easing).toBe('cubic-bezier(0.2, 0, 0, 1)');
  });

  it.each(['Escape', 'lostpointercapture', 'external-change'] as const)(
    'clears all displacement on %s without calling onMove',
    reason => {
      const heights = { a: 32, b: 48, c: 32 };
      const onMove = vi.fn();
      const { rerender } = render(<MotionHarness externalIds={['a', 'b', 'c']} onMoveSpy={onMove} />);
      installRowRects(heights, () => ['a', 'b', 'c']);

      fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
      fireEvent.pointerMove(window, pointer(60));
      expect(screen.getByTestId('row-a').style.transform).toBe('translate3d(0px, 50px, 0px)');
      expect(screen.getByTestId('row-b').style.transform).toBe('translate3d(0px, -32px, 0px)');

      if (reason === 'Escape') {
        fireEvent.keyDown(window, { key: 'Escape' });
      } else if (reason === 'lostpointercapture') {
        fireEvent.lostPointerCapture(screen.getByTestId('handle-a'), pointer(60));
      } else {
        rerender(<MotionHarness externalIds={['b', 'c', 'a']} onMoveSpy={onMove} />);
      }

      expect(onMove).not.toHaveBeenCalled();
      expect(screen.getByTestId('row-a')).toHaveAttribute('data-dragging', 'false');
      expect(screen.getByTestId('row-a').style.transform).toBe('');
      expect(screen.getByTestId('row-b').style.transform).toBe('');
      expect(screen.getByTestId('row-c').style.transform).toBe('');
    },
  );

  it('slides rows on programmatic moves (top/bottom/Alt+Arrow) and elevates the moved row above passed rows', () => {
    const heights = { a: 32, b: 32, c: 32, d: 32 };
    let order = ['a', 'b', 'c', 'd'];
    const { rerender } = render(<MotionHarness externalIds={order} />);
    installRowRects(heights, () => order);

    // Move 'd' to top (e.g. «맨 위로»): d moves from y=96 to y=0 (dy=+96), a/b/c move down by 32 (dy=-32)
    order = ['d', 'a', 'b', 'c'];
    // Before rerender commits, rows are still at old rects; after rerender commits, update rects before layout effect?
    // In jsdom, installRowRects updates getBoundingClientRect. We simulate real DOM reorder by computing rect from DOM index!
    const list = screen.getByTestId('list');
    for (const id of ['a', 'b', 'c', 'd']) {
      const node = screen.getByTestId(`row-${id}`);
      node.getBoundingClientRect = () => {
        const idx = [...list.children].indexOf(node);
        const top = idx * 32;
        return { top, bottom: top + 32, left: 0, right: 280, width: 280, height: 32, x: 0, y: top, toJSON: () => ({}) };
      };
    }

    rerender(<MotionHarness externalIds={['d', 'a', 'b', 'c']} />);
    const animD = animations.find(a => a.el === screen.getByTestId('row-d'));
    const animA = animations.find(a => a.el === screen.getByTestId('row-a'));
    expect(animD).toBeDefined();
    expect(animD?.keyframes[0]?.transform).toBe('translate3d(0, 96px, 0)');
    expect(animD?.keyframes[0]?.zIndex).toBe(10);
    expect(animA?.keyframes[0]?.transform).toBe('translate3d(0, -32px, 0)');
    expect(animA?.keyframes[0]?.zIndex).toBeUndefined();
  });

  it('interrupts a settle at once on a new key move or drag and starts from the current visual position', () => {
    render(<MotionHarness initial={['a', 'b', 'c', 'd']} />);
    const list = screen.getByTestId('list');
    for (const id of ['a', 'b', 'c', 'd']) {
      const node = screen.getByTestId(`row-${id}`);
      node.getBoundingClientRect = () => {
        const idx = [...list.children].indexOf(node);
        const top = idx * 32;
        return { top, bottom: top + 32, left: 0, right: 280, width: 280, height: 32, x: 0, y: top, toJSON: () => ({}) };
      };
    }

    // Move 'd' to top: starts settling from dy=+96 to 0
    fireEvent.click(screen.getByRole('button', { name: 'top d' }));
    const firstAnimD = animations.find(a => a.el === screen.getByTestId('row-d'))!;
    expect(firstAnimD.keyframes[0]?.transform).toBe('translate3d(0, 96px, 0)');

    // Advance settle halfway (progress = 0.5 -> 'd' is visually at layoutTop 0 + 48 = 48)
    for (const anim of animations) anim.progress = 0.5;
    animations.length = 0;

    // Interrupt immediately with Alt+ArrowDown on 'd' (moves 'd' from index 0 to index 1, layoutTop = 32)
    // Visual top was 48, new layoutTop is 32 -> new animation starts from dy = +16px (NOT -32px!)
    const rowD = screen.getByTestId('row-d');
    rowD.focus();
    fireEvent.keyDown(rowD, { key: 'ArrowDown', altKey: true });
    expect(firstAnimD.cancel).toHaveBeenCalled();
    expect([...list.children].map(el => el.getAttribute('data-testid'))).toEqual(['row-a', 'row-d', 'row-b', 'row-c']);
    expect(document.activeElement).toBe(rowD);
    const secondAnimD = animations.find(a => a.el === rowD)!;
    expect(secondAnimD.keyframes[0]?.transform).toBe('translate3d(0, 16px, 0)');

    // Now interrupt that settle halfway (progress = 0.5 -> 'd' visually at 32 + 8 = 40) with a DRAG of +10px
    for (const anim of animations) anim.progress = 0.5;
    fireEvent.pointerDown(screen.getByTestId('handle-d'), pointer(40));
    fireEvent.pointerMove(window, pointer(50));
    // Drag starts from visual offset +8 plus deltaY +10 = +18px!
    expect(rowD.style.transform).toBe('translate3d(0px, 18px, 0px)');
    fireEvent.pointerUp(window, pointer(50));
  });

  it('respects reduced motion: skips sliding transitions and settles, while dragged row still follows pointer', () => {
    applyMotionPreference('reduce');
    render(<MotionHarness initial={['a', 'b', 'c']} />);
    const list = screen.getByTestId('list');
    for (const id of ['a', 'b', 'c']) {
      const node = screen.getByTestId(`row-${id}`);
      node.getBoundingClientRect = () => {
        const idx = [...list.children].indexOf(node);
        const top = idx * 32;
        return { top, bottom: top + 32, left: 0, right: 280, width: 280, height: 32, x: 0, y: top, toJSON: () => ({}) };
      };
    }

    // Programmatic move does not animate
    fireEvent.click(screen.getByRole('button', { name: 'top c' }));
    expect(animations).toHaveLength(0);

    // Drag still follows pointer, siblings jump without transition
    fireEvent.pointerDown(screen.getByTestId('handle-c'), pointer(10));
    fireEvent.pointerMove(window, pointer(50));
    expect(screen.getByTestId('row-c').style.transform).toBe('translate3d(0px, 40px, 0px)');
    expect(screen.getByTestId('row-a').style.transition).toBe('none');
    expect(screen.getByTestId('row-a').style.transform).toBe('translate3d(0px, -32px, 0px)');

    fireEvent.pointerUp(window, pointer(50));
    expect(animations).toHaveLength(0);
  });

  it('keeps the landing gap accurate while edge scrolling', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    const onMove = vi.fn();
    function ScrollingMotionHarness() {
      const [ids, setIds] = useState(['a', 'b', 'c', 'd', 'e', 'f']);
      const reorder = useListReorder({
        ids,
        animate: true,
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
                <li key={id} data-testid={`row-${id}`} {...r.rowProps}>
                  <span data-testid={`handle-${id}`} {...r.handleProps}>drag</span>
                  <span>{id}</span>
                </li>
              );
            })}
          </ul>
        </div>
      );
    }

    render(<ScrollingMotionHarness />);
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

    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(20));
    fireEvent.pointerMove(window, pointer(95));
    // pointerOffset = 75 -> slot 2 (80) is closest
    expect(screen.getByTestId('row-a').style.transform).toBe('translate3d(0px, 75px, 0px)');
    expect(screen.getByTestId('row-b').style.transform).toBe('translate3d(0px, -40px, 0px)');
    expect(screen.getByTestId('row-c').style.transform).toBe('translate3d(0px, -40px, 0px)');
    expect(screen.getByTestId('row-d').style.transform).toBe('translate3d(0px, 0px, 0px)');

    // Advance edge scroll frames so scrollTop increases and 'd' slides up too
    for (let i = 0; i < 6; i++) act(() => { vi.advanceTimersToNextFrame(); });
    expect(scrollTop).toBeGreaterThan(40);
    expect(screen.getByTestId('row-d').style.transform).toBe('translate3d(0px, -40px, 0px)');

    fireEvent.pointerUp(window, pointer(95));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove.mock.calls[0]?.[1]).toBeGreaterThanOrEqual(3);
  });
});
