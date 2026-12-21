import { useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type TouchEvent as ReactTouchEvent } from 'react';
import type { Column, ColumnSizingState, Header, OnChangeFn } from '@tanstack/react-table';
import { usePlatformSelector, useQueryContext } from '@ap/kernel';
import { renderedWidth } from './columnSizing';
import { useTableHandleDrag } from './useTableHandleDrag';
import { itemAt } from '../itemAt';

const MIN_RESIZE_RATIO = -0.999999;

/** Start from rendered widths, including automatic fill, and persist only columns that the gesture resizes. */
export function useColumnResize<T>(
  widthOf: (column: Column<T>) => number,
  onSizingChange: OnChangeFn<ColumnSizingState>,
  { preferenceKey, tablePresent }: { preferenceKey: string; tablePresent: boolean },
) {
  const session = usePlatformSelector(platform => platform.session);
  const { scopeId } = useQueryContext();
  const [activeColumn, setActiveColumn] = useState<string | null>(null);
  const drag = useTableHandleDrag(preferenceKey);
  const { stop } = drag;
  useLayoutEffect(() => stop, [session, scopeId, tablePresent, stop]);
  const writeSizing = useRef(onSizingChange);
  useLayoutEffect(() => {
    // Owner-change cleanup runs before this commit publishes the new writer.
    writeSizing.current = onSizingChange;
  }, [onSizingChange]);

  const startingPointer = useRef<{ handle: HTMLElement; target: Element; id: number; buttonMask: number } | null>(null);
  function recordPointer(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || event.isPrimary === false || !(event.target instanceof Element)) return;
    // Pointerdown precedes the mouse/touch start that supplies the resize coordinates.
    const primaryButtonMask = 1; // `button` 0 corresponds to bit 1 in `buttons`.
    startingPointer.current = { handle: event.currentTarget, target: event.target, id: event.pointerId, buttonMask: primaryButtonMask };
  }

  function start(header: Header<T, unknown>, event: ReactMouseEvent<HTMLElement> | ReactTouchEvent<HTMLElement>) {
    const recordedPointer = startingPointer.current;
    startingPointer.current = null;
    const touch = 'touches' in event;
    if (touch && event.touches.length !== 1) return;

    const handle = event.currentTarget;
    const target = event.target instanceof Element ? event.target : handle;
    const pointer = recordedPointer?.handle === handle && recordedPointer.target === target ? recordedPointer : undefined;
    const startX = touch ? Math.round(itemAt(event.touches, 0).clientX) : event.clientX;
    const rendered = Object.fromEntries(header.getLeafHeaders().map(leaf => [leaf.column.id, widthOf(leaf.column)]));
    const total = Object.values(rendered).reduce((sum, width) => sum + width, 0);
    const owner = handle.ownerDocument;
    const resize = (x: number) => {
      const ratio = Math.max((x - startX) / total, MIN_RESIZE_RATIO);
      const widths = Object.fromEntries(Object.entries(rendered).map(([id, width]) =>
        [id, renderedWidth(Math.round(width * (1 + ratio) * 100) / 100)]));
      writeSizing.current(previous => ({ ...previous, ...widths }));
    };
    const cancelPointer = (e: PointerEvent) => { if (drag.ownsPointer(e)) stop(); };
    const loseCapture = (e: PointerEvent) => { if (drag.ownsCaptureLoss(e)) stop(); };
    const listenForCancellation = (removeMoves: () => void) => {
      drag.start(handle, () => {
        removeMoves();
        owner.removeEventListener('pointercancel', cancelPointer);
        handle.removeEventListener('lostpointercapture', loseCapture);
        setActiveColumn(null);
      }, { id: pointer?.id, target });
      owner.addEventListener('pointercancel', cancelPointer);
      handle.addEventListener('lostpointercapture', loseCapture);
      setActiveColumn(header.column.id);
    };

    if (touch) {
      const identifier = itemAt(event.touches, 0).identifier;
      const isStartingTouch = (point: Touch) => point.identifier === identifier;
      const handleTouch = (e: TouchEvent) => {
        const point = Array.from(e.touches).find(isStartingTouch);
        if (!point) return;
        if (e.cancelable) { e.preventDefault(); e.stopPropagation(); }
        resize(Math.round(point.clientX));
      };
      // Keep the last width applied by the ending touch's move.
      const end = (e: TouchEvent) => {
        if (!Array.from(e.changedTouches).some(isStartingTouch)) return;
        if (e.cancelable) { e.preventDefault(); e.stopPropagation(); }
        stop();
      };
      const cancelTouch = (e: TouchEvent) => { if (Array.from(e.changedTouches).some(isStartingTouch)) stop(); };
      listenForCancellation(() => {
        owner.removeEventListener('touchmove', handleTouch);
        owner.removeEventListener('touchend', end);
        owner.removeEventListener('touchcancel', cancelTouch);
      });
      owner.addEventListener('touchmove', handleTouch, { passive: false });
      owner.addEventListener('touchend', end, { passive: false });
      owner.addEventListener('touchcancel', cancelTouch);
    } else if (pointer?.id !== undefined) {
      const move = (e: PointerEvent) => {
        if (!drag.ownsPointer(e)) return;
        resize(e.clientX);
        // Releasing the starting button can arrive as a move while another button is held.
        if ((e.buttons & pointer.buttonMask) === 0) stop();
      };
      const end = (e: PointerEvent) => {
        if (!drag.ownsPointer(e)) return;
        resize(e.clientX);
        stop();
      };
      listenForCancellation(() => {
        owner.removeEventListener('pointermove', move);
        owner.removeEventListener('pointerup', end);
      });
      owner.addEventListener('pointermove', move);
      owner.addEventListener('pointerup', end);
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

  return { activeColumn, start, recordPointer, handleRef: drag.handleRef };
}
