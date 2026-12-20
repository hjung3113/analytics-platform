import { useLayoutEffect } from 'react';
import { drawnBounds } from './drawnBounds';
import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { group, installResizeObserver, mountDock, row } from './harness';

const engine = await vi.hoisted(async () => (await import('../../testing-engines')).probeDockEngine());

afterEach(() => {
  cleanup();
  engine.beforeRender = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('commits the populated dock once before its first resize observation', async () => {
  const observer = installResizeObserver({ deferred: true });
  const beforeRender = vi.fn();
  engine.beforeRender = beforeRender;
  const draws: ReturnType<typeof drawnBounds>[][] = [];
  const attached: string[] = [];
  function Body({ id }: { id: string }) {
    useLayoutEffect(() => {
      const body = document.querySelector(`[data-dock-panel="${id}"]`);
      const frame = body?.closest('[data-dock-group]');
      if (frame?.querySelector(`[data-tab-panel-id="${id}"]`)) attached.push(id);
    }, [id]);
    return null;
  }
  try {
    mountDock({
      layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'], inner: id => <Body id={id} />,
      onRender: () => {
        const frames = [...document.querySelectorAll<HTMLElement>('[data-dock-group]')];
        if (frames.length > 0) draws.push(frames.map(frame => drawnBounds(frame, 900, 600)));
      },
    });
    await screen.findByText('content b');
    const boxes = [{ x: 0, y: 0, width: 446, height: 600 }, { x: 454, y: 0, width: 446, height: 600 }];
    expect(draws).toEqual([boxes]);
    expect(attached).toEqual(['a', 'b']);
    expect(beforeRender).toHaveBeenCalledTimes(1);
    observer.deliver();
    expect(beforeRender).toHaveBeenCalledTimes(1);
    for (const draw of draws) expect(draw).toEqual(boxes);
  } finally {
    cleanup();
    observer.restore();
  }
});

it('positions the initially visible panels without reading their boxes on a later frame', async () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const observer = installResizeObserver({ deferred: true });
  const measured: HTMLElement[] = [];
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('[role="tabpanel"], [data-dock-panel]')) measured.push(this);
    return getRect.call(this);
  });

  try {
    mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await screen.findByText('content b');
    expect(screen.getAllByRole('tabpanel')).toHaveLength(2);
    observer.deliver();
    act(() => { vi.runAllTimers(); });
    expect(measured).toHaveLength(0);
  } finally {
    cleanup();
    observer.restore();
  }
});
