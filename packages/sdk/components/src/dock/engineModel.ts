/**
 * Our tree <-> the engine's serialised grid, as plain data. No engine import: the shapes are described locally so they never reach the
 * public API. Sizes follow the engine's convention (`serializeBranchNode`, dockview-core main.esm.mjs:2336): a node's `size` is its extent
 * along its parent's split axis; the root's is the orthogonal extent.
 */
import { canonicalDockTree, clampFloatingPanel, type DockNode, type DockFloatingPanel } from './schema';

export type EngineLeaf = { type: 'leaf'; data: { id: string; views: string[]; activeView: string }; size: number };
export type EngineBranch = { type: 'branch'; data: EngineNode[]; size: number };
export type EngineNode = EngineLeaf | EngineBranch;
export type EnginePanelState = { id: string; contentComponent: string; tabComponent: string; title: string; renderer: 'always'; minimumWidth: number; minimumHeight: number };
export type EngineLayout = {
  grid: { root: EngineBranch; width: number; height: number; orientation: 'HORIZONTAL' | 'VERTICAL' };
  panels: Record<string, EnginePanelState>;
  floatingGroups?: { data: { id: string; views: string[]; activeView: string }; position: { left: number; top: number; width: number; height: number } }[];
};

/** The size to lay out against while the container has none yet (before the first measure); the engine keeps ratios when it is resized. */
export const NOMINAL_SIZE = 1000;

export function toEngineLayout(
  tree: DockNode, panels: readonly { id: string; title: string; minWidth?: number; minHeight?: number }[], min: { width: number; height: number }, size: { width: number; height: number },
  floating: readonly DockFloatingPanel[] = [],
): EngineLayout {
  const width = size.width > 0 ? size.width : NOMINAL_SIZE;
  const height = size.height > 0 ? size.height : NOMINAL_SIZE;
  const floatingBoxes = new Map(floating.map(panel => [panel.panelId, clampFloatingPanel(panel, { width, height })]));
  const flat = canonicalDockTree(tree);
  let groups = 0;
  const node = (current: DockNode, w: number, h: number, parentDir: 'row' | 'column'): EngineNode => {
    const extent = parentDir === 'row' ? w : h;
    if (current.type === 'group') return { type: 'leaf', data: { id: `dock-group-${groups++}`, views: [...current.panels], activeView: current.active }, size: extent };
    return { type: 'branch', data: children(current, w, h), size: extent };
  };
  const children = (branch: Extract<DockNode, { type: 'branch' }>, w: number, h: number): EngineNode[] => branch.children.map((child, index) => {
    const share = branch.sizes[index]! / 100;
    return branch.dir === 'row' ? node(child, w * share, h, 'row') : node(child, w, h * share, 'column');
  });
  const root: EngineBranch = flat.type === 'group'
    ? { type: 'branch', data: [node(flat, width, height, 'row')], size: height }
    : { type: 'branch', data: children(flat, width, height), size: flat.dir === 'row' ? height : width };
  return {
    grid: { root, width, height, orientation: flat.type === 'branch' && flat.dir === 'column' ? 'VERTICAL' : 'HORIZONTAL' },
    ...(floating.length ? { floatingGroups: floating.map(panel => {
      const box = clampFloatingPanel(panel, { width, height });
      return { data: { id: `dock-float-${panel.panelId}`, views: [panel.panelId], activeView: panel.panelId }, position: { left: box.x, top: box.y, width: box.width, height: box.height } };
    }) } : {}),
    panels: Object.fromEntries(panels.map(panel => {
      const box = floatingBoxes.get(panel.id);
      return [panel.id, {
        id: panel.id, contentComponent: 'panel', tabComponent: 'tab', title: panel.title, renderer: 'always' as const,
        minimumWidth: Math.min(panel.minWidth ?? min.width, box?.width ?? Infinity), minimumHeight: Math.min(panel.minHeight ?? min.height, box?.height ?? Infinity),
      }];
    })),
  };
}

/** Precision of shares reported by `fromEngineLayout` (0.01 percentage points). */
export const ENGINE_SHARE_STEP = 0.01;
/** Minimum share change `DockEngine` treats as a user sash resize (0.05 percentage points). */
export const ENGINE_RESIZE_FLOOR = 5 * ENGINE_SHARE_STEP;
const SHARE_SCALE = Math.round(1 / ENGINE_SHARE_STEP);

const roundShares = (sizes: number[]): number[] => {
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const shares = sizes.map(size => Math.round((size / total) * 100 * SHARE_SCALE) / SHARE_SCALE);
  shares[shares.length - 1] = Math.round((100 - shares.slice(0, -1).reduce((sum, share) => sum + share, 0)) * SHARE_SCALE) / SHARE_SCALE;
  return shares;
};

