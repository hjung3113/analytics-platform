import { isRecord } from '@ap/contracts';
import { activatePanel, addPanel, groupOf, panelOrder } from '../dock/commands';
import { canonicalDockTree, dockBranch, dockGroups, isValidDockTree, normalizeDockTree, type DockNode } from '../dock/schema';

/** A taller stored value is corrupt. */
export const MAX_STORED_ROW_PX = 20000;
/** Room for a prefix and five-character escapes for each UTF-16 unit of a saved instance ID. */
export const WORKSPACE_PANEL_ID = /^[a-z][a-z0-9._-]{0,1023}$/;
const KEPT_PLACEMENT_LIMIT = 16;
const MAX_DOCK_DEPTH = 32;
/** Bound optional record work while allowing large consumer-declared tab groups. */
const MAX_RECORD_ENTRIES = 4096;
/** Below this percentage a share rounds to zero in dock/row arithmetic or collapses against sibling sums. */
const MIN_USABLE_SHARE = 1e-4;
const SHARE_SUM_TOLERANCE = 0.01;

type Group = Extract<DockNode, { type: 'group' }>;
type Branch = Extract<DockNode, { type: 'branch' }>;
type Direction = Branch['dir'];
type Slot = { node: DockNode; share: number; height?: number };
type SplitBlock = { anchor: number; slots: Slot[] };
type RetainedBranch = { kind: 'split'; dir: Direction; blocks: SplitBlock[]; order: string[][]; fallback?: string[] };
type Tabs = { kind: 'tabs'; group: Group; moved: string[] };
type KeptPlacement = RetainedBranch | Tabs;

export type PlacementMemory = {
  /** A dock edit marked this panel. A string names the group it split from or joined. */
  movedPanels?: Record<string, string | true>;
  /** Oldest first. A partly restored split keeps its full order and shares until all members return. */
  keptPlacements?: KeptPlacement[];
  /** A returned lone stack row keeps its saved px until row measurement commits them. */
  pendingRowHeights?: Record<string, number>;
};

const isPanelId = (value: unknown): value is string => typeof value === 'string' && WORKSPACE_PANEL_ID.test(value);

/** Every ID named by a raw layout, including IDs outside the current stage. */
export function namedIds(raw: unknown, found = new Set<string>(), depth = 0): Set<string> {
  if (!isRecord(raw) || depth > MAX_DOCK_DEPTH) return found;
  if (Array.isArray(raw.panels)) raw.panels.forEach(id => { if (typeof id === 'string') found.add(id); });
  if (Array.isArray(raw.children)) raw.children.forEach(child => { namedIds(child, found, depth + 1); });
  return found;
}

const splitMembers = ({ slots, anchor }: SplitBlock): string[] =>
  slots.flatMap((slot, index) => (index === anchor ? [] : panelOrder(slot.node)));

const members = (placement: KeptPlacement): string[] => (placement.kind === 'tabs'
  ? placement.moved
  : [...placement.blocks.flatMap(splitMembers), ...(placement.fallback ?? [])]);

export const keptPanelIds = (memory: PlacementMemory): Set<string> => new Set(memory.keptPlacements?.flatMap(members));

const splitAnchors = (block: SplitBlock): string[] => panelOrder(block.slots[block.anchor]!.node);
const tabAnchors = (tabs: Tabs): string[] => tabs.group.panels.filter(id => !tabs.moved.includes(id));

function reweight(sizes: readonly number[], total = 100): number[] {
  const sum = sizes.reduce((weight, size) => weight + size, 0);
  return sizes.map(size => (size * total) / sum);
}

/** Reweights shares to 100 and rejects degenerate inputs whose resulting shares collapse under floating-point arithmetic. */
function usableShares(shares: readonly number[]): number[] | undefined {
  if (shares.length < 2) return undefined;
  if (!shares.every(share => typeof share === 'number' && Number.isFinite(share) && share > 0)) return undefined;
  const weights = reweight(shares, 100);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!Number.isFinite(total) || Math.abs(total - 100) > SHARE_SUM_TOLERANCE) return undefined;
  if (!weights.every(weight => Number.isFinite(weight) && weight >= MIN_USABLE_SHARE && 100 - weight >= MIN_USABLE_SHARE)) return undefined;
  return weights;
}

function samePanelSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every(id => b.includes(id));
}

function sameDockShape(a: DockNode, b: DockNode): boolean {
  if (a.type === 'group') return b.type === 'group' && samePanelSet(a.panels, b.panels);
  return b.type === 'branch' && a.dir === b.dir && a.children.length === b.children.length
    && a.children.every((child, index) => sameDockShape(child, b.children[index]!));
}

/** Bound optional slot trees before handing them to the recursive dock validator. */
function readNode(raw: unknown, budget = { remaining: MAX_RECORD_ENTRIES }): DockNode | undefined {
  const ids: string[] = [];
  const walk = (node: unknown, depth: number): boolean => {
    if (!isRecord(node) || depth > MAX_DOCK_DEPTH || --budget.remaining < 0) return false;
    if (node.type === 'group' && Array.isArray(node.panels) && node.panels.length <= budget.remaining) {
      budget.remaining -= node.panels.length;
      if (!node.panels.every(isPanelId)) return false;
      ids.push(...node.panels);
      return true;
    }
    return node.type === 'branch' && Array.isArray(node.children) && node.children.length <= budget.remaining
      && node.children.every(child => walk(child, depth + 1));
  };
  return walk(raw, 0) && ids.length && isValidDockTree(raw, ids) ? raw as DockNode : undefined;
}

function orderRanks(order: readonly (readonly string[])[]): Map<string, number> {
  return new Map(order.flatMap((ids, rank) => ids.map(id => [id, rank] as const)));
}

