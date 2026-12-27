import { useLayoutEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { cn } from '@ap/ui';
import { panelOrder } from './percent';
import { dockBoundaries, pairBounds, topLevelRows, type DockBoundary, type PanelMinimums } from './displayModel';
import type { DockEdit, DockRows, DockSeparatorInfo } from './dockTypes';
import { dockGroups } from './schema';
import type { DockNode } from './schema';
import { layoutAddress, type Layout } from './engine/tree';
import { UNIT } from './engine/shares';
import { DOCK_GAP, separatorKey } from './layoutGeometry';
import type { DrawnSeparator, measureDock } from './layoutGeometry';
import {
  rowSeparatorIdentity,
  splitSeparatorIdentity,
  type RowSeparatorDescriptor,
  type SeparatorDescriptor,
  type SplitSeparatorDescriptor,
} from './dockSashGesture';

const STEP = 5;
const HIT = 12;
/** Row mode: one arrow key press moves a row boundary this many px. */
export const ROW_STEP = 24;
export { EDGE_SCROLL_ZONE } from './useDockSash';

/**
 * Row mode (`DockRows`): the boundary under each top-level row, the last one included (it is the row's own bottom edge). Each resizes only the row
 * above it, in px: rows below keep their px and move. The keys are ArrowUp/ArrowDown ±`ROW_STEP`, Home = the row's minimum, End = its maximum.
 */
function RowSeparators({ layout, rows, contentId, label, onEdit, readPx, onRow, committedSources }: {
  layout: DockNode;
  rows: DockRows;
  readPx: (value: number) => number;
  onEdit: (edit: DockEdit) => void;
  /** The element id of a panel's content. */
  contentId: (panelId: string) => string;
  label: (info: DockSeparatorInfo) => string;
  onRow?: (event: PointerEvent['nativeEvent'], index: number) => void;
  committedSources?: RefObject<Map<HTMLElement, SeparatorDescriptor>>;
}) {
  const parts = topLevelRows(layout);
  const latest = useRef(rows);
  const latestEdit = useRef(onEdit);
  const elements = useRef(new Map<number, HTMLElement>());
  const owned = useRef(new Map<HTMLElement, SeparatorDescriptor>());
  const descriptors: RowSeparatorDescriptor[] = parts.map((part, index) => {
    const following = parts[index + 1];
    return {
      kind: 'row',
      index,
      identity: rowSeparatorIdentity(index, panelOrder(part), following ? panelOrder(following) : null),
    };
  });
  useLayoutEffect(() => {
    latest.current = rows;
    latestEdit.current = onEdit;
  });
  useLayoutEffect(() => {
    const map = committedSources?.current;
    if (!map) return;
    const next = new Map<HTMLElement, SeparatorDescriptor>();
    for (const descriptor of descriptors) {
      const element = elements.current.get(descriptor.index);
      if (!element) continue;
      map.set(element, descriptor);
      next.set(element, descriptor);
    }
    for (const [element, previous] of owned.current) {
      if (!next.has(element) && map.get(element) === previous) map.delete(element);
    }
    owned.current = next;
  });
  useLayoutEffect(() => () => {
    const map = committedSources?.current;
    if (!map) return;
    for (const [element, descriptor] of owned.current) {
      if (map.get(element) === descriptor) map.delete(element);
    }
    owned.current.clear();
  }, [committedSources]);
  /** Keyboard resize commits immediately in the same frame as the dock height and shares. */
  const resize = (index: number, px: number, startPx: number) => {
    const current = latest.current;
    const next = Math.min(Math.max(current.maximum, startPx), Math.max(current.minimums[index] ?? 0, readPx(px)));
    if (next !== current.heights[index]) flushSync(() => { latestEdit.current({ kind: 'resizeRow', index, heights: current.heights.map((height, at) => (at === index ? next : height)) }); });
    return next;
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
      const controls = [dockGroups(part)[0]?.active, following && dockGroups(following)[0]?.active].flatMap(id => (id ? contentId(id) : [])).join(' ');
      return <div key={`row/${index}`} ref={node => {
        if (node) elements.current.set(index, node);
        else elements.current.delete(index);
      }} role="separator" tabIndex={0} data-dock-separator data-dock-row-separator={index}
        aria-orientation="horizontal" aria-valuenow={Math.round(now)} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)}
        data-dock-sash-bounds={`${Math.round(min)} ${Math.round(max)} ${Math.round(now)}`}
        aria-label={label({ dir: 'column', before: ids, after: following ? panelOrder(following) : [] })} aria-controls={controls}
        data-dock-placed="true"
        style={{ '--dock-left': '0px', '--dock-top': `${top}px`, '--dock-width': '100%', '--dock-height': `${HIT}px` } as CSSProperties}
        onPointerDown={onRow ? event => onRow(event.nativeEvent, index) : undefined}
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
export function DockSeparators({ layout, addressLayout, splits, minPanelSize, panelMinimums, contentId, label, onEdit, readPx, rows, onSash, onRow, separators, render, enabled, committedSources }: {
  layout: DockNode;
  addressLayout: Layout;
  splits: ReturnType<typeof measureDock>['splits'];
  minPanelSize: { width: number; height: number };
  /** Panels that declare their own minimum: Home/End and the arrow keys stop at it, like the engine. */
  panelMinimums?: PanelMinimums;
  /** The element id of a panel's content. */
  contentId: (panelId: string) => string;
  label: (info: DockSeparatorInfo) => string;
  onEdit: (edit: DockEdit) => void;
  readPx: (value: number) => number;
  /** Row mode: the boundaries between top-level rows are `RowSeparators` (px) instead of percent boundaries. */
  rows?: DockRows;
  onSash?: (event: PointerEvent['nativeEvent'], boundary: DockBoundary) => void;
  onRow?: (event: PointerEvent['nativeEvent'], index: number) => void;
  separators: readonly DrawnSeparator[];
  render: (separators: ReadonlyMap<string, ReactNode>) => ReactNode;
  enabled: boolean;
  committedSources?: RefObject<Map<HTMLElement, SeparatorDescriptor>>;
}) {
  const inner = new Map<string, ReactNode>();
  const elements = useRef(new Map<string, HTMLElement>());
  const owned = useRef(new Map<HTMLElement, SeparatorDescriptor>());
  const descriptors: { key: string; descriptor: SplitSeparatorDescriptor }[] = [];
  const boxes = new Map(separators.map(separator => [separatorKey(separator.path, separator.index), separator.box]));
  const byPath = new Map(splits.map(split => [separatorKey(split.path, 0), split]));
  for (const boundary of enabled ? dockBoundaries(layout, minPanelSize, panelMinimums) : []) {
    const address = layoutAddress(addressLayout, boundary.path);
    const key = separatorKey(boundary.path, boundary.index);
    const box = boxes.get(key);
    if (!address || !box) continue;
    descriptors.push({
      key,
      descriptor: {
        kind: 'split',
        boundary,
        address,
        identity: splitSeparatorIdentity(address, boundary.dir, boundary.index, boundary.before, boundary.after),
      },
    });
    const split = byPath.get(separatorKey(boundary.path, 0));
    const pairPx = (split?.tracks[boundary.index] ?? 0) + (split?.tracks[boundary.index + 1] ?? 0);
    const rawBounds = pairBounds(boundary, pairPx, split?.tracks[boundary.index]);
    const bounds = split?.scrolls ? { min: rawBounds.now, max: rawBounds.now, now: rawBounds.now } : rawBounds;
    const row = boundary.dir === 'row';
    const move = (to: number) => {
      const minBefore = (bounds.min / 100) * boundary.pairPercent;
      const minAfter = ((100 - bounds.max) / 100) * boundary.pairPercent;
      onEdit({ kind: 'resizeBoundary', path: address, index: boundary.index, delta: Math.round((to - boundary.beforePercent) * UNIT), minimums: [Math.round(minBefore * UNIT), Math.round(minAfter * UNIT)] });
    };
    inner.set(key, <div key={boundary.key} ref={node => {
      if (node) elements.current.set(key, node);
      else elements.current.delete(key);
    }} role="separator" tabIndex={0} data-dock-separator data-dock-sash-index={boundary.index}
      onPointerDownCapture={onSash ? event => onSash(event.nativeEvent, boundary) : undefined}
      aria-orientation={row ? 'vertical' : 'horizontal'} aria-valuenow={bounds.now} aria-valuemin={bounds.min} aria-valuemax={bounds.max}
      data-dock-sash-bounds={`${bounds.min} ${bounds.max} ${bounds.now}`}
      aria-label={label({ dir: boundary.dir, before: boundary.before, after: boundary.after })}
      aria-controls={`${contentId(boundary.beforeControl)} ${contentId(boundary.afterControl)}`}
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
        if (bounds.min !== bounds.max) move((Math.min(bounds.max, Math.max(bounds.min, target)) / 100) * boundary.pairPercent);
      }}
      className={cn(
        'touch-none absolute left-(--dock-left) top-(--dock-top) z-20 h-(--dock-height) w-(--dock-width) rounded-xs outline-none',
        row ? 'cursor-ew-resize' : 'cursor-ns-resize',
        'focus-visible:ring-2 focus-visible:ring-focus-ring',
      )} />);
  }
  useLayoutEffect(() => {
    const map = committedSources?.current;
    if (!map) return;
    const next = new Map<HTMLElement, SeparatorDescriptor>();
    for (const { key, descriptor } of descriptors) {
      const element = elements.current.get(key);
      if (!element) continue;
      map.set(element, descriptor);
      next.set(element, descriptor);
    }
    for (const [element, previous] of owned.current) {
      if (!next.has(element) && map.get(element) === previous) map.delete(element);
    }
    owned.current = next;
  });
  useLayoutEffect(() => () => {
    const map = committedSources?.current;
    if (!map) return;
    for (const [element, descriptor] of owned.current) {
      if (map.get(element) === descriptor) map.delete(element);
    }
    owned.current.clear();
  }, [committedSources]);
  return <>
    {enabled && rows && <RowSeparators layout={layout} rows={rows} contentId={contentId} label={label} onEdit={onEdit} readPx={readPx} onRow={onRow} committedSources={committedSources} />}
    {render(inner)}
  </>;
}
