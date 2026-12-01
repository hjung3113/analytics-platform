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
const stableShare = (value: number) => Number(value.toPrecision(12));

type Location = { group: Group; parent: Branch | null; index: number };
type AnchorTarget =
  | { kind: 'node'; node: DockNode; parent: Branch | null; index: number }
  | { kind: 'slice'; branch: Branch; start: number; end: number };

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

/** Resolves the sibling block (surviving multi-group branch or its flattened consecutive slice), falling back to the anchor's group when context changed. */
function findAnchorTarget(root: DockNode, anchor: string, position: DockEdge, anchorPanels?: readonly string[]): AnchorTarget {
  const dir: Branch['dir'] = position === 'left' || position === 'right' ? 'row' : 'column';
  const siblingDir: Branch['dir'] = dir === 'row' ? 'column' : 'row';
  if (anchorPanels && anchorPanels.length > 1) {
    const present = new Set(panelOrder(root));
    const expected = anchorPanels.filter(id => present.has(id));
    if (expected.length > 1) {
      const expectedSet = new Set(expected);
      const matchesExact = (panels: readonly string[]) =>
        panels.length === expectedSet.size && panels.every(id => expectedSet.has(id));
      const walk = (node: DockNode, parent: Branch | null, index: number): AnchorTarget | undefined => {
        const panels = panelOrder(node);
        if ((node.type === 'group' || node.dir === siblingDir) && matchesExact(panels)) {
          return { kind: 'node', node, parent, index };
        }
        if (node.type !== 'branch') return undefined;
        if (node.dir === siblingDir) {
          const childPanels = node.children.map(panelOrder);
          const memberOnly = (ids: readonly string[]) => ids.length > 0 && ids.every(id => expectedSet.has(id));
          const start = childPanels.findIndex(memberOnly);
          if (start >= 0) {
            let end = start;
            let count = 0;
            while (end < childPanels.length && memberOnly(childPanels[end]!)) {
              count += childPanels[end]!.length;
              end++;
            }
            if (end - start >= 2 && end - start < node.children.length && count === expectedSet.size) {
              return { kind: 'slice', branch: node, start, end };
            }
          }
        }
        for (let at = 0; at < node.children.length; at++) {
          const found = walk(node.children[at]!, node, at);
          if (found) return found;
        }
        return undefined;
      };
      const matched = walk(root, null, 0);
      if (matched) return matched;
    }
  }
  const found = require(root, anchor);
  return { kind: 'node', node: found.group, parent: found.parent, index: found.index };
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

/** Puts a new group beside a target group, or joins its target group as the active tab. */
function insert(root: DockNode, panelId: string, target: { panelId: string; position: DockDropPosition }, share = 50): DockNode {
  if (target.position === 'center') {
    const { group } = require(root, target.panelId);
    group.panels.push(panelId);
    group.active = panelId;
    return root;
  }
  return insertSplit(root, panelId, { anchor: target.panelId, position: target.position, share });
}

/** Splits an anchor node (or its reconstructed consecutive slice) and restores multi-sibling branch order and proportions. */
function insertSplit(root: DockNode, panelId: string, { anchor, position, share, anchorPanels, siblings }: Omit<DockSplitPlacement, 'position'> & { position: DockEdge }): DockNode {
  const dir: Branch['dir'] = position === 'left' || position === 'right' ? 'row' : 'column';
  const siblingDir: Branch['dir'] = dir === 'row' ? 'column' : 'row';
  const before = position === 'left' || position === 'top';
  const target = findAnchorTarget(root, anchor, position, anchorPanels);
  const created: Group = { type: 'group', panels: [panelId], active: panelId };

  if (target.kind === 'slice') {
    const { branch, start, end } = target;
    const sliceChildren = branch.children.slice(start, end);
    const sliceSizes = branch.sizes.slice(start, end);
    const sliceTotal = sum(sliceSizes);
    const block: Branch = {
      type: 'branch', dir: siblingDir,
      sizes: sliceSizes.map(size => stableShare((size / sliceTotal) * 100)),
      children: sliceChildren,
    };
    const sizes = before ? [share, 100 - share] : [100 - share, share];
    const replacement: Branch = { type: 'branch', dir, sizes, children: before ? [created, block] : [block, created] };
    branch.children.splice(start, end - start, replacement);
    branch.sizes.splice(start, end - start, sliceTotal);
    return canonicalDockTree(root);
  }

  const { node, parent, index } = target;
  if (parent && parent.dir === dir) {
    const myOrder = siblings ? siblings.findIndex(sibling => sibling.id === panelId) : -1;
    const presentPeers = myOrder >= 0 && siblings ? siblings.flatMap((sibling, order) => {
      if (sibling.id === panelId) return [];
      const childIdx = parent.children.findIndex(child => child.type === 'group' && child.panels.length === 1 && child.panels[0] === sibling.id);
      return childIdx >= 0 ? [{ sibling, childIdx, order }] : [];
    }) : [];
    if (presentPeers.length > 0 && siblings) {
      const weightOf = (pct: number) => pct / (100 - pct);
      const myWeight = weightOf(share);
      const poolWeight = 1 + sum(presentPeers.map(peer => weightOf(peer.sibling.share)));
      const poolIndices = [index, ...presentPeers.map(peer => peer.childIdx)];
      const poolSize = sum(poolIndices.map(at => parent.sizes[at]!));
      const scaleFactor = poolWeight / (poolWeight + myWeight);
      const added = stableShare(poolSize * (myWeight / (poolWeight + myWeight)));
      for (const at of poolIndices) parent.sizes[at] = stableShare(parent.sizes[at]! * scaleFactor);
      const sameSide = presentPeers.filter(peer => peer.sibling.position === position && (before ? peer.childIdx < index : peer.childIdx > index));
      let insertAt: number;
      if (before) {
        const nextPeer = sameSide.find(peer => peer.order > myOrder);
        insertAt = nextPeer ? nextPeer.childIdx : index;
      } else {
        const prevPeers = sameSide.filter(peer => peer.order < myOrder);
        const prevPeer = prevPeers[prevPeers.length - 1];
        insertAt = prevPeer ? prevPeer.childIdx + 1 : index + 1;
      }
      parent.children.splice(insertAt, 0, created);
      parent.sizes.splice(insertAt, 0, added);
      return canonicalDockTree(root);
    }
    const added = stableShare(parent.sizes[index]! * share / 100);
    const remaining = stableShare(parent.sizes[index]! - added);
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

export type DockSplitSibling = {
  id: string;
  position: DockEdge;
  share: number;
};

export type DockSplitPlacement = {
  anchor: string;
  position: DockEdge | 'below';
  share: number;
  /** Surviving panels of the sibling subtree when the sibling is a multi-group branch. */
  anchorPanels?: string[];
  /** Siblings that departed together from the same branch and anchor, in branch order. */
  siblings?: DockSplitSibling[];
};

type CandidatePlacement = {
  panelId: string;
  parent: Branch;
  index: number;
  neighbour: number;
  anchor: string;
  anchorPanels?: string[];
  position: DockEdge | 'below';
  share: number;
};

function candidatePlacementOf(tree: DockNode, panelId: string, surviving: ReadonlySet<string>): CandidatePlacement | undefined {
  const source = locate(tree, panelId);
  if (!source?.parent || source.group.panels.length !== 1) return undefined;
  const { parent, index } = source;
  for (let distance = 1; distance < parent.children.length; distance++) {
    for (const neighbour of [index - distance, index + distance]) {
      const sibling = parent.children[neighbour];
      if (!sibling) continue;
      const survivingGroups = dockGroups(sibling)
        .map(group => group.panels.filter(id => surviving.has(id)))
        .filter(panels => panels.length > 0);
      if (survivingGroups.length === 0) continue;
      const anchor = survivingGroups[0]![0]!;
      const size = parent.sizes[index]!;
      if (parent === tree && parent.dir === 'column' && index === parent.children.length - 1) {
        return { panelId, parent, index, neighbour, anchor, position: 'below', share: size };
      }
      const anchorPanels = survivingGroups.length > 1 ? survivingGroups.flat() : undefined;
      const [before, after] = parent.dir === 'row' ? ['left', 'right'] as const : ['top', 'bottom'] as const;
      const position = neighbour < index ? after : before;
      return { panelId, parent, index, neighbour, anchor, anchorPanels, position, share: stableShare(size / (size + parent.sizes[neighbour]!) * 100) };
    }
  }
  return undefined;
}

/** Describes a lone panel's split relative to the nearest sibling with a surviving tab. */
export function splitPlacementOf(tree: DockNode, panelId: string, surviving: ReadonlySet<string>): DockSplitPlacement | undefined {
  const found = candidatePlacementOf(tree, panelId, surviving);
  if (!found) return undefined;
  return { anchor: found.anchor, position: found.position, share: found.share, ...(found.anchorPanels ? { anchorPanels: found.anchorPanels } : {}) };
}

/** Describes departing lone panels together, preserving branch order and relative shares for siblings sharing one anchor. */
export function splitPlacementsOf(tree: DockNode, panelIds: readonly string[], surviving: ReadonlySet<string>): Map<string, DockSplitPlacement> {
  const result = new Map<string, DockSplitPlacement>();
  const byBranch = new Map<Branch, Map<number, CandidatePlacement[]>>();
  for (const id of panelIds) {
    const found = candidatePlacementOf(tree, id, surviving);
    if (!found) continue;
    if (found.position === 'below') {
      result.set(id, { anchor: found.anchor, position: 'below', share: found.share });
      continue;
    }
    let anchors = byBranch.get(found.parent);
    if (!anchors) { anchors = new Map(); byBranch.set(found.parent, anchors); }
    const group = anchors.get(found.neighbour);
    if (group) group.push(found);
    else anchors.set(found.neighbour, [found]);
  }
  for (const anchors of byBranch.values()) {
    for (const group of anchors.values()) {
      group.sort((a, b) => a.index - b.index);
      const siblings: DockSplitSibling[] | undefined = group.length > 1
        ? group.map(item => ({ id: item.panelId, position: item.position as DockEdge, share: item.share }))
        : undefined;
      for (const item of group) {
        result.set(item.panelId, {
          anchor: item.anchor, position: item.position, share: item.share,
          ...(item.anchorPanels ? { anchorPanels: item.anchorPanels } : {}),
          ...(siblings ? { siblings } : {}),
        });
      }
    }
  }
  return result;
}

/** Splits the anchor subtree without changing its active tab, or adds a new last row. */
export function addDockSplit(tree: DockNode, panelId: string, placement: DockSplitPlacement): DockNode {
  if (placement.position === 'below') {
    const active = require(tree, placement.anchor).group.active;
    const joined = addPanel(tree, panelId, { panelId: placement.anchor, position: 'center' });
    return moveToNewRow(activatePanel(joined, active), panelId, placement.share);
  }
  const next = clone(tree);
  if (locate(next, panelId)) throw new RangeError(`dock: panel "${panelId}" already exists`);
  return insertSplit(next, panelId, placement as Omit<DockSplitPlacement, 'position'> & { position: DockEdge });
}

/** Splits off part of the anchor group's width without changing its active tab. */
export function addSplitBefore(tree: DockNode, panelId: string, anchorId: string, share: number): DockNode {
  return addDockSplit(tree, panelId, { anchor: anchorId, position: 'left', share });
}

/** Give a departing split's share back to its anchor. A last row shares its space among all remaining rows. */
export function removeDockSplit(tree: DockNode, panelId: string, { anchor, position, anchorPanels }: DockSplitPlacement): DockNode {
  if (position === 'below' || !locate(tree, anchor)) return tree;
  const source = locate(tree, panelId);
  const target = findAnchorTarget(tree, anchor, position, anchorPanels);
  const dir = position === 'left' || position === 'right' ? 'row' : 'column';
  if (!source?.parent || source.group.panels.length !== 1 || source.parent.dir !== dir
    || target.kind !== 'node' || target.parent !== source.parent || target.index === source.index) return tree;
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
