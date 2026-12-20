import { useLayoutEffect, type RefObject } from 'react';
import type { DockEdit, DockPanel } from './dockTypes';
import { clampFloatingPanel, type DockFloatingPanel } from './schema';

export function floatingGestureMinimum(
  box: Pick<DockFloatingPanel, 'width' | 'height'>,
  panel: Pick<DockPanel, 'minWidth' | 'minHeight'> | undefined,
  minimum: { width: number; height: number },
) {
  return {
    width: Math.min(box.width, panel?.minWidth ?? minimum.width),
    height: Math.min(box.height, panel?.minHeight ?? minimum.height),
  };
}

export function useDockFloat(
  surface: RefObject<HTMLElement | null>,
  disabled: boolean,
  scope: string | undefined,
  panels: ReadonlyMap<string, DockPanel>,
  minimum: { width: number; height: number },
  onEdit: (edit: DockEdit) => void,
) {
  useLayoutEffect(() => {
    const element = surface.current?.closest<HTMLElement>('[data-dock-layout]');
    if (!element || disabled) return;
    const doc = element.ownerDocument;
    let cancel: (() => void) | undefined;
    const press = (event: PointerEvent) => {
      const handle = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-dock-float-handle], [data-dock-float-resize]') : null;
      const frame = handle?.closest<HTMLElement>('[data-dock-floating]');
      const panelId = frame?.dataset.dockFloating;
      if (!handle || !frame || !panelId || event.button !== 0 || handle.closest('[data-dock-layout]') !== element) return;
      if (event.shiftKey && handle.hasAttribute('data-dock-float-handle')) return;
      cancel?.();
      event.preventDefault();
      const bounds = element.getBoundingClientRect();
      const box = frame.getBoundingClientRect();
      const initial = { panelId, x: box.left - bounds.left, y: box.top - bounds.top, width: box.width, height: box.height };
      let next: DockFloatingPanel = initial;
      const css = { left: frame.style.left, top: frame.style.top, width: frame.style.width, height: frame.style.height };
      const resize = handle.dataset.dockFloatResize;
      const { width: minWidth, height: minHeight } = floatingGestureMinimum(initial, panels.get(panelId), minimum);
      const move = (pointer: PointerEvent) => {
        if (pointer.pointerId !== event.pointerId) return;
        const dx = Math.round(pointer.clientX - event.clientX);
        const dy = Math.round(pointer.clientY - event.clientY);
        const left = resize?.includes('w');
        const top = resize?.includes('n');
        const width = resize?.includes('e') ? Math.max(minWidth, initial.width + dx) : left
          ? Math.min(initial.x + initial.width, Math.max(minWidth, initial.width - dx)) : initial.width;
        const height = resize?.includes('s') ? Math.max(minHeight, initial.height + dy) : top
          ? Math.min(initial.y + initial.height, Math.max(minHeight, initial.height - dy)) : initial.height;
        const x = left ? initial.x + initial.width - width : resize ? initial.x : initial.x + dx;
        const y = top ? initial.y + initial.height - height : resize ? initial.y : initial.y + dy;
        next = clampFloatingPanel({ panelId, x, y, width, height }, bounds);
        Object.assign(frame.style, { left: `${next.x}px`, top: `${next.y}px`, width: `${next.width}px`, height: `${next.height}px` });
      };
      const end = (pointer: PointerEvent) => {
        if (pointer.pointerId !== event.pointerId) return;
        cancel?.();
        if (pointer.type === 'pointerup' && Object.entries(next).some(([key, value]) => initial[key as keyof DockFloatingPanel] !== value)) {
          onEdit({ kind: 'float', panel: next });
        }
      };
      cancel = () => {
        Object.assign(frame.style, css);
        doc.removeEventListener('pointermove', move);
        doc.removeEventListener('pointerup', end);
        doc.removeEventListener('pointercancel', end);
        cancel = undefined;
      };
      doc.addEventListener('pointermove', move);
      doc.addEventListener('pointerup', end);
      doc.addEventListener('pointercancel', end);
    };
    element.addEventListener('pointerdown', press);
    return () => { cancel?.(); element.removeEventListener('pointerdown', press); };
  }, [surface, disabled, scope, panels, minimum, onEdit]);
}
