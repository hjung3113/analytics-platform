import { useCallback, useLayoutEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { cn, motionScroll, prefersReducedMotion } from '@ap/ui';
import { scrollContainerOf, stickyChromeHeight } from '../visibleArea';
import { usePointerDrag } from '../workspace/usePointerDrag';
import { panelOrder } from './percent';
import { dockBoundaries, pairBounds, topLevelRows, type DockBoundary, type PanelMinimums } from './displayModel';
import type { DockEdit, DockRows, DockSeparatorInfo } from './dockTypes';
import { dockGroups } from './schema';
import type { DockNode } from './schema';
import type { Layout } from './engine/tree';
import { UNIT } from './engine/shares';
import { layoutAddress } from './engineModel';
import { DOCK_GAP, separatorKey } from './layoutGeometry';
import type { DrawnSeparator, measureDock } from './layoutGeometry';

const STEP = 5;
const HIT = 12;
/** Row mode: one arrow key press moves a row boundary this many px. */
export const ROW_STEP = 24;
/** Row mode: a separator dragged within this many px of the visible area's top or bottom edge scrolls the page. */
export const EDGE_SCROLL_ZONE = 48;
const EDGE_SCROLL_MAX = 24;
const EDGE_SCROLL_STEP_REDUCED = 12;

/** What one row-separator drag remembers: the px formula is `startPx + (clientY − startY) + (scrollTop − startScroll)`. */
type RowDrag = { index: number; startY: number; startPx: number; startScroll: number; lastY: number; applied: number; drawn: number; writing: boolean; container: HTMLElement | null; page: Element | null; frame?: number };

/**
 * Row mode (`DockRows`): the boundary under each top-level row, the last one included (it is the row's own bottom edge). Each resizes only the row
 * above it, in px: rows below keep their px and move. The keys are ArrowUp/ArrowDown ±`ROW_STEP`, Home = the row's minimum, End = its maximum.
 */
function RowSeparators({ layout, rows, instanceId, label, containerRef, onEdit, readPx, layoutScope, gestureScope }: {
  layout: DockNode;
  rows: DockRows;
  readPx: (value: number) => number;
  onEdit: (edit: DockEdit) => void;
  instanceId: string;
  label: (info: DockSeparatorInfo) => string;
  /** The layout root: the nearest scroll container of the workspace is found from it. */
  containerRef: RefObject<HTMLElement | null>;
  layoutScope?: string;
  gestureScope?: object;
}) {
  const parts = topLevelRows(layout);
  const rowPanels = JSON.stringify(parts.map(panelOrder));
  const drag = useRef<RowDrag | null>(null);
  const { start, cancel } = usePointerDrag<never, never>();
  const stopScroll = useCallback(() => {
    const active = drag.current;
    drag.current = null;
    if (active?.frame !== undefined) cancelAnimationFrame(active.frame);
  }, []);
  useLayoutEffect(() => () => {
    cancel();
    stopScroll();
  }, [layoutScope, gestureScope, rowPanels, cancel, stopScroll]);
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
  // Another change of the held row (a reset, a preset, an arrow key) wins: the next move would otherwise write a height counted from before it.
  useLayoutEffect(() => {
    const d = drag.current;
    const height = d ? rows.heights[d.index] : undefined;
    if (!d || height === undefined || height === d.drawn) return;
    if (d.writing) d.drawn = height;
    else cancel();
  });
  const write = (d: RowDrag, scrollTop: number) => {
    d.writing = true;
    try { d.applied = resize(d.index, d.startPx + (d.lastY - d.startY) + (scrollTop - d.startScroll), d.startPx); } finally { d.writing = false; }
  };
  const follow = (d: RowDrag) => { write(d, d.container?.scrollTop ?? 0); };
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
    write(d, c.scrollTop + dy);
    if (drag.current !== d) return;
    const before = c.scrollTop;
    motionScroll(c, () => { c.scrollTop = before + dy; });
    if (c.scrollTop !== before + dy) follow(d);
  };
  let edge = 0;
  return <>
    {parts.map((part, index) => {
      const ids = panelOrder(part);
      const following = parts[index + 1];
      const now = rows.heights[index] ?? 0;
      edge += now;
      const top = edge + (following ? DOCK_GAP / 2 : 0) - HIT / 2;
      edge += DOCK_GAP;
      const min = rows.minimums[index] ?? 0;
      const max = Math.max(rows.maximum, now);
      const controls = [dockGroups(part)[0]?.active, following && dockGroups(following)[0]?.active].filter(Boolean).map(id => `${instanceId}-panel-${id}`).join(' ');
      return <div key={`row/${index}`} role="separator" tabIndex={0} data-dock-separator data-dock-row-separator={index}
        aria-orientation="horizontal" aria-valuenow={Math.round(now)} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)}
        aria-label={label({ dir: 'column', before: ids, after: following ? panelOrder(following) : [] })} aria-controls={controls}
        data-dock-placed="true"
        style={{ '--dock-left': '0px', '--dock-top': `${top}px`, '--dock-width': '100%', '--dock-height': `${HIT}px` } as CSSProperties}
        onPointerDown={event => {
          const root = containerRef.current;
          if (!root) return;
          const source = event.currentTarget;
          const pointerId = event.pointerId;
          const active: RowDrag = { index, startY: event.clientY, startPx: now, startScroll: 0, lastY: event.clientY, applied: now, drawn: now, writing: false, container: null, page: null };
          const started = start(event.nativeEvent, {
            source,
            shield: root,
            sourceAttributes: [],
            isSourceAvailable: () => source.isConnected && source.closest('[data-dock-layout]') === root,
            immediate: true,
            previewMode: 'imperative',
            samePreview: Object.is,
            previewAt: () => null,
            onDrop: () => 'skip',
            onStart: () => {
              drag.current = active;
              // Focus can synchronously change scope and cancel the gesture.
              source.focus();
              if (drag.current !== active) return;
              active.container = scrollContainerOf(root);
              active.startScroll = active.container?.scrollTop ?? 0;
              active.page = root.closest('[data-platform-page]');
              active.frame = requestAnimationFrame(tick);
            },
            onMove: point => {
              active.lastY = point.clientY;
              follow(active);
            },
            onEnd: () => {
              stopScroll();
              if (source.hasPointerCapture?.(pointerId)) source.releasePointerCapture(pointerId);
            },
          });
          if (started) event.preventDefault();
        }}
        onKeyDown={event => {
          const target = event.key === 'ArrowDown' ? now + ROW_STEP : event.key === 'ArrowUp' ? now - ROW_STEP : event.key === 'Home' ? min : event.key === 'End' ? max : null;
          if (target === null) return;
          event.preventDefault();
          event.stopPropagation();
          resize(index, target, now);
        }}
        className={cn(
          'pointer-events-auto absolute left-(--dock-left) top-(--dock-top) z-20 h-(--dock-height) w-(--dock-width) cursor-ns-resize touch-none rounded-xs outline-none',
          'focus-visible:ring-2 focus-visible:ring-focus-ring',
        )} />;
    })}
  </>;
}