/** The v1 reader, capture, merge and Delete all enter through this constructor. */
function retainedBranch(dir: unknown, order: unknown, blocks: unknown, fallback: unknown = []): RetainedBranch | undefined {
  if (dir !== 'row' && dir !== 'column') return undefined;
  if (!Array.isArray(order) || order.length > MAX_RECORD_ENTRIES
    || !Array.isArray(blocks) || blocks.length > order.length
    || !Array.isArray(fallback) || fallback.length > MAX_RECORD_ENTRIES || !fallback.every(isPanelId)) return undefined;
  if (!blocks.length && !fallback.length) return undefined;
  const orderedIds = new Set<string>(fallback);
  if (orderedIds.size !== fallback.length) return undefined;
  for (const slot of order) {
    if (!Array.isArray(slot) || !slot.length || slot.length > MAX_RECORD_ENTRIES - orderedIds.size || !slot.every(isPanelId)) return undefined;
    for (const id of slot) {
      if (orderedIds.has(id)) return undefined;
      orderedIds.add(id);
    }
  }

  const ranks = orderRanks(order);
  const used = new Set<number>();
  const budget = { remaining: MAX_RECORD_ENTRIES };
  const allocations: SplitBlock[] = [];
  for (const block of blocks) {
    if (!isRecord(block) || !Array.isArray(block.slots) || block.slots.length < 2 || block.slots.length > order.length
      || typeof block.anchor !== 'number' || !Number.isInteger(block.anchor) || block.anchor < 0 || block.anchor >= block.slots.length) return undefined;
    const slots: Slot[] = [];
    let previousRank = -1;
    for (const value of block.slots) {
      if (!isRecord(value) || typeof value.share !== 'number' || value.share <= 0 || value.share > 100) return undefined;
      const node = readNode(value.node, budget);
      if (!node) return undefined;
      const ids = panelOrder(node);
      const rank = ranks.get(ids[0]!);
      if (rank === undefined || rank <= previousRank || used.has(rank)
        || ids.length !== order[rank]!.length || ids.some(id => ranks.get(id) !== rank)) return undefined;
      previousRank = rank;
      used.add(rank);
      const height = rowHeight(value.height);
      slots.push({ node, share: value.share, ...(height === undefined ? {} : { height }) });
    }
    if (!usableShares(slots.map(slot => slot.share))) return undefined;
    allocations.push({ anchor: block.anchor, slots });
  }
  return { kind: 'split', dir, blocks: allocations, order, ...(fallback.length ? { fallback } : {}) };
}

function keptTabs(rawGroup: unknown, rawMoved: unknown): Tabs | undefined {
  const group = readNode(rawGroup);
  if (group?.type !== 'group' || !Array.isArray(rawMoved) || rawMoved.length > MAX_RECORD_ENTRIES) return undefined;
  const moved = [...new Set(rawMoved.filter((id): id is string => isPanelId(id) && group.panels.includes(id)))];
  return moved.length ? { kind: 'tabs', group, moved } : undefined;
}

export function readPlacementMemory(raw: Record<string, unknown>): PlacementMemory {
  const movedPanels = isRecord(raw.movedPanels)
    ? Object.fromEntries(Object.entries(raw.movedPanels).filter((entry): entry is [string, string | true] =>
      isPanelId(entry[0]) && (entry[1] === true || isPanelId(entry[1]))))
    : {};
  const keptPlacements: KeptPlacement[] = [];
  if (Array.isArray(raw.keptPlacements)) {
    for (const value of raw.keptPlacements) {
      if (!isRecord(value)) continue;
      let placement: KeptPlacement | undefined;
      if (value.kind === 'tabs') placement = keptTabs(value.group, value.moved);
      if (value.kind === 'split') placement = retainedBranch(value.dir, value.order, value.blocks, value.fallback);
      if (placement && members(placement).every(id => Object.hasOwn(movedPanels, id))) keptPlacements.push(placement);
    }
  }
  return memoryOf(movedPanels, keptPlacements);
}

function memoryOf(movedPanels: Record<string, string | true>, keptPlacements: KeptPlacement[]): PlacementMemory {
  return {
    ...(Object.keys(movedPanels).length ? { movedPanels } : {}),
    ...(keptPlacements.length ? { keptPlacements } : {}),
  };
}

function select(node: DockNode, keep: (id: string) => boolean): DockNode | undefined {
  const ids = panelOrder(node);
  const selected = ids.filter(keep);
  if (!selected.length) return undefined;
  return selected.length === ids.length ? node : normalizeDockTree(node, selected);
}

function rowHeight(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value > MAX_STORED_ROW_PX) return undefined;
  const px = Math.round(value);
  return px > 0 ? px : undefined;
}

export function readPendingHeights(raw: unknown): Map<string, number> {
  const result = new Map<string, number>();
  if (!isRecord(raw)) return result;
  for (const [id, value] of Object.entries(raw)) {
    const px = rowHeight(value);
    if (isPanelId(id) && px !== undefined) result.set(id, px);
  }
  return result;
}

function removePlacementId(placement: KeptPlacement, id: string): KeptPlacement | undefined {
  if (placement.kind === 'tabs') {
    if (!placement.group.panels.includes(id)) return placement;
    const group = select(placement.group, panel => panel !== id);
    return keptTabs(group, placement.moved.filter(panel => panel !== id));
  }
  if (!placement.order.some(ids => ids.includes(id)) && !placement.fallback?.includes(id)) return placement;
  const fallback = (placement.fallback ?? []).filter(panel => panel !== id);
  const removedRanks = new Set<string>();
  const blocks: SplitBlock[] = [];
  for (const block of placement.blocks) {
    const anchor = block.slots[block.anchor]!;
    const remainingAnchor = select(anchor.node, panel => panel !== id);
    if (!remainingAnchor) {
      fallback.push(...splitMembers(block).filter(panel => panel !== id));
      block.slots.forEach(slot => panelOrder(slot.node).forEach(panel => removedRanks.add(panel)));
      continue;
    }
    const slots: Slot[] = [];
    let anchorIndex = 0;
    for (const slot of block.slots) {
      if (slot === anchor) {
        anchorIndex = slots.length;
        slots.push({ ...slot, node: remainingAnchor });
      } else {
        const node = select(slot.node, panel => panel !== id);
        if (node) slots.push({ ...slot, node });
      }
    }
    if (slots.length > 1) blocks.push({ anchor: anchorIndex, slots });
  }
  const order = placement.order.map(ids => ids.filter(panel => panel !== id && !removedRanks.has(panel))).filter(ids => ids.length);
  return retainedBranch(placement.dir, order, blocks, fallback);
}

