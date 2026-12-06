import { act, cleanup, screen } from '@testing-library/react';
import { DockviewApi } from 'dockview-react';
import { afterEach, expect, it, vi } from 'vitest';
import { group, installResizeObserver, mountDock, row } from './harness';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('loads the populated dock at its ready size before the first resize observation', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const observer = installResizeObserver({ deferred: true });
  // Dockview React reads its host's client box before calling onReady.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  const layout = vi.spyOn(DockviewApi.prototype, 'layout');
  const fromJSON = vi.spyOn(DockviewApi.prototype, 'fromJSON');

  try {
    mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await screen.findByText('content b');
    observer.deliver();
    act(() => { vi.runAllTimers(); });

    expect(fromJSON.mock.calls.map(([data]) => [data.grid.width, data.grid.height])).toEqual([[900, 600]]);
    expect(layout.mock.calls).toEqual([[900, 600]]);
  } finally {
    cleanup();
    observer.restore();
  }
});

it('measures the initial panel positions in one frame', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const observer = installResizeObserver({ deferred: true });
  const measured: HTMLElement[] = [];
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('dv-content-container')) measured.push(this);
    return getRect.call(this);
  });

  try {
    mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await screen.findByText('content b');

    act(() => { vi.advanceTimersToNextFrame(); });
    expect(measured).toHaveLength(2);
    expect(new Set(measured).size).toBe(2);

    act(() => { vi.runAllTimers(); });
    expect(measured).toHaveLength(2);
  } finally {
    cleanup();
    observer.restore();
  }
});
