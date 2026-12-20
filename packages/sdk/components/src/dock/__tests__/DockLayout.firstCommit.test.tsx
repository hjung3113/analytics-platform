import { cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { group, installResizeObserver, mountDock, row } from './harness';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('draws both groups before observer delivery without reading the dock box', async () => {
  const observer = installResizeObserver({ deferred: true });
  const reads: string[] = [];
  const clientWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')?.get;
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
    if (this.closest('[data-dock-layout]')) reads.push('clientWidth');
    return clientWidth?.call(this) ?? 0;
  });
  const box = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.closest('[data-dock-layout]')) reads.push('getBoundingClientRect');
    return box.call(this);
  });

  try {
    mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
    await screen.findByText('content b');
    expect(screen.getAllByRole('tab', { selected: true })).toHaveLength(2);
    expect(reads).toEqual([]);
  } finally {
    cleanup();
    observer.restore();
  }
});
