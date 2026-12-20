import { act, cleanup, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeDockPanelGeometry } from '../panelGeometry';
import { group, installResizeObserver, mountDock, resetMounts, row } from './harness';
import { drawnBounds } from './drawnBounds';

// #1173: the engine draws every panel in an overlay that dockview moves and sizes from the group's DOM box, and it re-reads that box only when the
// group is laid out. After a window-less relayout (maximizing a board pane) the nested layout learns its new width a frame before the DOM column
// above it grows, so the overlay kept the old box (a chart 475 px wide in a 1298 px workspace) until the next window resize.
const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => { resetMounts(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** Animation frames are queued and run by hand, so "the mount frames are done" is a fact of the queue, not of elapsed time. */
const frames: FrameRequestCallback[] = [];
const drainFrames = () => {
  act(() => { for (let round = 0; frames.length > 0; round++) { if (round > 1000) throw new Error('animation frames never settled'); frames.shift()!(performance.now()); } });
};
beforeEach(() => {
  frames.length = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('DockLayout overlay after the group box grows without a layout (#1173)', () => {
  it('moves the panel overlay to the group\'s new box when only the group element resizes', async () => {
    mountDock({ layout: row([100, 0], group(['a'])), ids: ['a'], mergeChartHead: true });
    await screen.findAllByRole('tab');
    const content = screen.getByTestId('content-a');
    const frame = containerOf(content, '[data-dock-group]');
    const slot = containerOf(content, '.dv-content-container');
    const retained = containerOf(content, '.dv-render-overlay');
    const measure = vi.fn();
    const dispose = observeDockPanelGeometry(content, { measure });
    try {
      observer.touch(target => target === slot, 500);
      drainFrames();
      expect(measure).toHaveBeenCalledTimes(1);
      expect(retained.parentElement).toBe(slot);
      expect(retained.style.width).toBe('');
      expect(drawnBounds(frame, 500, 600).width).toBe(500);

      // Only the browser's local width report changes. CSS keeps the retained
      // panel sizing with its slot and the panel's subscribers see the change.
      observer.touch(target => target === slot, 800);
      drainFrames();
      expect(measure).toHaveBeenCalledTimes(2);
      expect(containerOf(content, '[data-dock-group]')).toBe(frame);
      expect(containerOf(content, '.dv-render-overlay')).toBe(retained);
      expect(retained.parentElement).toBe(slot);
      expect(drawnBounds(frame, 800, 600).width).toBe(800);
      expect(retained.style.width).toBe('');
    } finally {
      dispose?.();
    }
  });
});

function containerOf(element: HTMLElement, selector: string) {
  const container = element.closest<HTMLElement>(selector);
  if (!container) throw new Error(`Missing ${selector}`);
  return container;
}