function removePlacement<T extends PlacementMemory>(state: T, id: string, removal: 'member' | 'lifetime'): T {
  const { movedPanels, keptPlacements, pendingRowHeights, ...rest } = state;
  const lifetime = removal === 'lifetime';
  const marks = { ...movedPanels };
  delete marks[id];
  if (lifetime) {
    for (const [panel, target] of Object.entries(marks)) {
      if (target === id) marks[panel] = true;
    }
  }
  const kept = (keptPlacements ?? []).flatMap(placement => {
    if (!lifetime && !members(placement).includes(id)) return [placement];
    const next = removePlacementId(placement, id);
    return next ? [next] : [];
  });
  const pending = { ...pendingRowHeights };
  if (lifetime) delete pending[id];
  return { ...rest, ...memoryOf(marks, kept), ...(Object.keys(pending).length ? { pendingRowHeights: pending } : {}) } as T;
}

/** A new user edit supersedes that panel's old placement. */
export function forgetPlacement<T extends PlacementMemory>(state: T, id: string): T {
  if (!Object.hasOwn(state.movedPanels ?? {}, id)) return state;
  return removePlacement(state, id, 'member');
}

/** SDK Delete ends the ID's lifetime as a member, anchor, order entry and move target. */
export function purgePanelPlacement<T extends PlacementMemory>(state: T, id: string): T {
  return removePlacement(state, id, 'lifetime');
}

export function rememberPlacement<T extends PlacementMemory>(state: T, id: string, anchor?: string): T {
  const next = forgetPlacement(state, id);
  return { ...next, movedPanels: { ...next.movedPanels, [id]: anchor ?? true } };
}

export function keepAbsentPlacements(memory: PlacementMemory, known: ReadonlySet<string>): PlacementMemory {
  const kept = (memory.keptPlacements ?? []).filter(placement => members(placement).some(id => !known.has(id)));
  const retained = new Set(kept.flatMap(members));
  const marks = Object.fromEntries(Object.entries(memory.movedPanels ?? {}).filter(([id]) => known.has(id) || retained.has(id)));
  return memoryOf(marks, kept);
}

/** A live slot resolved against a tree: either one child `[start, start+1)` or a flattened slice `[start, end)`. */
type LiveRange = { parent: Branch | undefined; start: number; end: number; node: DockNode };

const rangesOverlap = (a: { start: number; end: number }, b: { start: number; end: number }): boolean =>
  a.start < b.end && b.start < a.end;

function rangeShare(range: LiveRange): number {
  if (!range.parent) return 100;
  let total = 0;
  for (let index = range.start; index < range.end; index++) total += range.parent.sizes[index]!;
  return total;
}

/**
 * Shared branch and slot resolver for both capture updates and replay planning.
 * Checks exact ancestor matches before proper flattened slices so a whole branch is never mistaken for a slice of itself.
 */
function indexLiveTree(tree: DockNode) {
  const groups = new Map<string, LiveRange[]>();
  const walk = (node: DockNode, parent: Branch | undefined, start: number, path: LiveRange[]) => {
    const ancestry = [{ parent, start, end: start + 1, node }, ...path];
    if (node.type === 'group') {
      node.panels.forEach(id => groups.set(id, ancestry));
    } else {
      node.children.forEach((child, index) => walk(child, node, index, ancestry));
    }
  };
  walk(tree, undefined, 0, []);

  const resolve = (slot: Slot): LiveRange | undefined => {
    const ids = panelOrder(slot.node).filter(id => groups.has(id));
    const expected = select(slot.node, id => groups.has(id));
    if (!expected) return undefined;
    const ancestry = groups.get(ids[0]!)!;
    for (const live of ancestry) {
      if (sameDockShape(live.node, expected)) return live;
    }
    if (expected.type !== 'branch') return undefined;
    for (const live of ancestry) {
      const { parent, start } = live;
      if (!parent || parent.dir !== expected.dir || expected.children.length >= parent.children.length) continue;
      const end = start + expected.children.length;
      const children = parent.children.slice(start, end);
      if (children.length !== expected.children.length
        || !children.every((child, index) => sameDockShape(child, expected.children[index]!))) continue;
      return { parent, start, end, node: dockBranch(parent.dir, reweight(parent.sizes.slice(start, end)), children) };
    }
    return undefined;
  };
  return { groups, resolve };
}

type DepartingSlot = { index: number; slot: Slot };

/** Splice retained absent tabs whose live anchor sits in a group of `node` so staggered departures keep the anchor identity. */
function attachAbsentTabs(
  node: DockNode,
  records: readonly KeptPlacement[],
  shown: ReadonlySet<string>,
  branchUsed: Set<string>,
): DockNode {
  const attach = (current: DockNode): DockNode => {
    if (current.type === 'branch') return { ...current, children: current.children.map(attach) };
    let panels = current.panels;
    for (const record of records) {
      if (record.kind !== 'tabs') continue;
      const liveAnchor = tabAnchors(record).find(id => shown.has(id));
      if (liveAnchor === undefined || !panels.includes(liveAnchor)) continue;
      const absent = record.moved.filter(id => !shown.has(id) && !panels.includes(id) && !branchUsed.has(id));
      if (!absent.length) continue;
      const nextPanels = [...panels];
      for (const [index, id] of record.group.panels.entries()) {
        if (!absent.includes(id)) continue;
        const after = record.group.panels.slice(index + 1).find(member => nextPanels.includes(member));
        nextPanels.splice(after === undefined ? nextPanels.length : nextPanels.indexOf(after), 0, id);
        branchUsed.add(id);
      }
      panels = nextPanels;
    }
    return panels === current.panels ? current : { ...current, panels };
  };
  return attach(node);
}

function extendBranchOrder(
  record: RetainedBranch,
  additions: readonly { index: number; ids: string[] }[],
  liveIds: readonly string[][],
): string[][] {
  const order = record.order.map(slot => [...slot]);
  const lockedRanks = new Set<number>();
  const initialRanks = orderRanks(order);
  for (const block of record.blocks) {
    for (const slot of block.slots) {
      const rank = initialRanks.get(panelOrder(slot.node)[0]!);
      if (rank !== undefined) lockedRanks.add(rank);
    }
  }
  const sorted = [...additions].sort((a, b) => a.index - b.index);
  for (const { index, ids } of sorted) {
    if (order.some(slot => samePanelSet(slot, ids))) continue;
    const ranks = orderRanks(order);
    const matchingRanks = new Set(ids.map(id => ranks.get(id)).filter((rank): rank is number => rank !== undefined));
    if (matchingRanks.size === 1) {
      const onlyRank = matchingRanks.values().next().value!;
      if (!lockedRanks.has(onlyRank)) {
        order[onlyRank] = ids;
        continue;
      }
    }
    const liveRanks = liveIds.map(panels => panels.map(id => ranks.get(id)).find(rank => rank !== undefined));
    const hasRight = liveRanks.slice(index + 1).some(rank => rank !== undefined);
    const left = liveRanks.slice(0, index).reverse().find(rank => rank !== undefined);
    order.splice(hasRight ? (left ?? -1) + 1 : order.length, 0, ids);
  }
  return order;
}

