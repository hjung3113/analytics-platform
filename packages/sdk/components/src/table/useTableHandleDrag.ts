import { useCallback, useLayoutEffect, useRef } from 'react';
import { usePlatform, usePreferenceController } from '@ap/kernel';

/** Owns temporary listeners until the handle, its window, or its preference slot ends the drag. */
export function useTableHandleDrag(preferenceKey: string) {
  const controller = usePreferenceController();
  const { session: { user: { id: userId } } } = usePlatform();
  const active = useRef<{ handle: HTMLElement; dispose: () => void } | null>(null);
  const stop = useCallback(() => {
    const drag = active.current;
    active.current = null;
    drag?.dispose();
  }, []);
  useLayoutEffect(() => stop, [controller, preferenceKey, userId, stop]);

  const handleRef = useCallback((handle: HTMLElement | null) => {
    if (!handle) return;
    return () => { if (active.current?.handle === handle) stop(); };
  }, [stop]);

  const start = useCallback((handle: HTMLElement, cleanup: () => void) => {
    stop();
    const ownerWindow = handle.ownerDocument.defaultView;
    ownerWindow?.addEventListener('blur', stop);
    active.current = { handle, dispose: () => {
      ownerWindow?.removeEventListener('blur', stop);
      cleanup();
    } };
  }, [stop]);

  return { active, start, stop, handleRef };
}
