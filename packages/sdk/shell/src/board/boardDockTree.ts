import type { DockDropPosition, DockNode } from '@ap/components/dock';
import { MAX_GROUPS, MAX_PANES, type LayoutNode, type Sheet } from './boardTypes';

/**
 * The dock renderer's view of a sheet's layout tree (ADR-0067). `LayoutNode` and `DockNode` are the same recursive tree; only the group's
 * member list is named differently (`panes` here, `panels` in the shared schema). Both directions are pure copies.
 */
export function toDockTree(tree: LayoutNode): DockNode {
  return tree.type === 'group'
    ? { type: 'group', panels: [...tree.panes], active: tree.active }
    : { type: 'branch', dir: tree.dir, sizes: [...tree.sizes], children: tree.children.map(toDockTree) };
}

export function fromDockTree(node: DockNode): LayoutNode {
  return node.type === 'group'
    ? { type: 'group', panes: [...node.panels], active: node.active }
    : { type: 'branch', dir: node.dir, sizes: [...node.sizes], children: node.children.map(fromDockTree) };
}

type GroupNode = Extract<LayoutNode, { type: 'group' }>;

/** Groups in depth-first order. */
export function groupsOf(tree: LayoutNode): GroupNode[] {
  return tree.type === 'group' ? [tree] : tree.children.flatMap(groupsOf);
}

export const groupHolding = (tree: LayoutNode, paneId: string): GroupNode | undefined => groupsOf(tree).find(group => group.panes.includes(paneId));

/**
 * Whether dropping `paneId` at `position` (an edge of another group: a split) would leave more than `MAX_GROUPS` display groups. A drop in the
 * middle of a group only joins tabs, and a pane that is alone in its group moves its group instead of adding one. This is the check `setTree`
 * makes on the result tree, asked before there is one (while the drag hovers), so a preview is never drawn for a drop `setTree` would ignore.
 */
export function splitExceedsCap(tree: LayoutNode, paneId: string, position: DockDropPosition): boolean {
  if (position === 'center') return false;
  const source = groupHolding(tree, paneId);
  return !!source && source.panes.length >= 2 && groupsOf(tree).length >= MAX_GROUPS;
}

/** The tree with `paneId` the active tab of its group; the same object when it already is. An unknown id changes nothing. */
export function activateInTree(tree: LayoutNode, paneId: string): LayoutNode {
  const group = groupHolding(tree, paneId);
  if (!group || group.active === paneId) return tree;
  const walk = (node: LayoutNode): LayoutNode => (node.type === 'group'
    ? (node === group ? { ...node, active: paneId } : node)
    : { ...node, children: node.children.map(walk) });
  return walk(tree);
}

/** The layout the dock renderer shows: the stored tree with the selected pane in front of its group (the stored selection is restored on opening, so the selected pane is its group's stored active tab). */
export const effectiveTree = (sheet: Sheet): LayoutNode => activateInTree(sheet.tree, sheet.selectedPaneId);

/**
 * The selection follows the tree (ADR-0067 decision 11): a selected pane that is no longer the active tab of its group (a drag or a
 * command put another tab in front) gives way to that group's active pane. The same object when the selection already is the active tab.
 */
export function reconcileSelection(sheet: Sheet): Sheet {
  const group = groupHolding(sheet.tree, sheet.selectedPaneId);
  return group && group.active !== sheet.selectedPaneId ? { ...sheet, selectedPaneId: group.active } : sheet;
}

const group = (id: string): LayoutNode => ({ type: 'group', panes: [id], active: id });
const branch = (dir: 'row' | 'column', ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir, sizes: children.map(() => 100 / children.length), children });

/**
 * `기본 배치` for the pane count: the shapes the grid gives 1, 2 and 4 panes (a row of two columns of two for four), and for three panes a
 * row of pane 1 beside a column of panes 2 and 3. Beyond four panes the display stays the four groups of the 2×2: the extra panes are tabs
 * of the last group, after pane 4 (no pane is dropped). `ids` are in pane-number order.
 */