type ResolvedBlock = {
  blockIndex: number;
  block: SplitBlock;
  ranges: Array<LiveRange | undefined>;
  liveRanges: LiveRange[];
};

function resolveExistingBranch(
  record: RetainedBranch,
  node: Branch,
  liveIndex: ReturnType<typeof indexLiveTree>,
  freshDeparting: ReadonlySet<number>,
  survivors: ReadonlySet<number>,
): ResolvedBlock[] | undefined {
  const occupied: LiveRange[] = [];
  const resolved: ResolvedBlock[] = [];
  for (const [blockIndex, block] of record.blocks.entries()) {
    const ranges: Array<LiveRange | undefined> = [];
    const liveRanges: LiveRange[] = [];
    for (const slot of block.slots) {
      const hasLiveInNode = panelOrder(slot.node).some(id => liveIndex.groups.has(id));
      if (!hasLiveInNode) {
        ranges.push(undefined);
        continue;
      }
      const live = liveIndex.resolve(slot);
      if (!live || live.parent !== node) return undefined;
      for (let at = live.start; at < live.end; at++) {
        if (freshDeparting.has(at)) return undefined;
      }
      if (occupied.some(other => rangesOverlap(other, live))) return undefined;
      occupied.push(live);
      ranges.push(live);
      liveRanges.push(live);
    }
    const anchorRange = ranges[block.anchor];
    if (anchorRange) {
      let anchorSurvives = false;
      for (let at = anchorRange.start; at < anchorRange.end; at++) {
        if (survivors.has(at)) anchorSurvives = true;
      }
      if (!anchorSurvives) return undefined;
    }
    resolved.push({ blockIndex, block, ranges, liveRanges });
  }
  return resolved;
}

/**
 * Match an existing retained branch once for the live branch `node`.
 * Extends matching existing blocks and appends compatible new blocks in a single constructor call at the record's original age.
 */
function updateExistingBranch(
  records: KeptPlacement[],
  node: Branch,
  preservedChildren: readonly (DockNode | undefined)[],
  liveIds: readonly string[][],
  survivors: ReadonlySet<number>,
  departed: ReadonlyMap<number, DepartingSlot[]>,
): { unabsorbed: Map<number, DepartingSlot[]>; absorbedAnchors: Map<string, readonly string[]> } {
  const liveIndex = indexLiveTree(node);
  const freshDeparting = new Set([...departed.values()].flat().map(entry => entry.index));
  const absorbedAnchors = new Map<string, readonly string[]>();

  for (let recordIndex = records.length - 1; recordIndex >= 0; recordIndex--) {
    const record = records[recordIndex]!;
    if (record.kind !== 'split' || record.dir !== node.dir) continue;

    const resolvedBlocks = resolveExistingBranch(record, node, liveIndex, freshDeparting, survivors);
    if (!resolvedBlocks) continue;

    const hasLiveAnchor = resolvedBlocks.some(item => item.ranges[item.block.anchor] !== undefined);
    if (!hasLiveAnchor) continue;

    const extendedByBlock = new Map<number, DepartingSlot[]>();
    const newTargets = new Map<number, DepartingSlot[]>();
    let matchedOrderNew = false;

    for (const [targetIndex, entries] of departed) {
      const owner = resolvedBlocks.find(item =>
        item.liveRanges.some(range => targetIndex >= range.start && targetIndex < range.end));
      if (owner) {
        // Without a live cohort member, historical order distinguishes a related departure from a fresh split at the same anchor.
        const canExtend = owner.liveRanges.length > 1
          || entries.some(({ slot }) => record.order.some(ids => samePanelSet(ids, panelOrder(slot.node))));
        if (!canExtend) continue;
        const list = extendedByBlock.get(owner.blockIndex) ?? [];
        list.push(...entries);
        extendedByBlock.set(owner.blockIndex, list);
      } else {
        newTargets.set(targetIndex, entries);
        const anchorIds = panelOrder(preservedChildren[targetIndex]!);
        const anchorInOrder = record.order.some(ids => samePanelSet(ids, anchorIds));
        const allEntriesInOrder = entries.every(({ slot }) => record.order.some(ids => samePanelSet(ids, panelOrder(slot.node))));
        if (anchorInOrder && allEntriesInOrder) matchedOrderNew = true;
      }
    }

    if (!extendedByBlock.size && !matchedOrderNew) continue;

    const buildCandidate = ({ includeNew }: { includeNew: boolean }): { merged: RetainedBranch; absorbedTargets: ReadonlySet<number> } | undefined => {
      const additions: { index: number; ids: string[] }[] = [];
      for (const entries of extendedByBlock.values()) {
        for (const entry of entries) additions.push({ index: entry.index, ids: panelOrder(entry.slot.node) });
      }
      if (includeNew) {
        for (const [targetIndex, entries] of newTargets) {
          additions.push({ index: targetIndex, ids: panelOrder(preservedChildren[targetIndex]!) });
          for (const entry of entries) additions.push({ index: entry.index, ids: panelOrder(entry.slot.node) });
        }
      }
      const order = extendBranchOrder(record, additions, liveIds);
      const ranks = orderRanks(order);
      // Every live slot and departing slot participating in the update must preserve its live left-to-right order in `record.order`.
      const participating: { pos: number; rank: number }[] = [];
      for (const item of resolvedBlocks) {
        for (const [at, range] of item.ranges.entries()) {
          if (!range) continue;
          const rank = ranks.get(panelOrder(item.block.slots[at]!.node)[0]!);
          if (rank === undefined) return undefined;
          participating.push({ pos: range.start, rank });
        }
      }
      for (const { index, ids } of additions) {
        const rank = ranks.get(ids[0]!);
        if (rank === undefined) return undefined;
        participating.push({ pos: index, rank });
      }
      participating.sort((a, b) => a.pos - b.pos);
      for (let i = 1; i < participating.length; i++) {
        if (participating[i - 1]!.rank >= participating[i]!.rank) return undefined;
      }
      const nextBlocks: SplitBlock[] = [];

      for (const { blockIndex, block, ranges, liveRanges } of resolvedBlocks) {
        const extra = extendedByBlock.get(blockIndex);
        if (!extra?.length) {
          nextBlocks.push(block);
          continue;
        }
        const liveShare = liveRanges.reduce((sum, range) => sum + rangeShare(range), 0);
        const recordedShare = block.slots.reduce((sum, slot) => sum + slot.share, 0);
        const recordedLiveShare = block.slots.reduce((sum, slot, at) => sum + (ranges[at] === undefined ? 0 : slot.share), 0);
        const combined = block.slots.map((slot, at) => {
          const range = ranges[at];
          // The live cohort holds the share lent by absent members. Remove it before recording live widths.
          const share = range === undefined ? slot.share : (rangeShare(range) * recordedLiveShare) / liveShare;
          return { slot: { ...slot, share }, isAnchor: at === block.anchor };
        });
        combined.push(...extra.map(({ slot }) => ({ slot: { ...slot, share: (slot.share * recordedShare) / liveShare }, isAnchor: false })));
        combined.sort((a, b) => ranks.get(panelOrder(a.slot.node)[0]!)! - ranks.get(panelOrder(b.slot.node)[0]!)!);
        const shares = usableShares(combined.map(item => item.slot.share));
        if (!shares) return undefined;
        nextBlocks.push({
          anchor: combined.findIndex(item => item.isAnchor),
          slots: combined.map((item, at) => ({ ...item.slot, share: shares[at]! })),
        });
      }

      if (includeNew) {
        for (const [targetIndex, entries] of newTargets) {
          const ordered = [
            ...entries.map(entry => ({ rank: ranks.get(panelOrder(entry.slot.node)[0]!)!, slot: entry.slot, isAnchor: false })),
            {
              rank: ranks.get(panelOrder(preservedChildren[targetIndex]!)[0]!)!,
              slot: { node: preservedChildren[targetIndex]!, share: node.sizes[targetIndex]! },
              isAnchor: true,
            },
          ].sort((a, b) => a.rank - b.rank);
          const shares = usableShares(ordered.map(item => item.slot.share));
          if (!shares) return undefined;
          nextBlocks.push({
            anchor: ordered.findIndex(item => item.isAnchor),
            slots: ordered.map((item, at) => ({ ...item.slot, share: shares[at]! })),
          });
        }
      }

      const merged = retainedBranch(record.dir, order, nextBlocks, record.fallback);
      if (!merged) return undefined;
      const absorbedTargets = new Set<number>();
      for (const [targetIndex] of departed) {
        const owner = resolvedBlocks.find(item =>
          item.liveRanges.some(range => targetIndex >= range.start && targetIndex < range.end));
        if (owner && extendedByBlock.has(owner.blockIndex)) absorbedTargets.add(targetIndex);
        else if (includeNew && newTargets.has(targetIndex)) absorbedTargets.add(targetIndex);
      }
      return { merged, absorbedTargets };
    };

    const result = (newTargets.size ? buildCandidate({ includeNew: true }) : undefined)
      ?? (extendedByBlock.size ? buildCandidate({ includeNew: false }) : undefined);
    if (!result) continue;

    records[recordIndex] = result.merged;
    for (const block of result.merged.blocks) {
      const anchors = splitAnchors(block);
      for (const memberId of splitMembers(block)) absorbedAnchors.set(memberId, anchors);
    }
    const unabsorbed = new Map<number, DepartingSlot[]>();
    for (const [targetIndex, entries] of departed) {
      if (!result.absorbedTargets.has(targetIndex)) unabsorbed.set(targetIndex, entries);
    }
    return { unabsorbed, absorbedAnchors };
  }

  return { unabsorbed: new Map(departed), absorbedAnchors };
}

