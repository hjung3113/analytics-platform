import { useLayoutEffect } from 'react';
import { usePlatformSelector, usePreferenceController } from '@ap/kernel';
import { useHandleDrag } from '../reorder/useHandleDrag';

/** Ends a table drag when the preference slot, controller, or session user changes. */
export function useTableDragBoundary(preferenceKey: string, stop: () => void) {
  const controller = usePreferenceController();
  const userId = usePlatformSelector(platform => platform.session.user.id);
  useLayoutEffect(() => stop, [controller, preferenceKey, userId, stop]);
}

/** Owns temporary listeners until the handle, its window, or its preference slot ends the drag. */
export function useTableHandleDrag(preferenceKey: string) {
  const drag = useHandleDrag();
  useTableDragBoundary(preferenceKey, drag.stop);
  return drag;
}
