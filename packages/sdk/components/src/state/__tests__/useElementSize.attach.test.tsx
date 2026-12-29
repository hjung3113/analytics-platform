import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useElementSize } from '../useElementSize';

// #4426: a chart host's size is read as it attaches. That reading belongs to the attached element and to the current measurement.
let heights: Record<string, number> = {};
let observers: { callback: ResizeObserverCallback; target: Element | null }[] = [];
beforeEach(() => {
  heights = { a: 480, b: 420 };
  observers = [];
  vi.stubGlobal('ResizeObserver', class {
    private entry: { callback: ResizeObserverCallback; target: Element | null };
    constructor(callback: ResizeObserverCallback) { this.entry = { callback, target: null }; observers.push(this.entry); }
    observe(target: Element) { this.entry.target = target; }
    disconnect() { observers = observers.filter(item => item !== this.entry); }
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { width: 900, height: heights[this.id] ?? 0 } as DOMRect;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const deliver = () => act(() => {
  for (const { callback, target } of observers.slice()) callback([{ target, contentRect: target!.getBoundingClientRect() } as ResizeObserverEntry], {} as ResizeObserver);
});

/** Every height the hook gave for a host, in render order. */
let seen: string[] = [];
function Host({ id, enabled = true }: { id: string; enabled?: boolean }) {
  const { ref, height } = useElementSize(enabled, false, true);
  seen.push(`${id}:${height}`);
  return <div key={id} id={id} ref={ref} data-testid="host" data-height={String(height)} />;
}
const shown = () => screen.getByTestId('host').dataset.height;

it('gives the size of the host that is attached now, not of the one it replaced', () => {
  const { rerender } = render(<Host id="a" />);
  expect(shown()).toBe('480');
  deliver();
  rerender(<Host id="b" />);
  expect(shown()).toBe('420');
  deliver();
  expect(shown()).toBe('420');
});

it('reads the host again when measuring is turned back on', () => {
  seen = [];
  const { rerender } = render(<Host id="b" />);
  deliver();
  rerender(<Host id="b" enabled={false} />);
  expect(shown()).toBe('null');
  heights.b = 380;
  seen = [];
  rerender(<Host id="b" />);
  expect(shown()).toBe('380');
  expect(seen).not.toContain('b:420');
});

it('gives no size for a host that has no box yet', () => {
  heights.a = 0;
  render(<Host id="a" />);
  expect(shown()).toBe('null');
});
