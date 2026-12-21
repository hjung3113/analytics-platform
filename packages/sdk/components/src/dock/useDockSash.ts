import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { motionScroll, prefersReducedMotion } from '@ap/ui';
import { scrollContainerOf, stickyChromeHeight } from '../visibleArea';
import { usePointerDrag, type DragPoint } from '../workspace/usePointerDrag';
import { canStartPointerPress } from '../workspace/pointerOwner';
import { layoutAddress } from './engineModel';
import type { DockEdit, DockRows } from './dockTypes';
import type { Layout } from './engine/tree';
import { measuredPairBounds, type DockBoundary } from './displayModel';
import { DOCK_GAP, dockTrackBoxes, measureDock, type dockGeometry } from './layoutGeometry';
import { RESIZE_END } from './panelGeometry';
import { attachSashProbe } from './sashProbe';

type Box = { width: number; height: number };
type HeldLength = 'left' | 'top' | 'width' | 'height';
type GestureKind = 'split' | 'row';
type PaintLength = (element: HTMLElement | undefined, property: HeldLength, value: number, previous: number | undefined) => void;
type EndReason = 'release' | 'cancel' | 'pointercancel' | 'contextmenu' | 'programmatic';
type GestureControls = {
  isActive: () => boolean;
  paintLength: PaintLength;
  refresh: () => void;
};
type GestureAdapter = {
  kind: GestureKind;
  generation: string;
  held: { host: HTMLElement; body: HTMLElement; width: number; height: number }[];
  separators: { handle: HTMLElement }[];
  holdBox?: Box;
  focusSource?: boolean;
  endOnContextMenu?: boolean;
  settleReasons: readonly EndReason[];
  previewAt: (point: DragPoint, paintLength: PaintLength) => void;
  hasChanged: () => boolean;
  buildEdit: () => DockEdit;
  onStart?: (controls: GestureControls) => (() => void) | void;
  onMove?: (point: DragPoint) => void;
};

const ROW_HIT = 12;
export const EDGE_SCROLL_ZONE = 48;
const EDGE_SCROLL_MAX = 24;
const EDGE_SCROLL_STEP_REDUCED = 12;

function writeRange(handle: HTMLElement, min: string, max: string, now: string) {
  handle.setAttribute('aria-valuemin', min);
  handle.setAttribute('aria-valuemax', max);
  handle.setAttribute('aria-valuenow', now);
}

function measureHeldBodies(container: Element | undefined, root: HTMLElement) {
  if (!container) return [];
  return [...container.querySelectorAll<HTMLElement>('[data-dock-panel][data-dock-visible="true"]')]
    .filter(host => host.closest('[data-dock-layout]') === root)
    .flatMap(host => {
      const body = host.querySelector<HTMLElement>(':scope > [data-dock-panel-content]');
      return body ? [{ host, body, width: host.clientWidth, height: host.clientHeight }] : [];
    });
}

type Settings = {
  root: RefObject<HTMLElement | null>;
  surface: RefObject<HTMLElement | null>;
  generation: string;
  rowGeneration: string;
  enabled: boolean;
  size: RefObject<Box | null>;
  geometry: ReturnType<typeof dockGeometry>;
  addressLayout: Layout;
  rows?: DockRows;
  readPx?: (value: number) => number;
  scope?: string;
  gestureScope?: object;
  onEdit: (edit: DockEdit) => void;
};