export function defaultTree(ids: readonly string[]): LayoutNode {
  const pane = (index: number) => { const id = ids[index]; if (id === undefined) throw new RangeError(`defaultTree: no pane ${index + 1}`); return id; };
  if (ids.length <= 1) return group(pane(0));
  if (ids.length === 2) return branch('row', group(pane(0)), group(pane(1)));
  if (ids.length === 3) return branch('row', group(pane(0)), branch('column', group(pane(1)), group(pane(2))));
  const last: LayoutNode = ids.length > MAX_PANES ? { type: 'group', panes: ids.slice(MAX_PANES - 1), active: pane(MAX_PANES - 1) } : group(pane(3));
  return branch('row', branch('column', group(pane(0)), group(pane(2))), branch('column', group(pane(1)), last));
}

/** The structure of a tree without sizes and active tabs: what "the same arrangement" means for an undo that must not undo a later resize. */
export const treeShape = (node: LayoutNode): unknown => (node.type === 'group' ? node.panes : { dir: node.dir, children: node.children.map(treeShape) });

/** The panes under a node, as one order-free key: two nodes with the same key hold the same panes. */
const paneKey = (node: LayoutNode, without?: string): string => groupsOf(node).flatMap(g => g.panes).filter(id => id !== without).sort().join('\n');

/**
 * `before` (a tree that held `slotId`) with every size and active tab that still exists in `current` (the same tree after `slotId` was
 * removed and the user went on) taken from `current`. Only what the removal changed comes from `before`: the restored pane's own share, which
 * the survivors of that branch give up in proportion, so a resize made after the removal stays a resize. Nodes are matched by the panes they hold.
 */
export function reinsertPane(before: LayoutNode, current: LayoutNode, slotId: string): LayoutNode {
  const byPanes = new Map<string, LayoutNode>();
  const collect = (node: LayoutNode) => { byPanes.set(paneKey(node), node); if (node.type === 'branch') node.children.forEach(collect); };
  collect(current);
  const adopt = (node: LayoutNode): LayoutNode => {
    const match = byPanes.get(paneKey(node, slotId));
    if (node.type === 'group') return { ...node, panes: [...node.panes], active: match?.type === 'group' ? match.active : node.active };
    let sizes = [...node.sizes];
    if (match?.type === 'branch' && match.dir === node.dir) {
      const own = node.children.findIndex(child => child.type === 'group' && child.panes.length === 1 && child.panes[0] === slotId);
      if (match.children.length === node.children.length) sizes = [...match.sizes];
      else if (own >= 0 && match.children.length === node.children.length - 1) {
        const share = node.sizes[own];
        if (share !== undefined) {
          const rest = 100 - share;
          sizes = match.sizes.map(size => (size * rest) / 100);
          sizes.splice(own, 0, share);
        }
      }
    }
    return { ...node, sizes, children: node.children.map(adopt) };
  };
  return adopt(before);
}

/**
 * Reinserts an empty pane `slotId` from `before` into `current` after a change of shape, near the group or neighbour it had in `before`.
 * Returns null only when no pane from that group or parent branch still exists in `current`.
 */