/**
 * Project the old tree onto this stage in one pass. Resolve each departing moved child's target against the
 * original branch before projection, follow chains of departing targets to their surviving recipient, and
 * apply summed shares once per survivor.
 */
export function captureDepartures(tree: DockNode, shown: ReadonlySet<string>, memory: PlacementMemory, heights: ReadonlyMap<string, unknown>): {
  layout: DockNode | undefined; memory: PlacementMemory;
} {
  const moved = memory.movedPanels ?? {};
  const records = (memory.keptPlacements ?? []).map(record => {
    if (record.kind !== 'split' || !heights.size) return record;
    let changed = false;
    const blocks = record.blocks.map(block => ({ ...block, slots: block.slots.map((slot, index) => {
      const { node } = slot;
      if (index === block.anchor || node.type !== 'group' || node.panels.length !== 1 || shown.has(node.active)) return slot;
      const height = rowHeight(heights.get(node.active));
      if (height === undefined || height === slot.height) return slot;
      changed = true;
      return { ...slot, height };
    }) }));
    if (!changed) return record;
    return retainedBranch(record.dir, record.order, blocks, record.fallback) ?? record;
  });
  const previous = new Map<string, readonly string[]>(records.flatMap(record => (record.kind === 'tabs'
    ? record.moved.map(id => [id, tabAnchors(record)] as const)
    : [
      ...record.blocks.flatMap(block => splitMembers(block).map(id => [id, splitAnchors(block)] as const)),
      ...(record.fallback ?? []).map(id => [id, []] as const),
    ])));
  const keptIds = new Set<string>(records.flatMap(members));

  const walk = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') {
      const staying = node.panels.filter(id => shown.has(id));
      const leaving = node.panels.filter(id => !shown.has(id) && Object.hasOwn(moved, id));
      if (!staying.length) return undefined;
      const fresh = leaving.filter(id => !previous.has(id));
      const placement = fresh.length ? keptTabs(node, fresh) : undefined;
      if (placement) {
        records.push(placement);
        const anchors = tabAnchors(placement);
        placement.moved.forEach(id => {
          previous.set(id, anchors);
          keptIds.add(id);
        });
      }
      return { ...node, panels: staying, active: staying.includes(node.active) ? node.active : staying[0]! };
    }

    const children = node.children.map(walk);
    const originalIds = node.children.map(panelOrder);
    const originalRanks = orderRanks(originalIds);
    const survivors = children.flatMap((child, index) => (child ? [index] : []));
    const survivorSet = new Set(survivors);

    // Resolve each departing moved child's direct target index against the original siblings before projection.
    const departing = new Map<number, DockNode>();
    const directTarget = new Map<number, number>();
    const findOriginalTarget = (index: number, hints: readonly string[]): number | undefined => {
      let departingMatch: number | undefined;
      for (const hint of hints) {
        const match = originalRanks.get(hint);
        if (match === undefined || match === index) continue;
        if (children[match]) return match;
        if (departingMatch === undefined) departingMatch = match;
      }
      return departingMatch;
    };
    for (const [index, child] of node.children.entries()) {
      if (children[index]) continue;
      const leaving = select(child, id => Object.hasOwn(moved, id));
      if (!leaving || survivors.length === 0) continue;
      departing.set(index, leaving);
      const hints = panelOrder(leaving).flatMap(id => {
        const record = previous.get(id);
        const target = moved[id];
        if (record) return record;
        return typeof target === 'string' ? [target] : [];
      });
      const target = findOriginalTarget(index, hints);
      if (target !== undefined) directTarget.set(index, target);
    }

    const nearestSurvivor = (index: number): number =>
      survivors.reduce((closest, next) => (Math.abs(index - next) < Math.abs(index - closest) ? next : closest));
    const resolveRecipient = (index: number): number => {
      const visited = new Set<number>();
      let current = index;
      while (!children[current] && !visited.has(current)) {
        visited.add(current);
        const target = directTarget.get(current);
        if (target === undefined) break;
        current = target;
      }
      return children[current] ? current : nearestSurvivor(current);
    };

    const added = new Map<number, number>();
    const departed = new Map<number, DepartingSlot[]>();
    for (const [index, leaving] of departing) {
      const targetIndex = resolveRecipient(index);
      added.set(targetIndex, (added.get(targetIndex) ?? 0) + node.sizes[index]!);
      const fresh = select(leaving, id => !previous.has(id));
      if (!fresh) continue;
      const child = node.children[index]!;
      const height = child.type === 'group' && child.panels.length === 1 ? rowHeight(heights.get(child.active)) : undefined;
      const entry = { index, slot: { node: fresh, share: node.sizes[index]!, ...(height === undefined ? {} : { height }) } };
      const siblings = departed.get(targetIndex);
      if (siblings) siblings.push(entry);
      else departed.set(targetIndex, [entry]);
    }

    if (departed.size) {
      // Preserve surviving children's kept departing tabs/splits in anchor identities so related returns still match.
      const branchUsed = new Set<string>(originalIds.flat());
      const preservedChildren = node.children.map((child, index) => {
        if (!children[index]) return undefined;
        const retained = canonicalDockTree(select(child, id => shown.has(id) || keptIds.has(id))!);
        return attachAbsentTabs(retained, records, shown, branchUsed);
      });

      const { unabsorbed, absorbedAnchors } = updateExistingBranch(
        records, node, preservedChildren, originalIds, survivorSet, departed,
      );
      for (const [memberId, anchors] of absorbedAnchors) {
        previous.set(memberId, anchors);
        keptIds.add(memberId);
      }

      const blocks = Array.from(unabsorbed, ([anchor, entries]) => {
        const ordered = [
          ...entries,
          { index: anchor, slot: { node: preservedChildren[anchor]!, share: node.sizes[anchor]! } },
        ].sort((a, b) => a.index - b.index);
        return { anchor: ordered.findIndex(item => item.index === anchor), slots: ordered.map(item => item.slot) };
      });
      if (blocks.length) {
        const fresh = new Map([...unabsorbed.values()].flat().map(({ index, slot }) => [index, slot.node]));
        const order = preservedChildren.flatMap((child, index) => {
          const kept = child ?? fresh.get(index);
          return kept ? [panelOrder(kept)] : [];
        });
        const placement = retainedBranch(node.dir, order, blocks);
        if (placement) {
          records.push(placement);
          for (const block of placement.blocks) {
            const anchors = splitAnchors(block);
            for (const memberId of splitMembers(block)) {
              previous.set(memberId, anchors);
              keptIds.add(memberId);
            }
          }
        }
      }
    }

    const remaining = children.flatMap((child, index) => (child ? [{ child, size: node.sizes[index]! + (added.get(index) ?? 0) }] : []));
    if (!remaining.length) return undefined;
    return dockBranch(node.dir, reweight(remaining.map(item => item.size)), remaining.map(item => item.child));
  };
  const layout = walk(tree);
  return { layout: layout && canonicalDockTree(layout), memory: memoryOf(moved, records) };
}

