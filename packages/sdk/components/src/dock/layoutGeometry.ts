import type { CSSProperties } from 'react';
import type { DockPanel } from './dockTypes';
import { splitLimits } from './engine/draw';
import { sumWeights } from './engine/shares';
import { panelOrder, type FreeGroup, type FreeNode, type Layout } from './engine/tree';
import { engineGroupLimits } from './engineModel';
import type { DockFloatingPanel } from './schema';

export const DOCK_GAP = 8;

type Box<T> = { left: T; top: T; width: T; height: T };
type Dimensions = { width: number; height: number };
type Axis = keyof Dimensions;

export type DrawnGroup = { key: string; group: FreeGroup; box: CSSProperties; float?: DockFloatingPanel; hidden?: boolean };
export type DrawnSeparator = { box: Box<string>; path: number[]; index: number };
export type DrawnBranch = {
  key: string;
  box: Box<string>;
  line?: string;
  lengths: Record<string, string>;
  children: DrawnNode[];
  separators: DrawnSeparator[];
};
export type DrawnNode = DrawnGroup | DrawnBranch;
const scopeKey = (path: readonly number[]) => path.join('/');
export const separatorKey = (path: readonly number[], index: number) => `${scopeKey(path)}:${index}`;
const HIT = 12;

type Split = {
  key: string;
  path: number[];
  axis: Axis;
  line?: string;
  children: NodeGeometry[];
  weights: number[];
  minimums: number[];
};
type NodeGeometry = { group: FreeGroup; key: string } | Split;
type RowGeometry = { node: NodeGeometry; height?: number };

/** Compile the tree once for both CSS and measured geometry. */
export function dockGeometry(layout: Layout, panels: ReadonlyMap<string, DockPanel>, minimum: Dimensions) {
  const constraints = (group: FreeGroup) => engineGroupLimits(minimum, panels.get(group.active));
  function compile(node: FreeNode, path: number[], key: string): NodeGeometry {
    if (node.type === 'group') return { group: node, key: JSON.stringify([key, node.panels]) };
    return {
      key, path, axis: node.dir === 'row' ? 'width' : 'height',
      line: node.dir === 'row' ? JSON.stringify([key, panelOrder(node).sort()]) : undefined,
      children: node.children.map((child, index) => compile(child, [...path, index], `${key}/${node.dir}/${index}`)),
      weights: node.sizes,
      minimums: splitLimits(node, constraints).map(limit => Math.ceil(limit.minimum)),
    };
  }
  return layout.mode === 'fit'
    ? [{ node: compile(layout.root, [], 'root') }]
    : layout.rows.map((row, index) => ({
      node: compile(row.node, layout.rows.length === 1 ? [] : [index], `row/${index}`), height: row.px,
    }));
}

type Lengths<T> = {
  px: (n: number) => T;
  add: (a: T, b: T) => T;
  subtract: (a: T, b: T) => T;
  proportional: (extent: T, weight: number, total: number) => T;
  max: (a: T, b: T) => T;
  min: (a: T, b: T) => T;
  store: (value: T) => T;
};

const pixels: Lengths<number> = {
  px: n => n,
  add: (a, b) => a + b,
  subtract: (a, b) => a - b,
  proportional: (extent, weight, total) => Math.floor(extent * weight / total + 0.5),
  max: Math.max, min: Math.min, store: value => value,
};

/** Position a track and the separator before it in their containing split. */
function trackBox<T>(from: T, to: T, index: number, count: number, { px, add, subtract }: Lengths<T>) {
  const reduction = DOCK_GAP * (count - 1) / count;
  return {
    offset: add(from, px(DOCK_GAP * index / count)),
    extent: subtract(subtract(to, from), px(reduction)),
    separator: add(from, px(DOCK_GAP * (index - 0.5) / count - reduction / 2 - HIT / 2)),
  };
}

export function dockTrackBoxes(tracks: readonly number[]) {
  let from = 0;
  return tracks.map((extent, index) => {
    const to = from + extent;
    const box = trackBox(from, to, index, tracks.length, pixels);
    from = to;
    return box;
  });
}

/** CSS and measured boxes use the same track edges, including the minimum-size overflow. */
function splitEdges<T>({ weights, minimums, children }: Split, extent: T, minTotal: number, { px, add, subtract, proportional, min, max, store }: Lengths<T>) {
  const count = children.length;
  const total = sumWeights(weights);
  let prefix = px(0);
  let minimum = 0;
  const edges = [px(0)];
  for (let index = 0; index < count; index++) {
    const floor = minimums[index] ?? 0;
    minimum += floor;
    if (index === count - 1) {
      edges.push(store(max(extent, px(minTotal))));
      break;
    }
    prefix = store(add(prefix, max(px(floor), proportional(extent, weights[index] ?? 0, total))));
    const offset = max(px(minimum), min(prefix, subtract(extent, px(minTotal - minimum))));
    edges.push(store(offset));
  }
  return edges;
}

