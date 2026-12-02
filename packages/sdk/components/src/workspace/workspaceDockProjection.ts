import { canonicalDockTree, dockBranch, type DockNode } from '../dock/schema';

type Branch = Extract<DockNode, { type: 'branch' }>;
type Group = Extract<DockNode, { type: 'group' }>;

const SHARE_ROUNDOFF = 1e-9;

type DepartureCapture = {
  group: (source: Group, projected: Group) => void;
  weights: (source: Branch, children: readonly (DockNode | undefined)[], surviving: readonly number[]) => readonly number[];
};

/** Project a validated tree, retaining a split's exact shares when its slots and weights survive. */
export function projectDockDepartures(tree: DockNode, shown: ReadonlySet<string>, capture?: DepartureCapture): DockNode | undefined {
  const walk = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') {
      const panels = node.panels.filter(id => shown.has(id));
      if (!panels.length) return undefined;
      const projected: Group = { type: 'group', panels, active: panels.includes(node.active) ? node.active : panels[0]! };
      capture?.group(node, projected);
      return projected;
    }

    const projected = node.children.map(walk);
    const surviving = projected.flatMap((child, index) => child ? [index] : []);
    if (!surviving.length) return undefined;
    const weights = capture?.weights(node, projected, surviving) ?? node.sizes;
    if (surviving.length === 1) return projected[surviving[0]!];
    const children = surviving.map(index => projected[index]!);
    const sizes = surviving.map(index => weights[index]!);
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const flatten = children.some(child => child.type === 'branch' && child.dir === node.dir);
    if (!flatten && surviving.length === node.children.length && Math.abs(total - 100) <= SHARE_ROUNDOFF
      && sizes.every((size, index) => size === node.sizes[index])) {
      return dockBranch(node.dir, sizes, children);
    }
    const branch = dockBranch(node.dir, sizes.map(size => (size / total) * 100), children);
    return flatten ? canonicalDockTree(branch) : branch;
  };
  return walk(tree);
}

/** Repair missing panels as the dock parser does, after projecting the validated prior slots. */
export function projectWorkspaceTree(tree: DockNode, panelIds: readonly string[], present: ReadonlySet<string>): DockNode {
  const shown = new Set(panelIds);
  const projected = projectDockDepartures(tree, shown);
  if (!projected) return { type: 'group', panels: [...shown], active: panelIds[0] ?? '' };
  const missing = [...shown].filter(id => !present.has(id));
  if (!missing.length) return projected;
  const append = (node: DockNode): DockNode => node.type === 'group'
    ? { ...node, panels: [...node.panels, ...missing] }
    : { ...node, children: [append(node.children[0]!), ...node.children.slice(1)] };
  return append(projected);
}