function restoreTabs(tree: DockNode, placement: Tabs, returning: ReadonlySet<string>, anchor: string): DockNode {
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'branch') return { ...node, children: node.children.map(walk) };
    if (!node.panels.includes(anchor)) return node;
    const panels = [...node.panels];
    for (const [index, id] of placement.group.panels.entries()) {
      if (!returning.has(id)) continue;
      const next = placement.group.panels.slice(index + 1).find(member => panels.includes(member));
      panels.splice(next === undefined ? panels.length : panels.indexOf(next), 0, id);
    }
    return { ...node, panels };
  };
  return walk(tree);
}

function joinPrimary(layout: DockNode, primary: string, returning: ReadonlySet<string>): DockNode {
  if (!returning.size) return layout;
  const active = groupOf(layout, primary)?.active;
  let next = layout;
  for (const id of returning) next = addPanel(next, id, { panelId: primary, position: 'center' });
  return active ? activatePanel(next, active) : next;
}

function preserveLiveActive(replacement: DockNode, live: DockNode): DockNode {
  const liveActive = new Map<string, string>();
  for (const group of dockGroups(live)) {
    for (const id of group.panels) liveActive.set(id, group.active);
  }
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'branch') return { ...node, children: node.children.map(walk) };
    for (const id of node.panels) {
      const active = liveActive.get(id);
      if (active !== undefined && node.panels.includes(active)) return { ...node, active };
    }
    return node;
  };
  return walk(replacement);
}

type Insertion = { rank: number; node: DockNode; share: number };
type PinnedInsertion = { gap: number; rank: number; node: DockNode; share: number };
type RangeAllocation = { start: number; end: number; rank: number; share: number; replacement?: DockNode; exact: boolean };
type SiblingPlan = { allocations: RangeAllocation[]; rankedArrivals: Insertion[]; pinnedArrivals: PinnedInsertion[] };
type Wrap = { anchor: LiveRange; arrivals: Insertion[]; rank: number; share: number };

