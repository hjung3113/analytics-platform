import { useState } from 'react';
import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { itemAt } from '../../itemAt';
import { Timeline, type TimelineProps } from '../Timeline';
import { TimelineViewStore, useTimelineView, type TimelineView } from '../timeline/timelineView';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import type { AxisRange } from '../useRangeBrush';
import { recordingContext, type Op } from './laneTimelineLod.helpers';

const logs = new Map<HTMLCanvasElement, Op[]>();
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
  logs.clear();
  counter = 0;
  queue = new Map();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    queue.set(++counter, run);
    return counter;
  });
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
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (!logs.has(this)) logs.set(this, []);
    const log = logs.get(this)!;
    return new Proxy(recordingContext(log) as object, {
      get: (target, key) => {
        if (key === 'measureText') return (value: string) => ({ width: value.length * 8 });
        if (key === 'fillText' || key === 'strokeRect' || key === 'fillRect' || key === 'putImageData') {
          return (...args: unknown[]) => { log.push([key, ...args] as Op); };
        }
        return Reflect.get(target, key) as unknown;
      },
    }) as never;
  } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const S = 1000;
const GUTTER = 176;
const baseChunk: TimelineChunk = {
  key: 'k',
  from: 0,
  to: 424 * S,
  carried: 0,
  start: Float64Array.of(40 * S, 150 * S),
  end: Float64Array.of(80 * S, 220 * S),
  barId: i => itemAt(['a', 'b'], i),
};
const baseData: TimelineData = { revision: 'one', domain: [0, 424 * S], chunks: [baseChunk] };
const baseRows: TimelineRows = {
  rows: [{ id: 'r0', label: 'Row 0' }, { id: 'r1', label: 'Row 1' }],
  placements: new Map([['k', { row: Uint32Array.of(0, 1) }]]),
};
const paint: TimelinePaint = {
  palette: [{ label: 'Run', colorToken: 'chart-blue', emphasis: false }],
  colorOf: new Map([['k', Uint8Array.of(0, 0)]]),
};

function renderControlled(options: { initialRange?: AxisRange | null; rangeSnap?: 'bars' } = {}) {
  const onRangeChange = vi.fn<(range: AxisRange | null) => void>();
  const onRangeSettle = vi.fn<(range: AxisRange | null) => void>();
  let capturedView: TimelineView | null = null;
  let shownRange: AxisRange | null = null;
  let give: (range: AxisRange | null) => void = () => {};

  function Harness() {
    const view = useTimelineView();
    capturedView = view;
    const [range, setRange] = useState<AxisRange | null>(options.initialRange ?? null);
    shownRange = range; give = setRange;
    const props: TimelineProps = {
      ariaLabel: 'Settle timeline',
      data: baseData,
      rows: baseRows,
      paint,
      height: 200,
      view,
      range,
      rangeSnap: options.rangeSnap,
      onRangeChange: next => { onRangeChange(next); setRange(next); },
      onRangeSettle,
    };
    return <Timeline {...props} />;
  }

  const rendered = render(<I18nProvider><Harness /></I18nProvider>);
  const canvases = rendered.container.querySelectorAll('canvas');
  const dataCanvas = canvases[1]!;
  vi.spyOn(dataCanvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 176));
  const scroll = rendered.container.querySelector<HTMLDivElement>('div.overflow-y-auto')!;
  Object.defineProperty(scroll, 'clientWidth', { configurable: true, value: 600 });
  Object.defineProperty(scroll, 'offsetWidth', { configurable: true, value: 600 });
  vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 176));
  flush();
  const root = rendered.container.querySelector<HTMLElement>('section[role="region"][tabindex="0"]')!;
  return { rendered, root, dataCanvas, onRangeChange, onRangeSettle, view: () => capturedView!, range: () => shownRange, setRange: (next: AxisRange | null) => give(next) };
}

