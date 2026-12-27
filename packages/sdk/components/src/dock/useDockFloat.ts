import { useLayoutEffect, useRef, type RefObject } from 'react';
import { usePointerDrag, watchBox, type DragPoint } from '../workspace/usePointerDrag';
import { canStartPointerPress } from '../workspace/pointerOwner';
import type { DockEdit, DockPanel } from './dockTypes';
import { programmaticFocus } from './programmaticFocus';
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
  gestureScope: object | undefined,
  generation: string,
  panels: ReadonlyMap<string, DockPanel>,
  minimum: { width: number; height: number },
  onEdit: (edit: DockEdit) => void,
) {
  const { start, cancel } = usePointerDrag<DockFloatingPanel, never>();
  const raised = useRef<HTMLElement[]>([]);
  const live = useRef({ panels, minimum, onEdit });
  useLayoutEffect(() => { live.current = { panels, minimum, onEdit }; });
  useLayoutEffect(() => {
    const canvas = surface.current;
    const root = canvas?.closest<HTMLElement>('[data-dock-layout]');
    if (!canvas || !root || disabled) return;
    const floats = raised.current;
    const press = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !canStartPointerPress(event, root) || event.target.closest('[data-dock-layout]') !== root) return;
      const frame = event.target.closest<HTMLElement>('[data-dock-floating]');
      const panelId = frame?.dataset.dockFloating;
      if (!frame || !panelId) return;
      if (frame.parentElement?.hasAttribute('data-dock-floats')) {
        const index = floats.indexOf(frame);
        if (index !== -1) floats.splice(index, 1);
        floats.push(frame);
        for (let index = floats.length - 1; index >= 0; index--) {
          const candidate = floats[index];
          if (!candidate?.isConnected) floats.splice(index, 1);
          else candidate.style.zIndex = String(index + 1);
        }
      }
      const handle = event.target.closest<HTMLElement>('[data-dock-float-handle], [data-dock-float-resize]');
      if (!handle || (event.shiftKey && handle.hasAttribute('data-dock-float-handle'))) return;
      let bounds = canvas.getBoundingClientRect();
      const box = frame.getBoundingClientRect();
      const initial = { panelId, x: box.left - bounds.left, y: box.top - bounds.top, width: box.width, height: box.height };
      const css = { left: frame.style.left, top: frame.style.top, width: frame.style.width, height: frame.style.height };
      const resize = handle.dataset.dockFloatResize;
      const { width: minWidth, height: minHeight } = floatingGestureMinimum(initial, live.current.panels.get(panelId), live.current.minimum);
      let drawn = initial;
      let dirty = false;
      const previewAt = (pointer: DragPoint) => {
        if (dirty) bounds = canvas.getBoundingClientRect();
        dirty = false;
        const dx = Math.round(pointer.clientX - event.clientX + (box.left - initial.x) - bounds.left);
        const dy = Math.round(pointer.clientY - event.clientY + (box.top - initial.y) - bounds.top);
        const left = resize?.includes('w');
        const top = resize?.includes('n');
        const width = resize?.includes('e') ? Math.max(minWidth, initial.width + dx) : left
          ? Math.min(initial.x + initial.width, Math.max(minWidth, initial.width - dx)) : initial.width;
        const height = resize?.includes('s') ? Math.max(minHeight, initial.height + dy) : top
          ? Math.min(initial.y + initial.height, Math.max(minHeight, initial.height - dy)) : initial.height;
        const x = left ? initial.x + initial.width - width : resize ? initial.x : initial.x + dx;
        const y = top ? initial.y + initial.height - height : resize ? initial.y : initial.y + dy;
        const next = clampFloatingPanel({ panelId, x, y, width, height }, bounds);
        if (!sameBox(drawn, next)) {
          Object.assign(frame.style, { left: `${next.x}px`, top: `${next.y}px`, width: `${next.width}px`, height: `${next.height}px` });
          drawn = next;
        }
        return next;
      };
      const started = start({ pointerId: event.pointerId, pointerType: event.pointerType, button: event.button,
        isPrimary: event.isPrimary, clientX: event.clientX, clientY: event.clientY }, {
        source: handle,
        sourceAttributes: [],
        isSourceAvailable: () => handle.isConnected && handle.closest('[data-dock-layout]') === root,
        immediate: true,
        coalesce: true,
        freshRelease: true,
        shield: root,
        previewMode: 'imperative',
        samePreview: Object.is,
        geometry: refresh => watchBox(canvas, () => { dirty = true; refresh(); }),
        previewAt,
        onDrop: next => {
          if (sameBox(initial, next)) return 'skip';
          live.current.onEdit({ kind: 'float', panel: next });
          return undefined;
        },
        onEnd: () => { Object.assign(frame.style, css); },
      });
      if (started) {
        event.preventDefault();
        const tab = frame.querySelector<HTMLElement>(':scope > .dv-tabs-and-actions-container [aria-selected="true"]');
        programmaticFocus(() => tab?.focus({ preventScroll: true }), 'interaction');
      }
    };
    root.addEventListener('pointerdown', press, true);
    return () => { cancel(); root.removeEventListener('pointerdown', press, true); };
  }, [surface, disabled, scope, gestureScope, generation, start, cancel]);
}

function sameBox(a: DockFloatingPanel, b: DockFloatingPanel) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