function planSiblingInsertions(branch: Branch, children: DockNode[], plan: SiblingPlan, ranks: ReadonlyMap<string, number>): DockNode | undefined {
  const allocByStart = new Map<number, RangeAllocation>();
  for (const allocation of plan.allocations) allocByStart.set(allocation.start, allocation);
  const gaps: Insertion[][] = Array.from({ length: children.length + 1 }, () => []);

  for (const pinned of plan.pinnedArrivals) {
    gaps[pinned.gap]!.push({ rank: pinned.rank, node: pinned.node, share: pinned.share });
  }

  const exactRanks = [
    ...plan.allocations.filter(allocation => allocation.exact).map(allocation => allocation.rank),
    ...plan.rankedArrivals.map(arrival => arrival.rank),
  ];
  if (exactRanks.length > 0) {
    const first = Math.min(...exactRanks);
    const last = Math.max(...exactRanks);
    const ranked: { start: number; end: number; rank: number }[] = [];
    let index = 0;
    while (index < branch.children.length) {
      const allocation = allocByStart.get(index);
      if (allocation) {
        if (allocation.exact) {
          const historical = branch.children.slice(allocation.start, allocation.end).flatMap(child =>
            panelOrder(child).flatMap(id => {
              const rank = ranks.get(id);
              return rank !== undefined && rank >= first && rank <= last ? [rank] : [];
            }));
          if (historical.some(value => value !== allocation.rank) || (ranked.at(-1)?.rank ?? -1) >= allocation.rank) return undefined;
          ranked.push({ start: allocation.start, end: allocation.end, rank: allocation.rank });
        }
        index = allocation.end;
        continue;
      }
      const historical = panelOrder(branch.children[index]!).flatMap(id => {
        const rank = ranks.get(id);
        return rank !== undefined && rank >= first && rank <= last ? [rank] : [];
      });
      if (historical.length) {
        const rank = historical[0]!;
        if (historical.some(value => value !== rank) || (ranked.at(-1)?.rank ?? -1) >= rank) return undefined;
        ranked.push({ start: index, end: index + 1, rank });
      }
      index += 1;
    }
    for (const arrival of plan.rankedArrivals) {
      const next = ranked.findIndex(unit => unit.rank > arrival.rank);
      const before = next < 0 ? ranked.at(-1) : ranked[next - 1];
      const gap = before ? before.end : (ranked[next]?.start ?? 0);
      gaps[gap]!.push(arrival);
    }
  }

  const sizes: number[] = [];
  const ordered: DockNode[] = [];
  let index = 0;
  while (index <= children.length) {
    for (const item of gaps[index]!.sort((a, b) => a.rank - b.rank)) {
      ordered.push(item.node);
      sizes.push(item.share);
    }
    if (index === children.length) break;
    const allocation = allocByStart.get(index);
    if (allocation) {
      for (let inner = allocation.start + 1; inner < allocation.end; inner++) {
        if (gaps[inner]!.length) return undefined;
      }
      if (allocation.replacement) {
        ordered.push(allocation.replacement);
      } else if (allocation.end - allocation.start === 1) {
        ordered.push(children[allocation.start]!);
      } else {
        const sliceChildren = children.slice(allocation.start, allocation.end);
        const sliceSizes = reweight(branch.sizes.slice(allocation.start, allocation.end));
        ordered.push(dockBranch(branch.dir, sliceSizes, sliceChildren));
      }
      sizes.push(allocation.share);
      index = allocation.end;
    } else {
      ordered.push(children[index]!);
      sizes.push(branch.sizes[index]!);
      index += 1;
    }
  }
  return dockBranch(branch.dir, sizes, ordered);
}

