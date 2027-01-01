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

  it('passes padding to the virtualizer paddingStart and paddingEnd instead of vertical CSS padding', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const items = Array.from({ length: 20 }, (_, i) => `row-${i}`);
    const getKey = (index: number) => items[index] ?? String(index);
    const seenStarts: number[] = [];

    const { container } = render(
      <div role="listbox">
        <VirtualList
          count={items.length}
          getKey={getKey}
          rowHeight={28}
          padding={4}
          overscan={4}
          renderItem={row => {
            if (row.index === 0) seenStarts.push(row.start);
            return <div key={row.key} id={row.key} role="option" style={{ height: row.size, transform: `translateY(${row.start}px)` }}>{row.key}</div>;
          }}
        />
      </div>,
    );

    const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')!;
    expect(scroller.style.paddingTop).toBe('');
    expect(scroller.style.paddingBottom).toBe('');
    expect(scroller.style.paddingLeft).toBe('4px');
    expect(scroller.style.paddingRight).toBe('4px');
    expect(seenStarts[0]).toBe(4);
    const inner = scroller.firstElementChild as HTMLElement;
    expect(inner.style.height).toBe(`${20 * 28 + 8}px`);
    vi.unstubAllGlobals();
  });
});
