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
  const render = vi.fn();
  engine.beforeRender = render;
  try {
    mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await screen.findByText('content b');
    const groups = [...document.querySelectorAll<HTMLElement>('[data-dock-group]')];
    const geometry = groups.map(group => group.getAttribute('style'));
    expect(groups).toHaveLength(2);
    expect(render).toHaveBeenCalledTimes(1);
    expect(geometry.every(style => style?.includes('--dock-group-width'))).toBe(true);
    observer.deliver();
    expect(render).toHaveBeenCalledTimes(1);
    expect(groups.map(group => group.getAttribute('style'))).toEqual(geometry);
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
