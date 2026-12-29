import { drawnBounds } from './drawnBounds';
import { cleanup, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { group, installResizeObserver, mountDock, row } from './harness';

it('commits a proportional split once when the initial container dimensions are fractional', async () => {
  const observer = installResizeObserver({ deferred: true });
  observer.resize(900.375, 600.5);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(601);
  const read = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');

  try {
    const draws: ReturnType<typeof drawnBounds>[][] = [];
    const frames = () => [...document.querySelectorAll<HTMLElement>('[data-dock-group]')];
    mountDock({
      layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'],
      onRender: () => {
        if (frames().length) draws.push(frames().map(frame => drawnBounds(frame, 900.375, 600.5)));
      },
    });
    await screen.findByText('content b');
    const groups = frames();
    const separator = screen.getByRole('separator');
    const boxes = [{ x: 0, y: 0, width: 446, height: 600.5 }, { x: 454, y: 0, width: 446.375, height: 600.5 }];
    expect(draws).toEqual([boxes]);
    expect(drawnBounds(separator, 900.375, 600.5).x + 6).toBe(450);
    observer.deliver();
    frames().forEach((frame, index) => expect(frame).toBe(groups[index]));
    expect(drawnBounds(separator, 900.375, 600.5).x + 6).toBe(450);
    for (const draw of draws) expect(draw).toEqual(boxes);
    expect(read.mock.contexts.some(node => node instanceof Element && node.matches('[data-dock-layout], [data-panel-workspace-renderer]'))).toBe(false);
  } finally {
    cleanup();
    observer.restore();
    vi.restoreAllMocks();
  }
});