describe('Timeline onRangeSettle', () => {
  it('calls onRangeSettle once on drag release, never during move', () => {
    const { dataCanvas, onRangeChange, onRangeSettle } = renderControlled();
    act(() => {
      dataCanvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: GUTTER + 50, clientY: 12, button: 0, buttons: 1, pointerId: 1, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: GUTTER + 100, clientY: 12, buttons: 1, pointerId: 1, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: GUTTER + 140, clientY: 12, buttons: 1, pointerId: 1, bubbles: true }));
    });
    expect(onRangeChange.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(onRangeSettle).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: GUTTER + 140, clientY: 12, button: 0, buttons: 0, pointerId: 1, bubbles: true }));
    });
    expect(onRangeSettle).toHaveBeenCalledTimes(1);
    expect(onRangeSettle).toHaveBeenLastCalledWith([50 * S, 140 * S]);
  });

  it.each(['Escape', 'lostpointercapture', 'blur'] as const)(
    'does not call onRangeSettle when a drag is cancelled by %s, and restores the earlier range via onRangeChange',
    cause => {
      const initial: AxisRange = [10 * S, 20 * S];
      const { root, dataCanvas, onRangeChange, onRangeSettle } = renderControlled({ initialRange: initial });
      act(() => {
        dataCanvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: GUTTER + 50, clientY: 12, button: 0, buttons: 1, pointerId: 1, bubbles: true }));
        window.dispatchEvent(new PointerEvent('pointermove', { clientX: GUTTER + 120, clientY: 12, buttons: 1, pointerId: 1, bubbles: true }));
      });
      expect(onRangeSettle).not.toHaveBeenCalled();

      act(() => {
        if (cause === 'Escape') fireEvent.keyDown(root, { key: 'Escape', code: 'Escape' });
        else if (cause === 'lostpointercapture') window.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1, bubbles: true }));
        else window.dispatchEvent(new Event('blur'));
      });
      expect(onRangeSettle).not.toHaveBeenCalled();
      expect(onRangeChange).toHaveBeenLastCalledWith(initial);
    },
  );

  const shift = (on: Element | Window, type: 'keyDown' | 'keyUp', code: string, more = {}) =>
    fireEvent[type](on, { key: code, code, shiftKey: true, ...more });
  const pointer = (type: string, x: number, on: Element | Window = window) => act(() => {
    on.dispatchEvent(new PointerEvent(type, { clientX: GUTTER + x, clientY: 12, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, bubbles: true }));
  });

  it('a held Shift+arrow previews each step and settles once, when that key is let go', () => {
    const { root, onRangeChange, onRangeSettle } = renderControlled();
    for (let step = 0; step < 4; step++) shift(root, 'keyDown', 'ArrowRight', { repeat: step > 0 });
    expect(onRangeChange).toHaveBeenCalledTimes(4);
    shift(root, 'keyUp', 'KeyQ');
    shift(root, 'keyUp', 'ShiftLeft');
    expect(onRangeSettle).not.toHaveBeenCalled();
    const last = onRangeChange.mock.lastCall![0];
    shift(root, 'keyUp', 'ArrowRight');
    expect(onRangeSettle.mock.calls).toEqual([[last]]);
  });

  it.each(['Escape', 'focus leaving', 'window blur', 'a press'] as const)('%s gives back the range from before a held key', end => {
    const initial: AxisRange = [10 * S, 20 * S];
    const { root, dataCanvas, onRangeChange, onRangeSettle } = renderControlled({ initialRange: initial });
    act(() => root.focus());
    shift(root, 'keyDown', 'ArrowRight');
    expect(onRangeChange).toHaveBeenCalledTimes(1);
    if (end === 'Escape') fireEvent.keyDown(root, { key: 'Escape', code: 'Escape' });
    else if (end === 'focus leaving') act(() => root.blur());
    else if (end === 'window blur') fireEvent.blur(window);
    else pointer('pointerdown', 50, dataCanvas);
    shift(root, 'keyDown', 'ArrowRight', { repeat: true });
    shift(root, 'keyUp', 'ArrowRight');
    expect(onRangeChange.mock.calls.slice(1)).toEqual([[initial]]);
    expect(onRangeSettle).not.toHaveBeenCalled();
  });

  it('a key pressed during a drag changes and settles nothing', () => {
    const { root, dataCanvas, onRangeChange, onRangeSettle } = renderControlled();
    pointer('pointerdown', 50, dataCanvas);
    pointer('pointermove', 100);
    shift(root, 'keyDown', 'ArrowRight');
    shift(root, 'keyUp', 'ArrowRight');
    expect(onRangeChange.mock.calls).toEqual([[[50 * S, 100 * S]]]);
    expect(onRangeSettle).not.toHaveBeenCalled();
    pointer('pointermove', 140);
    pointer('pointerup', 140);
    expect(onRangeSettle.mock.calls).toEqual([[[50 * S, 140 * S]]]);
  });

  it.each((['drag', 'key'] as const).flatMap(hand => (['release', 'Escape'] as const).map(end => [hand, end] as const)))(
    'a range from elsewhere ends a %s: its later moves and %s do nothing', (hand, end) => {
      const { root, dataCanvas, onRangeChange, onRangeSettle, setRange, range } = renderControlled({ initialRange: [10 * S, 20 * S] });
      const go = (first: boolean) => {
        if (hand === 'key') shift(root, 'keyDown', 'ArrowRight', { repeat: !first });
        else { if (first) pointer('pointerdown', 50, dataCanvas); pointer('pointermove', first ? 100 : 120); }
      };
      go(true);
      expect(onRangeChange).toHaveBeenCalledTimes(1);
      act(() => setRange([200 * S, 300 * S]));
      go(false);
      if (end === 'Escape') fireEvent.keyDown(root, { key: 'Escape', code: 'Escape' });
      if (hand === 'key') shift(root, 'keyUp', 'ArrowRight'); else pointer('pointerup', 120);
      expect(range()).toEqual([200 * S, 300 * S]);
      expect(onRangeChange).toHaveBeenCalledTimes(1);
      expect(onRangeSettle).not.toHaveBeenCalled();
    },
  );

  it('a step that changes nothing settles nothing', () => {
    const { root, onRangeSettle } = renderControlled({ initialRange: [0, 424 * S] });
    fireEvent.keyDown(root, { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true });
    fireEvent.keyUp(root, { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true });
    expect(onRangeSettle).not.toHaveBeenCalled();
  });

  it('calls onRangeSettle(null) once when the summary clear button clears the range', () => {
    const { rendered, onRangeSettle } = renderControlled({ initialRange: [40 * S, 80 * S] });
    const clearButton = rendered.getByRole('button', { name: /구간 지우기|Clear range/i });
    act(() => { fireEvent.click(clearButton); });
    expect(onRangeSettle).toHaveBeenCalledTimes(1);
    expect(onRangeSettle).toHaveBeenCalledWith(null);
  });
});

describe('TimelineView.showRange', () => {
  it('fits the view to the given range with 5% padding and records a person undo step', () => {
    const { view } = renderControlled();
    const v = view();
    expect(v.get().time).toBeNull();
    let shown = false;
    act(() => { shown = v.showRange?.([100 * S, 200 * S]) ?? false; });
    expect(shown).toBe(true);
    expect(v.get().time).toEqual([95 * S, 205 * S]);
    act(() => { shown = v.showRange?.([100 * S, 200 * S]) ?? true; });
    expect(shown).toBe(false);
    act(() => { expect(v.undo?.()).toBe(true); });
    expect(v.get().time).toBeNull();
  });

  it('returns false when no timeline is mounted', () => {
    const view = new TimelineViewStore();
    expect(view.showRange([100 * S, 200 * S])).toBe(false);
  });
});
