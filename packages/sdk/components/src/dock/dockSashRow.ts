import { motionScroll, prefersReducedMotion } from '@ap/ui';
import { coveredAbove, scrollContainerOf, stickyChromeHeight } from '../visibleArea';
import type { DragPoint } from '../workspace/usePointerDrag';
import type { DockRows } from './dockTypes';
import { DOCK_GAP } from './layoutGeometry';
import {
  measureHeldBodies,
  writeRange,
  type BoundGestureAdapter,
  type PaintLength,
  type RowSeparatorDescriptor,
} from './dockSashGesture';

const ROW_HIT = 12;
export const EDGE_SCROLL_ZONE = 48;
const EDGE_SCROLL_MAX = 24;
const EDGE_SCROLL_STEP_REDUCED = 12;

export type RowProposal = { height: number };

export function bindRowGesture(params: {
  root: HTMLElement;
  box: HTMLElement;
  source: HTMLElement;
  descriptor: RowSeparatorDescriptor;
  origin: DragPoint;
  rows: DockRows;
  generation: string;
  revision: number;
  readLive: () => { rows?: DockRows; readPx?: (value: number) => number };
}): BoundGestureAdapter | null {
  const { root, box, source, descriptor, origin, rows, generation, revision, readLive } = params;
  const { index } = descriptor;
  const startPx = rows.heights[index];
  if (startPx === undefined) return null;
  const startHeights = [...rows.heights];
  const frames = [...box.querySelectorAll<HTMLElement>(':scope > :is([data-dock-group], [data-dock-split])')];
  const separators = [...box.querySelectorAll<HTMLElement>(':scope > [data-dock-row-separator]')]
    .map(handle => ({ handle, index: Number(handle.dataset.dockRowSeparator) }));
  // Measured after focus returns so a same-row tab change freezes the newly visible body.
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
  const startY = origin.clientY;
  const rowState = {
    applied: startPx,
    lastY: startY,
    startScroll: 0,
    container: null as HTMLElement | null,
  };
  const clampRow = (px: number) => {
    const { rows: current, readPx = Math.round } = readLive();
    const maximum = current?.maximum ?? startPx;
    const minimum = current?.minimums[index] ?? 0;
    return Math.min(Math.max(maximum, startPx), Math.max(minimum, readPx(px)));
  };
  const syncRange = (value: number) => {
    const current = readLive().rows;
    const min = current?.minimums[index] ?? 0;
    const max = Math.max(current?.maximum ?? startPx, startPx);
    writeRange(source, String(Math.round(min)), String(Math.round(max)), String(Math.round(value)));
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
    syncRange(next);
    rowState.applied = next;
  };
  const follow = (paintLength: PaintLength) => {
    const scrollTop = rowState.container?.scrollTop ?? 0;
    applyRow(clampRow(startPx + (rowState.lastY - startY) + (scrollTop - rowState.startScroll)), paintLength);
  };

  return {
    kind: 'row',
    generation,
    revision,
    container: frames[index],
    frames,
    held,
    separators,
    settleReasons: ['release'],
    onMove: point => { rowState.lastY = point.clientY; },
    previewAt: (point, paintLength) => {
      rowState.lastY = point.clientY;
      follow(paintLength);
    },
    reconcile: paintLength => {
      follow(paintLength);
      syncRange(rowState.applied);
    },
    reconcileRange: () => {
      syncRange(clampRow(rowState.applied));
    },
    captureProposal: (): RowProposal => ({ height: rowState.applied }),
    materializeEdit: proposal => {
      const { rows: current } = readLive();
      if (!current || current.heights.length !== startHeights.length || index < 0 || index >= startHeights.length) return null;
      const { height } = proposal as RowProposal;
      const next = clampRow(height);
      if (next === startPx) return null;
      return {
        kind: 'resizeRow',
        index,
        heights: startHeights.map((value, at) => (at === index ? next : value)),
      };
    },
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
        // The edge being dragged is what has to stay in view.
        const top = rect.top + coveredAbove(root, container, stickyChromeHeight(page), frames[index]?.getBoundingClientRect().bottom ?? rowState.lastY);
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
}
