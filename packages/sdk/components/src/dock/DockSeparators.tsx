import { useCallback, useLayoutEffect, useRef, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { cn, motionScroll, prefersReducedMotion } from '@ap/ui';
import { scrollContainerOf, stickyChromeHeight } from '../visibleArea';
import { panelOrder } from './percent';
import { dockBoundaries, pairBounds, topLevelRows, type DockBoundary, type PanelMinimums } from './displayModel';
import type { DockEdit, DockRows, DockSeparatorInfo } from './dockTypes';
import { dockGroups } from './schema';
import type { DockNode } from './schema';
import type { Layout } from './engine/tree';
import { UNIT } from './engine/shares';
import { layoutAddress } from './engineModel';

export type DockRect = { left: number; top: number; width: number; height: number };

const STEP = 5;
const HIT = 12;
/** Row mode: one arrow key press moves a row boundary this many px. */
export const ROW_STEP = 24;
/** Row mode: a separator dragged within this many px of the visible area's top or bottom edge scrolls the page. */
export const EDGE_SCROLL_ZONE = 48;
const EDGE_SCROLL_MAX = 24;
const EDGE_SCROLL_STEP_REDUCED = 12;

/** What one row-separator drag remembers: the px formula is `startPx + (clientY − startY) + (scrollTop − startScroll)`. */
type RowDrag = { source: HTMLElement; pointerId: number; index: number; startY: number; startPx: number; startScroll: number; lastY: number; applied: number; container: HTMLElement | null; page: Element | null; frame?: number };

function union(ids: readonly string[], rects: Readonly<Record<string, DockRect>>): DockRect | undefined {
  const found = ids.map(id => rects[id]).filter((rect): rect is DockRect => rect !== undefined);
  if (found.length === 0) return undefined;
  const left = Math.min(...found.map(rect => rect.left));
  const top = Math.min(...found.map(rect => rect.top));
  return { left, top, width: Math.max(...found.map(rect => rect.left + rect.width)) - left, height: Math.max(...found.map(rect => rect.top + rect.height)) - top };
}

function place(boundary: DockBoundary, rects: Readonly<Record<string, DockRect>>) {
  const before = union(boundary.before, rects);
  const after = union(boundary.after, rects);
  const pair = before && after && union([...boundary.before, ...boundary.after], rects);
  if (!before || !after || !pair) return { placed: false, pairPx: 0, left: 0, top: 0, width: 0, height: 0 };
  const row = boundary.dir === 'row';
  const pairPx = row ? pair.width : pair.height;
  const centre = row ? (before.left + before.width + after.left) / 2 : (before.top + before.height + after.top) / 2;
  return row
    ? { placed: pairPx > 0, pairPx, left: centre - HIT / 2, top: pair.top, width: HIT, height: pair.height }
    : { placed: pairPx > 0, pairPx, left: pair.left, top: centre - HIT / 2, width: pair.width, height: HIT };
}

/**
 * Row mode (`DockRows`): the boundary under each top-level row, the last one included (it is the row's own bottom edge). Each resizes only the row
 * above it, in px: rows below keep their px and move, the layout grows or shrinks by the same amount. Pointer drag is this overlay's own (the
 * engine's sash between rows is inert, `dock.css`); the keys are ArrowUp/ArrowDown ±`ROW_STEP`, Home = the row's minimum, End = its maximum.
 */
function RowSeparators({ layout, rects, rows, instanceId, label, containerRef, onEdit, readPx, layoutScope }: {
  layout: DockNode;
  rects: Readonly<Record<string, DockRect>>;
  rows: DockRows;
  readPx: (value: number) => number;
  onEdit: (edit: DockEdit) => void;
  instanceId: string;
  label: (info: DockSeparatorInfo) => string;
  /** The layout root: the nearest scroll container of the workspace is found from it. */
  containerRef: RefObject<HTMLElement | null>;
  layoutScope?: string;
}) {
  const parts = topLevelRows(layout);
  const drag = useRef<RowDrag | null>(null);
  const latest = useRef(rows);
  useLayoutEffect(() => { latest.current = rows; });
  const clamped = (index: number, px: number, startPx: number) => Math.min(Math.max(latest.current.maximum, startPx), Math.max(latest.current.minimums[index] ?? 0, readPx(px)));
  /** Applies a row height in the same frame as the dock height and the shares (a synchronous commit): the untouched rows keep their px throughout. */
  const resize = (index: number, px: number, startPx: number) => {
    const current = latest.current;
    const next = clamped(index, px, startPx);
    if (next !== current.heights[index]) flushSync(() => { onEdit({ kind: 'resizeRow', index, heights: current.heights.map((height, at) => (at === index ? next : height)) }); });
    return next;
  };
  const follow = (d: RowDrag) => { d.applied = resize(d.index, d.startPx + (d.lastY - d.startY) + ((d.container?.scrollTop ?? 0) - d.startScroll), d.startPx); };
  const stop = useCallback(() => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    if (active.frame !== undefined) cancelAnimationFrame(active.frame);
    if (active.source.hasPointerCapture?.(active.pointerId)) active.source.releasePointerCapture(active.pointerId);
  }, []);
  useLayoutEffect(() => stop, [layoutScope, stop]);
  const stopPointer = (event: PointerEvent<HTMLElement>) => {
    if (drag.current?.pointerId === event.pointerId && drag.current.source === event.currentTarget) stop();
  };
  /** While the pointer is in the edge zone the page scrolls and the row keeps following the pointer; it stops when the row cannot change any more or the page cannot scroll. */
  const tick = () => {
    const d = drag.current;
    if (!d) return;
    d.frame = requestAnimationFrame(tick);
    const c = d.container;
    if (!c) return;
    const box = c.getBoundingClientRect();
    const top = box.top + stickyChromeHeight(d.page);
    const bottom = box.top + c.clientHeight;
    const up = top + EDGE_SCROLL_ZONE - d.lastY;
    const down = d.lastY - (bottom - EDGE_SCROLL_ZONE);
    const depth = Math.min(EDGE_SCROLL_ZONE, Math.max(up, down));
    if (depth <= 0) return;
    const step = prefersReducedMotion() ? EDGE_SCROLL_STEP_REDUCED : Math.max(2, Math.round((depth / EDGE_SCROLL_ZONE) * EDGE_SCROLL_MAX));
    const dy = up > 0 && up >= down ? -step : step;
    if (dy < 0 && c.scrollTop <= 0) return;
    // The row would not change any more (its minimum or the visible maximum): nothing to follow.
    if (clamped(d.index, d.startPx + (d.lastY - d.startY) + (c.scrollTop + dy - d.startScroll), d.startPx) === d.applied) return;
    // The row grows first (the page gets taller), then the page scrolls into the room it made; a page that stops short is followed again.
    d.applied = resize(d.index, d.startPx + (d.lastY - d.startY) + (c.scrollTop + dy - d.startScroll), d.startPx);
    if (drag.current !== d) return;
    const before = c.scrollTop;
    motionScroll(c, () => { c.scrollTop = before + dy; });
    if (c.scrollTop !== before + dy) follow(d);
  };
  return <>
    {parts.map((part, index) => {
      const ids = panelOrder(part);
      const following = parts[index + 1];
      const before = union(ids, rects);
      const after = following ? union(panelOrder(following), rects) : undefined;
      const placed = before !== undefined && (!following || after !== undefined);
      const edge = before ? before.top + before.height : 0;
      const top = (after ? (edge + after.top) / 2 : edge) - HIT / 2;
      const now = rows.heights[index] ?? 0;
      const min = rows.minimums[index] ?? 0;
      const max = Math.max(rows.maximum, now);
      const controls = [dockGroups(part)[0]?.active, following && dockGroups(following)[0]?.active].filter(Boolean).map(id => `${instanceId}-panel-${id}`).join(' ');
      return <div key={`row/${index}`} role="separator" tabIndex={0} data-dock-separator data-dock-row-separator={index}
        aria-orientation="horizontal" aria-valuenow={Math.round(now)} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)}
        aria-label={label({ dir: 'column', before: ids, after: following ? panelOrder(following) : [] })} aria-controls={controls}
        data-dock-placed={placed}
        style={{ '--dock-left': `${before?.left ?? 0}px`, '--dock-top': `${top}px`, '--dock-width': `${before?.width ?? 0}px`, '--dock-height': `${HIT}px` } as CSSProperties}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.preventDefault();
          stop();
          const active: RowDrag = { source: event.currentTarget, pointerId: event.pointerId, index, startY: event.clientY, startPx: now, startScroll: 0, lastY: event.clientY, applied: now, container: null, page: null };
          // Focus can synchronously commit a layout scope. Register before focus so cleanup owns the capture.
          drag.current = active;
          active.source.setPointerCapture(active.pointerId);
          if (drag.current !== active) return;
          active.source.focus();
          if (drag.current !== active) return;
          const root = containerRef.current;
          active.container = root ? scrollContainerOf(root) : null;
          active.startScroll = active.container?.scrollTop ?? 0;
          active.page = root?.closest('[data-platform-page]') ?? null;
          active.frame = requestAnimationFrame(tick);
        }}
        onPointerMove={event => {
          const d = drag.current;
          if (d?.pointerId !== event.pointerId || d.source !== event.currentTarget) return;
          d.lastY = event.clientY;
          follow(d);
        }}
        onPointerUp={stopPointer}
        onPointerCancel={stopPointer}
        onLostPointerCapture={stopPointer}
        onKeyDown={event => {
          const target = event.key === 'ArrowDown' ? now + ROW_STEP : event.key === 'ArrowUp' ? now - ROW_STEP : event.key === 'Home' ? min : event.key === 'End' ? max : null;
          if (target === null) return;
          event.preventDefault();
          event.stopPropagation();
          resize(index, target, now);
        }}
        className={cn(
          'pointer-events-auto absolute left-(--dock-left) top-(--dock-top) z-20 h-(--dock-height) w-(--dock-width) cursor-ns-resize touch-none rounded-xs outline-none',
          'focus-visible:ring-2 focus-visible:ring-focus-ring', placed ? 'opacity-100' : 'opacity-0',
        )} />;
    })}
  </>;
}

