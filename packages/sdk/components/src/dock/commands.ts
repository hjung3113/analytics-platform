/**
 * Pure layout commands: the keyboard and menu path that is equal to a drag (ADR-0067 decision 7). Every command returns a new valid
 * tree and never mutates its input. Unknown panel ids and an impossible request are programmer errors and throw a `RangeError`;
 * callers guard (the board cannot remove its last pane, the menu only offers moves that exist).
 */
import { canonicalDockTree, dockGroups, type DockNode } from './schema';

type Group = Extract<DockNode, { type: 'group' }>;
type Branch = Extract<DockNode, { type: 'branch' }>;
export type DockEdge = 'left' | 'right' | 'top' | 'bottom';
export type DockDropPosition = 'center' | DockEdge;

const clone = <T extends DockNode>(node: T): T => JSON.parse(JSON.stringify(node)) as T;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const round = (value: number) => Math.round(value * 1e4) / 1e4;

type Location = { group: Group; parent: Branch | null; index: number };
type NodeLocation = { node: DockNode; parent: Branch | null; index: number };

function locate(root: DockNode, panelId: string, ancestors?: NodeLocation[]): Location | undefined {
  const walk = (node: DockNode, parent: Branch | null, index: number): Location | undefined => {
    if (node.type === 'group') return node.panels.includes(panelId) ? { group: node, parent, index } : undefined;
    for (let at = 0; at < node.children.length; at++) {
      const found = walk(node.children[at]!, node, at);
      if (found) { ancestors?.push({ node, parent, index }); return found; }
    }
    return undefined;
  };
  return walk(root, null, 0);
}

function require(root: DockNode, panelId: string, ancestors?: NodeLocation[]): Location {
  const found = locate(root, panelId, ancestors);
  if (!found) throw new RangeError(`dock: unknown panel "${panelId}"`);
  return found;
}

function anchorNode(root: DockNode, panelId: string, depth: number): NodeLocation {
  const ancestors: NodeLocation[] = [];
  const found = require(root, panelId, depth ? ancestors : undefined);
  return ancestors[Math.min(depth, ancestors.length) - 1] ?? { node: found.group, parent: found.parent, index: found.index };
}

/** The panels of a subtree in depth-first order. */
export function panelOrder(tree: DockNode): string[] {
  return dockGroups(tree).flatMap(group => group.panels);
}

export function groupOf(tree: DockNode, panelId: string): { panels: string[]; active: string } | undefined {
  const found = locate(tree, panelId);
  return found ? { panels: [...found.group.panels], active: found.group.active } : undefined;
}

export function activatePanel(tree: DockNode, panelId: string): DockNode {
  const next = clone(tree);
  require(next, panelId).group.active = panelId;
  return next;
}

/** Takes the panel out of its group. A group that empties leaves its branch (sizes renormalise, one-child branches collapse). Null = nothing left. */
function detach(root: DockNode, panelId: string): DockNode | null {
  const { group, parent, index } = require(root, panelId);
  if (group.panels.length > 1) {
    const at = group.panels.indexOf(panelId);
    group.panels.splice(at, 1);
    if (group.active === panelId) group.active = group.panels[Math.min(at, group.panels.length - 1)]!;
    return root;
  }
  if (!parent) return null;
  parent.children.splice(index, 1);
  parent.sizes.splice(index, 1);
  const remaining = sum(parent.sizes);
  parent.sizes = parent.sizes.map(size => (size / remaining) * 100);
  return canonicalDockTree(root);
}

