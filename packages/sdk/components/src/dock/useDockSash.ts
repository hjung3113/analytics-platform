import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { drawEngineLayout, layoutAddress, layoutPath } from './engineModel';
import type { DockEdit, DockPanel } from './dockTypes';
import type { Layout } from './engine/tree';
import type { DockBoundary } from './displayModel';
import { resizeLayout, resizePair } from './engine/edit';
import { DOCK_GAP } from './layoutGeometry';
import { RESIZE_END } from './DockGroup';

type Box = { width: number; height: number };
type Settings = {
  root: RefObject<HTMLElement | null>;
  surface: RefObject<HTMLElement | null>;
  generation: string;
  enabled: boolean;
  size: RefObject<Box | null>;
  drawing: Layout;
  addressLayout: Layout;
  panels: readonly DockPanel[];
  minimum: Box;
  scope?: string;
  onEdit: (edit: DockEdit) => void;
};

export const DOCK_PROBE_SIZE_EVENT = 'dock-test-panel-size';

export function useDockSash(settings: Settings) {
  const live = useRef(settings);
  const active = useRef<{ cancel: () => void; settle?: () => void } | null>(null);
  useLayoutEffect(() => { live.current = settings; });
  useLayoutEffect(() => () => { active.current?.cancel(); }, [settings.scope, settings.generation, settings.enabled]);

  return useCallback((event: PointerEvent, boundary: DockBoundary) => {
    const { root: rootRef, surface, size, drawing, addressLayout, panels, minimum, scope, generation, enabled } = live.current;
    const root = rootRef.current;
    if (!root || !enabled || event.button > 0) return;
    active.current?.settle?.();
    if (active.current || scope !== live.current.scope || generation !== live.current.generation || !live.current.enabled) return;
    const dimensions = size.current ?? root.getBoundingClientRect();
    const address = layoutAddress(addressLayout, boundary.path);
    if (!address) return;
    const path = layoutPath(drawing, address, 'drawing');
    // A single row fills the drawn surface. Use its observed extent for the
    // gesture, including a resize delivered just before this pointer press.
    const single = drawing.mode === 'stack' && drawing.rows.length === 1 ? drawing.rows[0] : undefined;
    const measured: Layout = single ? { mode: 'stack', rows: [{ ...single, px: dimensions.height }] } : drawing;
    const original = drawEngineLayout(measured, panels, minimum, dimensions, DOCK_GAP);
    const split = original.splits.find(item => item.path.length === path.length && item.path.every((index, at) => index === path[at]));
    if (!split) return;
    const first = split.tracks[boundary.index];
    const second = split.tracks[boundary.index + 1];
    if (first === undefined || second === undefined) return;
    event.preventDefault();
    const doc = root.ownerDocument;
    const viewport = doc.defaultView;
    const vertical = boundary.dir === 'row';
    const coordinate = (pointer: PointerEvent) => vertical ? pointer.clientX : pointer.clientY;
    const origin = coordinate(event);
    const hosts = [...root.querySelectorAll<HTMLElement>('[data-dock-panel][data-dock-visible="true"]')]
      .filter(host => host.closest('[data-dock-layout]') === root);
    const held = hosts.flatMap(host => {
      const body = host.querySelector<HTMLElement>(':scope > [data-dock-panel-content]');
      return body ? [{ host, body, width: host.clientWidth, height: host.clientHeight }] : [];
    });
    const frames = [...root.querySelectorAll<HTMLElement>('[data-dock-group]:not([data-dock-floating])')]
      .filter(frame => frame.closest('[data-dock-layout]') === root);
    const clearPreview = (frame: HTMLElement) => {
      for (const side of ['left', 'top', 'width', 'height']) frame.style.removeProperty(`--dock-sash-${side}`);
    };
    const handle = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-dock-separator]') : null;
    const handlePosition = handle?.style.translate ?? '';
    const range: [number, number] = [split.limits[boundary.index]?.minimum ?? 0, split.limits[boundary.index + 1]?.minimum ?? 0];
    let tracks = split.tracks;
    root.setAttribute('data-dock-resizing', '');
    const box = surface.current;
    const boxSize = { width: box?.style.width ?? '', height: box?.style.height ?? '' };
    if (box) {
      box.setAttribute('data-dock-held', '');
      box.style.width = `${dimensions.width}px`;
      box.style.height = `${dimensions.height}px`;
    }
    held.forEach(({ host, body, width, height }) => {
      host.setAttribute('data-dock-frozen', '');
      body.style.width = `${width}px`;
      body.style.height = `${height}px`;
    });
    const preview = (delta: number) => {
      const next = resizePair(split.tracks, boundary.index, Math.round(delta), range);
      if (next.every((value, index) => tracks[index] === value)) return;
      tracks = next;
      const applied = (tracks[boundary.index] ?? first) - first;
      const projected = resizeLayout(measured, address, tracks, boundary.index, split.limits).layout;
      const placements = drawEngineLayout(projected, panels, minimum, dimensions, DOCK_GAP).groups;
      placements.forEach(({ box }, index) => {
        const frame = frames[index];
        const before = original.groups[index]?.box;
        if (!frame || !before) return;
        if (box.x !== before.x || box.width !== before.width || box.y !== before.y || box.height !== before.height) {
          frame.style.setProperty('--dock-sash-left', `${box.x}px`);
          frame.style.setProperty('--dock-sash-top', `${box.y}px`);
          frame.style.setProperty('--dock-sash-width', `${box.width}px`);
          frame.style.setProperty('--dock-sash-height', `${box.height}px`);
        } else clearPreview(frame);
      });
      if (handle) handle.style.translate = vertical ? `${applied}px 0` : `0 ${applied}px`;
    };
    const move = (pointer: PointerEvent) => { if (pointer.pointerId === event.pointerId) preview(coordinate(pointer) - origin); };
    const probe = (input: Event) => {
      if (vertical && input instanceof CustomEvent && typeof input.detail === 'number') preview(input.detail - first);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      frames.forEach(clearPreview);
      if (handle) handle.style.translate = handlePosition;
      held.forEach(({ host, body }) => {
        host.removeAttribute('data-dock-frozen');
        body.style.width = '';
        body.style.height = '';
      });
      if (box) {
        box.removeAttribute('data-dock-held');
        Object.assign(box.style, boxSize);
      }
      root.removeAttribute('data-dock-resizing');
      doc.removeEventListener('pointermove', move);
      doc.removeEventListener('pointerup', finish);
      doc.removeEventListener('pointercancel', finish);
      viewport?.removeEventListener('pointerup', finish);
      viewport?.removeEventListener('pointercancel', finish);
      doc.removeEventListener('contextmenu', finish);
      root.removeEventListener(DOCK_PROBE_SIZE_EVENT, probe);
      active.current = null;
      root.dispatchEvent(new Event(RESIZE_END));
    };
    const settle = () => {
      if (active.current?.cancel !== cleanup) return;
      cleanup();
      // A resize-end handler can synchronously change scope or layout.
      if (scope !== live.current.scope || generation !== live.current.generation || !live.current.enabled) return;
      if (tracks.some((value, index) => split.tracks[index] !== value)) {
        live.current.onEdit({ kind: 'resize', path: address, px: tracks, index: boundary.index, limits: split.limits });
      }
    };
    const finish = (pointer: Event) => {
      if (pointer.type !== 'contextmenu' && (pointer as PointerEvent).pointerId !== event.pointerId) return;
      if (active.current?.cancel !== cleanup || active.current.settle) return;
      doc.removeEventListener('pointermove', move);
      root.removeEventListener(DOCK_PROBE_SIZE_EVENT, probe);
      active.current.settle = settle;
      // React may publish a scope change in the same input. Let that commit
      // cancel this edit while the last dragged geometry stays on screen.
      timer = setTimeout(settle, 0);
    };
    active.current = { cancel: cleanup };
    doc.addEventListener('pointermove', move);
    doc.addEventListener('pointerup', finish);
    doc.addEventListener('pointercancel', finish);
    viewport?.addEventListener('pointerup', finish);
    viewport?.addEventListener('pointercancel', finish);
    doc.addEventListener('contextmenu', finish);
    root.addEventListener(DOCK_PROBE_SIZE_EVENT, probe);
  }, []);
}