/**
 * Platform separators (docs/16 §4, ADR-0067 decision 8): one focusable `role="separator"` per boundary between adjacent children of a
 * branch. They are an overlay positioned from the groups' rects on every engine layout event, so they move with the engine's sash; pointer
 * drag stays the engine's sash (the overlay ignores the pointer). Arrow keys move the boundary 5% of the pair, Home/End go to its limits.
 */
export function DockSeparators({ layout, addressLayout, rects, minPanelSize, panelMinimums, instanceId, label, onEdit, readPx, rows, containerRef, layoutScope }: {
  layout: DockNode;
  addressLayout: Layout;
  rects: Readonly<Record<string, DockRect>>;
  minPanelSize: { width: number; height: number };
  /** Panels that declare their own minimum: Home/End and the arrow keys stop at it, like the engine. */
  panelMinimums?: PanelMinimums;
  instanceId: string;
  label: (info: DockSeparatorInfo) => string;
  onEdit: (edit: DockEdit) => void;
  readPx: (value: number) => number;
  /** Row mode: the boundaries between top-level rows are `RowSeparators` (px) instead of percent boundaries. */
  rows?: DockRows;
  /** Row mode: the layout root (the scroll container of the page is found from it). */
  containerRef?: RefObject<HTMLElement | null>;
  layoutScope?: string;
}) {
  return <>
    {rows && containerRef && <RowSeparators layout={layout} rects={rects} rows={rows} instanceId={instanceId} label={label} containerRef={containerRef} onEdit={onEdit} readPx={readPx} layoutScope={layoutScope} />}
    {dockBoundaries(layout, minPanelSize, panelMinimums).map(boundary => {
      const address = layoutAddress(addressLayout, boundary.path);
      if (!address) return null;
      const spot = place(boundary, rects);
      const bounds = pairBounds(boundary, spot.pairPx);
      const row = boundary.dir === 'row';
      const move = (to: number) => {
        const minBefore = (bounds.min / 100) * boundary.pairPercent;
        const minAfter = ((100 - bounds.max) / 100) * boundary.pairPercent;
        onEdit({ kind: 'resizeBoundary', path: address, index: boundary.index, delta: Math.round((to - boundary.beforePercent) * UNIT), minimums: [Math.round(minBefore * UNIT), Math.round(minAfter * UNIT)] });
      };
      return <div key={boundary.key} role="separator" tabIndex={0} data-dock-separator
        aria-orientation={row ? 'vertical' : 'horizontal'} aria-valuenow={bounds.now} aria-valuemin={bounds.min} aria-valuemax={bounds.max}
        aria-label={label({ dir: boundary.dir, before: boundary.before, after: boundary.after })}
        aria-controls={`${instanceId}-panel-${boundary.beforeControl} ${instanceId}-panel-${boundary.afterControl}`}
        data-dock-placed={spot.placed}
        style={{ '--dock-left': `${spot.left}px`, '--dock-top': `${spot.top}px`, '--dock-width': `${spot.width}px`, '--dock-height': `${spot.height}px` } as CSSProperties}
        onKeyDown={event => {
          const forward = row ? 'ArrowRight' : 'ArrowDown';
          const back = row ? 'ArrowLeft' : 'ArrowUp';
          const share = boundary.beforePercent / boundary.pairPercent * 100;
          const target = event.key === forward ? share + STEP : event.key === back ? share - STEP
            : event.key === 'Home' ? bounds.min : event.key === 'End' ? bounds.max : null;
          if (target === null) return;
          event.preventDefault();
          event.stopPropagation();
          move((Math.min(bounds.max, Math.max(bounds.min, target)) / 100) * boundary.pairPercent);
        }}
        className={cn(
          'pointer-events-none absolute left-(--dock-left) top-(--dock-top) z-20 h-(--dock-height) w-(--dock-width) rounded-xs outline-none',
          'focus-visible:ring-2 focus-visible:ring-focus-ring', spot.placed ? 'opacity-100' : 'opacity-0',
        )} />;
    })}
  </>;
}
