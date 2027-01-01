import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VirtualList } from '../VirtualList';

describe('VirtualList', () => {
  it('keeps pinnedIndex mounted even when scrolled far past overscan', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const items = Array.from({ length: 120 }, (_, i) => `item-${i}`);
    const getKey = (index: number) => items[index] ?? String(index);

    const { container } = render(
      <div role="listbox">
        <VirtualList
          count={items.length}
          getKey={getKey}
          rowHeight={28}
          pinnedIndex={0}
          overscan={4}
          renderItem={row => (
            <div
              key={row.key}
              id={row.key}
              role="option"
              aria-selected={false}
              aria-posinset={row.index + 1}
              aria-setsize={items.length}
              style={{ height: row.size, transform: `translateY(${row.start}px)` }}
            >
              {row.key}
            </div>
          )}
        />
      </div>,
    );

    expect(container.querySelector('#item-0')).toBeTruthy();

    const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')!;
    act(() => {
      Object.defineProperty(scroller, 'scrollTop', { value: 2500, configurable: true, writable: true });
      scroller.dispatchEvent(new Event('scroll'));
    });

    // Item 0 stays mounted even while scrollTop is at row ~89.
    expect(container.querySelector('#item-0')).toBeTruthy();
    expect(container.querySelectorAll('[role="option"]').length).toBeLessThan(items.length);
    vi.unstubAllGlobals();
  });
});