/** The farthest drawn edge, including nested tracks that run past their allocated extent. */
function contentExtent(node: NodeGeometry, axis: Axis, extent: number): number {
  if ('group' in node) return extent;
  if (node.axis !== axis) return Math.max(extent, ...node.children.map(child => contentExtent(child, axis, extent)));
  const count = node.children.length;
  const edges = splitEdges(node, extent, sumWeights(node.minimums), pixels);
  return node.children.reduce((end, child, index) => {
    const track = trackBox(edges[index] ?? 0, edges[index + 1] ?? extent, index, count, pixels);
    return Math.max(end, track.offset + contentExtent(child, axis, track.extent));
  }, extent);
}

function project<T>(rows: RowGeometry[], whole: Box<T>, ops: Lengths<T>, handlers: {
  group: (node: Extract<NodeGeometry, { group: FreeGroup }>, box: Box<T>) => void;
  split?: (split: Split, edges: T[], scrolls: boolean) => void;
  separator?: (split: Split, index: number, box: Box<T>) => void;
  /** On screen, each split owns a positioned containing block. */
  open?: (split: Split, box: Box<T>) => { box: Box<T>; close: () => void };
  /** Called for the outermost horizontal split when its minimums exceed its width; returns adjusted child dimensions and horizontal scroll offset. */
  scroll?: (split: Split, box: Box<T>, minTotal: number) => { width: T; height: T; x: T; y: T } | null;
}) {
  const { px, add, subtract, store } = ops;
  function walk(node: NodeGeometry, box: Box<T>, inHorizontalScroll: boolean) {
    if ('group' in node) {
      handlers.group(node, box);
      return;
    }
    const scope = handlers.open?.(node, box);
    if (scope) box = scope.box;
    const { axis, children } = node;
    const start = axis === 'width' ? 'left' : 'top';
    const count = children.length;
    const extent = box[axis];
    const minTotal = sumWeights(node.minimums);
    const scrolled = !inHorizontalScroll && axis === 'width'
      ? handlers.scroll?.(node, box, minTotal) ?? null
      : null;
    const edges = splitEdges(node, scrolled?.width ?? extent, minTotal, ops);
    const scrolls = scrolled !== null;
    const childBox = scrolled
      ? { ...box, left: subtract(box.left, scrolled.x), top: subtract(box.top, scrolled.y), width: scrolled.width, height: scrolled.height }
      : box;
    handlers.split?.(node, edges, scrolls);
    children.forEach((child, index) => {
      const { offset, extent: trackExtent, separator } = trackBox(edges[index] ?? px(0), edges[index + 1] ?? extent, index, count, ops);
      if (index > 0) {
        handlers.separator?.(node, index - 1, { ...childBox, [start]: add(childBox[start], separator), [axis]: px(HIT) });
      }
      walk(child, {
        ...childBox,
        [start]: store(add(childBox[start], offset)),
        [axis]: store(trackExtent),
      }, inHorizontalScroll || scrolls);
    });
    scope?.close();
  }
  let top = 0;
  for (const { node, height } of rows) {
    walk(node, { ...whole, top: px(top), height: height === undefined ? whole.height : px(height) }, false);
    top += (height ?? 0) + DOCK_GAP;
  }
}

export type DockScrollPosition = { left: number; top: number };

export function sameLiveDockLine(before: string, after: string): boolean {
  if (before === after) return true;
  const [oldKey, oldPanels] = JSON.parse(before) as [string, string[]];
  const [key, panels] = JSON.parse(after) as [string, string[]];
  return oldKey === key && panels.some(id => oldPanels.includes(id));
}

export type MeasureDockOptions = {
  scrollbarHeight?: number;
  scrollbarWidth?: number;
  scrollLeft?: ReadonlyMap<string, number>;
  lineScroll?: ReadonlyMap<string, DockScrollPosition>;
};

