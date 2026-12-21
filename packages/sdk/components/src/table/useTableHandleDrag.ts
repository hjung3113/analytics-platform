import { useCallback, useLayoutEffect, useRef } from 'react';
import { usePlatformSelector, usePreferenceController } from '@ap/kernel';

type DragPointer = { id: number | undefined; target: Element };

/** Owns temporary listeners until the handle, its window, or its preference slot ends the drag. */
export function useTableHandleDrag(preferenceKey: string) {
  const controller = usePreferenceController();
  const userId = usePlatformSelector(platform => platform.session.user.id);
  const active = useRef<{
    handle: HTMLElement;
    dispose: () => void;
    pointer?: DragPointer;
    captureTarget?: Element;
  } | null>(null);
  const stop = useCallback(() => {
    const drag = active.current;
    active.current = null;
    if (!drag) return;
    drag.dispose();
    const target = drag.captureTarget ?? drag.pointer?.target;
    const id = drag.pointer?.id;
    if (id !== undefined && target?.hasPointerCapture?.(id)) target.releasePointerCapture(id);
  }, []);
  useLayoutEffect(() => stop, [controller, preferenceKey, userId, stop]);

  const handleRef = useCallback((handle: HTMLElement | null) => {
    if (!handle) return;
    return () => { if (active.current?.handle === handle) stop(); };
  }, [stop]);

  const start = useCallback((handle: HTMLElement, cleanup: () => void, pointer?: DragPointer) => {
    stop();
    const ownerWindow = handle.ownerDocument.defaultView;
    ownerWindow?.addEventListener('blur', stop);
    active.current = { handle, pointer, dispose: () => {
      ownerWindow?.removeEventListener('blur', stop);
      cleanup();
    } };
  }, [stop]);

  const capture = useCallback((target: Element) => {
    const drag = active.current;
    if (!drag?.pointer) return;
    drag.captureTarget = target;
    if (drag.pointer.id !== undefined) target.setPointerCapture?.(drag.pointer.id);
  }, []);
  const ownsPointer = useCallback((event: PointerEvent) => {
    const pointer = active.current?.pointer;
    return pointer !== undefined && event.pointerId === pointer.id;
  }, []);
  const ownsCaptureLoss = useCallback((event: PointerEvent) => {
    const drag = active.current;
    return ownsPointer(event) && event.target === (drag?.captureTarget ?? drag?.pointer?.target);
  }, [ownsPointer]);

  return { active, start, stop, handleRef, capture, ownsPointer, ownsCaptureLoss };
}
