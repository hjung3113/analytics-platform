import { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMotionPreference } from '@ap/ui';
import { clampReorderOffset, computeReorderOffsets, pickReorderSlot, type ReorderRowGeometry } from '../reorderLayout';
import { useListReorder } from '../useListReorder';

type TransitionState = {
  from: number;
  to: number;
  progress: number;
  active: boolean;
  rawTransform: string;
  rawTransition: string;
  dirty: boolean;
};

function parseTransformPx(value: string): number {
  if (!value || value === 'none') return 0;
  const t3d = /translate3d\([^,]+,\s*([+-]?\d*\.?\d+)px/.exec(value);
  if (t3d?.[1] !== undefined) return Number(t3d[1]);
  const ty = /translateY\(\s*([+-]?\d*\.?\d+)px/.exec(value);
  if (ty?.[1] !== undefined) return Number(ty[1]);
  const m2d = /^matrix\(([^)]+)\)$/.exec(value);
  if (m2d?.[1]) {
    const parts = m2d[1].split(',');
    const n = parts.length === 6 ? Number(parts[5]) : Number.NaN;
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

class LayoutFake {
  heights = new Map<string, number>();
  ownerTop = 0;
  scrollTop = 0;
  clientHeight = 400;
  listNode: HTMLElement | null = null;
  scrollerNode: HTMLElement | null = null;
  offsetTopReads = 0;
  offsetHeightReads = 0;
  computedStyleReads = 0;
  styleWrites = 0;
  private states = new Map<HTMLElement, TransitionState>();
  private attached = new WeakSet<HTMLElement>();
  private idByNode = new Map<HTMLElement, string>();
  private resizeObservers: ResizeObserverCallback[] = [];
  private origGetComputedStyle: typeof window.getComputedStyle;
  private origResizeObserver: typeof window.ResizeObserver;
  private getComputedStyleSpy: ReturnType<typeof vi.spyOn>;

  constructor(initialHeights: Record<string, number> = {}) {
    for (const [id, h] of Object.entries(initialHeights)) this.heights.set(id, h);
    this.origGetComputedStyle = window.getComputedStyle.bind(window);
    this.origResizeObserver = window.ResizeObserver;

    const self = this;
    this.getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
      const base = self.origGetComputedStyle(el, pseudo);
      const state = self.states.get(el as HTMLElement);
      if (!state) return base;
      return new Proxy(base, {
        get(target, prop) {
          if (prop === 'transform') {
            self.computedStyleReads += 1;
            self.flushStyles();
            const y = self.visualOfState(state);
            return Math.abs(y) < 1e-6 ? 'none' : `matrix(1, 0, 0, 1, 0, ${y})`;
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });

    class FakeResizeObserver implements ResizeObserver {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        self.resizeObservers.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        const idx = self.resizeObservers.indexOf(this.cb);
        if (idx >= 0) self.resizeObservers.splice(idx, 1);
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  }

  dispose() {
    this.getComputedStyleSpy.mockRestore();
    vi.stubGlobal('ResizeObserver', this.origResizeObserver);
  }

  private visualOfState(s: TransitionState): number {
    return s.active ? s.from + (s.to - s.from) * s.progress : s.to;
  }

  resetCounters() {
    this.offsetTopReads = 0;
    this.offsetHeightReads = 0;
    this.computedStyleReads = 0;
    this.styleWrites = 0;
  }

  flushStyles() {
    for (const state of this.states.values()) {
      if (!state.dirty) continue;
      state.dirty = false;
      const next = parseTransformPx(state.rawTransform);
      const now = this.visualOfState(state);
      if (state.rawTransition.startsWith('transform ') && Math.abs(next - now) > 1e-6) {
        state.from = now;
        state.to = next;
        state.progress = 0;
        state.active = true;
      } else {
        state.from = next;
        state.to = next;
        state.progress = 1;
        state.active = false;
      }
    }
  }

  attachList = (node: HTMLElement | null) => {
    this.listNode = node;
    if (!node) return;
    const self = this;
    // A browser ends the running transition of a node that is taken out and put back, as React does to change the order.
    for (const method of ['insertBefore', 'appendChild'] as const) {
      const original = Node.prototype[method] as (...args: unknown[]) => Node;
      Object.defineProperty(node, method, {
        configurable: true,
        value: (...args: unknown[]) => {
          self.flushStyles();
          const state = self.states.get(args[0] as HTMLElement);
          if (state?.active) Object.assign(state, { from: state.to, progress: 1, active: false });
          return original.apply(node, args);
        },
      });
    }
    node.getBoundingClientRect = () => {
      const top = self.ownerTop - self.scrollTop;
      const height = self.totalHeight();
      return { top, bottom: top + height, left: 0, right: 280, width: 280, height, x: 0, y: top, toJSON: () => ({}) };
    };
  };

  attachScroller = (node: HTMLElement | null) => {
    this.scrollerNode = node;
    if (!node) return;
    const self = this;
    Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => self.clientHeight });
    Object.defineProperty(node, 'scrollHeight', { configurable: true, get: () => self.totalHeight() });
    Object.defineProperty(node, 'scrollTop', {
      configurable: true,
      get: () => self.scrollTop,
      set: (v: number) => {
        const max = Math.max(0, self.totalHeight() - self.clientHeight);
        self.scrollTop = Math.max(0, Math.min(max, v));
      },
    });
    node.getBoundingClientRect = () => ({
      top: self.ownerTop,
      bottom: self.ownerTop + self.clientHeight,
      left: 0,
      right: 280,
      width: 280,
      height: self.clientHeight,
      x: 0,
      y: self.ownerTop,
      toJSON: () => ({}),
    });
  };

  attachRow(id: string, node: HTMLElement | null) {
    if (!node) return;
    this.idByNode.set(node, id);
    if (this.attached.has(node)) return;
    this.attached.add(node);

    const self = this;
    const state: TransitionState = {
      from: 0,
      to: 0,
      progress: 1,
      active: false,
      rawTransform: '',
      rawTransition: '',
      dirty: false,
    };
    this.states.set(node, state);

    Object.defineProperty(node, 'offsetParent', {
      configurable: true,
      get: () => self.listNode,
    });
    Object.defineProperty(node, 'offsetHeight', {
      configurable: true,
      get: () => {
        self.offsetHeightReads += 1;
        self.flushStyles();
        return self.heights.get(self.idByNode.get(node) ?? '') ?? 32;
      },
    });
    Object.defineProperty(node, 'offsetTop', {
      configurable: true,
      get: () => {
        self.offsetTopReads += 1;
        self.flushStyles();
        return self.computeOffsetTop(node);
      },
    });
    node.getBoundingClientRect = () => {
      self.flushStyles();
      const top = self.ownerTop - self.scrollTop + self.computeOffsetTop(node) + self.visualOfState(state);
      const height = self.heights.get(self.idByNode.get(node) ?? '') ?? 32;
      return { top, bottom: top + height, left: 0, right: 280, width: 280, height, x: 0, y: top, toJSON: () => ({}) };
    };

    Object.defineProperty(node.style, 'transform', {
      configurable: true,
      get: () => state.rawTransform,
      set: (val: string) => {
        self.styleWrites += 1;
        state.rawTransform = val;
        state.dirty = true;
      },
    });
    Object.defineProperty(node.style, 'transition', {
      configurable: true,
      get: () => state.rawTransition,
      set: (val: string) => {
        self.styleWrites += 1;
        state.rawTransition = val;
        state.dirty = true;
      },
    });
  }

  private computeOffsetTop(target: HTMLElement): number {
    const list = this.listNode;
    if (!list) return 0;
    let cursor = 0;
    for (const child of Array.from(list.children) as HTMLElement[]) {
      if (child === target) return cursor;
      const cid = this.idByNode.get(child);
      if (cid !== undefined) cursor += this.heights.get(cid) ?? 32;
    }
    return cursor;
  }

  totalHeight(): number {
    const list = this.listNode;
    if (!list) return 0;
    let sum = 0;
    for (const child of Array.from(list.children) as HTMLElement[]) {
      const cid = this.idByNode.get(child);
      if (cid !== undefined) sum += this.heights.get(cid) ?? 32;
    }
    return sum;
  }

  liveRows(): ReorderRowGeometry[] {
    const list = this.listNode;
    if (!list) return [];
    const rows: ReorderRowGeometry[] = [];
    let cursor = 0;
    for (const child of Array.from(list.children) as HTMLElement[]) {
      const cid = this.idByNode.get(child);
      if (cid === undefined) continue;
      const h = this.heights.get(cid) ?? 32;
      rows.push({ id: cid, top: cursor, height: h });
      cursor += h;
    }
    return rows;
  }

  stateOf(node: HTMLElement): TransitionState {
    this.flushStyles();
    return this.states.get(node)!;
  }

  visualOffset(node: HTMLElement): number {
    this.flushStyles();
    const s = this.states.get(node);
    return s ? this.visualOfState(s) : 0;
  }

  targetOffset(node: HTMLElement): number {
    this.flushStyles();
    return this.states.get(node)?.to ?? 0;
  }

  seenLocalTop(node: HTMLElement): number {
    this.flushStyles();
    return this.computeOffsetTop(node) + this.visualOffset(node);
  }

  seenViewportTop(node: HTMLElement): number {
    return this.ownerTop - this.scrollTop + this.seenLocalTop(node);
  }

  advance(progress: number) {
    this.flushStyles();
    for (const s of this.states.values()) {
      if (!s.active) continue;
      if (progress >= 1) {
        s.from = s.to;
        s.progress = 1;
        s.active = false;
      } else {
        s.progress = progress;
      }
    }
  }

  triggerResize() {
    for (const cb of [...this.resizeObservers]) cb([], {} as ResizeObserver);
  }
}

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

function flushFrame() {
  act(() => { vi.advanceTimersToNextFrame(); });
}

type HarnessApi = {
  move: (id: string, toIndex: number) => void;
  cancel: () => void;
  setExternalIds: (ids: string[]) => void;
  forceRender: () => void;
  renderCount: () => number;
};

function MotionHarness({
  fake,
  initial = ['a', 'b', 'c', 'd'],
  onMoveSpy,
  declineMove = false,
  scrollable = false,
  apiRef,
}: {
  fake: LayoutFake;
  initial?: string[];
  onMoveSpy?: (id: string, toIndex: number) => void;
  declineMove?: boolean;
  scrollable?: boolean;
  apiRef?: { current: HarnessApi | null };
}) {
  const [ids, setIds] = useState(initial);
  const [, setTick] = useState(0);
  const renders = useRef(0);
  renders.current += 1;

  const onMove = (id: string, toIndex: number) => {
    onMoveSpy?.(id, toIndex);
    if (declineMove) return;
    setIds(prev => {
      const from = prev.indexOf(id);
      if (from < 0 || from === toIndex) return prev;
      const next = prev.slice();
      const [item] = next.splice(from, 1);
      if (item === undefined) return prev;
      next.splice(toIndex, 0, item);
      return next;
    });
  };
  const reorder = useListReorder({ ids, onMove, animate: true });

  if (apiRef) {
    apiRef.current = {
      move: reorder.move,
      cancel: reorder.cancel,
      setExternalIds: setIds,
      forceRender: () => setTick(n => n + 1),
      renderCount: () => renders.current,
    };
  }

  const list = (
    <ul ref={fake.attachList} data-testid="list">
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
            ref={node => {
              fake.attachRow(id, node);
              r.rowProps.ref(node);
            }}
          >
            <span data-testid={`handle-${id}`} {...r.handleProps}>drag</span>
            <span>{id}</span>
            <button type="button" aria-label={`top ${id}`} onClick={() => reorder.move(id, 0)}>top</button>
            <button type="button" aria-label={`bottom ${id}`} onClick={() => reorder.move(id, ids.length - 1)}>bottom</button>
          </li>
        );
      })}
    </ul>
  );

  if (scrollable) {
    return (
      <div ref={fake.attachScroller} data-testid="scroller" style={{ overflowY: 'auto' }}>
        {list}
      </div>
    );
  }
  return <div>{list}</div>;
}