export function reinsertNear(before: LayoutNode, current: LayoutNode, slotId: string): LayoutNode | null {
  const oldGroup = groupHolding(before, slotId);
  if (!oldGroup) return null;
  const live = new Set(groupsOf(current).flatMap(g => g.panes));
  const insertInGroup = (node: LayoutNode, anchor: string, side: 'before' | 'after'): LayoutNode => (node.type === 'group'
    ? (node.panes.includes(anchor)
      ? { ...node, panes: (() => { const at = node.panes.indexOf(anchor) + (side === 'after' ? 1 : 0); const next = [...node.panes]; next.splice(at, 0, slotId); return next; })() }
      : node)
    : { ...node, children: node.children.map(child => insertInGroup(child, anchor, side)) });

  if (oldGroup.panes.length > 1) {
    const idx = oldGroup.panes.indexOf(slotId);
    const candidates: { id: string; side: 'before' | 'after' }[] = [];
    for (let d = 1; d < oldGroup.panes.length; d += 1) {
      if (idx - d >= 0) candidates.push({ id: oldGroup.panes[idx - d], side: 'after' });
      if (idx + d < oldGroup.panes.length) candidates.push({ id: oldGroup.panes[idx + d], side: 'before' });
    }
    const anchor = candidates.find(({ id }) => live.has(id));
    return anchor ? insertInGroup(current, anchor.id, anchor.side) : null;
  }

  // `slotId` was alone in its own group: find its parent branch and nearest surviving sibling.
  let parent: Extract<LayoutNode, { type: 'branch' }> | null = null;
  let ownIdx = -1;
  const findParent = (node: LayoutNode) => {
    if (node.type === 'group') return;
    const at = node.children.indexOf(oldGroup);
    if (at !== -1) { parent = node; ownIdx = at; return; }
    node.children.forEach(findParent);
  };
  findParent(before);
  if (!parent || ownIdx === -1) return null;
  const { dir, children: siblings, sizes: oldSizes } = parent as Extract<LayoutNode, { type: 'branch' }>;
  const share = Math.min(80, Math.max(10, oldSizes[ownIdx] ?? 50));
  let picked: { anchor: string; side: 'before' | 'after' } | null = null;
  for (let d = 1; d < siblings.length && !picked; d += 1) {
    for (const [at, side] of [[ownIdx - d, 'after'], [ownIdx + d, 'before']] as const) {
      if (at < 0 || at >= siblings.length) continue;
      const hit = groupsOf(siblings[at]).flatMap(g => g.panes).find(id => live.has(id));
      if (hit) { picked = { anchor: hit, side }; break; }
    }
  }
  if (!picked) return null;
  const { anchor, side } = picked;
  if (groupsOf(current).length >= MAX_GROUPS) return insertInGroup(current, anchor, side);

  const hasAnchor = (node: LayoutNode): boolean => groupsOf(node).some(g => g.panes.includes(anchor));
  const insertInBranch = (node: LayoutNode): LayoutNode | null => {
    if (node.type === 'group') return null;
    const childIdx = node.children.findIndex(hasAnchor);
    if (childIdx === -1) return null;
    const deeper = insertInBranch(node.children[childIdx]);
    if (deeper) return { ...node, children: node.children.map((c, i) => (i === childIdx ? deeper : c)) };
    if (node.dir !== dir) return null;
    const at = childIdx + (side === 'after' ? 1 : 0);
    const rest = 100 - share;
    const nextSizes = node.sizes.map(s => (s * rest) / 100);
    nextSizes.splice(at, 0, share);
    const nextChildren = [...node.children];
    nextChildren.splice(at, 0, group(slotId));
    return { ...node, sizes: nextSizes, children: nextChildren };
  };
  const inBranch = insertInBranch(current);
  if (inBranch) return inBranch;

  const splitAnchor = (node: LayoutNode): LayoutNode => (node.type === 'group'
    ? (node.panes.includes(anchor)
      ? {
        type: 'branch', dir,
        sizes: side === 'after' ? [100 - share, share] : [share, 100 - share],
        children: side === 'after' ? [node, group(slotId)] : [group(slotId), node],
      }
      : node)
    : { ...node, children: node.children.map(splitAnchor) });
  return splitAnchor(current);
}

/** The area a board is assumed to have when a pure function must pick the longer side of a group (the real size is only known to the renderer). */
const NOMINAL_BOARD = { width: 1200, height: 700 };

/** The group with the most area (the first in depth-first order on a tie) and its size in the nominal board. */
export function largestGroup(tree: LayoutNode): { group: GroupNode; width: number; height: number } {
  let best: { group: GroupNode; width: number; height: number } | null = null;
  const walk = (node: LayoutNode, width: number, height: number) => {
    if (node.type === 'group') {
      if (!best || width * height > best.width * best.height + 1e-6) best = { group: node, width, height };
      return;
    }
    node.children.forEach((child, i) => {
      const size = node.sizes[i];
      if (size === undefined) throw new RangeError('largestGroup: a branch has a size for every child');
      walk(child, node.dir === 'row' ? (width * size) / 100 : width, node.dir === 'row' ? height : (height * size) / 100);
    });
  };
  walk(tree, NOMINAL_BOARD.width, NOMINAL_BOARD.height);
  if (best === null) throw new RangeError('largestGroup: a layout tree has at least one group');
  return best;
}