export function useDockSash(settings: Settings) {
  const { start, cancel } = usePointerDrag<DragPoint, never>();
  const live = useRef(settings);
  const active = useRef<{ kind: GestureKind; cancel: () => void; settle?: () => void } | null>(null);
  useLayoutEffect(() => { live.current = settings; });
  useLayoutEffect(() => () => { cancel(); active.current?.cancel(); }, [cancel, settings.scope, settings.gestureScope, settings.enabled]);
  useLayoutEffect(() => () => {
    if (active.current?.kind !== 'split') return;
    cancel();
    active.current?.cancel();
  }, [cancel, settings.generation]);
  useLayoutEffect(() => () => {
    if (active.current?.kind !== 'row') return;
    cancel();
    active.current?.cancel();
  }, [cancel, settings.rowGeneration]);

  const begin = useCallback((event: PointerEvent, source: HTMLElement | null, build: (root: HTMLElement, box: HTMLElement) => GestureAdapter | null) => {
    const { root: rootRef, surface, scope, gestureScope, enabled } = live.current;
    const root = rootRef.current;
    const box = surface.current;
    const press = {
      pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary,
      clientX: event.clientX, clientY: event.clientY, button: event.button ?? 0,
    };
    if (!root || !box || !source || !enabled || !canStartPointerPress(press, root)) return;
    active.current?.settle?.();
    const current = live.current;
    if (active.current || scope !== current.scope || gestureScope !== current.gestureScope || !current.enabled) return;
    const adapter = build(root, box);
    if (!adapter) return;
    const currentGeneration = () => adapter.kind === 'split' ? live.current.generation : live.current.rowGeneration;
    if (adapter.generation !== currentGeneration()) return;

    const committedLengths = new Map<HTMLElement, Map<HeldLength, string>>();
    const paintLength: PaintLength = (element, property, value, previous) => {
      if (!element || value === previous) return;
      let lengths = committedLengths.get(element);
      if (!lengths) {
        lengths = new Map();
        committedLengths.set(element, lengths);
      }
      if (!lengths.has(property)) lengths.set(property, element.style[property]);
      element.style[property] = `${value}px`;
    };
    const boxSize = adapter.holdBox ? { width: box.style.width, height: box.style.height } : undefined;
    const freeze = () => {
      root.setAttribute('data-dock-resizing', '');
      if (adapter.holdBox) {
        box.setAttribute('data-dock-held', '');
        box.style.width = `${adapter.holdBox.width}px`;
        box.style.height = `${adapter.holdBox.height}px`;
      }
      adapter.held.forEach(({ host, body, width, height }) => {
        host.setAttribute('data-dock-frozen', '');
        body.style.width = `${width}px`;
        body.style.height = `${height}px`;
      });
    };
    let detachAdapter: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cleaned = false;
    const stopAdapter = () => {
      detachAdapter?.();
      detachAdapter = undefined;
    };
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      timer = undefined;
      stopAdapter();
      for (const [element, lengths] of committedLengths) {
        for (const [property, value] of lengths) element.style[property] = value;
      }
      for (const { handle } of adapter.separators) {
        // React can commit new separator bounds while a held preview owns the ARIA attributes.
        const [min, max, now] = handle.dataset.dockSashBounds?.split(' ') ?? [];
        if (min !== undefined && max !== undefined && now !== undefined) writeRange(handle, min, max, now);
      }
      adapter.held.forEach(({ host, body }) => {
        host.removeAttribute('data-dock-frozen');
        body.style.width = '';
        body.style.height = '';
      });
      if (boxSize) {
        box.removeAttribute('data-dock-held');
        Object.assign(box.style, boxSize);
      }
      root.removeAttribute('data-dock-resizing');
      if (source.hasPointerCapture?.(press.pointerId)) source.releasePointerCapture(press.pointerId);
      if (active.current?.cancel === cleanup) active.current = null;
      root.dispatchEvent(new Event(RESIZE_END));
    };
    const isActive = () => !cleaned && active.current?.cancel === cleanup;
    const settle = () => {
      if (active.current?.cancel !== cleanup) return;
      cleanup();
      // A resize-end handler can synchronously change scope or layout.
      if (scope !== live.current.scope || gestureScope !== live.current.gestureScope || adapter.generation !== currentGeneration() || !live.current.enabled) return;
      if (adapter.hasChanged()) flushSync(() => live.current.onEdit(adapter.buildEdit()));
    };
    const started = start(press, {
      source,
      sourceAttributes: [],
      isSourceAvailable: () => source.isConnected && source.closest('[data-dock-layout]') === root,
      immediate: true,
      coalesce: true,
      freshRelease: 'last',
      endOnContextMenu: adapter.endOnContextMenu,
      shield: root,
      previewMode: 'imperative',
      samePreview: Object.is,
      onStart: () => {
        active.current = { kind: adapter.kind, cancel: cleanup };
        // Focus can synchronously change scope and cancel the gesture before freezing or starting loops.
        if (adapter.focusSource) {
          source.focus();
          if (!isActive()) return;
        }
        freeze();
        const detach = adapter.onStart?.({
          isActive,
          paintLength,
          refresh: () => {
            if (!isActive()) return;
            adapter.previewAt(press, paintLength);
          },
        });
        if (detach) detachAdapter = detach;
      },
      onMove: point => { adapter.onMove?.(point); },
      previewAt: point => {
        if (isActive()) adapter.previewAt(point, paintLength);
        return point;
      },
      onDrop: () => undefined,
      onEnd: (reason, last) => {
        if (!adapter.settleReasons.includes(reason)) { cleanup(); return; }
        stopAdapter();
        // Wait for any Scope or layout change from the same event before allowing the edit.
        if (reason !== 'release') adapter.previewAt(last, paintLength);
        if (active.current?.cancel === cleanup) active.current.settle = settle;
        timer = setTimeout(settle, 0);
      },
    });
    if (started) event.preventDefault();
  }, [start]);

  const pressSash = useCallback((event: PointerEvent, boundary: DockBoundary) => {
    const target = event.target;
    const source = target instanceof Element ? target.closest<HTMLElement>('[data-dock-separator]') : null;
    begin(event, source, root => {
      const { size, geometry, addressLayout, generation } = live.current;
      const dimensions = size.current ?? root.getBoundingClientRect();
      const address = layoutAddress(addressLayout, boundary.path);
      if (!address) return null;
      const split = measureDock(geometry, dimensions).splits.find(item =>
        item.path.length === boundary.path.length && item.path.every((index, at) => index === boundary.path[at]));
      const branch = source?.parentElement;
      const first = split?.tracks[boundary.index];
      if (!split || !branch?.hasAttribute('data-dock-split') || first === undefined || split.tracks[boundary.index + 1] === undefined) return null;
      const vertical = boundary.dir === 'row';
      const coordinate = (pointer: DragPoint) => vertical ? pointer.clientX : pointer.clientY;
      const origin = coordinate(event);
      const held = measureHeldBodies(branch, root);
      let tracks = split.tracks;
      let trackBoxes = dockTrackBoxes(tracks);
      const frames = [...branch.querySelectorAll<HTMLElement>(':scope > :is([data-dock-group], [data-dock-split])')];
      const separators = [...branch.querySelectorAll<HTMLElement>(':scope > [data-dock-sash-index]')].map(handle => ({
        handle, index: Number(handle.dataset.dockSashIndex),
      }));
      const position = vertical ? 'left' : 'top';
      const extent = vertical ? 'width' : 'height';
      const applyDelta = (delta: number, paintLength: PaintLength) => {
        const next = pushTracks(split.tracks, split.minimums, boundary.index, delta);
        if (next.every((value, index) => tracks[index] === value)) return;
        const nextBoxes = dockTrackBoxes(next);
        // These lengths apply to the frames alone. A nested split's committed
        // percentages keep following its containing frame without inheriting a change.
        nextBoxes.forEach(({ offset, extent: trackExtent }, index) => {
          const before = trackBoxes[index];
          paintLength(frames[index], position, offset, before?.offset);
          // A track narrower than its share of the gap has no visible width. CSS clamps the settled length there, but drops a negative assignment.
          paintLength(frames[index], extent, Math.max(0, trackExtent), before && Math.max(0, before.extent));
        });
        for (const { handle, index } of separators) {
          const after = nextBoxes[index + 1];
          if (after) paintLength(handle, position, after.separator, trackBoxes[index + 1]?.separator);
          if (tracks[index] === next[index] && tracks[index + 1] === next[index + 1]) continue;
          const before = next[index] ?? 0;
          const pair = before + (next[index + 1] ?? 0);
          if (pair <= 0) continue;
          const { min, max, now } = measuredPairBounds(pair, Math.round(before / pair * 100), split.minimums[index] ?? 0, split.minimums[index + 1] ?? 0);
          writeRange(handle, String(min), String(max), String(now));
        }
        tracks = next;
        trackBoxes = nextBoxes;
      };
      return {
        kind: 'split',
        generation,
        held,
        separators,
        holdBox: dimensions,
        endOnContextMenu: true,
        settleReasons: ['release', 'pointercancel', 'contextmenu'],
        previewAt: (point, paintLength) => applyDelta(Math.round(coordinate(point) - origin), paintLength),
        hasChanged: () => tracks.some((value, index) => split.tracks[index] !== value),
        buildEdit: () => ({ kind: 'resize', path: address, px: tracks, index: boundary.index, limits: split.minimums.map(minimum => ({ minimum, maximum: Infinity })) }),
        onStart: ({ paintLength }) => attachSashProbe(root, (panelId, width) => {
          if (!vertical || !boundary.before.includes(panelId) || !Number.isFinite(width)) return;
          applyDelta(Math.round(width - first), paintLength);
        }),
      };
    });
  }, [begin]);

  const pressRow = useCallback((event: PointerEvent, index: number) => {
    const target = event.target;
    const source = target instanceof Element ? target.closest<HTMLElement>('[data-dock-row-separator]') : null;
    begin(event, source, (root, box) => {
      const { rows, rowGeneration } = live.current;
      const startPx = rows?.heights[index];
      if (!rows || !source || startPx === undefined) return null;
      const startHeights = [...rows.heights];
      const frames = [...box.querySelectorAll<HTMLElement>(':scope > :is([data-dock-group], [data-dock-split])')];
      const separators = [...box.querySelectorAll<HTMLElement>(':scope > [data-dock-row-separator]')]
        .map(handle => ({ handle, index: Number(handle.dataset.dockRowSeparator) }));
      const held = measureHeldBodies(frames[index], root);
      const frameTops: number[] = [];
      const handleTops: number[] = [];
      let edge = 0;
      startHeights.forEach((height, at) => {
        frameTops.push(edge);
        edge += height;
        const hasNext = at < startHeights.length - 1;
        handleTops.push(edge + (hasNext ? DOCK_GAP / 2 : 0) - ROW_HIT / 2);
        edge += DOCK_GAP;
      });
      const surfaceHeight = startHeights.reduce((sum, height) => sum + height, 0) + Math.max(0, startHeights.length - 1) * DOCK_GAP;
      const startY = event.clientY;
      const rowState = {
        applied: startPx,
        lastY: startY,
        startScroll: 0,
        container: null as HTMLElement | null,
      };
      const clampRow = (px: number) => {
        const current = live.current.rows;
        const maximum = current?.maximum ?? startPx;
        const minimum = current?.minimums[index] ?? 0;
        const readPx = live.current.readPx ?? Math.round;
        return Math.min(Math.max(maximum, startPx), Math.max(minimum, readPx(px)));
      };
      const applyRow = (next: number, paintLength: PaintLength) => {
        if (next === rowState.applied) return;
        const delta = next - startPx;
        const prevDelta = rowState.applied - startPx;
        paintLength(frames[index], 'height', next, rowState.applied);
        for (let at = index + 1; at < frames.length; at += 1) {
          const baseTop = frameTops[at];
          if (baseTop !== undefined) paintLength(frames[at], 'top', baseTop + delta, baseTop + prevDelta);
        }
        for (const { handle, index: handleIndex } of separators) {
          if (handleIndex < index) continue;
          const baseTop = handleTops[handleIndex];
          if (baseTop !== undefined) paintLength(handle, 'top', baseTop + delta, baseTop + prevDelta);
        }
        paintLength(box, 'height', surfaceHeight + delta, surfaceHeight + prevDelta);
        const min = live.current.rows?.minimums[index] ?? 0;
        const max = Math.max(live.current.rows?.maximum ?? startPx, startPx);
        writeRange(source, String(Math.round(min)), String(Math.round(max)), String(Math.round(next)));
        rowState.applied = next;
      };
      const follow = (paintLength: PaintLength) => {
        const scrollTop = rowState.container?.scrollTop ?? 0;
        applyRow(clampRow(startPx + (rowState.lastY - startY) + (scrollTop - rowState.startScroll)), paintLength);
      };
      return {
        kind: 'row',
        generation: rowGeneration,
        held,
        separators,
        focusSource: true,
        settleReasons: ['release'],
        onMove: point => { rowState.lastY = point.clientY; },
        previewAt: (point, paintLength) => {
          rowState.lastY = point.clientY;
          follow(paintLength);
        },
        hasChanged: () => rowState.applied !== startPx,
        buildEdit: () => ({
          kind: 'resizeRow',
          index,
          heights: startHeights.map((height, at) => (at === index ? rowState.applied : height)),
        }),
        onStart: ({ isActive, paintLength }) => {
          const container = scrollContainerOf(root);
          rowState.container = container;
          rowState.startScroll = container?.scrollTop ?? 0;
          const page = root.closest('[data-platform-page]');
          let frame: number | undefined;
          const tick = () => {
            if (!isActive()) return;
            frame = requestAnimationFrame(tick);
            if (!container) return;
            const rect = container.getBoundingClientRect();
            const top = rect.top + stickyChromeHeight(page);
            const bottom = rect.top + container.clientHeight;
            const up = top + EDGE_SCROLL_ZONE - rowState.lastY;
            const down = rowState.lastY - (bottom - EDGE_SCROLL_ZONE);
            const depth = Math.min(EDGE_SCROLL_ZONE, Math.max(up, down));
            if (depth <= 0) return;
            const step = prefersReducedMotion() ? EDGE_SCROLL_STEP_REDUCED : Math.max(2, Math.round((depth / EDGE_SCROLL_ZONE) * EDGE_SCROLL_MAX));
            const dy = up > 0 && up >= down ? -step : step;
            if (dy < 0 && container.scrollTop <= 0) return;
            const next = clampRow(startPx + (rowState.lastY - startY) + (container.scrollTop + dy - rowState.startScroll));
            // The row would not change any more (its minimum or the visible maximum): nothing to follow.
            if (next === rowState.applied) return;
            // The row grows first (the page gets taller), then the page scrolls into the room it made; a page that stops short is followed again.
            applyRow(next, paintLength);
            if (!isActive()) return;
            const before = container.scrollTop;
            motionScroll(container, () => { container.scrollTop = before + dy; });
            if (container.scrollTop !== before + dy) follow(paintLength);
          };
          frame = requestAnimationFrame(tick);
          return () => {
            if (frame !== undefined) cancelAnimationFrame(frame);
            frame = undefined;
          };
        },
      };
    });
  }, [begin]);

  return { pressSash, pressRow };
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