let fake: LayoutFake;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  applyMotionPreference('follow');
  document.documentElement.style.setProperty('--motion-duration-base', '200ms');
  document.documentElement.style.setProperty('--motion-ease-standard', 'cubic-bezier(0.2, 0, 0, 1)');
  fake = new LayoutFake();
});

afterEach(() => {
  cleanup();
  fake.dispose();
  applyMotionPreference('follow');
  document.documentElement.style.removeProperty('--motion-duration-base');
  document.documentElement.style.removeProperty('--motion-ease-standard');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useListReorder (animate: true) — single place() rule', () => {
  it('lifts dragged row, slides variable-height siblings without rendering on pointer moves, and settles smoothly on drop', () => {
    fake.heights = new Map([['a', 32], ['b', 60], ['c', 32], ['d', 44]]);
    const onMove = vi.fn();
    const apiRef = { current: null as HarnessApi | null };
    render(<MotionHarness fake={fake} onMoveSpy={onMove} apiRef={apiRef} />);

    const handleA = screen.getByTestId('handle-a');
    fireEvent.pointerDown(handleA, pointer(10));
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-dragging', 'false');

    // Cross threshold -> 1 render to set dragging=true
    fireEvent.pointerMove(window, pointer(80));
    flushFrame();
    expect(onMove).not.toHaveBeenCalled();

    const rendersAtDragStart = apiRef.current!.renderCount();
    const rowA = screen.getByTestId('row-a');
    const rowB = screen.getByTestId('row-b');
    const rowC = screen.getByTestId('row-c');
    expect(rowA).toHaveAttribute('data-dragging', 'true');
    expect(rowA).toHaveAttribute('data-insertion', 'none');
    expect(rowB).toHaveAttribute('data-insertion', 'none');
    expect(fake.targetOffset(rowA)).toBe(70);
    expect(rowA.style.zIndex).toBe('10');
    expect(fake.targetOffset(rowB)).toBe(-32);
    expect(rowB.style.transition).toBe('transform 200ms cubic-bezier(0.2, 0, 0, 1)');
    expect(fake.targetOffset(rowC)).toBe(0);

    // Multiple pointer moves in one frame -> ZERO React renders (C6)
    fireEvent.pointerMove(window, pointer(90));
    fireEvent.pointerMove(window, pointer(100));
    fireEvent.pointerMove(window, pointer(110));
    flushFrame();
    expect(apiRef.current!.renderCount()).toBe(rendersAtDragStart);
    expect(onMove).not.toHaveBeenCalled();
    expect(fake.targetOffset(rowA)).toBe(100);
    expect(fake.targetOffset(rowB)).toBe(-32);
    expect(fake.targetOffset(rowC)).toBe(-32);

    // Let siblings finish sliding before drop
    fake.advance(1);
    expect(fake.seenLocalTop(rowA)).toBe(100);
    expect(fake.seenLocalTop(rowB)).toBe(0);
    expect(fake.seenLocalTop(rowC)).toBe(60);

    // Drop commits once and settles row 'a' from 100 -> 92 (seen delta = +8)
    fireEvent.pointerUp(window, pointer(110));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith('a', 2);
    expect(rowA.style.transform).toBe('');
    expect(rowB.style.transform).toBe('');
    expect(rowC.style.transform).toBe('');
    expect(fake.stateOf(rowA).active).toBe(true);
    expect(fake.stateOf(rowA).from).toBe(8);
    expect(fake.stateOf(rowA).to).toBe(0);
    expect(rowA.style.zIndex).toBe('10');
    expect(fake.stateOf(rowB).active).toBe(false);
    expect(fake.stateOf(rowC).active).toBe(false);
  });

  it('C9: quick flick and release without an intervening frame commits last placed slot and settles from last placed position', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32], ['d', 32]]);
    const onMove = vi.fn();
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c', 'd']} onMoveSpy={onMove} />);

    // Press and release with no frame between them changes nothing
    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
    fireEvent.pointerMove(window, pointer(100));
    fireEvent.pointerUp(window, pointer(100));
    expect(onMove).not.toHaveBeenCalled();

    // Start drag, place one frame at +10px (slot 0), then flick to +90px and release BEFORE next frame
    const rowA = screen.getByTestId('row-a');
    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
    fireEvent.pointerMove(window, pointer(20));
    flushFrame();
    expect(fake.seenLocalTop(rowA)).toBe(10);

    fireEvent.pointerMove(window, pointer(100));
    fireEvent.pointerUp(window, pointer(100));
    expect(onMove).not.toHaveBeenCalled();
    expect(fake.stateOf(rowA).from).toBe(10);
    expect(fake.stateOf(rowA).to).toBe(0);
  });

  it('C2: holding a grabbed settling row stops its settle at press position while siblings finish, then drags from there', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32], ['d', 32]]);
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c', 'd']} />);

    fireEvent.click(screen.getByRole('button', { name: 'top d' }));
    const rowD = screen.getByTestId('row-d');
    const rowA = screen.getByTestId('row-a');
    fake.advance(0.5);
    expect(fake.seenLocalTop(rowD)).toBe(48);

    // Grab 'd' at 58 (10px below 48), hold across a frame while settle time elapses
    fireEvent.pointerDown(screen.getByTestId('handle-d'), pointer(58));
    flushFrame();
    expect(rowD).toHaveAttribute('data-dragging', 'false');
    fake.advance(1);
    // 'd' stayed held at 48 while sibling 'a' finished settling to natural top 32
    expect(fake.seenLocalTop(rowD)).toBe(48);
    expect(fake.seenLocalTop(rowA)).toBe(32);

    // Now move +10px past threshold -> follows smoothly from 48 to 58
    fireEvent.pointerMove(window, pointer(68));
    flushFrame();
    expect(rowD).toHaveAttribute('data-dragging', 'true');
    expect(fake.seenLocalTop(rowD)).toBe(58);
    fireEvent.pointerUp(window, pointer(68));
  });

  it('C1: list growing into overflow while pointer stays still at the edge starts edge scrolling', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32]]);
    fake.clientHeight = 100;
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c']} scrollable />);

    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
    fireEvent.pointerMove(window, pointer(95));
    flushFrame();
    expect(fake.scrollTop).toBe(0);

    // Row 'c' grows so total height (134) exceeds clientHeight (100) with NO further pointer move
    fake.heights.set('c', 70);
    flushFrame();
    flushFrame();
    expect(fake.scrollTop).toBeGreaterThan(0);

    fireEvent.pointerUp(window, pointer(95));
  });

  it('frame order: each drag frame edge-scrolls before reading geometry and placing, so the dragged row never lags behind scroll', () => {
    fake.heights = new Map([['a', 40], ['b', 40], ['c', 40], ['d', 40], ['e', 40]]);
    fake.clientHeight = 100;
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c', 'd', 'e']} scrollable />);

    const rowA = screen.getByTestId('row-a');
    // Cross threshold first (away from edge), then move into lower edge zone
    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
    fireEvent.pointerMove(window, pointer(50));
    flushFrame();
    expect(fake.scrollTop).toBe(0);

    fireEvent.pointerMove(window, pointer(95));
    flushFrame();
    expect(fake.scrollTop).toBeGreaterThan(0);
    // Because scroll ran BEFORE reading originY and placing (with no React commit), rowA's viewport top equals 95 - 10 = 85 on that very frame
    expect(fake.seenViewportTop(rowA)).toBe(85);
    fireEvent.pointerUp(window, pointer(95));
  });

  it('C5: owner commit between frames uses last frame pointer Y, and pre-threshold release settles smoothly', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32], ['d', 32]]);
    const apiRef = { current: null as HarnessApi | null };
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c', 'd']} apiRef={apiRef} />);

    // 1. Mid-drag commit between frames uses last placed Y (20), not unplaced latest Y (100)
    const rowA = screen.getByTestId('row-a');
    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
    fireEvent.pointerMove(window, pointer(20));
    flushFrame();
    expect(fake.seenLocalTop(rowA)).toBe(10);

    fireEvent.pointerMove(window, pointer(100)); // recorded only; no frame yet
    act(() => apiRef.current!.forceRender());
    expect(fake.seenLocalTop(rowA)).toBe(10);
    fireEvent.keyDown(window, { key: 'Escape' });
    fake.advance(1);

    // 2. Press during settle, hold across a frame, release before threshold -> settles smoothly from held position
    fireEvent.click(screen.getByRole('button', { name: 'top d' }));
    const rowD = screen.getByTestId('row-d');
    fake.advance(0.5);
    expect(fake.seenLocalTop(rowD)).toBe(48);

    fireEvent.pointerDown(screen.getByTestId('handle-d'), pointer(58));
    flushFrame();
    fake.advance(1);
    expect(fake.seenLocalTop(rowD)).toBe(48);

    fireEvent.pointerUp(window, pointer(58));
    expect(fake.stateOf(rowD).active).toBe(true);
    expect(fake.stateOf(rowD).from).toBe(48);
    expect(fake.stateOf(rowD).to).toBe(0);
  });

  it('C6: one drag frame with 50 rows does one geometry pass, and an unchanged frame writes nothing', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `r${i}`);
    fake.heights = new Map(fifty.map(id => [id, 32]));
    fake.clientHeight = 200;
    render(<MotionHarness fake={fake} initial={fifty} scrollable />);

    // Start drag and move into edge scroll zone so scroll + geometry + place run in one frame
    fireEvent.pointerDown(screen.getByTestId('handle-r0'), pointer(10));
    fireEvent.pointerMove(window, pointer(195));
    flushFrame();

    // Next frame in edge zone: count geometry reads -> 1 pass (50 offsetTop, <= 51 offsetHeight)
    fake.resetCounters();
    flushFrame();
    expect(fake.offsetTopReads).toBe(50);
    expect(fake.offsetHeightReads).toBeLessThanOrEqual(51);

    // Move away from edge zone, stabilize one frame, then verify an unchanged frame writes nothing
    fireEvent.pointerMove(window, pointer(100));
    flushFrame();
    fake.resetCounters();
    flushFrame();
    expect(fake.offsetTopReads).toBe(50);
    expect(fake.offsetHeightReads).toBe(50);
    expect(fake.computedStyleReads).toBe(0);
    expect(fake.styleWrites).toBe(0);

    fireEvent.pointerUp(window, pointer(100));
  });

  it('C1: adapts live to row height change, owner movement, and nonzero/wheel scroll during a drag', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32], ['d', 32], ['e', 32], ['f', 32]]);
    fake.ownerTop = 100;
    fake.clientHeight = 100;
    fake.scrollTop = 20; // nonzero starting scroll!
    const onMove = vi.fn();
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c', 'd', 'e', 'f']} scrollable onMoveSpy={onMove} />);

    const rowB = screen.getByTestId('row-b');
    const rowC = screen.getByTestId('row-c');
    // rowB natural offsetTop = 32, viewport top = 100 - 20 + 32 = 112. Grab at clientY = 122 (grabOffset = 10).
    fireEvent.pointerDown(screen.getByTestId('handle-b'), pointer(122));
    fireEvent.pointerMove(window, pointer(130)); // moved +8px -> visual viewport top = 120
    flushFrame();
    expect(fake.seenViewportTop(rowB)).toBe(120);

    // 1. Row B grows from 32px to 50px mid-drag (e.g. detail text arrives)
    fake.heights.set('b', 50);
    act(() => fake.triggerResize());
    flushFrame();
    // Move pointer down so B lands past C (C is at natural offsetTop=82, height=32 -> slot 2)
    fireEvent.pointerMove(window, pointer(170)); // grabPoint 170 => visual viewport top = 160, local top = 80
    flushFrame();
    expect(fake.seenViewportTop(rowB)).toBe(160);
    // C must slide up by -50px (B's NEW height, not stale 32px!)
    expect(fake.targetOffset(rowC)).toBe(-50);

    // 2. Owner (floating window) moves down by 20px mid-drag
    fake.ownerTop = 120;
    fireEvent.pointerMove(window, pointer(170));
    flushFrame();
    // Row B's grab point stays glued to clientY=170 (viewport top = 160)!
    expect(fake.seenViewportTop(rowB)).toBe(160);

    // 3. Wheel scroll increases scrollTop by 30px without a pointer move
    fake.scrollTop = 50;
    fireEvent.scroll(screen.getByTestId('scroller'));
    flushFrame();
    // Row B stays glued to clientY=170 (viewport top = 160)!
    expect(fake.seenViewportTop(rowB)).toBe(160);

    fireEvent.pointerUp(window, pointer(170));
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  it.each(['follow', 'reduce'] as const)('a key move that ends a drag shows the focused row where the move puts it (motion: %s, #4694)', motion => {
    applyMotionPreference(motion);
    const initial = ['a', 'b', 'c', 'd', 'e'];
    fake.heights = new Map(initial.map(id => [id, 64]));
    fake.clientHeight = 128;
    const onMove = vi.fn();
    render(<MotionHarness fake={fake} initial={initial} onMoveSpy={onMove} scrollable />);
    const scroller = screen.getByTestId('scroller');
    const rowC = screen.getByTestId('row-c');
    act(() => { scroller.scrollTop = 64; });
    rowC.scrollIntoView = () => {
      const { top, bottom } = rowC.getBoundingClientRect();
      if (top < 0) scroller.scrollTop += top;
      else if (bottom > 128) scroller.scrollTop += bottom - 128;
    };
    rowC.focus();
    fireEvent.pointerDown(screen.getByTestId('handle-c'), pointer(96));
    fireEvent.pointerMove(window, pointer(40));
    flushFrame();
    expect(fake.targetOffset(rowC)).toBe(-56);
    fireEvent.keyDown(rowC, { key: 'ArrowDown', altKey: true });
    fake.advance(1);
    expect(onMove).toHaveBeenCalledExactlyOnceWith('c', 3);
    expect(document.activeElement).toBe(rowC);
    expect(rowC.getBoundingClientRect()).toMatchObject({ top: 64, bottom: 128 });
  });

  it('C2: re-grabbing during a settle preserves both the grabbed row and untouched siblings without snapping', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32], ['d', 32]]);
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c', 'd']} />);

    // Move 'd' to top: d slides +96->0, a/b/c slide -32->0
    fireEvent.click(screen.getByRole('button', { name: 'top d' }));
    const rowD = screen.getByTestId('row-d');
    const rowA = screen.getByTestId('row-a');
    const rowC = screen.getByTestId('row-c');
    expect(fake.stateOf(rowD).from).toBe(96);
    expect(fake.stateOf(rowC).from).toBe(-32);

    // Advance halfway: d visually at 0+48=48, a at 32-16=16, b at 64-16=48, c at 96-16=80
    fake.advance(0.5);
    const seenCBefore = fake.seenLocalTop(rowC);
    const seenABefore = fake.seenLocalTop(rowA);
    expect(seenCBefore).toBe(80);
    expect(seenABefore).toBe(16);

    // Re-grab 'd' at clientY = 58 (10px below its visual top 48) and drag to 68 (+10px -> visual top 58)
    fireEvent.pointerDown(screen.getByTestId('handle-d'), pointer(58));
    fireEvent.pointerMove(window, pointer(68));
    flushFrame();

    // Grabbed row 'd' is at 58 (no snap to 0!)
    expect(fake.seenLocalTop(rowD)).toBe(58);
    // Untouched sibling 'c' (target still 0) did NOT snap to 96 — it continues smoothly from 80!
    expect(fake.seenLocalTop(rowC)).toBe(seenCBefore);
    expect(fake.stateOf(rowC).active).toBe(true);
    // Displaced sibling 'a' (target changed 0 -> -32) starts from its seen position 16 (offset -16), NOT 0!
    expect(fake.seenLocalTop(rowA)).toBe(seenABefore);
    expect(fake.stateOf(rowA).from).toBe(-16);
    expect(fake.stateOf(rowA).to).toBe(-32);

    fireEvent.pointerUp(window, pointer(68));
  });

  it('C3: explicit move raises the moved row even in a two-row list; outside order change raises no row', () => {
    fake.heights = new Map([['a', 32], ['b', 32]]);
    const apiRef = { current: null as HarnessApi | null };
    render(<MotionHarness fake={fake} initial={['a', 'b']} apiRef={apiRef} />);

    // Move 'a' to bottom via explicit move()
    act(() => apiRef.current!.move('a', 1));
    expect(screen.getByTestId('row-a').style.zIndex).toBe('10');
    expect(screen.getByTestId('row-b').style.zIndex).toBe('');

    fake.advance(1);
    // Move 'a' back to top via explicit move()
    act(() => apiRef.current!.move('a', 0));
    expect(screen.getByTestId('row-a').style.zIndex).toBe('10');
    expect(screen.getByTestId('row-b').style.zIndex).toBe('');

    fake.advance(1);
    // Outside order change (e.g. Undo) raises NO row
    act(() => apiRef.current!.setExternalIds(['b', 'a']));
    expect(screen.getByTestId('row-a').style.zIndex).toBe('');
    expect(screen.getByTestId('row-b').style.zIndex).toBe('');
  });

  it.each(['Escape', 'lostpointercapture', 'blur', 'second-button'] as const)(
    'C4: %s ends drag without committing and returns all rows to target 0',
    reason => {
      fake.heights = new Map([['a', 32], ['b', 48], ['c', 32]]);
      const onMove = vi.fn();
      render(<MotionHarness fake={fake} initial={['a', 'b', 'c']} onMoveSpy={onMove} />);

      fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
      fireEvent.pointerMove(window, pointer(60));
      flushFrame();
      expect(fake.targetOffset(screen.getByTestId('row-a'))).toBe(50);
      expect(fake.targetOffset(screen.getByTestId('row-b'))).toBe(-32);

      if (reason === 'Escape') {
        fireEvent.keyDown(window, { key: 'Escape' });
      } else if (reason === 'lostpointercapture') {
        fireEvent.lostPointerCapture(screen.getByTestId('handle-a'), pointer(60));
      } else if (reason === 'blur') {
        fireEvent.blur(window);
      } else {
        fireEvent.pointerDown(window, pointer(60, { button: 2, buttons: 3, pointerId: 2 }));
      }

      expect(onMove).not.toHaveBeenCalled();
      expect(screen.getByTestId('row-a')).toHaveAttribute('data-dragging', 'false');
      expect(fake.targetOffset(screen.getByTestId('row-a'))).toBe(0);
      expect(fake.targetOffset(screen.getByTestId('row-b'))).toBe(0);
      expect(fake.targetOffset(screen.getByTestId('row-c'))).toBe(0);
      expect(screen.getByTestId('row-a').style.transform).toBe('');
      expect(screen.getByTestId('row-b').style.transform).toBe('');
    },
  );

  it('C4: Escape followed by a row removal during return smoothly rebases surviving rows with zero jump', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32]]);
    const apiRef = { current: null as HarnessApi | null };
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c']} apiRef={apiRef} />);

    // Drag 'a' down to slot 2: a at +64, b at -32, c at -32
    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
    fireEvent.pointerMove(window, pointer(74));
    flushFrame();
    fake.advance(1);

    // Escape starts returning a (+64->0), b (-32->0), c (-32->0)
    fireEvent.keyDown(window, { key: 'Escape' });
    fake.advance(0.5);
    const seenABefore = fake.seenLocalTop(screen.getByTestId('row-a')); // 0 + 32 = 32
    const seenCBefore = fake.seenLocalTop(screen.getByTestId('row-c')); // 64 - 16 = 48

    // Remove 'b' mid-return: ids becomes ['a', 'c'], natural tops a=0, c=32
    act(() => apiRef.current!.setExternalIds(['a', 'c']));
    const rowA = screen.getByTestId('row-a');
    const rowC = screen.getByTestId('row-c');
    expect(fake.seenLocalTop(rowA)).toBe(seenABefore);
    expect(fake.seenLocalTop(rowC)).toBe(seenCBefore);
    expect(fake.targetOffset(rowA)).toBe(0);
    expect(fake.targetOffset(rowC)).toBe(0);
    expect(rowA.style.zIndex).toBe('');
    expect(rowC.style.zIndex).toBe('');
  });

  it('cancels edge scroll on Escape and cleans up cleanly on unmount during drag', () => {
    fake.heights = new Map([['a', 40], ['b', 40], ['c', 40], ['d', 40], ['e', 40], ['f', 40]]);
    fake.clientHeight = 100;
    const onMove = vi.fn();
    const { unmount } = render(<MotionHarness fake={fake} initial={['a', 'b', 'c', 'd', 'e', 'f']} scrollable onMoveSpy={onMove} />);

    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(20));
    fireEvent.pointerMove(window, pointer(95));
    flushFrame();
    flushFrame();
    const scrollAfterTick = fake.scrollTop;
    expect(scrollAfterTick).toBeGreaterThan(0);

    // Escape stops edge scrolling
    fireEvent.keyDown(window, { key: 'Escape' });
    flushFrame();
    flushFrame();
    expect(fake.scrollTop).toBe(scrollAfterTick);
    expect(onMove).not.toHaveBeenCalled();

    // Start another drag and unmount mid-drag -> no throw, no late commit
    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(20));
    fireEvent.pointerMove(window, pointer(95));
    flushFrame();
    unmount();
    flushFrame();
    fireEvent.pointerUp(window, pointer(95));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('snaps immediately when reduced motion is switched on mid-move, while dragged row still follows pointer', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32]]);
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c']} />);

    // Start a smooth move
    fireEvent.click(screen.getByRole('button', { name: 'top c' }));
    const rowC = screen.getByTestId('row-c');
    expect(fake.stateOf(rowC).active).toBe(true);
    fake.advance(0.5);
    expect(fake.visualOffset(rowC)).toBe(32);

    // Switch reduced motion ON mid-move -> snaps immediately to 0!
    act(() => applyMotionPreference('reduce'));
    expect(fake.stateOf(rowC).active).toBe(false);
    expect(fake.visualOffset(rowC)).toBe(0);
    expect(rowC.style.transition).toBe('none');

    // Drag still follows pointer without sliding transitions
    fireEvent.pointerDown(screen.getByTestId('handle-c'), pointer(10));
    fireEvent.pointerMove(window, pointer(50));
    flushFrame();
    expect(fake.targetOffset(rowC)).toBe(40);
    expect(screen.getByTestId('row-a').style.transition).toBe('none');
    expect(fake.targetOffset(screen.getByTestId('row-a'))).toBe(-32);
    fireEvent.pointerUp(window, pointer(50));
  });

  it('C11: same-id commit with changed height before first frame then release settles both resting and settling rows to natural place', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32], ['d', 32]]);
    const apiRef = { current: null as HarnessApi | null };
    const onMove = vi.fn();
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c', 'd']} onMoveSpy={onMove} apiRef={apiRef} />);

    // 1. Resting row 'b' pressed, upper row 'a' grows in a same-id commit before first frame, then released
    fireEvent.pointerDown(screen.getByTestId('handle-b'), pointer(42));
    fake.heights.set('a', 64);
    act(() => apiRef.current!.forceRender());
    fireEvent.pointerUp(window, pointer(42));
    fake.advance(1);
    expect(onMove).not.toHaveBeenCalled();
    for (const id of ['a', 'b', 'c', 'd']) {
      const node = screen.getByTestId(`row-${id}`);
      expect(fake.targetOffset(node)).toBe(0);
      expect(fake.visualOffset(node)).toBe(0);
      expect(node.style.transform).toBe('');
    }

    // 2. Settling row 'd' pressed mid-flight, another row grows in a same-id commit before first frame, then released
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32], ['d', 32]]);
    act(() => apiRef.current!.forceRender());
    fake.advance(1);
    fireEvent.click(screen.getByRole('button', { name: 'top d' }));
    fake.advance(0.5);
    const rowD = screen.getByTestId('row-d');
    expect(fake.seenLocalTop(rowD)).toBe(48);

    onMove.mockClear();
    fireEvent.pointerDown(screen.getByTestId('handle-d'), pointer(58));
    fake.heights.set('a', 64);
    act(() => apiRef.current!.forceRender());
    fireEvent.pointerUp(window, pointer(58));
    fake.advance(1);
    expect(onMove).not.toHaveBeenCalled();
    for (const id of ['d', 'a', 'b', 'c']) {
      const node = screen.getByTestId(`row-${id}`);
      expect(fake.targetOffset(node)).toBe(0);
      expect(fake.visualOffset(node)).toBe(0);
      expect(node.style.transform).toBe('');
    }
  });

  it('C2: a row held before the threshold stays under the pointer while the rows above it shrink, with and without a frame', () => {
    fake.heights = new Map([['a', 32], ['b', 50], ['c', 32]]);
    const apiRef = { current: null as HarnessApi | null };
    const onMove = vi.fn();
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c']} onMoveSpy={onMove} apiRef={apiRef} />);
    const held = screen.getByTestId('row-c');
    expect(fake.seenLocalTop(held)).toBe(82);

    fireEvent.pointerDown(screen.getByTestId('handle-c'), pointer(92));
    fake.heights.set('b', 32);
    act(() => apiRef.current!.forceRender());
    expect(fake.seenLocalTop(held)).toBe(82);
    flushFrame();
    fake.heights.set('a', 20);
    act(() => apiRef.current!.forceRender());
    flushFrame();
    expect(fake.seenLocalTop(held)).toBe(82);

    fireEvent.pointerUp(window, pointer(92));
    fake.advance(1);
    expect(onMove).not.toHaveBeenCalled();
    expect(fake.seenLocalTop(held)).toBe(52);
  });

  it('O2: rows that React puts back into the list continue from where they were seen', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32]]);
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c']} />);
    const a = screen.getByTestId('row-a');

    // Two steps down in a row: the second one starts in the middle of the first.
    fireEvent.keyDown(a, { key: 'ArrowDown', altKey: true });
    fake.advance(0.5);
    expect(fake.seenLocalTop(a)).toBe(16);
    fireEvent.keyDown(a, { key: 'ArrowDown', altKey: true });
    expect(fake.seenLocalTop(a)).toBe(16);
    fake.advance(1);
    expect(fake.seenLocalTop(a)).toBe(64);

    // Dropped while the neighbours are still making room.
    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(74));
    fireEvent.pointerMove(window, pointer(10));
    flushFrame();
    fake.advance(0.5);
    const others = ['b', 'c'].map(id => screen.getByTestId(`row-${id}`));
    const seen = others.map(node => fake.seenLocalTop(node));
    expect(seen).toEqual([16, 48]);
    fireEvent.pointerUp(window, pointer(10));
    expect(others.map(node => fake.seenLocalTop(node))).toEqual(seen);
    fake.advance(1);
    expect(others.map(node => fake.seenLocalTop(node))).toEqual([32, 64]);
  });

  describe('O2: a new order starts from where the rows are seen when it is drawn', () => {
    const start = (declineMove: boolean) => {
      fake.heights = new Map([['a', 32], ['b', 32], ['c', 32]]);
      const apiRef = { current: null as HarnessApi | null };
      const onMove = vi.fn();
      render(<MotionHarness fake={fake} initial={['a', 'b', 'c']} apiRef={apiRef} onMoveSpy={onMove} declineMove={declineMove} />);
      act(() => apiRef.current!.setExternalIds(['b', 'a', 'c']));
      fake.advance(0.25);
      const a = screen.getByTestId('row-a');
      expect(fake.seenLocalTop(a)).toBe(8);
      return { api: apiRef.current!, a, onMove };
    };

    it('the owner answers a move later, with or without a commit in between', () => {
      for (const between of [false, true]) {
        const { api, a, onMove } = start(true);
        act(() => api.move('a', 2));
        expect(onMove).toHaveBeenCalledWith('a', 2);
        if (between) act(() => api.forceRender());
        fake.advance(0.75);
        act(() => api.setExternalIds(['b', 'c', 'a']));
        expect(fake.seenLocalTop(a)).toBe(24);
        fake.advance(1);
        expect(fake.seenLocalTop(a)).toBe(64);
        cleanup();
      }
    });

    it('a declined move leaves nothing behind for a later commit', () => {
      const { api, a } = start(true);
      act(() => api.move('a', 2));
      fake.advance(1);
      fake.heights.set('b', 64);
      act(() => api.forceRender());
      // Row b grew, so row a starts from the 32 px where it stood; the declined move saw it at 8.
      expect(fake.seenLocalTop(a)).toBe(32);
    });

    it('a row that is put back with the same place keeps its slide', () => {
      const { api, a } = start(false);
      act(() => { api.move('c', 0); api.move('b', 2); });
      expect(screen.getByTestId('list').textContent).toMatch(/c.*a.*b/);
      expect(fake.seenLocalTop(a)).toBe(8);
      fake.advance(1);
      expect(fake.seenLocalTop(a)).toBe(32);
    });
  });

  it('C9: same-id commit with changed height after last frame keeps the shown non-original slot for drop', () => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32], ['d', 32]]);
    const apiRef = { current: null as HarnessApi | null };
    const onMove = vi.fn();
    render(<MotionHarness fake={fake} initial={['a', 'b', 'c', 'd']} onMoveSpy={onMove} apiRef={apiRef} />);

    // Drag 'a' into slot 1 (past 'b' midpoint): last frame shows slot 1 and shifts 'b' up by -32
    fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
    fireEvent.pointerMove(window, pointer(42));
    flushFrame();
    expect(fake.targetOffset(screen.getByTestId('row-b'))).toBe(-32);

    // Grow 'b' to 100px in a same-id commit with NO intervening drag frame, then release
    fake.heights.set('b', 100);
    act(() => apiRef.current!.forceRender());
    fireEvent.pointerUp(window, pointer(42));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith('a', 1);
    fake.advance(1);
    for (const id of ['b', 'a', 'c', 'd']) {
      const node = screen.getByTestId(`row-${id}`);
      expect(fake.targetOffset(node)).toBe(0);
      expect(fake.visualOffset(node)).toBe(0);
    }
  });

  it.each([
    'release-pre-frame',
    'Escape',
    'blur',
    'pointercancel',
    'lostpointercapture',
    'second-button',
    'cancel',
    'changed-ids',
    'declined-drop',
  ] as const)('C11/C9: %s after a height-changing commit ends with every row at its natural place', exit => {
    fake.heights = new Map([['a', 32], ['b', 32], ['c', 32], ['d', 32]]);
    const apiRef = { current: null as HarnessApi | null };
    const onMove = vi.fn();
    const isPreFrame = exit === 'release-pre-frame';
    render(
      <MotionHarness
        fake={fake}
        initial={['a', 'b', 'c', 'd']}
        onMoveSpy={onMove}
        declineMove={exit === 'declined-drop'}
        apiRef={apiRef}
      />,
    );

    if (isPreFrame) {
      fireEvent.pointerDown(screen.getByTestId('handle-b'), pointer(42));
      fake.heights.set('a', 64);
      act(() => apiRef.current!.forceRender());
      fireEvent.pointerUp(window, pointer(42));
    } else {
      fireEvent.pointerDown(screen.getByTestId('handle-a'), pointer(10));
      fireEvent.pointerMove(window, pointer(42));
      flushFrame();
      fake.heights.set('b', 100);
      act(() => apiRef.current!.forceRender());

      if (exit === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
      else if (exit === 'blur') fireEvent.blur(window);
      else if (exit === 'pointercancel') fireEvent.pointerCancel(window, pointer(42));
      else if (exit === 'lostpointercapture') fireEvent.lostPointerCapture(screen.getByTestId('handle-a'), pointer(42));
      else if (exit === 'second-button') fireEvent.pointerDown(window, pointer(42, { button: 2, buttons: 3, pointerId: 2 }));
      else if (exit === 'cancel') act(() => apiRef.current!.cancel());
      else if (exit === 'changed-ids') act(() => apiRef.current!.setExternalIds(['a', 'b', 'c']));
      else if (exit === 'declined-drop') fireEvent.pointerUp(window, pointer(42));
    }

    fake.advance(1);
    const remaining = exit === 'changed-ids' ? ['a', 'b', 'c'] : ['a', 'b', 'c', 'd'];
    if (exit === 'declined-drop') expect(onMove).toHaveBeenCalledWith('a', 1);
    else expect(onMove).not.toHaveBeenCalled();
    for (const id of remaining) {
      const node = screen.getByTestId(`row-${id}`);
      expect(fake.targetOffset(node)).toBe(0);
      expect(fake.visualOffset(node)).toBe(0);
      expect(node.style.transform).toBe('');
    }
  });

  it('property: random sequences preserve target invariants and never jump visible rows on the frame of a change', () => {
    type Action =
      | { kind: 'press'; index: number; grabRatio: number }
      | { kind: 'move'; deltaY: number }
      | { kind: 'scroll'; scrollTop: number }
      | { kind: 'resize'; index: number; height: number }
      | { kind: 'commit'; index: number; height: number }
      | { kind: 'escape' }
      | { kind: 'drop' }
      | { kind: 'explicitMove'; from: number; to: number }
      | { kind: 'externalShuffle'; seed: number }
      | { kind: 'add' }
      | { kind: 'remove'; index: number }
      | { kind: 'advance'; progress: number };

    const actionArb: fc.Arbitrary<Action> = fc.oneof(
      fc.record({ kind: fc.constant('press' as const), index: fc.integer({ min: 0, max: 6 }), grabRatio: fc.double({ min: 0.1, max: 0.9, noNaN: true }) }),
      fc.record({ kind: fc.constant('move' as const), deltaY: fc.integer({ min: -120, max: 120 }) }),
      fc.record({ kind: fc.constant('scroll' as const), scrollTop: fc.integer({ min: 0, max: 120 }) }),
      fc.record({ kind: fc.constant('resize' as const), index: fc.integer({ min: 0, max: 6 }), height: fc.integer({ min: 24, max: 72 }) }),
      fc.record({ kind: fc.constant('commit' as const), index: fc.integer({ min: 0, max: 6 }), height: fc.integer({ min: 24, max: 96 }) }),
      fc.constant({ kind: 'escape' as const }),
      fc.constant({ kind: 'drop' as const }),
      fc.record({ kind: fc.constant('explicitMove' as const), from: fc.integer({ min: 0, max: 6 }), to: fc.integer({ min: 0, max: 6 }) }),
      fc.record({ kind: fc.constant('externalShuffle' as const), seed: fc.integer({ min: 0, max: 1000 }) }),
      fc.constant({ kind: 'add' as const }),
      fc.record({ kind: fc.constant('remove' as const), index: fc.integer({ min: 0, max: 6 }) }),
      fc.record({ kind: fc.constant('advance' as const), progress: fc.constantFrom(0.25, 0.5, 1) }),
    );

    fc.assert(
      fc.property(fc.array(actionArb, { minLength: 5, maxLength: 25 }), actions => {
        cleanup();
        fake.dispose();
        fake = new LayoutFake({ r0: 32, r1: 44, r2: 36, r3: 52 });
        fake.clientHeight = 120;
        const apiRef = { current: null as HarnessApi | null };
        const onMove = vi.fn();
        render(<MotionHarness fake={fake} initial={['r0', 'r1', 'r2', 'r3']} scrollable onMoveSpy={onMove} apiRef={apiRef} />);

        let nextId = 4;
        let drag: {
          id: string;
          startIndex: number;
          slot: number;
          startY: number;
          latestY: number;
          poseY: number;
          grabOffset: number;
          started: boolean;
          placed: boolean;
        } | null = null;

        const currentIds = () => fake.liveRows().map(r => r.id);
        const snapshotSeen = () => {
          const map = new Map<string, number>();
          for (const id of currentIds()) {
            const node = screen.queryByTestId(`row-${id}`);
            if (node) map.set(id, fake.seenLocalTop(node));
          }
          return map;
        };
        const recordFrame = () => {
          if (!drag) return;
          if (!drag.started && Math.abs(drag.latestY - drag.startY) > 4) drag.started = true;
          drag.placed = true;
          if (drag.started) {
            drag.poseY = drag.latestY;
            const rows = fake.liveRows();
            const held = rows.find(r => r.id === drag!.id);
            if (held) {
              const originY = fake.ownerTop - fake.scrollTop;
              drag.slot = pickReorderSlot(rows, drag.id, (drag.poseY - originY - drag.grabOffset) - held.top);
            }
          }
        };

        for (const action of actions) {
          const ids = currentIds();
          const beforeSeen = snapshotSeen();

          if (action.kind === 'advance') {
            fake.advance(action.progress);
            continue;
          }

          if (action.kind === 'press' && !drag && ids.length > 0) {
            const startIndex = action.index % ids.length;
            const id = ids[startIndex]!;
            const row = screen.getByTestId(`row-${id}`);
            const h = fake.heights.get(id) ?? 32;
            const grabOffset = Math.round(h * action.grabRatio);
            const clientY = fake.seenViewportTop(row) + grabOffset;
            fireEvent.pointerDown(screen.getByTestId(`handle-${id}`), pointer(clientY));
            drag = { id, startIndex, slot: startIndex, startY: clientY, latestY: clientY, poseY: clientY, grabOffset, started: false, placed: false };
          } else if (action.kind === 'move' && drag) {
            const nextY = drag.latestY + action.deltaY;
            drag.latestY = nextY;
            fireEvent.pointerMove(window, pointer(nextY));
            flushFrame();
            recordFrame();
          } else if (action.kind === 'scroll') {
            const scroller = screen.getByTestId('scroller');
            scroller.scrollTop = action.scrollTop;
            fireEvent.scroll(scroller);
            flushFrame();
            recordFrame();
          } else if (action.kind === 'resize' && ids.length > 0) {
            const id = ids[action.index % ids.length]!;
            fake.heights.set(id, action.height);
            act(() => fake.triggerResize());
            flushFrame();
            recordFrame();
          } else if (action.kind === 'commit' && ids.length > 0) {
            const id = ids[action.index % ids.length]!;
            fake.heights.set(id, action.height);
            act(() => apiRef.current!.forceRender());
            if (drag) drag.placed = true;
          } else if (action.kind === 'escape' && drag) {
            fireEvent.keyDown(window, { key: 'Escape' });
            drag = null;
          } else if (action.kind === 'drop' && drag) {
            const prevCalls = onMove.mock.calls.length;
            const expectedDrop = drag.started && drag.slot !== drag.startIndex ? [drag.id, drag.slot] : null;
            fireEvent.pointerUp(window, pointer(drag.latestY));
            if (expectedDrop) {
              expect(onMove.mock.calls.length).toBe(prevCalls + 1);
              expect(onMove.mock.calls[prevCalls]).toEqual(expectedDrop);
            } else {
              expect(onMove.mock.calls.length).toBe(prevCalls);
            }
            drag = null;
          } else if (action.kind === 'explicitMove' && !drag && ids.length >= 2) {
            const from = action.from % ids.length;
            const to = action.to % ids.length;
            act(() => apiRef.current!.move(ids[from]!, to));
          } else if (action.kind === 'externalShuffle' && ids.length >= 2) {
            const next = ids.slice();
            const a = action.seed % next.length;
            const b = (action.seed + 1) % next.length;
            [next[a], next[b]] = [next[b]!, next[a]!];
            act(() => apiRef.current!.setExternalIds(next));
            if (drag) drag = null;
          } else if (action.kind === 'add' && ids.length < 7) {
            const newId = `r${nextId++}`;
            fake.heights.set(newId, 32);
            act(() => apiRef.current!.setExternalIds([...ids, newId]));
            if (drag) drag = null;
          } else if (action.kind === 'remove' && ids.length > 1) {
            const idx = action.index % ids.length;
            const next = ids.filter((_, i) => i !== idx);
            act(() => apiRef.current!.setExternalIds(next));
            if (drag) drag = null;
          } else {
            continue;
          }

          // Check invariants after step
          const liveRows = fake.liveRows();
          if (drag?.placed) {
            const draggedRow = liveRows.find(r => r.id === drag!.id);
            expect(draggedRow).toBeDefined();
            const originY = fake.ownerTop - fake.scrollTop;
            const pointerOffset = (drag.poseY - originY - drag.grabOffset) - draggedRow!.top;
            // Before the lift the row stays exactly where the press found it; the list bounds hold only a lifted row.
            const heldOffset = drag.started ? clampReorderOffset(liveRows, drag.id, pointerOffset) : pointerOffset;
            const expectedOffsets = computeReorderOffsets(liveRows, drag.id, drag.slot, heldOffset);
            for (const r of liveRows) {
              const node = screen.getByTestId(`row-${r.id}`);
              expect(fake.targetOffset(node)).toBeCloseTo(expectedOffsets.get(r.id) ?? 0, 1);
            }
          } else {
            for (const r of liveRows) {
              const node = screen.getByTestId(`row-${r.id}`);
              expect(fake.targetOffset(node)).toBe(0);
            }
          }

          // No surviving non-dragged row jumps on the frame of a change (including resize/commit during drag)
          if (action.kind !== 'resize' || drag) {
            for (const r of liveRows) {
              if (drag && r.id === drag.id) continue;
              const prev = beforeSeen.get(r.id);
              if (prev === undefined) continue;
              const node = screen.getByTestId(`row-${r.id}`);
              expect(Math.abs(fake.seenLocalTop(node) - prev)).toBeLessThanOrEqual(0.5);
            }
          }
        }

        // End any remaining press and verify every offset settles to 0
        if (drag) {
          fireEvent.pointerUp(window, pointer(drag.latestY));
          drag = null;
        }
        fake.advance(1);
        for (const r of fake.liveRows()) {
          const node = screen.getByTestId(`row-${r.id}`);
          expect(fake.targetOffset(node)).toBe(0);
          expect(fake.visualOffset(node)).toBe(0);
        }
      }),
      { numRuns: 40 },
    );
  });

  it('property: a new order keeps the focused row in sight if it was, or if a key moved it, and otherwise leaves the scroll alone (#4694)', () => {
    type Step =
      | { kind: 'focus' | 'key' | 'remove'; at: number; down: boolean }
      | { kind: 'press' | 'move'; at: number; by: number }
      | { kind: 'scroll'; to: number }
      | { kind: 'order'; order: number[] }
      | { kind: 'height'; at: number; height: number }
      | { kind: 'advance'; progress: number };
    const at = fc.nat(5);
    const step: fc.Arbitrary<Step> = fc.oneof(
      fc.record({ kind: fc.constantFrom('focus' as const, 'key' as const, 'key' as const, 'remove' as const), at, down: fc.boolean() }),
      fc.record({ kind: fc.constantFrom('press' as const, 'move' as const), at, by: fc.integer({ min: -90, max: 90 }) }),
      fc.record({ kind: fc.constant('scroll' as const), to: fc.nat(260) }),
      fc.record({ kind: fc.constant('order' as const), order: fc.shuffledSubarray([0, 1, 2, 3, 4, 5], { minLength: 6 }) }),
      fc.record({ kind: fc.constant('height' as const), at, height: fc.integer({ min: 24, max: 96 }) }),
      fc.record({ kind: fc.constant('advance' as const), progress: fc.constantFrom(0.25, 0.5, 1) }),
    );
    let kept = 0;
    let left = 0;
    fc.assert(fc.property(fc.array(step, { minLength: 8, maxLength: 30 }), fc.constantFrom('follow' as const, 'reduce' as const), (steps, motion) => {
      cleanup();
      fake.dispose();
      applyMotionPreference(motion);
      fake = new LayoutFake({ r0: 32, r1: 44, r2: 80, r3: 52, r4: 32, r5: 64 });
      fake.clientHeight = 100;
      const apiRef = { current: null as HarnessApi | null };
      render(<MotionHarness fake={fake} initial={['r0', 'r1', 'r2', 'r3', 'r4', 'r5']} scrollable apiRef={apiRef} />);
      const scroller = screen.getByTestId('scroller');
      for (const row of screen.getAllByTestId(/^row-/)) {
        row.scrollIntoView = () => {
          const { top, bottom } = row.getBoundingClientRect();
          if (top < 0) scroller.scrollTop += top;
          else if (bottom > 100) scroller.scrollTop += bottom - 100;
        };
      }
      let pressedAt: number | null = null;
      const ids = () => fake.liveRows().map(row => row.id);
      /** Where the focused row comes to rest in the area: its place in the list and, in a drag, the place the drag gives it. */
      const focusedAtRest = () => {
        const row = fake.liveRows().find(({ id }) => document.activeElement === screen.getByTestId(`row-${id}`));
        if (!row) return null;
        const top = row.top + fake.targetOffset(screen.getByTestId(`row-${row.id}`)) - fake.scrollTop;
        return { id: row.id, top, bottom: top + row.height };
      };
      for (const action of steps) {
        const order = ids();
        const id = 'at' in action ? order[action.at % order.length]! : '';
        const before = focusedAtRest();
        const scrollBefore = fake.scrollTop;
        const inSight = before !== null && Math.min(before.bottom, 100) - Math.max(before.top, 0) > 1;
        if (action.kind === 'advance') fake.advance(action.progress);
        else if (action.kind === 'focus') screen.getByTestId(`row-${id}`).focus();
        else if (action.kind === 'scroll') scroller.scrollTop = action.to;
        else if (action.kind === 'height') { fake.heights.set(id, action.height); act(() => apiRef.current!.forceRender()); }
        else if (action.kind === 'press' && pressedAt === null) {
          const held = action.by > 0 && before ? before.id : id; // Often the focused row itself.
          pressedAt = fake.seenViewportTop(screen.getByTestId(`row-${held}`)) + 10;
          fireEvent.pointerDown(screen.getByTestId(`handle-${held}`), pointer(pressedAt));
        } else if (action.kind === 'move' && pressedAt !== null) {
          fireEvent.pointerMove(window, pointer(pressedAt += action.by));
          flushFrame();
        } else if (action.kind === 'order') act(() => apiRef.current!.setExternalIds(action.order.map(index => `r${index}`).filter(each => order.includes(each))));
        else if (action.kind === 'remove' && order.length > 2) act(() => apiRef.current!.setExternalIds(order.filter(each => each !== id)));
        else if (action.kind === 'key' && before) fireEvent.keyDown(screen.getByTestId(`row-${before.id}`), { key: action.down ? 'ArrowDown' : 'ArrowUp', altKey: true });
        scroller.scrollTop = fake.scrollTop; // A browser brings the scroll back into a list that got shorter.
        if (ids().join() === order.join()) continue;
        pressedAt = null; // A new order ends a drag.
        const after = focusedAtRest();
        if (!before || !after) continue;
        if (inSight || action.kind === 'key') {
          kept++;
          expect(after.top).toBeGreaterThanOrEqual(0);
          expect(after.bottom).toBeLessThanOrEqual(100);
        } else {
          left++;
          expect(fake.scrollTop).toBe(Math.min(scrollBefore, scroller.scrollHeight - 100));
        }
      }
    }), { numRuns: 250 });
    expect(Math.min(kept, left)).toBeGreaterThan(8);
  });
});
