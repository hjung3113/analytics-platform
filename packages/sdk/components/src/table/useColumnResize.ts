import { useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent } from 'react';
import type { Column, ColumnSizingState, Header, OnChangeFn } from '@tanstack/react-table';
import { usePlatform, useQueryContext } from '@ap/kernel';
import { renderedWidth } from './columnSizing';

const MIN_RESIZE_RATIO = -0.999999;

/** Start from rendered widths, including automatic fill, and persist only columns that the gesture resizes. */
export function useColumnResize<T>(
  widthOf: (column: Column<T>) => number,
  onSizingChange: OnChangeFn<ColumnSizingState>,
  { preferenceKey, tablePresent }: { preferenceKey: string; tablePresent: boolean },
) {
  const { session } = usePlatform();
  const { scopeId } = useQueryContext();
  const [active, setActive] = useState<{ column: string; preferenceKey: string; session: typeof session; scopeId: typeof scopeId } | null>(null);
  if (active && (!tablePresent || active.preferenceKey !== preferenceKey || active.session !== session || active.scopeId !== scopeId)) {
    setActive(null);
  }
  const cleanup = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => cleanup.current?.(), [preferenceKey, session, scopeId, tablePresent]);

  function start(header: Header<T, unknown>, event: ReactMouseEvent | ReactTouchEvent) {
    const touch = 'touches' in event;
    if (touch && event.touches.length !== 1) return;

    cleanup.current?.();
    const startX = touch ? Math.round(event.touches[0].clientX) : event.clientX;
    const rendered = Object.fromEntries(header.getLeafHeaders().map(leaf => [leaf.column.id, widthOf(leaf.column)]));
    const total = Object.values(rendered).reduce((sum, width) => sum + width, 0);
    const owner = event.currentTarget.ownerDocument;
    const resize = (x: number) => {
      const ratio = Math.max((x - startX) / total, MIN_RESIZE_RATIO);
      const widths = Object.fromEntries(Object.entries(rendered).map(([id, width]) =>
        [id, renderedWidth(Math.round(width * (1 + ratio) * 100) / 100)]));
      onSizingChange(previous => ({ ...previous, ...widths }));
    };
    const finish = () => {
      cleanup.current?.();
      setActive(null);
    };

    if (touch) {
      const handleTouch = (e: TouchEvent) => {
        if (e.cancelable) { e.preventDefault(); e.stopPropagation(); }
        const x = e.touches[0]?.clientX;
        if (x !== undefined) resize(Math.round(x));
      };
      // The last touchmove owns the final width when touchend has no remaining touches.
      const end = (e: TouchEvent) => { handleTouch(e); finish(); };
      owner.addEventListener('touchmove', handleTouch, { passive: false });
      owner.addEventListener('touchend', end, { passive: false });
      owner.addEventListener('touchcancel', finish);
      cleanup.current = () => {
        owner.removeEventListener('touchmove', handleTouch);
        owner.removeEventListener('touchend', end);
        owner.removeEventListener('touchcancel', finish);
        cleanup.current = null;
      };
    } else {
      const move = (e: MouseEvent) => resize(e.clientX);
      const end = (e: MouseEvent) => { move(e); finish(); };
      owner.addEventListener('mousemove', move);
      owner.addEventListener('mouseup', end);
      cleanup.current = () => {
        owner.removeEventListener('mousemove', move);
        owner.removeEventListener('mouseup', end);
        cleanup.current = null;
      };
    }
    setActive({ column: header.column.id, preferenceKey, session, scopeId });
  }

  return { activeColumn: active?.column, start };
}
