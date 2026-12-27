import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { defaultRangeExtractor, useVirtualizer, type VirtualItem } from '@tanstack/react-virtual';
import { stickyRowsHeight } from './useRevealRow';

export type VirtualRowsHandle = { scrollToIndex: (index: number) => void };

/**
 * The table's virtual row area. The sticky row and body share one range for grid tab stops.
 * Column headers, toolbar and pager stay outside the virtualizer's scroll updates (#2813).
 */
export function VirtualRows({ count, getKey, scrollElement, rowHeight, handle, bodyRef, onLayout, renderHeader, placeholder, renderItems }: {
  count: number;
  getKey: (index: number) => string;
  scrollElement: RefObject<HTMLDivElement | null>;
  rowHeight: number;
  handle: Ref<VirtualRowsHandle>;
  bodyRef?: Ref<HTMLDivElement>;
  onLayout?: () => void;
  renderHeader: (mounted: readonly string[]) => ReactNode;
  placeholder?: ReactNode;
  /** Renders the mounted items; `mounted` is their keys in this same render, so row state derived from the range is never a frame late. */
  renderItems: (items: VirtualItem[], measure: (node: Element | null) => void, mounted: readonly string[]) => ReactNode;
}) {
  const [scrollPaddingStart, setScrollPaddingStart] = useState(0);
  // A requested scroll keeps the row that has keyboard focus mounted for as long as it has focus, so asking for another row never moves focus.
  const held = useRef<string | null>(null);
  const focusedIndex = () => {
    const port = scrollElement.current;
    const item = port?.contains(document.activeElement) ? document.activeElement?.closest<HTMLElement>('[data-index]') : null;
    return item ? Number(item.dataset.index) : null;
  };
  const virtual = useVirtualizer({ count, scrollPaddingStart, rangeExtractor: range => {
    const drawn = defaultRangeExtractor(range);
    const focused = held.current === null ? null : focusedIndex();
    if (focused === null || focused >= count || getKey(focused) !== held.current) { held.current = null; return drawn; }
    return drawn.includes(focused) ? drawn : [...drawn, focused].sort((a, b) => a - b);
  }, getScrollElement: () => scrollElement.current, estimateSize: () => rowHeight, overscan: 8, getItemKey: getKey });
  useLayoutEffect(() => { virtual.measure(); }, [rowHeight]); // eslint-disable-line react-hooks/exhaustive-deps -- `virtual` is stable; a size change re-measures the cached rows
  // In the commit that mounts the table the virtualizer has no scrollport yet (an ancestor's ref attaches after these effects) and drops
  // the request, so it waits for the render that attaches one.
  const waiting = useRef<number | null>(null);
  // Centre in the part below the sticky rows: the virtualizer centres in the whole scrollport, so half their height moves the target up.
  const centre = (index: number) => {
    const padding = virtual.scrollElement instanceof HTMLElement ? -stickyRowsHeight(virtual.scrollElement) / 2 : 0;
    const focused = focusedIndex();
    held.current = focused === null || focused >= count ? null : getKey(focused);
    setScrollPaddingStart(padding);
    virtual.setOptions({ ...virtual.options, scrollPaddingStart: padding });
    virtual.scrollToIndex(index, { align: 'center' });
  };
  useImperativeHandle(handle, () => ({ scrollToIndex: index => {
    if (virtual.scrollElement) centre(index);
    else waiting.current = index;
  } }));
  useLayoutEffect(() => {
    if (waiting.current === null || !virtual.scrollElement) return;
    centre(waiting.current);
    waiting.current = null;
  });
  const items = virtual.getVirtualItems();
  const keys = items.map(item => getKey(item.index));
  useLayoutEffect(() => { onLayout?.(); });
  return <>
    {renderHeader(keys)}
    {/* eslint-disable-next-line shadcn/no-inline-styles -- total row height comes from the virtualizer at runtime */}
    {placeholder ?? <div ref={bodyRef} role="rowgroup" className="relative" style={{ height: virtual.getTotalSize() }}>{renderItems(items, virtual.measureElement, keys)}</div>}
  </>;
}
