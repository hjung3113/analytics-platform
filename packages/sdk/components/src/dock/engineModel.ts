/** Plain serialization shapes keep Dockview types inside the lazy renderer. */
import { drawPx } from './engine/draw';
import { panelOrder, type FreeNode, type Layout } from './engine/tree';
import { clampFloatingPanel, type DockFloatingPanel } from './schema';

export type LayoutAddress = { row: number; path: readonly number[] };
type PathSpace = 'screen' | 'drawing';

/** The screen unwraps a lone Stack row; the drawing keeps its row index. */
export function layoutAddress(layout: Layout, path: readonly number[], space: PathSpace = 'screen'): LayoutAddress | undefined {
  if (layout.mode === 'fit' || (space === 'screen' && layout.rows.length === 1)) return { row: 0, path };
  const [row, ...branch] = path;
  return row === undefined ? undefined : { row, path: branch };
}

export function layoutPath(layout: Layout, address: LayoutAddress, space: PathSpace = 'screen'): number[] {
  return layout.mode === 'fit' || (space === 'screen' && layout.rows.length === 1)
    ? [...address.path]
    : [address.row, ...address.path];
}

export type EngineLeaf = { type: 'leaf'; data: { id: string; views: string[]; activeView: string }; size: number };
export type EngineBranch = { type: 'branch'; data: EngineNode[]; size: number };
export type EngineNode = EngineLeaf | EngineBranch;
type EnginePanelState = { id: string; contentComponent: string; tabComponent: string; title: string; renderer: 'always'; minimumWidth: number; minimumHeight: number };
export type EngineLayout = {
  grid: { root: EngineBranch; width: number; height: number; orientation: 'HORIZONTAL' | 'VERTICAL' };
  panels: Record<string, EnginePanelState>;
  floatingGroups?: { data: { id: string; views: string[]; activeView: string }; position: { left: number; top: number; width: number; height: number } }[];
};

export function engineGroupLimits(minimum: { width: number; height: number }, active?: { minWidth?: number; minHeight?: number }) {
  return {
    width: { minimum: active?.minWidth ?? minimum.width, maximum: Infinity },
    height: { minimum: active?.minHeight ?? minimum.height, maximum: Infinity },
  };
}

type EnginePanel = { id: string; title: string; minWidth?: number; minHeight?: number };
type EngineBox = { width: number; height: number };

export function drawEngineLayout(
  layout: Layout,
  panels: readonly EnginePanel[],
  minimum: EngineBox,
  box: EngineBox,
  gap: number,
) {
  const byId = new Map(panels.map(panel => [panel.id, panel]));
  return drawPx(layout, box, group => engineGroupLimits(minimum, byId.get(group.active)), gap);
}

export function toEngineLayout(
  layout: Layout,
  panels: readonly EnginePanel[],
  min: EngineBox,
  box: EngineBox,
  floating: readonly DockFloatingPanel[] = [],
  gap = 0,
): EngineLayout {
  const floatingBoxes = floating.map(panel => clampFloatingPanel(panel, box));
  const floats = new Map(floatingBoxes.map(panel => [panel.panelId, panel]));
  const panelState = Object.fromEntries(panels.map(panel => {
    const float = floats.get(panel.id);
    return [panel.id, {
      id: panel.id, contentComponent: 'panel', tabComponent: 'tab', title: panel.title, renderer: 'always' as const,
      minimumWidth: Math.min(panel.minWidth ?? min.width, float?.width ?? Infinity),
      minimumHeight: Math.min(panel.minHeight ?? min.height, float?.height ?? Infinity),
    }];
  }));
  const drawing = drawEngineLayout(layout, panels, min, box, gap);
  const splits = new Map(drawing.splits.map(split => [split.path.join('/'), split.tracks]));
  let groups = 0;
  function serialize(node: FreeNode, path: number[], size: number): EngineNode {
    if (node.type === 'group') return { type: 'leaf', data: { id: `dock-group-${groups++}`, views: [...node.panels], activeView: node.active }, size };
    return branch(node.children, path, size);
  }
  function branch(children: FreeNode[], path: number[], size: number): EngineBranch {
    const tracks = splits.get(path.join('/'));
    if (!tracks) throw new RangeError('dock: missing drawn split');
    const data = children.map((child, index) => {
      const track = tracks[index];
      if (track === undefined) throw new RangeError('dock: missing drawn track');
      return serialize(child, [...path, index], track);
    });
    return { type: 'branch', size, data };
  }

  const first = layout.mode === 'stack' ? layout.rows[0]?.node : layout.root;
  if (!first) throw new RangeError('dock: cannot serialize an empty stack');
  const multiRow = layout.mode === 'stack' && layout.rows.length > 1;
  const vertical = multiRow || (first.type === 'branch' && first.dir === 'column');
  const orthogonal = vertical ? box.width : box.height;
  const path = layoutPath(layout, { row: 0, path: [] }, 'drawing');
  let root: EngineBranch;
  if (layout.mode === 'stack' && multiRow) root = branch(layout.rows.map(row => row.node), [], orthogonal);
  else if (first.type === 'branch') root = branch(first.children, path, orthogonal);
  else root = { type: 'branch', data: [serialize(first, path, box.width)], size: orthogonal };

  return {
    grid: { root, ...box, orientation: vertical ? 'VERTICAL' : 'HORIZONTAL' },
    panels: panelState,
    ...(floatingBoxes.length ? { floatingGroups: floatingBoxes.map(({ panelId, x, y, width, height }) => ({
      data: { id: `dock-float-${panelId}`, views: [panelId], activeView: panelId },
      position: { left: x, top: y, width, height },
    })) } : {}),
  };
}

/** A native move we cannot intercept may change tabs and branches. Keep weights by child membership and use equal weights for new splits. */
export function readEngineStructure(grid: EngineLayout['grid'], previous: FreeNode): FreeNode {
  const weights = new Map<string, number[]>();
  const keyOf = (dir: 'row' | 'column', children: FreeNode[]) =>
    JSON.stringify([dir, children.map(child => panelOrder(child).sort())]);
  function collect(node: FreeNode): void {
    if (node.type === 'group') return;
    weights.set(keyOf(node.dir, node.children), node.sizes);
    node.children.forEach(collect);
  }
  collect(previous);
  function read(node: EngineNode, dir: 'row' | 'column'): FreeNode | undefined {
    if (node.type === 'leaf') {
      const panels = node.data.views;
      const first = panels[0];
      if (first === undefined) return undefined;
      return { type: 'group', panels, active: panels.includes(node.data.activeView) ? node.data.activeView : first };
    }
    const children: FreeNode[] = [];
    for (const child of node.data) {
      const next = read(child, dir === 'row' ? 'column' : 'row');
      if (!next) return undefined;
      children.push(next);
    }
    const first = children[0];
    if (children.length === 1) return first;
    return { type: 'branch', dir, sizes: weights.get(keyOf(dir, children)) ?? children.map(() => 1), children };
  }
  return read(grid.root, grid.orientation === 'HORIZONTAL' ? 'row' : 'column') ?? previous;
}