/** Reads the engine's serialised grid back. `measured` is false when any split had no size (jsdom, hidden container): those get equal shares. */
export function fromEngineLayout(json: { grid: { root: EngineBranch; orientation: 'HORIZONTAL' | 'VERTICAL' }; floatingGroups?: EngineLayout['floatingGroups'] }): { tree: DockNode; measured: boolean; floating: DockFloatingPanel[] } {
  let measured = true;
  const read = (node: EngineNode, dir: 'row' | 'column'): DockNode => {
    if (node.type === 'leaf') {
      const views = node.data.views;
      return { type: 'group', panels: [...views], active: views.includes(node.data.activeView) ? node.data.activeView : views[0]! };
    }
    const kids = node.data.map(child => read(child, dir === 'row' ? 'column' : 'row'));
    const sizes = node.data.map(child => child.size);
    const total = sizes.reduce((sum, size) => sum + size, 0);
    if (!(total > 0) || sizes.some(size => !(size >= 0))) measured = false;
    return { type: 'branch', dir, sizes: total > 0 && sizes.every(size => size > 0) ? roundShares(sizes) : kids.map(() => 100 / kids.length), children: kids };
  };
  const rootDir = json.grid.orientation === 'VERTICAL' ? 'column' : 'row';
  const floating = (json.floatingGroups ?? []).flatMap(group => group.data.views.map(panelId => ({ panelId, x: group.position.left, y: group.position.top, width: group.position.width, height: group.position.height })));
  return { tree: canonicalDockTree(read(json.grid.root, rootDir)), measured, floating };
}

/** Same structure, same tab order and active tabs; sizes compared only when `sizes` is set, within `tolerance` points. */
export function sameDockTree(a: DockNode, b: DockNode, options: { sizes: boolean; tolerance?: number; ignoreActive?: boolean }): boolean {
  const tolerance = options.tolerance ?? 0.5;
  if (a.type === 'group') {
    return b.type === 'group' && (options.ignoreActive || a.active === b.active)
      && a.panels.length === b.panels.length && a.panels.every((id, index) => id === b.panels[index]);
  }
  if (b.type !== 'branch' || a.dir !== b.dir || a.children.length !== b.children.length) return false;
  if (options.sizes && a.sizes.some((size, index) => Math.abs(size - b.sizes[index]!) > tolerance)) return false;
  return a.children.every((child, index) => sameDockTree(child, b.children[index]!, options));
}

const equalShares = (count: number): number[] => {
  const share = Math.round(1e4 / count) / 1e2;
  return Array.from({ length: count }, (_, index) => (index === count - 1 ? Math.round((100 - share * (count - 1)) * 100) / 100 : share));
};
/** A branch's shape: its direction and, per child, the set of panels it holds (tab order and active tabs do not count). */
const shapeOf = (node: DockNode): string => (node.type === 'group'
  ? `g(${[...node.panels].sort().join(',')})`
  : `${node.dir}(${node.children.map(shapeOf).join(' ')})`);

/**
 * `read` is what the engine shows (px sizes, rounded and clamped to the minimum panel size), `stored` is the caller's layout. Every branch of
 * `read` whose shape also exists in `stored` keeps the stored shares; a new or changed branch gets equal shares. A tab move or activation
 * must never write the engine's display sizes back as the stored ratios (docs/16 §4, ADR-0067 decision 5).
 */
export function keepStoredSizes(read: DockNode, stored: DockNode): DockNode {
  const pool = new Map<string, number[][]>();
  const collect = (node: DockNode) => {
    if (node.type !== 'branch') return;
    const key = shapeOf(node);
    pool.set(key, [...(pool.get(key) ?? []), node.sizes]);
    node.children.forEach(collect);
  };
  collect(stored);
  const fill = (node: DockNode): DockNode => {
    if (node.type === 'group') return node;
    const children = node.children.map(fill);
    const sizes = pool.get(shapeOf(node))?.shift();
    return { ...node, sizes: sizes ? [...sizes] : equalShares(node.children.length), children };
  };
  return fill(read);
}

/**
 * Keeps stored shares on every branch whose engine-reported shares stayed within `tolerance` of `stored`, so dragging
 * one sash never rewrites unrelated untouched branches with engine rounding or integer-pixel drift.
 */
export function keepUnchangedSizes(read: DockNode, stored: DockNode, tolerance = ENGINE_RESIZE_FLOOR): DockNode {
  if (read.type === 'group' || stored.type === 'group' || read.dir !== stored.dir || read.children.length !== stored.children.length) return read;
  const unchanged = read.sizes.every((size, index) => Math.abs(size - stored.sizes[index]!) <= tolerance);
  return {
    ...read,
    sizes: unchanged ? [...stored.sizes] : read.sizes,
    children: read.children.map((child, index) => keepUnchangedSizes(child, stored.children[index]!, tolerance)),
  };
}
