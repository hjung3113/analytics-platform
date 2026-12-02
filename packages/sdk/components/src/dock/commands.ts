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

function locate(root: DockNode, panelId: string): Location | undefined {
  const walk = (node: DockNode, parent: Branch | null, index: number): Location | undefined => {
    if (node.type === 'group') return node.panels.includes(panelId) ? { group: node, parent, index } : undefined;
    for (let at = 0; at < node.children.length; at++) {
      const found = walk(node.children[at]!, node, at);
      if (found) return found;
    }
    return undefined;
  };
  return walk(root, null, 0);
}

function require(root: DockNode, panelId: string): Location {
  const found = locate(root, panelId);
  if (!found) throw new RangeError(`dock: unknown panel "${panelId}"`);
  return found;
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

/** Puts a new group holding `panelId` beside the target's group, or the panel into the target's group as the active tab. */
function insert(root: DockNode, panelId: string, target: { panelId: string; position: DockDropPosition }, share = 50): DockNode {
  const { group, parent, index } = require(root, target.panelId);
  if (target.position === 'center') {
    group.panels.push(panelId);
    group.active = panelId;
    return root;
  }
  const dir: Branch['dir'] = target.position === 'left' || target.position === 'right' ? 'row' : 'column';
  const before = target.position === 'left' || target.position === 'top';
  const created: Group = { type: 'group', panels: [panelId], active: panelId };
  if (parent && parent.dir === dir) {
    const added = parent.sizes[index]! * share / 100;
    const remaining = parent.sizes[index]! - added;
    parent.sizes.splice(index, 1, ...(before ? [added, remaining] : [remaining, added]));
    parent.children.splice(before ? index : index + 1, 0, created);
    return canonicalDockTree(root);
  }
  const sizes = before ? [share, 100 - share] : [100 - share, share];
  const replacement: Branch = { type: 'branch', dir, sizes, children: before ? [created, group] : [group, created] };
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

/**
 * A split beside one anchor group: the new group takes `share` percent of the anchor group's size on `position`. With `branchShare`,
 * when the anchor already sits in a branch of the split's direction, the new group takes that percent of the whole branch instead and
 * every sibling gives up width in proportion, so a panel restored from a preset gets its preset size back (#3450).
 */
export type SplitBeside = { anchor: string; position: DockEdge; share: number; branchShare?: number };

/**
 * Where the lone group of `panelId` sits in `tree`, as a split beside its nearest sibling that holds a panel in `present`: that sibling's
 * first present panel is the anchor. Group level only — the anchor is one group, never a deeper subtree — so applying it to another tree
 * cannot wrap unrelated rows (#3450). Undefined when the panel shares its group or has no such sibling.
 */
export function splitBesideOf(tree: DockNode, panelId: string, present: ReadonlySet<string>): SplitBeside | undefined {
  const source = locate(tree, panelId);
  if (!source?.parent || source.group.panels.length !== 1) return undefined;
  const { parent, index } = source;
  const [before, after] = parent.dir === 'row' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
  for (let distance = 1; distance < parent.children.length; distance++) {
    for (const neighbour of [index - distance, index + distance]) {
      const sibling = parent.children[neighbour];
      const anchor = sibling && panelOrder(sibling).find(id => present.has(id));
      if (anchor === undefined) continue;
      const size = parent.sizes[index]!;
      return { anchor, position: neighbour < index ? after : before, share: (size / (size + parent.sizes[neighbour]!)) * 100, branchShare: (size / sum(parent.sizes)) * 100 };
    }
  }
  return undefined;
}

/** Splits the anchor's group with a new group holding `panelId`, without changing the anchor group's active tab. */
export function addSplitBeside(tree: DockNode, panelId: string, { anchor, position, share, branchShare }: SplitBeside): DockNode {
  const next = clone(tree);
  if (locate(next, panelId)) throw new RangeError(`dock: panel "${panelId}" already exists`);
  const inserted = insert(next, panelId, { panelId: anchor, position }, share);
  const placed = branchShare === undefined ? undefined : locate(inserted, panelId);
  const dir: Branch['dir'] = position === 'left' || position === 'right' ? 'row' : 'column';
  if (!placed?.parent || placed.parent.dir !== dir || placed.parent.children.length < 3) return inserted;
  // The anchor already had siblings in this direction: undo the split of the anchor's width, then size the new group against the whole
  // branch and scale every sibling by the same factor, so the siblings keep their ratios to each other.
  const { parent, index } = placed;
  const anchorAt = parent.children.findIndex(child => panelOrder(child).includes(anchor));
  const before = parent.sizes.map((size, at) => (at === anchorAt ? size + parent.sizes[index]! : size));
  const total = sum(parent.sizes);
  const target = (total * branchShare!) / 100;
  parent.sizes = before.map((size, at) => (at === index ? target : (size * (total - target)) / total));
  return inserted;
}

/** Splits off part of the anchor group's width without changing its active tab. */
export function addSplitBefore(tree: DockNode, panelId: string, anchorId: string, share: number): DockNode {
  return addSplitBeside(tree, panelId, { anchor: anchorId, position: 'left', share });
}

/** A departing split gives its width back to its anchor group anywhere in the same horizontal branch. */
export function removeSplitToAnchor(tree: DockNode, panelId: string, anchorId: string): DockNode {
  const source = locate(tree, panelId);
  const anchor = locate(tree, anchorId);
  if (!source?.parent || source.group.panels.length !== 1 || source.parent.dir !== 'row'
    || anchor?.parent !== source.parent || anchor.index === source.index) return tree;
  const next = clone(tree);
  const { parent, index } = require(next, panelId);
  const sizes = parent!.sizes;
  sizes[anchor.index]! += sizes[index]!;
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

/**
 * Replaces the same dock block after a one-child branch has collapsed. A flattened block may be a
 * consecutive slice of a branch. Match the whole shape and group membership before taking its space.
 */
export function replaceDockBlock(tree: DockNode, expected: DockNode, replace: (matched: DockNode) => DockNode): DockNode | undefined {
  const sameBlock = (node: DockNode, target: DockNode): boolean => {
    if (node.type === 'group' && target.type === 'group') {
      return node.panels.length === target.panels.length && target.panels.every(id => node.panels.includes(id));
    }
    return node.type === 'branch' && target.type === 'branch' && node.dir === target.dir
      && node.children.length === target.children.length && node.children.every((child, index) => sameBlock(child, target.children[index]!));
  };
  const walk = (node: DockNode): DockNode | undefined => {
    if (sameBlock(node, expected)) return replace(node);
    if (node.type === 'group') return undefined;
    if (expected.type === 'branch' && expected.dir === node.dir) {
      const length = expected.children.length;
      const start = node.children.findIndex((_, index) =>
        expected.children.every((child, offset) => node.children[index + offset] !== undefined && sameBlock(node.children[index + offset]!, child)));
      if (start >= 0) {
        const end = start + length;
        const sizes = node.sizes.slice(start, end);
        const total = sum(sizes);
        const matched = { ...node, sizes: sizes.map(size => (size * 100) / total), children: node.children.slice(start, end) };
        return {
          ...node,
          sizes: [...node.sizes.slice(0, start), total, ...node.sizes.slice(end)],
          children: [...node.children.slice(0, start), replace(matched), ...node.children.slice(end)],
        };
      }
    }
    for (const [index, child] of node.children.entries()) {
      const next = walk(child);
      if (next) return { ...node, children: node.children.map((item, at) => at === index ? next : item) };
    }
    return undefined;
  };
  const next = walk(tree);
  return next && canonicalDockTree(next);
}

/** Put reinserted siblings in branch order, rejecting a record that would reorder children already present. */
export function restoreSiblingOrder(tree: DockNode, dir: Branch['dir'], order: readonly (readonly string[])[], returning: ReadonlySet<string>): DockNode | undefined {
  const rank = new Map(order.flatMap((ids, index) => ids.map(id => [id, index] as const)));
  const present = panelOrder(tree).filter(id => rank.has(id)).length;
  const walk = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') return node;
    const slots = node.children.flatMap((child, index) => {
      const ids = panelOrder(child).filter(id => rank.has(id));
      return ids.length ? [{ ids, rank: rank.get(ids[0]!)!, index }] : [];
    });
    if (node.dir === dir && slots.length > 1 && slots.reduce((count, slot) => count + slot.ids.length, 0) === present
      && slots.every(slot => slot.ids.every(id => rank.get(id) === slot.rank))) {
      const existing = slots.filter(slot => slot.ids.some(id => !returning.has(id)));
      if (existing.some((slot, index) => index > 0 && existing[index - 1]!.rank > slot.rank)) return undefined;
      const children = [...node.children];
      const sizes = [...node.sizes];
      const ordered = [...slots].sort((a, b) => a.rank - b.rank);
      slots.forEach(({ index }, at) => {
        const from = ordered[at]!.index;
        children[index] = node.children[from]!;
        sizes[index] = node.sizes[from]!;
      });
      return { ...node, children, sizes };
    }
    const children: DockNode[] = [];
    for (const child of node.children) {
      const result = walk(child);
      if (!result) return undefined;
      children.push(result);
    }
    return { ...node, children };
  };
  return walk(tree);
}