/** Puts a new group beside a node, or joins its target group as the active tab. */
function insert(root: DockNode, panelId: string, target: { panelId: string; position: DockDropPosition }, share = 50, anchorDepth = 0): DockNode {
  if (target.position === 'center') {
    const { group } = require(root, target.panelId);
    group.panels.push(panelId);
    group.active = panelId;
    return root;
  }
  const dir: Branch['dir'] = target.position === 'left' || target.position === 'right' ? 'row' : 'column';
  const before = target.position === 'left' || target.position === 'top';
  const { node, parent, index } = anchorNode(root, target.panelId, anchorDepth);
  const created: Group = { type: 'group', panels: [panelId], active: panelId };
  if (parent && parent.dir === dir) {
    const added = parent.sizes[index]! * share / 100;
    const remaining = parent.sizes[index]! - added;
    parent.sizes.splice(index, 1, ...(before ? [added, remaining] : [remaining, added]));
    parent.children.splice(before ? index : index + 1, 0, created);
    return canonicalDockTree(root);
  }
  const sizes = before ? [share, 100 - share] : [100 - share, share];
  const replacement: Branch = { type: 'branch', dir, sizes, children: before ? [created, node] : [node, created] };
  if (parent) { parent.children[index] = replacement; return canonicalDockTree(root); }
  return canonicalDockTree(replacement);
}

/** `center` joins the target's group as the active tab; an edge splits the target's group (the new group holds only `panelId`). */
export function movePanel(tree: DockNode, panelId: string, target: { panelId: string; position: DockDropPosition }): DockNode {
  const next = clone(tree);
  const source = require(next, panelId);
  require(next, target.panelId);
  const sameGroup = source.group.panels.includes(target.panelId);
  if (sameGroup && target.position === 'center') { source.group.active = panelId; return next; }
  if (sameGroup && source.group.panels.length === 1) return next;
  const detached = detach(next, panelId);
  if (!detached) return next;
  return insert(detached, panelId, target);
}

/**
 * Internal (the workspace's row mode; not exported from `index.ts`). The panel leaves its group and becomes a new last top-level row; a
 * panel that already is alone in the last row changes nothing. Sizes are left to the caller (the workspace derives them from row px).
 */
export function moveToNewRow(tree: DockNode, panelId: string, share = 50): DockNode {
  const next = clone(tree);
  const source = require(next, panelId);
  const lastRow = source.parent === null || (source.parent === next && source.parent.dir === 'column' && source.index === source.parent.children.length - 1);
  if (source.group.panels.length === 1 && lastRow) return next;
  const detached = detach(next, panelId);
  if (!detached) return next;
  const created: Group = { type: 'group', panels: [panelId], active: panelId };
  const remaining = 100 - share;
  if (detached.type === 'branch' && detached.dir === 'column') return canonicalDockTree({ ...detached, sizes: [...detached.sizes.map(size => size * remaining / 100), share], children: [...detached.children, created] });
  return canonicalDockTree({ type: 'branch', dir: 'column', sizes: [remaining, share], children: [detached, created] });
}

export function addPanel(tree: DockNode, panelId: string, near: { panelId: string; position: 'center' | 'right' | 'bottom' }): DockNode {
  const next = clone(tree);
  if (locate(next, panelId)) throw new RangeError(`dock: panel "${panelId}" already exists`);
  return insert(next, panelId, near);
}

export type DockSplitPlacement = {
  anchor: string;
  position: DockEdge | 'below';
  share: number;
  /** Number of levels from the anchor tab's group to the sibling subtree. */
  anchorDepth?: number;
};

/** Describes a lone panel's split relative to the nearest sibling with a surviving tab. */
export function splitPlacementOf(tree: DockNode, panelId: string, surviving: ReadonlySet<string>): DockSplitPlacement | undefined {
  const source = locate(tree, panelId);
  if (!source?.parent || source.group.panels.length !== 1) return undefined;
  const { parent, index } = source;
  const findAnchor = (node: DockNode, depth = 0): { anchor: string; anchorDepth: number } | undefined => {
    if (node.type === 'group') {
      const anchor = node.panels.find(id => surviving.has(id));
      return anchor === undefined ? undefined : { anchor, anchorDepth: depth };
    }
    for (const child of node.children) {
      const anchor = findAnchor(child, depth + 1);
      if (anchor) return anchor;
    }
    return undefined;
  };
  for (let distance = 1; distance < parent.children.length; distance++) {
    for (const neighbour of [index - distance, index + distance]) {
      const sibling = parent.children[neighbour];
      const anchor = sibling && findAnchor(sibling);
      if (!anchor) continue;
      const size = parent.sizes[index]!;
      if (parent === tree && parent.dir === 'column' && index === parent.children.length - 1) {
        return { anchor: anchor.anchor, position: 'below', share: size };
      }
      const [before, after] = parent.dir === 'row' ? ['left', 'right'] as const : ['top', 'bottom'] as const;
      const position = neighbour < index ? after : before;
      return { ...anchor, position, share: size / (size + parent.sizes[neighbour]!) * 100 };
    }
  }
  return undefined;
}

