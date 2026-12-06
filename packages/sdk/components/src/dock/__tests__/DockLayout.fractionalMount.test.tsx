import { act, cleanup, screen } from '@testing-library/react';
import { DockviewApi } from 'dockview-react';
import { expect, it, vi } from 'vitest';
import { group, installResizeObserver, mountDock, row } from './harness';

it('draws a fractional content box once before observing that same box', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const observer = installResizeObserver({ deferred: true });
  observer.resize(900.375, 600.5);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(601);
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-dock-layout') ? new DOMRect(0, 0, 900.375, 600.5) : getRect.call(this);
  });
  const events: Array<[string, number, number]> = [];
  const layout = DockviewApi.prototype.layout;
  const fromJSON = DockviewApi.prototype.fromJSON;
  vi.spyOn(DockviewApi.prototype, 'layout').mockImplementation(function (this: DockviewApi, width, height) {
    events.push(['layout', width, height]);
    return layout.call(this, width, height);
  });
  vi.spyOn(DockviewApi.prototype, 'fromJSON').mockImplementation(function (this: DockviewApi, data, options) {
    events.push(['draw', data.grid.width, data.grid.height]);
    return fromJSON.call(this, data, options);
  });

  try {
    mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await screen.findByText('content b');
    observer.deliver();
    act(() => { vi.runAllTimers(); });
    expect(events).toEqual([
      ['layout', 900, 601], // Dockview React's empty grid.
      ['layout', 900.375, 600.5], // Workspace draw's seed.
      ['draw', 900.375, 600.5],
    ]);
  } finally {
    cleanup();
    observer.restore();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
