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
    mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await screen.findByText('content b');
    const groups = [...document.querySelectorAll<HTMLElement>('[data-dock-group]')];
    const geometry = groups.map(group => group.style.getPropertyValue('--dock-group-width'));
    const separator = screen.getByRole('separator');
    const position = separator.style.getPropertyValue('--dock-left');
    expect(groups).toHaveLength(2);
    expect(geometry[0]).toContain('100%');
    expect(geometry[1]).toContain('100%');
    expect(position).toContain('100%');
    observer.deliver();
    expect(groups.map(group => group.style.getPropertyValue('--dock-group-width'))).toEqual(geometry);
    expect(separator.style.getPropertyValue('--dock-left')).toBe(position);
    expect(read.mock.contexts.some(node => node instanceof Element && node.matches('[data-dock-layout], [data-panel-workspace-renderer]'))).toBe(false);
  } finally {
    cleanup();
    observer.restore();
    vi.restoreAllMocks();
  }
});
