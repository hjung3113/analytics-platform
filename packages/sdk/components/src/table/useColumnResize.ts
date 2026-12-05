import { useLayoutEffect, useState, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent } from 'react';
import type { Column, ColumnSizingState, Header, OnChangeFn } from '@tanstack/react-table';
import { usePlatform, useQueryContext } from '@ap/kernel';
import { renderedWidth } from './columnSizing';
import { useTableHandleDrag } from './useTableHandleDrag';

const MIN_RESIZE_RATIO = -0.999999;

/** Start from rendered widths, including automatic fill, and persist only columns that the gesture resizes. */
export function useColumnResize<T>(
  widthOf: (column: Column<T>) => number,
  onSizingChange: OnChangeFn<ColumnSizingState>,
  { preferenceKey, tablePresent }: { preferenceKey: string; tablePresent: boolean },
) {
  const { session } = usePlatform();
  const { scopeId } = useQueryContext();
  const [activeColumn, setActiveColumn] = useState<string | null>(null);
  const drag = useTableHandleDrag(preferenceKey);
  const { stop } = drag;
  useLayoutEffect(() => stop, [session, scopeId, tablePresent, stop]);

  function start(header: Header<T, unknown>, event: ReactMouseEvent<HTMLElement> | ReactTouchEvent<HTMLElement>) {
    const touch = 'touches' in event;
    if (touch && event.touches.length !== 1) return;

    const handle = event.currentTarget;
    const startX = touch ? Math.round(event.touches[0].clientX) : event.clientX;
    const rendered = Object.fromEntries(header.getLeafHeaders().map(leaf => [leaf.column.id, widthOf(leaf.column)]));
    const total = Object.values(rendered).reduce((sum, width) => sum + width, 0);
    const owner = handle.ownerDocument;
    const resize = (x: number) => {
      const ratio = Math.max((x - startX) / total, MIN_RESIZE_RATIO);
      const widths = Object.fromEntries(Object.entries(rendered).map(([id, width]) =>
        [id, renderedWidth(Math.round(width * (1 + ratio) * 100) / 100)]));
      onSizingChange(previous => ({ ...previous, ...widths }));
    };
    const listenForCancellation = (removeMoves: () => void) => {
      drag.start(handle, () => {
        removeMoves();
        owner.removeEventListener('pointercancel', stop);
        handle.removeEventListener('lostpointercapture', stop);
        setActiveColumn(null);
      });
      owner.addEventListener('pointercancel', stop);
      handle.addEventListener('lostpointercapture', stop);
      setActiveColumn(header.column.id);
    };

    if (touch) {
      const handleTouch = (e: TouchEvent) => {
        if (e.cancelable) { e.preventDefault(); e.stopPropagation(); }
        const x = e.touches[0]?.clientX;
        if (x !== undefined) resize(Math.round(x));
      };
      // The last touchmove owns the final width when touchend has no remaining touches.
      const end = (e: TouchEvent) => { handleTouch(e); stop(); };
      listenForCancellation(() => {
        owner.removeEventListener('touchmove', handleTouch);
        owner.removeEventListener('touchend', end);
        owner.removeEventListener('touchcancel', stop);
      });
      owner.addEventListener('touchmove', handleTouch, { passive: false });
      owner.addEventListener('touchend', end, { passive: false });
      owner.addEventListener('touchcancel', stop);
    } else {
      const move = (e: MouseEvent) => resize(e.clientX);
      const end = (e: MouseEvent) => { move(e); stop(); };
      listenForCancellation(() => {
        owner.removeEventListener('mousemove', move);
        owner.removeEventListener('mouseup', end);
      });
      owner.addEventListener('mousemove', move);
      owner.addEventListener('mouseup', end);
    }
  }

  return { activeColumn, start, handleRef: drag.handleRef };
}
