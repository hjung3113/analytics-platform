import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { usePointerDrag, type DragPoint } from '../workspace/usePointerDrag';
import { layoutAddress } from './engineModel';
import type { DockEdit } from './dockTypes';
import type { Layout } from './engine/tree';
import { measuredPairBounds, type DockBoundary } from './displayModel';
import { clearDockEdges, measureDock, paintDockEdges, type dockGeometry } from './layoutGeometry';
import { RESIZE_END } from './panelGeometry';
import { attachSashProbe } from './sashProbe';

type Box = { width: number; height: number };
type Settings = {
  root: RefObject<HTMLElement | null>;
  surface: RefObject<HTMLElement | null>;
  generation: string;
  enabled: boolean;
  size: RefObject<Box | null>;
  geometry: ReturnType<typeof dockGeometry>;
  addressLayout: Layout;
  scope?: string;
  gestureScope?: object;
  onEdit: (edit: DockEdit) => void;
};

export function useDockSash(settings: Settings) {
  const { start, cancel } = usePointerDrag<DragPoint, never>();
  const live = useRef(settings);
  const active = useRef<{ cancel: () => void; settle?: () => void } | null>(null);
  useLayoutEffect(() => { live.current = settings; });
  useLayoutEffect(() => () => { cancel(); active.current?.cancel(); }, [cancel, settings.scope, settings.gestureScope, settings.generation, settings.enabled]);

  return useCallback((event: PointerEvent, boundary: DockBoundary) => {
    const { root: rootRef, surface, size, geometry, addressLayout, scope, gestureScope, generation, enabled } = live.current;
    const root = rootRef.current;
    const target = event.target;
    const source = target instanceof Element ? target.closest<HTMLElement>('[data-dock-separator]') : null;
    if (!root || !source || !enabled || event.button > 0) return;
    active.current?.settle?.();
    if (active.current || scope !== live.current.scope || generation !== live.current.generation || !live.current.enabled) return;
    const dimensions = size.current ?? root.getBoundingClientRect();
    const address = layoutAddress(addressLayout, boundary.path);
    if (!address) return;
    const split = measureDock(geometry, dimensions).splits.find(item =>
      item.path.length === boundary.path.length && item.path.every((index, at) => index === boundary.path[at]));
    const box = surface.current;
    const branch = source.parentElement;
    const first = split?.tracks[boundary.index];
    if (!split || !box || !branch?.hasAttribute('data-dock-split') || first === undefined || split.tracks[boundary.index + 1] === undefined) return;
    const vertical = boundary.dir === 'row';
    const coordinate = (pointer: DragPoint) => vertical ? pointer.clientX : pointer.clientY;
    const origin = coordinate(event);
    const hosts = [...branch.querySelectorAll<HTMLElement>('[data-dock-panel][data-dock-visible="true"]')]
      .filter(host => host.closest('[data-dock-layout]') === root);
    const held = hosts.flatMap(host => {
      const body = host.querySelector<HTMLElement>(':scope > [data-dock-panel-content]');
      return body ? [{ host, body, width: host.clientWidth, height: host.clientHeight }] : [];
    });
    let tracks = split.tracks;
    const separators = [...branch.querySelectorAll<HTMLElement>(':scope > [data-dock-sash-index]')].map(handle => ({
      handle, index: Number(handle.dataset.dockSashIndex),
      attributes: ['aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map(name => ({ name, initial: handle.getAttribute(name) })),
    }));
    const boxSize = { width: box.style.width, height: box.style.height };
    const freeze = () => {
      root.setAttribute('data-dock-resizing', '');
      box.setAttribute('data-dock-held', '');
      box.style.width = `${dimensions.width}px`;
      box.style.height = `${dimensions.height}px`;
      held.forEach(({ host, body, width, height }) => {
        host.setAttribute('data-dock-frozen', '');
        body.style.width = `${width}px`;
        body.style.height = `${height}px`;
      });
    };
    let delta = 0;
    const preview = () => {
      const next = pushTracks(split.tracks, split.minimums, boundary.index, delta);
      if (next.every((value, index) => tracks[index] === value)) return;
      paintDockEdges(branch, split.id, next, tracks);
      for (const { handle, index } of separators) {
        if (tracks[index] === next[index] && tracks[index + 1] === next[index + 1]) continue;
        const before = next[index] ?? 0;
        const pair = before + (next[index + 1] ?? 0);
        if (pair <= 0) continue;
        const { min, max, now } = measuredPairBounds(pair, Math.round(before / pair * 100), split.minimums[index] ?? 0, split.minimums[index + 1] ?? 0);
        handle.setAttribute('aria-valuemin', String(min));
        handle.setAttribute('aria-valuemax', String(max));
        handle.setAttribute('aria-valuenow', String(now));
      }
      tracks = next;
    };
    let detachProbe: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      clearDockEdges(branch, split.id, split.tracks.length);
      for (const { handle, attributes } of separators) for (const { name, initial } of attributes) {
        if (initial !== null) handle.setAttribute(name, initial);
      }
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
      detachProbe?.();
      active.current = null;
      root.dispatchEvent(new Event(RESIZE_END));
    };
    const settle = () => {
      if (active.current?.cancel !== cleanup) return;
      cleanup();
      // A resize-end handler can synchronously change scope or layout.
      if (scope !== live.current.scope || gestureScope !== live.current.gestureScope || generation !== live.current.generation || !live.current.enabled) return;
      if (tracks.some((value, index) => split.tracks[index] !== value)) {
        live.current.onEdit({ kind: 'resize', path: address, px: tracks, index: boundary.index, limits: split.minimums.map(minimum => ({ minimum, maximum: Infinity })) });
      }
    };
    const started = start({ ...event, pointerId: event.pointerId, pointerType: event.pointerType,
      clientX: event.clientX, clientY: event.clientY, button: event.button ?? 0, isPrimary: event.isPrimary }, {
      source,
      sourceAttributes: [],
      isSourceAvailable: () => source.isConnected && source.closest('[data-dock-layout]') === root,
      immediate: true,
      coalesce: true,
      freshRelease: 'last',
      endOnContextMenu: true,
      shield: root,
      previewMode: 'imperative',
      samePreview: Object.is,
      onStart: () => {
        active.current = { cancel: cleanup };
        freeze();
        detachProbe = attachSashProbe(root, (panelId, width) => {
          if (!vertical || !boundary.before.includes(panelId) || !Number.isFinite(width)) return;
          delta = Math.round(width - first);
          preview();
        });
      },
      previewAt: point => {
        delta = Math.round(coordinate(point) - origin);
        preview();
        return point;
      },
      onDrop: () => undefined,
      onEnd: (reason, last) => {
        if (reason !== 'release' && reason !== 'pointercancel' && reason !== 'contextmenu') { cleanup(); return; }
        // Native sashes settle on up, cancel or context menu. Wait for any
        // Scope change from the same event before allowing the edit.
        if (reason !== 'release') {
          delta = Math.round(coordinate(last) - origin);
          preview();
        }
        if (active.current) active.current.settle = settle;
        timer = setTimeout(settle, 0);
      },
    });
    if (started) event.preventDefault();
  }, [start]);

}


/** Consume the space on the shrinking side, nearest siblings first. */
function pushTracks(start: number[], minimums: number[], index: number, delta: number) {
  const tracks = [...start];
  const step = delta < 0 ? -1 : 1;
  const growing = delta < 0 ? index + 1 : index;
  let remaining = Math.abs(delta);
  for (let at = growing + step; at >= 0 && at < tracks.length && remaining > 0; at += step) {
    const current = tracks[at] ?? 0;
    const available = Math.max(0, current - Math.max(1, minimums[at] ?? 0));
    const taken = Math.min(remaining, available);
    tracks[at] = current - taken;
    tracks[growing] = (tracks[growing] ?? 0) + taken;
    remaining -= taken;
  }
  return tracks;
}
