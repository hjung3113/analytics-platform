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

  function Harness() {
    const view = useTimelineView();
    capturedView = view;
    const [range, setRange] = useState<AxisRange | null>(options.initialRange ?? null);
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
  return { rendered, root, dataCanvas, onRangeChange, onRangeSettle, view: () => capturedView! };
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

  it.each(['its release', 'focus leaving the timeline'] as const)('a held Shift+arrow previews each step and settles once at %s', end => {
    const { root, onRangeChange, onRangeSettle } = renderControlled();
    for (let step = 0; step < 4; step++) fireEvent.keyDown(root, { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, repeat: step > 0 });
    expect(onRangeChange).toHaveBeenCalledTimes(4);
    expect(onRangeSettle).not.toHaveBeenCalled();
    const last = onRangeChange.mock.lastCall![0];
    if (end === 'its release') fireEvent.keyUp(root, { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true });
    else fireEvent.blur(root, { relatedTarget: document.body });
    fireEvent.keyUp(root, { key: 'Shift', code: 'ShiftLeft' });
    expect(onRangeSettle.mock.calls).toEqual([[last]]);
  });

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
    act(() => { expect(v.undo?.()).toBe(true); });
    expect(v.get().time).toBeNull();
  });

  it('returns false when no timeline is mounted', () => {
    const view = new TimelineViewStore();
    expect(view.showRange([100 * S, 200 * S])).toBe(false);
  });
});