/** Resolve every allocation against the original live tree, then apply a single insertion plan per affected branch. */
function planRetainedBranch(tree: DockNode, record: RetainedBranch, returning: ReadonlySet<string>, primary: string) {
  const { groups, resolve } = indexLiveTree(tree);
  const ranks = orderRanks(record.order);
  const siblings = new Map<Branch, SiblingPlan>();
  const wraps = new Map<Branch | undefined, Wrap[]>();
  const fallback = new Set((record.fallback ?? []).filter(id => returning.has(id)));
  const heights = new Map<string, number>();

  for (const block of record.blocks) {
    const returningMembers = splitMembers(block).filter(id => returning.has(id));
    if (!returningMembers.length) continue;
    const anchorSlot = block.slots[block.anchor]!;
    const anchorId = splitAnchors(block).find(id => groups.has(id));
    if (anchorId === undefined) {
      returningMembers.forEach(id => fallback.add(id));
      continue;
    }
    const exactAnchor = resolve(anchorSlot);
    const isExact = exactAnchor !== undefined;
    const anchor = exactAnchor ?? groups.get(anchorId)![0]!;
    const common = anchor.parent?.dir === record.dir ? anchor.parent : undefined;

    const entries = block.slots.flatMap((slot, index) => {
      const rank = ranks.get(panelOrder(slot.node)[0]!)!;
      if (index === block.anchor) return [{ slot, rank, node: anchor.node, live: anchor }];
      const node = select(slot.node, id => groups.has(id) || returning.has(id));
      return node ? [{ slot, rank, node, live: resolve(slot) }] : [];
    });

    // A previously returned member must still belong to this branch (as one child or a flattened slice).
    if (entries.some(({ slot, live }) => slot !== anchorSlot && panelOrder(slot.node).some(id => groups.has(id))
      && (!live || !common || live.parent !== common))) return undefined;

    const liveEntries = entries
      .filter((entry): entry is typeof entry & { live: LiveRange } => entry.live !== undefined)
      .sort((a, b) => a.live.start - b.live.start);
    if (common) {
      for (let i = 1; i < liveEntries.length; i++) {
        if (rangesOverlap(liveEntries[i - 1]!.live, liveEntries[i]!.live)) return undefined;
      }
      // On group fallback, already-returned cohort members must sit contiguously beside the changed anchor group.
      if (!isExact) {
        for (let i = 1; i < liveEntries.length; i++) {
          if (liveEntries[i - 1]!.live.end !== liveEntries[i]!.live.start
            || liveEntries[i - 1]!.rank >= liveEntries[i]!.rank) return undefined;
        }
      }
    }

    const weights = usableShares(entries.map(entry => entry.slot.share));
    if (!weights) return undefined;
    const liveTotal = common ? entries.reduce((total, { live }) => total + (live ? rangeShare(live) : 0), 0) : 100;
    const arrivals: Insertion[] = [];
    const plan: SiblingPlan = common
      ? (siblings.get(common) ?? { allocations: [], rankedArrivals: [], pinnedArrivals: [] })
      : { allocations: [], rankedArrivals: [], pinnedArrivals: [] };

    for (const [index, { slot, rank, node, live }] of entries.entries()) {
      const share = (liveTotal * weights[index]!) / 100;
      if (!Number.isFinite(share) || share < MIN_USABLE_SHARE) return undefined;
      if (slot.height !== undefined && node.type === 'group' && node.panels.length === 1 && returning.has(node.active)) {
        heights.set(node.active, slot.height);
      }
      if (!live) {
        arrivals.push({ rank, node, share });
      } else if (common) {
        if (plan.allocations.some(existing => rangesOverlap(existing, live))) return undefined;
        const replacement = slot !== anchorSlot && panelOrder(node).some(id => returning.has(id))
          ? preserveLiveActive(node, live.node)
          : undefined;
        plan.allocations.push({ start: live.start, end: live.end, rank, share, replacement, exact: isExact });
      }
    }

    if (common) {
      if (isExact) {
        plan.rankedArrivals.push(...arrivals);
      } else {
        for (const arrival of arrivals) {
          const next = liveEntries.find(entry => entry.rank > arrival.rank);
          const gap = next ? next.live.start : liveEntries.at(-1)!.live.end;
          plan.pinnedArrivals.push({ gap, ...arrival });
        }
      }
      siblings.set(common, plan);
    } else {
      const anchorIndex = entries.findIndex(entry => entry.slot === anchorSlot);
      const existing = wraps.get(anchor.parent) ?? [];
      if (existing.some(({ anchor: other }) => rangesOverlap(anchor, other))) return undefined;
      existing.push({ anchor, arrivals, rank: entries[anchorIndex]!.rank, share: weights[anchorIndex]! });
      wraps.set(anchor.parent, existing);
    }
  }

  if (!siblings.size && !wraps.size) return { layout: joinPrimary(tree, primary, fallback), heights };
  const wrapNode = (plan: Wrap, anchor: DockNode) => {
    const slots = [...plan.arrivals, { rank: plan.rank, share: plan.share, node: anchor }].sort((a, b) => a.rank - b.rank);
    return dockBranch(record.dir, slots.map(slot => slot.share), slots.map(slot => slot.node));
  };
  const build = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') return node;
    const children: DockNode[] = [];
    for (const child of node.children) {
      const next = build(child);
      if (!next) return undefined;
      children.push(next);
    }
    const plan = siblings.get(node);
    const regions = wraps.get(node);
    if (plan) return regions ? undefined : planSiblingInsertions(node, children, plan, ranks);
    if (!regions) return { ...node, children };
    const sizes = [...node.sizes];
    for (const region of regions.sort((a, b) => b.anchor.start - a.anchor.start)) {
      const { start, end } = region.anchor;
      const shares = sizes.slice(start, end);
      const anchor = end - start === 1 ? children[start]! : dockBranch(node.dir, reweight(shares), children.slice(start, end));
      children.splice(start, end - start, wrapNode(region, anchor));
      sizes.splice(start, end - start, shares.reduce((sum, share) => sum + share, 0));
    }
    return dockBranch(node.dir, sizes, children);
  };
  const built = build(tree);
  if (!built) return undefined;
  const root = wraps.get(undefined)?.[0];
  const layout = joinPrimary(canonicalDockTree(root ? wrapNode(root, built) : built), primary, fallback);
  return { layout, heights };
}

function preservesLiveOrder(before: readonly string[], candidate: DockNode, returning: ReadonlySet<string>): boolean {
  const ids = panelOrder(candidate);
  const live = ids.filter(id => !returning.has(id));
  return before.length === live.length && before.every((id, index) => id === live[index])
    && isValidDockTree(candidate, [...before, ...returning]);
}

function replayPlacements(tree: DockNode, records: readonly KeptPlacement[], incoming: ReadonlySet<string>, primary: string) {
  let layout = tree;
  const owned = new Set<string>();
  const handled = new Set<string>();
  const failed = new Set<string>();
  const heights = new Map<string, number>();
  const accepted: { index: number; record: KeptPlacement }[] = [];
  for (const [index, record] of records.entries()) {
    const ids = members(record);
    if (ids.some(id => owned.has(id))) continue;
    const returning = new Set(ids.filter(id => incoming.has(id)));
    if (returning.size) {
      const before = panelOrder(layout);
      let candidate: DockNode | undefined;
      let restoredHeights: ReadonlyMap<string, number> | undefined;
      if (record.kind === 'tabs') {
        const anchor = tabAnchors(record).find(id => before.includes(id));
        candidate = anchor === undefined ? joinPrimary(layout, primary, returning) : restoreTabs(layout, record, returning, anchor);
      } else {
        const plan = planRetainedBranch(layout, record, returning, primary);
        candidate = plan?.layout;
        restoredHeights = plan?.heights;
      }
      if (!candidate || !preservesLiveOrder(before, candidate, returning)) {
        returning.forEach(id => failed.add(id));
        continue;
      }
      layout = candidate;
      returning.forEach(id => handled.add(id));
      restoredHeights?.forEach((px, id) => heights.set(id, px));
    }
    ids.forEach(id => owned.add(id));
    accepted.push({ index, record });
  }
  return { layout, handled, failed, heights, accepted };
}

export function restorePlacements(tree: DockNode, memory: PlacementMemory, incoming: ReadonlySet<string>, primary: string) {
  let records = memory.keptPlacements ?? [];
  let replay = replayPlacements(tree, records, incoming, primary);
  // Evict by accepted age. If an evicted record changed the tree or owned an ID, recompute from the same live layout.
  while (replay.accepted.length > KEPT_PLACEMENT_LIMIT) {
    const evicted = replay.accepted[replay.accepted.length - KEPT_PLACEMENT_LIMIT - 1]!;
    records = records.slice(evicted.index + 1);
    replay = replayPlacements(tree, records, incoming, primary);
  }
  const fallback = new Set([...incoming].filter(id => replay.failed.has(id) && !replay.handled.has(id)));
  return {
    layout: joinPrimary(replay.layout, primary, fallback),
    handled: new Set([...replay.handled, ...fallback]),
    heights: replay.heights,
    memory: memoryOf(memory.movedPanels ?? {}, replay.accepted.map(({ record }) => record)),
  };
}
