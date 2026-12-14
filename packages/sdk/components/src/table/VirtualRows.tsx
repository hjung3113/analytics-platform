import { useImperativeHandle, useLayoutEffect, type ReactNode, type Ref, type RefObject } from 'react';
import { useVirtualizer, type VirtualItem } from '@tanstack/react-virtual';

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
  const virtual = useVirtualizer({ count, getScrollElement: () => scrollElement.current, estimateSize: () => rowHeight, overscan: 8, getItemKey: getKey });
  useLayoutEffect(() => { virtual.measure(); }, [rowHeight]); // eslint-disable-line react-hooks/exhaustive-deps -- `virtual` is stable; a size change re-measures the cached rows
  useImperativeHandle(handle, () => ({ scrollToIndex: index => virtual.scrollToIndex(index, { align: 'center' }) }), [virtual]);
  const items = virtual.getVirtualItems();
  const keys = items.map(item => getKey(item.index));
  useLayoutEffect(() => { onLayout?.(); });
  return <>
    {renderHeader(keys)}
    {/* eslint-disable-next-line shadcn/no-inline-styles -- total row height comes from the virtualizer at runtime */}
    {placeholder ?? <div ref={bodyRef} role="rowgroup" className="relative" style={{ height: virtual.getTotalSize() }}>{renderItems(items, virtual.measureElement, keys)}</div>}
  </>;
}
