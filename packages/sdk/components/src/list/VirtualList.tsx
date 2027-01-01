import { useCallback, useImperativeHandle, useRef, type CSSProperties, type ReactNode, type Ref } from 'react';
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
  /** Fixed row height in pixels for the lifetime of a mounted list. */
  rowHeight: number;
  /** Padding in pixels around the list; top/bottom go to the virtualizer's paddingStart/paddingEnd. */
  padding?: number;
  /** Index of an active or focused row that must remain mounted in the DOM regardless of scroll position. */
  pinnedIndex?: number;
  overscan?: number;
  handle?: Ref<VirtualListHandle>;
  className?: string;
  style?: CSSProperties;
  empty?: ReactNode;
  renderItem: (item: VirtualListItem) => ReactNode;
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
  padding = 0,
  pinnedIndex = -1,
  overscan = 8,
  handle,
  className,
  style,
  empty,
  renderItem,
}: VirtualListProps) {
  const scrollElRef = useRef<HTMLDivElement>(null);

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
    getScrollElement: () => scrollElRef.current,
    estimateSize: () => rowHeight,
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

  useImperativeHandle(handle, () => ({
    scrollToIndex: (index, options) => {
      if (index >= 0 && index < count) {
        virtualizer.scrollToIndex(index, { align: options?.align ?? 'auto' });
      }
    },
    scrollToTop: () => {
      if (scrollElRef.current) scrollElRef.current.scrollTop = 0;
    },
  }), [count, virtualizer]);

  const items = virtualizer.getVirtualItems();
  // eslint-disable-next-line shadcn/no-inline-styles -- horizontal inset matching virtualizer paddingStart/paddingEnd
  const scrollStyle = padding > 0 ? { ...style, paddingLeft: padding, paddingRight: padding } : style;

  return (
    <div ref={scrollElRef} style={scrollStyle} className={cn('scrollbar-panel min-h-0 flex-1 overflow-y-auto', className)}>
      {count === 0 ? empty : (
        <div
          className="relative w-full"
          // eslint-disable-next-line shadcn/no-inline-styles -- total height comes from the virtualizer at runtime
          style={{ height: virtualizer.getTotalSize() }}
        >
          {items.map(vRow => renderItem({
            index: vRow.index,
            key: String(vRow.key),
            start: vRow.start,
            size: vRow.size,
          }))}
        </div>
      )}
    </div>
  );
}