export function measureDock(rows: RowGeometry[], { width, height }: Dimensions, options?: MeasureDockOptions) {
  const scrollbarHeight = Math.max(0, options?.scrollbarHeight ?? 0);
  const scrollbarWidth = Math.max(0, options?.scrollbarWidth ?? 0);
  const groups: { group: FreeGroup; box: { x: number; y: number; width: number; height: number } }[] = [];
  const splits: { key: string; path: number[]; axis: Axis; tracks: number[]; minimums: number[]; scrolls: boolean }[] = [];
  project(rows, { left: 0, top: 0, width, height }, pixels, {
    group: ({ group }, { left: x, top: y, width, height }) => groups.push({ group, box: { x, y, width, height } }),
    scroll: (split, box, minTotal) => {
      if (minTotal <= box.width) return null;
      const height = Math.max(0, box.height - scrollbarHeight);
      const identity = split.line;
      const positions = options?.lineScroll;
      const position = identity !== undefined && positions
        ? positions.get(identity) ?? [...positions].find(([old]) => sameLiveDockLine(old, identity))?.[1]
        : undefined;
      const left = position?.left ?? options?.scrollLeft?.get(split.key) ?? 0;
      const top = position?.top ?? 0;
      const overflow = scrollbarWidth > 0 || top > 0 ? contentExtent(split, 'height', height) - height : 0;
      const width = overflow > 0.5 ? Math.max(0, box.width - scrollbarWidth) : box.width;
      const x = left > 0 ? Math.min(left, contentExtent(split, 'width', width) - width) : 0;
      const y = Math.min(Math.max(0, top), overflow);
      return { width, height, x, y };
    },
    split: ({ key, path, axis, minimums }, edges, scrolls) => {
      splits.push({ key, path, axis, minimums, scrolls, tracks: edges.slice(1).map((end, index) => end - (edges[index] ?? 0)) });
    },
  });
  return { groups, splits };
}

export function drawDock(
  layout: Layout,
  panels: ReadonlyMap<string, DockPanel>,
  minimum: Dimensions,
  maximized: string | null,
  floating: readonly DockFloatingPanel[],
  peekId?: string,
  geometry = dockGeometry(layout, panels, minimum),
): { groups: DrawnGroup[]; roots: DrawnNode[]; separators: DrawnSeparator[] } {
  const groups: DrawnGroup[] = [];
  const separators: DrawnSeparator[] = [];
  const roots: DrawnNode[] = [];
  let container: DrawnBranch | undefined;
  const whole = { left: '0px', top: '0px', width: '100%', height: '100%' };
  let nextLength = 0;
  const store = (value: string) => {
    const name = `--dock-length-${nextLength++}`;
    if (container) container.lengths[name] = value;
    return `var(${name})`;
  };
  const ops: Lengths<string> = {
    px: value => `${value}px`,
    add: (a, b) => `calc(${a} + ${b})`,
    subtract: (a, b) => `calc(${a} - ${b})`,
    proportional: (extent, weight, total) => `round(calc(${extent} * ${weight / total}), 1px)`,
    max: (a, b) => `max(${a}, ${b})`,
    min: (a, b) => `min(${a}, ${b})`,
    store,
  };
  project(geometry, whole, ops, {
    group: ({ key, group }, box) => {
      const hidden = maximized !== null && !group.panels.includes(maximized);
      const entry = { key, group, box: maximized && !hidden ? whole : box, hidden };
      groups.push(entry);
      (container?.children ?? roots).push(entry);
    },
    open: (split, box) => {
      const parent = container;
      const branch: DrawnBranch = { key: split.key, line: split.line, box, lengths: {}, children: [], separators: [] };
      (parent?.children ?? roots).push(branch);
      container = branch;
      return { box: whole, close: () => { container = parent; } };
    },
    separator: ({ path }, index, box) => {
      const entry = { path, index, box };
      separators.push(entry);
      container?.separators.push(entry);
    },
  });
  for (const float of floating) {
    const { panelId, x, y, width, height } = float;
    groups.push({
      key: `float/${panelId}`, group: { type: 'group', panels: [panelId], active: panelId }, float,
      box: {
        left: `clamp(0px, ${x}px, calc(100% - ${width}px))`,
        top: panelId === peekId ? `min(100%, ${y}px)` : `clamp(0px, ${y}px, calc(100% - ${height}px))`,
        width: `min(100%, ${width}px)`,
        height: panelId === peekId ? `min(calc(100% - ${y}px), ${height}px)` : `min(100%, ${height}px)`,
      },
    });
  }
  return { groups, roots, separators };
}

/** What a drawing shows, in its own CSS lengths. A group's box names lengths (`--dock-length-*`) whose values its split holds. */
export function drawnLayout(groups: readonly DrawnGroup[], roots: readonly DrawnNode[]) {
  const splitsOf = (nodes: readonly DrawnNode[]): Pick<DrawnBranch, 'box' | 'lengths'>[] => nodes.flatMap(node =>
    ('group' in node ? [] : [{ box: node.box, lengths: node.lengths }, ...splitsOf(node.children)]));
  return {
    groups: groups.filter(entry => !entry.hidden).map(({ group, box }) => ({ panels: group.panels, active: group.active, box })),
    // A maximized group fills the surface: the splits behind it draw nothing.
    splits: groups.some(entry => entry.hidden) ? [] : splitsOf(roots),
  };
}