/** Splits the anchor subtree without changing its active tab, or adds a new last row. */
export function addDockSplit(tree: DockNode, panelId: string, { anchor, position, share, anchorDepth }: DockSplitPlacement): DockNode {
  if (position === 'below') {
    const active = require(tree, anchor).group.active;
    const joined = addPanel(tree, panelId, { panelId: anchor, position: 'center' });
    return moveToNewRow(activatePanel(joined, active), panelId, share);
  }
  const next = clone(tree);
  if (locate(next, panelId)) throw new RangeError(`dock: panel "${panelId}" already exists`);
  return insert(next, panelId, { panelId: anchor, position }, share, anchorDepth);
}

/** Splits off part of the anchor group's width without changing its active tab. */
export function addSplitBefore(tree: DockNode, panelId: string, anchorId: string, share: number): DockNode {
  return addDockSplit(tree, panelId, { anchor: anchorId, position: 'left', share });
}

/** Give a departing split's share back to its anchor. A last row shares its space among all remaining rows. */
export function removeDockSplit(tree: DockNode, panelId: string, { anchor, position, anchorDepth = 0 }: DockSplitPlacement): DockNode {
  if (position === 'below' || !locate(tree, anchor)) return tree;
  const source = locate(tree, panelId);
  const target = anchorNode(tree, anchor, anchorDepth);
  const dir = position === 'left' || position === 'right' ? 'row' : 'column';
  if (!source?.parent || source.group.panels.length !== 1 || source.parent.dir !== dir
    || target.parent !== source.parent || target.index === source.index) return tree;
  const next = clone(tree);
  const { parent, index } = require(next, panelId);
  const sizes = parent!.sizes;
  sizes[target.index]! += sizes[index]!;
  return detach(next, panelId)!;
}

/** Throws when `panelId` is the last panel. */
export function removePanel(tree: DockNode, panelId: string): DockNode {
  const next = clone(tree);
  const detached = detach(next, panelId);
  if (!detached) throw new RangeError('dock: cannot remove the last panel');
  return detached;
}

/**
 * Moves the boundary between child `index` and `index + 1` of the branch at `branchPath` (child indices from the root) by `deltaPercent`
 * points of the branch. `minPercent` is the least each side may keep, in the same points; an impossible pair is left as it is.
 */
export function resizeBoundary(tree: DockNode, branchPath: readonly number[], index: number, deltaPercent: number, minPercent: [number, number]): DockNode {
  const next = clone(tree);
  let node: DockNode = next;
  for (const step of branchPath) {
    if (node.type !== 'branch' || !node.children[step]) throw new RangeError('dock: no branch at that path');
    node = node.children[step]!;
  }
  if (node.type !== 'branch' || index < 0 || index + 1 >= node.children.length) throw new RangeError('dock: no boundary at that index');
  const before = node.sizes[index]!;
  const total = before + node.sizes[index + 1]!;
  const low = minPercent[0];
  const high = total - minPercent[1];
  if (low > high) return next;
  const moved = Math.min(high, Math.max(low, before + deltaPercent));
  node.sizes[index] = round(moved);
  node.sizes[index + 1] = round(total - moved);
  return next;
}