/** The hit lanes use the split's drawn edges. Arrow keys change the adjacent pair by five percentage points. */
export function DockSeparators({ layout, addressLayout, splits, minPanelSize, panelMinimums, instanceId, label, onEdit, readPx, rows, containerRef, layoutScope, gestureScope, onSash, separators, render, enabled }: {
  layout: DockNode;
  addressLayout: Layout;
  splits: ReturnType<typeof measureDock>['splits'];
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
  gestureScope?: object;
  onSash?: (event: PointerEvent['nativeEvent'], boundary: DockBoundary) => void;
  separators: readonly DrawnSeparator[];
  render: (separators: ReadonlyMap<string, ReactNode>) => ReactNode;
  enabled: boolean;
}) {
  const inner = new Map<string, ReactNode>();
  const boxes = new Map(separators.map(separator => [separatorKey(separator.path, separator.index), separator.box]));
  const byPath = new Map(splits.map(split => [separatorKey(split.path, 0), split]));
  for (const boundary of enabled ? dockBoundaries(layout, minPanelSize, panelMinimums) : []) {
    const address = layoutAddress(addressLayout, boundary.path);
    const key = separatorKey(boundary.path, boundary.index);
    const box = boxes.get(key);
    if (!address || !box) continue;
    const split = byPath.get(separatorKey(boundary.path, 0));
    const pairPx = (split?.tracks[boundary.index] ?? 0) + (split?.tracks[boundary.index + 1] ?? 0);
    const bounds = pairBounds(boundary, pairPx, split?.tracks[boundary.index]);
    const row = boundary.dir === 'row';
    const move = (to: number) => {
      const minBefore = (bounds.min / 100) * boundary.pairPercent;
      const minAfter = ((100 - bounds.max) / 100) * boundary.pairPercent;
      onEdit({ kind: 'resizeBoundary', path: address, index: boundary.index, delta: Math.round((to - boundary.beforePercent) * UNIT), minimums: [Math.round(minBefore * UNIT), Math.round(minAfter * UNIT)] });
    };
    inner.set(key, <div key={boundary.key} role="separator" tabIndex={0} data-dock-separator data-dock-sash-index={boundary.index}
      onPointerDownCapture={onSash ? event => onSash(event.nativeEvent, boundary) : undefined}
      aria-orientation={row ? 'vertical' : 'horizontal'} aria-valuenow={bounds.now} aria-valuemin={bounds.min} aria-valuemax={bounds.max}
      data-dock-sash-bounds={`${bounds.min} ${bounds.max} ${bounds.now}`}
      aria-label={label({ dir: boundary.dir, before: boundary.before, after: boundary.after })}
      aria-controls={`${instanceId}-panel-${boundary.beforeControl} ${instanceId}-panel-${boundary.afterControl}`}
      data-dock-placed="true"
      style={{
        '--dock-left': box.left, '--dock-top': box.top, '--dock-width': box.width, '--dock-height': box.height,
      } as CSSProperties}
      onKeyDown={event => {
        if (event.currentTarget.closest('[data-dock-layout]')?.hasAttribute('data-dock-resizing')) return;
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
        'touch-none absolute left-(--dock-left) top-(--dock-top) z-20 h-(--dock-height) w-(--dock-width) rounded-xs outline-none',
        row ? 'cursor-ew-resize' : 'cursor-ns-resize',
        'focus-visible:ring-2 focus-visible:ring-focus-ring',
      )} />);
  }
  return <>
    {enabled && rows && containerRef && <RowSeparators layout={layout} rows={rows} instanceId={instanceId} label={label} containerRef={containerRef} onEdit={onEdit} readPx={readPx} layoutScope={layoutScope} gestureScope={gestureScope} />}
    {render(inner)}
  </>;
}
