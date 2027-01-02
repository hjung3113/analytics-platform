import { act, render } from '@testing-library/react';
import { createRef, useCallback } from 'react';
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

  it('virtualizes in the ancestor after preceding content and keeps row positions local to the list', () => {
    const parent = createRef<HTMLDivElement>();
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === parent.current) return new DOMRect(0, 0, 260, 120);
      return new DOMRect(0, 160 - (parent.current?.scrollTop ?? 0), 260, 2808);
    });
    try {
      const { container } = render(<div ref={parent} className="overflow-y-auto">
        <div>Header</div>
        <VirtualList count={100} getKey={index => String(index)} rowHeight={28} padding={4}
          pinnedIndex={0} overscan={2} scrollParentRef={parent}
          renderItem={row => <div key={row.key} data-index={row.index} data-start={row.start} />} />
        <button>Retry</button>
      </div>);
      expect(container.querySelector('[data-index="0"]')?.getAttribute('data-start')).toBe('4');
      expect(container.querySelectorAll('.overflow-y-auto')).toHaveLength(1);
      act(() => {
        parent.current!.scrollTop = 160 + 28 * 60;
        parent.current!.dispatchEvent(new Event('scroll'));
      });
      expect(container.querySelector('[data-index="60"]')?.getAttribute('data-start')).toBe(String(4 + 60 * 28));
      expect(Boolean(container.querySelector('[data-index="0"]'))).toBe(true);
      expect(container.querySelectorAll('[data-index]').length).toBeLessThan(15);
    } finally {
      rect.mockRestore();
    }
  });

  it('composes mounted rows into groups and updates positions when a row changes height', () => {
    const getKey = (index: number) => String(index);
    function GroupedList({ separatorHeight }: { separatorHeight: number }) {
      const getRowHeight = useCallback((index: number) => index === 1 ? separatorHeight : 28, [separatorHeight]);
      return <VirtualList
        count={3} rowHeight={28} getRowHeight={getRowHeight} getKey={getKey}
        renderItem={row => <div key={row.key} data-index={row.index} data-start={row.start} />}
        renderItems={(rows, renderItem) => <div role="group" aria-label="Grouped rows">
          {rows.filter(row => row.index !== 1).map(renderItem)}
        </div>}
      />;
    }
    const { container, rerender } = render(<GroupedList separatorHeight={40} />);
    const thirdRow = () => container.querySelector('[data-index="2"]');
    expect(thirdRow()?.getAttribute('data-start')).toBe('68');
    expect(thirdRow()?.closest('[role="group"]')?.getAttribute('aria-label')).toBe('Grouped rows');
    expect(Boolean(container.querySelector('[data-index="1"]'))).toBe(false);

    rerender(<GroupedList separatorHeight={95} />);
    expect(thirdRow()?.getAttribute('data-start')).toBe('123');
  });
});
