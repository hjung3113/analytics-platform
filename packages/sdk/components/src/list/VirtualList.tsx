import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref, type RefObject } from 'react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { cn } from '@ap/ui';

export type VirtualListItem = {
  readonly index: number;
  readonly key: string;
  readonly start: number;
  readonly size: number;
};

export type VirtualListHandle = {
  scrollToIndex: (index: number, options?: { align?: 'auto' | 'start' | 'center' | 'end' }) => void;
  scrollToTop: () => void;
};

export type VirtualListProps = {
  count: number;
  /** Stable key resolver for each index (memoize on the caller's list). */
  getKey: (index: number) => string;
  /** Fixed row height in pixels, used when no per-row size is provided. */
  rowHeight: number;
  /** Memoized size resolver for layouts with differently sized rows. */
  getRowHeight?: (index: number) => number;
  /** Padding in pixels around the list; top/bottom go to the virtualizer's paddingStart/paddingEnd. */
  padding?: number;
  /** Index of an active or focused row that must remain mounted in the DOM regardless of scroll position. */
  pinnedIndex?: number;
  overscan?: number;
  handle?: Ref<VirtualListHandle>;
  /** Use a scrolling ancestor as the viewport and leave the list at its full virtual height. */
  scrollParentRef?: RefObject<HTMLElement | null>;
  className?: string;
  style?: CSSProperties;
  empty?: ReactNode;
  renderItem: (item: VirtualListItem) => ReactNode;
  /** Compose the mounted rows into groups while retaining their list-relative positions. */
  renderItems?: (items: readonly VirtualListItem[], renderItem: VirtualListProps['renderItem']) => ReactNode;
};

const DEFAULT_VIEWPORT = { width: 320, height: 240 };

/**
 * Windowed vertical list that keeps an identified active row mounted in the DOM
 * even when scrolled outside the visible overscan range.
 */
export function VirtualList({
  count,
  getKey,
  rowHeight,
  getRowHeight,
  padding = 0,
  pinnedIndex = -1,
  overscan = 8,
  handle,
  scrollParentRef,
  className,
  style,
  empty,
  renderItem,
  renderItems,
}: VirtualListProps) {
  const scrollElRef = useRef<HTMLDivElement>(null);
  const [parentViewport, setParentViewport] = useState<{ node: HTMLElement; offset: number } | null>(null);

  const measureParent = useCallback(() => {
    const parent = scrollParentRef?.current;
    const list = scrollElRef.current;
    if (!parent || !list) return;
    const offset = list.getBoundingClientRect().top - parent.getBoundingClientRect().top - parent.clientTop + parent.scrollTop;
    setParentViewport(prev => prev?.node === parent && prev.offset === offset ? prev : { node: parent, offset });
  }, [scrollParentRef]);
  // Content before the list can move it without resizing the list or the scrolling ancestor.
  useEffect(measureParent);
  useEffect(() => {
    const parent = scrollParentRef?.current;
    const list = scrollElRef.current;
    if (!parent || !list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureParent);
    observer.observe(parent);
    observer.observe(list);
    return () => observer.disconnect();
  }, [measureParent, scrollParentRef]);

  const scrollMargin = scrollParentRef ? parentViewport?.offset ?? 0 : 0;

  const rangeExtractor = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const drawn = defaultRangeExtractor(range);
      if (pinnedIndex >= 0 && pinnedIndex < count && !drawn.includes(pinnedIndex)) {
        return [...drawn, pinnedIndex].sort((a, b) => a - b);
      }
      return drawn;
    },
    [pinnedIndex, count],
  );

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollParentRef ? parentViewport?.node ?? null : scrollElRef.current,
    scrollMargin,
    estimateSize: getRowHeight ?? (() => rowHeight),
    getItemKey: getKey,
    rangeExtractor,
    overscan,
    paddingStart: padding,
    paddingEnd: padding,
    initialRect: DEFAULT_VIEWPORT,
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return;
      const report = () => {
        const rect = el.getBoundingClientRect();
        cb(rect.height > 0 || rect.width > 0 ? { width: rect.width, height: rect.height } : DEFAULT_VIEWPORT);
      };
      report();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(report);
      observer.observe(el);
      return () => observer.disconnect();
    },
  });

  useLayoutEffect(() => { virtualizer.measure(); }, [getRowHeight, rowHeight, virtualizer]);

  useImperativeHandle(handle, () => ({
    scrollToIndex: (index, options) => {
      if (index >= 0 && index < count) {
        virtualizer.scrollToIndex(index, { align: options?.align ?? 'auto' });
      }
    },
    scrollToTop: () => {
      if (scrollParentRef && parentViewport) parentViewport.node.scrollTop = scrollMargin;
      else if (scrollElRef.current) scrollElRef.current.scrollTop = 0;
    },
  }), [count, parentViewport, scrollMargin, scrollParentRef, virtualizer]);

  const items = virtualizer.getVirtualItems().map(row => ({
    index: row.index,
    key: String(row.key),
    start: row.start - scrollMargin,
    size: row.size,
  }));
  // eslint-disable-next-line shadcn/no-inline-styles -- horizontal inset matching virtualizer paddingStart/paddingEnd
  const scrollStyle = padding > 0 ? { ...style, paddingLeft: padding, paddingRight: padding } : style;

  return (
    <div ref={scrollElRef} style={scrollStyle} className={cn(
      scrollParentRef ? 'shrink-0' : 'scrollbar-panel min-h-0 flex-1 overflow-y-auto', className,
    )}>
      {count === 0 ? empty : (
        <div
          className="relative w-full"
          // eslint-disable-next-line shadcn/no-inline-styles -- total height comes from the virtualizer at runtime
          style={{ height: virtualizer.getTotalSize() }}
        >
          {renderItems ? renderItems(items, renderItem) : items.map(renderItem)}
        </div>
      )}
    </div>
  );
}
