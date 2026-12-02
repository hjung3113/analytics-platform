import { isRecord } from '@ap/contracts';
import { activatePanel, addPanel, groupOf, panelOrder, replaceDockBlock, restoreSiblingOrder } from '../dock/commands';
import { canonicalDockTree, dockBranch, isValidDockTree, normalizeDockTree, type DockNode } from '../dock/schema';

/** A taller stored value is corrupt. */
export const MAX_STORED_ROW_PX = 20000;
/** Room for a prefix and five-character escapes for each UTF-16 unit of a saved instance ID. */
export const WORKSPACE_PANEL_ID = /^[a-z][a-z0-9._-]{0,1023}$/;
const KEPT_PLACEMENT_LIMIT = 16;
const MAX_DOCK_DEPTH = 32;
/** Below this percentage a share rounds to zero in dock/row arithmetic or collapses against sibling sums. */
const MIN_USABLE_SHARE = 1e-4;
const SHARE_SUM_TOLERANCE = 0.01;

type Group = Extract<DockNode, { type: 'group' }>;
type Direction = Extract<DockNode, { type: 'branch' }>['dir'];
type Slot = { node: DockNode; share: number; height?: number };
type SplitBlock = { anchor: number; slots: Slot[] };
type Split = { kind: 'split'; dir: Direction; blocks: SplitBlock[]; order: string[][] };
type Tabs = { kind: 'tabs'; group: Group; moved: string[] };
type KeptPlacement = Split | Tabs;

export type PlacementMemory = {
  /** A dock edit marked this panel. A string names the group it split from or joined. */
  movedPanels?: Record<string, string | true>;
  /** Oldest first. A partly restored split keeps its full order and shares until all members return. */
  keptPlacements?: KeptPlacement[];
};

const isPanelId = (value: unknown): value is string => typeof value === 'string' && WORKSPACE_PANEL_ID.test(value);

/** Bound recursion before the shared dock validator sees an optional placement slot. */
function withinDockDepth(raw: unknown, depth = 0): boolean {
  if (depth > MAX_DOCK_DEPTH) return false;
  if (!isRecord(raw) || raw.type !== 'branch' || !Array.isArray(raw.children)) return true;
  return raw.children.every(child => withinDockDepth(child, depth + 1));
}

/** Every ID named by a raw layout, including IDs outside the current stage. */
export function namedIds(raw: unknown, found = new Set<string>(), depth = 0): Set<string> {
  if (!isRecord(raw) || depth > MAX_DOCK_DEPTH) return found;
  if (Array.isArray(raw.panels)) raw.panels.forEach(id => { if (typeof id === 'string') found.add(id); });
  if (Array.isArray(raw.children)) raw.children.forEach(child => { namedIds(child, found, depth + 1); });
  return found;
}

const splitMembers = ({ slots, anchor }: SplitBlock): string[] =>
  slots.flatMap((slot, index) => index === anchor ? [] : panelOrder(slot.node));

const members = (placement: KeptPlacement): string[] => placement.kind === 'tabs'
  ? placement.moved : placement.blocks.flatMap(splitMembers);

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

function readNode(raw: unknown): DockNode | undefined {
  if (!withinDockDepth(raw)) return undefined;
  const ids = [...namedIds(raw)];
  return ids.length > 0 && ids.every(isPanelId) && isValidDockTree(raw, ids) ? raw as DockNode : undefined;
}

/**
 * Every recorded block slot must match one distinct entry in `order` in strictly increasing rank.
 * Other entries record which siblings were present when this branch was captured.
 */
function validSplitOrder(blocks: readonly SplitBlock[], order: readonly (readonly string[])[]): boolean {
  if (order.length < 2) return false;
  const rankOf = new Map<string, number>();
  for (const [index, entry] of order.entries()) {
    for (const id of entry) {
      if (rankOf.has(id)) return false;
      rankOf.set(id, index);
    }
  }
  const used = new Set<number>();
  for (const block of blocks) {
    let previous = -1;
    for (const slot of block.slots) {
      const ids = panelOrder(slot.node);
      const rank = rankOf.get(ids[0]!);
      if (rank === undefined || rank <= previous || used.has(rank)) return false;
      if (order[rank]!.length !== ids.length || !ids.every(id => rankOf.get(id) === rank)) return false;
      used.add(rank);
      previous = rank;
    }
  }
  return used.size > 0;
}

/** Keeps only the minimal span of `order` covering all remaining block slots. */
function trimSplitOrder(blocks: readonly SplitBlock[], order: readonly (readonly string[])[]): readonly (readonly string[])[] {
  const blockIds = new Set(blocks.flatMap(block => block.slots.flatMap(slot => panelOrder(slot.node))));
  let first = -1;
  let last = -1;
  order.forEach((entry, index) => {
    if (entry.some(id => blockIds.has(id))) {
      if (first < 0) first = index;
      last = index;
    }
  });
  return first < 0 ? [] : order.slice(first, last + 1);
}

function readPlacement(raw: unknown): KeptPlacement | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.kind === 'tabs') {
    const group = readNode(raw.group);
    if (group?.type !== 'group' || !Array.isArray(raw.moved)) return undefined;
    const moved = [...new Set(raw.moved.filter((id): id is string => isPanelId(id) && group.panels.includes(id)))];
    return moved.length > 0 ? { kind: 'tabs', group, moved } : undefined;
  }
  if (raw.kind !== 'split' || (raw.dir !== 'row' && raw.dir !== 'column') || !Array.isArray(raw.blocks) || !raw.blocks.length) return undefined;
  const blocks: SplitBlock[] = [];
  const seen = new Set<string>();
  for (const block of raw.blocks) {
    const parsed = readSplitBlock(block, seen);
    if (!parsed) return undefined;
    blocks.push(parsed);
  }
  if (!Array.isArray(raw.order) || !raw.order.every((slot): slot is string[] => Array.isArray(slot) && slot.length > 0 && slot.every(isPanelId))) return undefined;
  if (!validSplitOrder(blocks, raw.order)) return undefined;
  return { kind: 'split', dir: raw.dir, blocks, order: raw.order };
}

function readSplitBlock(raw: unknown, seen: Set<string>): SplitBlock | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.slots) || raw.slots.length < 2
    || typeof raw.anchor !== 'number' || !Number.isInteger(raw.anchor) || raw.anchor < 0 || raw.anchor >= raw.slots.length) return undefined;
  const slots: Slot[] = [];
  for (const value of raw.slots) {
    if (!isRecord(value) || typeof value.share !== 'number' || !Number.isFinite(value.share) || value.share <= 0 || value.share > 100) return undefined;
    const node = readNode(value.node);
    if (!node) return undefined;
    for (const id of panelOrder(node)) {
      if (seen.has(id)) return undefined;
      seen.add(id);
    }
    const height = rowHeight(value.height);
    slots.push({ node, share: value.share, ...(height === undefined ? {} : { height }) });
  }
  if (!usableShares(slots.map(slot => slot.share))) return undefined;
  return { anchor: raw.anchor, slots };
}

export function readPlacementMemory(raw: Record<string, unknown>): PlacementMemory {
  const movedPanels = isRecord(raw.movedPanels)
    ? Object.fromEntries(Object.entries(raw.movedPanels).filter((entry): entry is [string, string | true] =>
      isPanelId(entry[0]) && (entry[1] === true || isPanelId(entry[1]))))
    : {};
  const keptPlacements: KeptPlacement[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.keptPlacements)) {
    for (const value of raw.keptPlacements.slice(-KEPT_PLACEMENT_LIMIT)) {
      const placement = readPlacement(value);
      if (!placement) continue;
      const ids = members(placement);
      if (!ids.every(id => Object.hasOwn(movedPanels, id) && !seen.has(id))) continue;
      ids.forEach(id => seen.add(id));
      keptPlacements.push(placement);
    }
  }
  return { movedPanels, keptPlacements };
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
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_STORED_ROW_PX ? Math.round(value) : undefined;
}

function forgetMember(placement: KeptPlacement, id: string): KeptPlacement[] {
  if (!members(placement).includes(id)) return [placement];
  if (placement.kind === 'tabs') {
    const moved = placement.moved.filter(member => member !== id);
    const group = select(placement.group, panel => panel !== id) as Group | undefined;
    return group && moved.length > 0 ? [{ ...placement, moved, group }] : [];
  }
  const blocks = placement.blocks.flatMap(block => {
    const slots: Slot[] = [];
    let anchor = block.anchor;
    block.slots.forEach((slot, index) => {
      const node = index === block.anchor ? slot.node : select(slot.node, panel => panel !== id);
      if (node) slots.push({ ...slot, node });
      else if (index < block.anchor) anchor--;
    });
    return slots.length > 1 ? [{ anchor, slots }] : [];
  });
  if (!blocks.length) return [];
  const order = placement.order.map(ids => ids.filter(panel => panel !== id)).filter(ids => ids.length > 0);
  return validSplitOrder(blocks, order) ? [{ ...placement, blocks, order }] : [];
}

/** A new user edit supersedes that panel's old placement, including its membership in a partially restored split. */
export function forgetPlacement<T extends PlacementMemory>(state: T, id: string): T {
  if (!Object.hasOwn(state.movedPanels ?? {}, id)) return state;
  const { movedPanels, keptPlacements, ...rest } = state;
  const marks = { ...movedPanels };
  delete marks[id];
  return { ...rest, ...memoryOf(marks, keptPlacements?.flatMap(placement => forgetMember(placement, id)) ?? []) } as T;
}

function purgeFromPlacement(placement: KeptPlacement, id: string): KeptPlacement[] {
  if (placement.kind === 'tabs') {
    if (!placement.group.panels.includes(id)) return [placement];
    const moved = placement.moved.filter(member => member !== id);
    const group = select(placement.group, panel => panel !== id) as Group | undefined;
    return group && moved.length > 0 ? [{ ...placement, moved, group }] : [];
  }
  if (!placement.order.some(slot => slot.includes(id))) return [placement];
  const orphaned = new Set<string>();
  const clearedRanks = new Set<string>();
  const blocks = placement.blocks.flatMap(block => {
    const slots: Slot[] = [];
    let anchor = block.anchor;
    let anchorSurvived = false;
    block.slots.forEach((slot, index) => {
      const node = select(slot.node, panel => panel !== id);
      if (index === block.anchor) {
        if (!node) return;
        anchorSurvived = true;
        slots.push({ ...slot, node });
        return;
      }
      if (node) slots.push({ ...slot, node });
      else if (index < block.anchor) anchor--;
    });
    if (anchorSurvived && slots.length > 1) return [{ anchor, slots }];
    if (!anchorSurvived) {
      splitMembers(block).filter(member => member !== id).forEach(member => orphaned.add(member));
      block.slots.flatMap(slot => panelOrder(slot.node)).forEach(panel => clearedRanks.add(panel));
    }
    return [];
  });
  const order = placement.order
    .map(ids => ids.filter(panel => panel !== id && !clearedRanks.has(panel)))
    .filter(ids => ids.length > 0);
  const kept: KeptPlacement[] = [];
  if (validSplitOrder(blocks, order)) kept.push({ ...placement, blocks, order });
  // An anchorless tab record uses the normal primary-tab fallback, including on a URL read.
  const moved = [...orphaned];
  if (moved.length) kept.push({ kind: 'tabs', moved, group: { type: 'group', panels: moved, active: moved[0]! } });
  return kept;
}

/**
 * SDK Delete ends `id`'s lifetime: purge it everywhere — as moved member, move target, anchor, and order entry —
 * even when `id` itself was never moved. Records keep other members and remaining valid anchors; blocks with no
 * surviving anchor are dropped so their absent members fall back to the primary group on return.
 */
export function purgePanelPlacement<T extends PlacementMemory>(state: T, id: string): T {
  const { movedPanels, keptPlacements, ...rest } = state;
  const hasMark = Object.hasOwn(movedPanels ?? {}, id);
  const hasTarget = Object.values(movedPanels ?? {}).some(target => target === id);
  const hasRecordRef = (keptPlacements ?? []).some(placement => placement.kind === 'tabs'
    ? placement.group.panels.includes(id)
    : placement.order.some(slot => slot.includes(id))
      || placement.blocks.some(block => block.slots.some(slot => panelOrder(slot.node).includes(id))));
  if (!hasMark && !hasTarget && !hasRecordRef) return state;
  const marks: Record<string, string | true> = {};
  for (const [panelId, target] of Object.entries(movedPanels ?? {})) {
    if (panelId === id) continue;
    marks[panelId] = target === id ? true : target;
  }
  const kept = (keptPlacements ?? []).flatMap(placement => purgeFromPlacement(placement, id));
  return { ...rest, ...memoryOf(marks, kept) } as T;
}

export function rememberPlacement<T extends PlacementMemory>(state: T, id: string, anchor?: string): T {
  const next = forgetPlacement(state, id);
  return { ...next, movedPanels: { ...next.movedPanels, [id]: anchor ?? true } };
}

export function keepAbsentPlacements(memory: PlacementMemory, known: ReadonlySet<string>): PlacementMemory {
  const kept = (memory.keptPlacements ?? []).filter(placement => members(placement).some(id => !known.has(id))).slice(-KEPT_PLACEMENT_LIMIT);
  const retained = new Set(kept.flatMap(members));
  const marks = Object.fromEntries(Object.entries(memory.movedPanels ?? {}).filter(([id]) => known.has(id) || retained.has(id)));
  return memoryOf(marks, kept);
}

/**
 * When a new departure leaves the same branch as an already retained split record,
 * update that block in place instead of creating a second competing record against the same anchor.
 */
function absorbIntoExistingSplit(
  records: KeptPlacement[],
  node: Extract<DockNode, { type: 'branch' }>,
  children: readonly (DockNode | undefined)[],
  originalIds: readonly ReadonlySet<string>[],
  targetIndex: number,
  entries: readonly { index: number; slot: Slot }[],
): { absorbed: true; anchors: string[] } | { absorbed: false } {
  const entryIndexes = new Set(entries.map(entry => entry.index));
  for (let recordIndex = records.length - 1; recordIndex >= 0; recordIndex--) {
    const record = records[recordIndex]!;
    if (record.kind !== 'split' || record.dir !== node.dir) continue;
    for (let blockIndex = 0; blockIndex < record.blocks.length; blockIndex++) {
      const block = record.blocks[blockIndex]!;
      const slotToChild = new Map<number, number>();
      const usedChildren = new Set<number>();
      let compatible = true;
      for (let slotIndex = 0; slotIndex < block.slots.length; slotIndex++) {
        const slotIds = panelOrder(block.slots[slotIndex]!.node);
        const matches = originalIds.flatMap((ids, childIndex) => slotIds.some(id => ids.has(id)) ? [childIndex] : []);
        if (matches.length === 0) {
          if (slotIndex === block.anchor) { compatible = false; break; }
          continue;
        }
        if (matches.length > 1 || usedChildren.has(matches[0]!) || entryIndexes.has(matches[0]!)) {
          compatible = false;
          break;
        }
        const childIndex = matches[0]!;
        if (slotIndex === block.anchor && !children[childIndex]) { compatible = false; break; }
        slotToChild.set(slotIndex, childIndex);
        usedChildren.add(childIndex);
      }
      if (!compatible || !usedChildren.has(targetIndex)) continue;
      // With only the anchor left, require recorded branch context to distinguish a new edit beside the same anchor.
      if (slotToChild.size === 1 && !entries.every(({ slot }) => record.order.some(ids => samePanelSet(ids, panelOrder(slot.node))))) continue;

      const blockCurrentTotal = [...usedChildren].reduce((sum, childIndex) => sum + node.sizes[childIndex]!, 0);
      const blockRecordedTotal = block.slots.reduce((sum, slot) => sum + slot.share, 0);
      if (blockCurrentTotal <= 0 || blockRecordedTotal <= 0) continue;
      const presentRecordedTotal = block.slots.reduce((sum, slot, slotIndex) => slotToChild.has(slotIndex) ? sum + slot.share : sum, 0);
      if (presentRecordedTotal <= 0) continue;

      const order = record.order.map(ids => [...ids]);
      const findOrderRank = (ids: readonly string[]) => order.findIndex(entry => samePanelSet(entry, ids));
      const findChildOrderRank = (childIndex: number) => order.findIndex(entry => entry.some(id => originalIds[childIndex]!.has(id)));
      const sortedEntries = [...entries].sort((a, b) => a.index - b.index);
      for (const entry of sortedEntries) {
        const entryIds = panelOrder(entry.slot.node);
        if (findOrderRank(entryIds) >= 0) continue;
        let previous = -1;
        for (let before = entry.index - 1; before >= 0; before--) {
          const rank = findChildOrderRank(before);
          if (rank >= 0) { previous = rank; break; }
        }
        let next = -1;
        for (let after = entry.index + 1; after < node.children.length; after++) {
          const rank = findChildOrderRank(after);
          if (rank >= 0) { next = rank; break; }
        }
        // Entries outside the live span also belong outside the retained slots at that end.
        let insertAt = previous >= 0 ? previous + 1 : 0;
        if (next < 0) insertAt = order.length;
        order.splice(insertAt, 0, entryIds);
      }

      const combined: Array<{ slot: Slot; isAnchor: boolean; rank: number }> = [];
      for (let slotIndex = 0; slotIndex < block.slots.length; slotIndex++) {
        const slot = block.slots[slotIndex]!;
        const childIndex = slotToChild.get(slotIndex);
        // The current block includes the space lent by absent siblings. Remove that portion before recording live shares.
        const share = childIndex === undefined ? slot.share : node.sizes[childIndex]! * (presentRecordedTotal / blockCurrentTotal);
        const rank = findOrderRank(panelOrder(slot.node));
        if (rank < 0) { compatible = false; break; }
        combined.push({ slot: { ...slot, share }, isAnchor: slotIndex === block.anchor, rank });
      }
      if (!compatible) continue;
      for (const entry of sortedEntries) {
        const share = entry.slot.share * (blockRecordedTotal / blockCurrentTotal);
        const rank = findOrderRank(panelOrder(entry.slot.node));
        if (rank < 0) { compatible = false; break; }
        combined.push({ slot: { ...entry.slot, share }, isAnchor: false, rank });
      }
      if (!compatible) continue;
      combined.sort((a, b) => a.rank - b.rank);
      const shares = usableShares(combined.map(item => item.slot.share));
      if (!shares) continue;
      const nextBlock: SplitBlock = {
        anchor: combined.findIndex(item => item.isAnchor),
        slots: combined.map((item, index) => ({ ...item.slot, share: shares[index]! })),
      };
      const nextBlocks = record.blocks.map((item, index) => index === blockIndex ? nextBlock : item);
      if (!validSplitOrder(nextBlocks, order)) continue;
      records[recordIndex] = { ...record, blocks: nextBlocks, order };
      return { absorbed: true, anchors: splitAnchors(nextBlock) };
    }
  }
  return { absorbed: false };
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
  const records = [...(memory.keptPlacements ?? [])];
  const previous = new Map(records.flatMap(record => record.kind === 'tabs'
    ? record.moved.map(id => [id, tabAnchors(record)] as const)
    : record.blocks.flatMap(block => splitMembers(block).map(id => [id, splitAnchors(block)] as const))));
  const walk = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') {
      const staying = node.panels.filter(id => shown.has(id));
      const leaving = node.panels.filter(id => !shown.has(id) && Object.hasOwn(moved, id));
      if (!staying.length) return undefined;
      const fresh = leaving.filter(id => !previous.has(id));
      if (fresh.length) records.push({ kind: 'tabs', group: node, moved: fresh });
      return { ...node, panels: staying, active: staying.includes(node.active) ? node.active : staying[0]! };
    }

    const children = node.children.map(walk);
    const originalIds = node.children.map(child => new Set(panelOrder(child)));
    const survivors = children.flatMap((child, index) => child ? [index] : []);

    // Resolve each departing moved child's direct target index against the original siblings before projection.
    const departing = new Map<number, DockNode>();
    const directTarget = new Map<number, number>();
    const findOriginalTarget = (index: number, hints: readonly string[]): number | undefined => {
      let departingMatch: number | undefined;
      for (const hint of hints) {
        const match = originalIds.findIndex((ids, candidate) => candidate !== index && ids.has(hint));
        if (match < 0) continue;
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
      survivors.reduce((closest, next) => Math.abs(index - next) < Math.abs(index - closest) ? next : closest);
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
    const departed = new Map<number, { index: number; slot: Slot }[]>();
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

    const unabsorbed = new Map<number, { index: number; slot: Slot }[]>();
    for (const [targetIndex, entries] of departed) {
      const merged = absorbIntoExistingSplit(records, node, children, originalIds, targetIndex, entries);
      if (merged.absorbed) {
        entries.forEach(({ slot }) => { panelOrder(slot.node).forEach(id => previous.set(id, merged.anchors)); });
      } else {
        unabsorbed.set(targetIndex, entries);
      }
    }

    const blocks = Array.from(unabsorbed, ([anchor, entries]) => {
      const ordered = [...entries, { index: anchor, slot: { node: canonicalDockTree(children[anchor]!), share: node.sizes[anchor]! } }]
        .sort((a, b) => a.index - b.index);
      const shares = usableShares(ordered.map(item => item.slot.share));
      const slots = ordered.map((item, index) => ({ ...item.slot, share: shares ? shares[index]! : item.slot.share }));
      return { anchor: ordered.findIndex(item => item.index === anchor), slots };
    });
    if (blocks.length) {
      const fresh = new Map([...unabsorbed.values()].flat().map(({ index, slot }) => [index, slot.node]));
      const order = children.flatMap((child, index) => {
        const kept = child ?? fresh.get(index);
        return kept ? [panelOrder(kept)] : [];
      });
      if (validSplitOrder(blocks, order)) records.push({ kind: 'split', dir: node.dir, blocks, order });
    }

    const remaining = children.flatMap((child, index) => child ? [{ child, size: node.sizes[index]! + (added.get(index) ?? 0) }] : []);
    if (!remaining.length) return undefined;
    return dockBranch(node.dir, reweight(remaining.map(item => item.size)), remaining.map(item => item.child));
  };
  const layout = walk(tree);
  return { layout: layout && canonicalDockTree(layout), memory: memoryOf(moved, records) };
}

function restoreSplitBlock(
  tree: DockNode,
  dir: Direction,
  block: SplitBlock,
  returning: ReadonlySet<string>,
  present: ReadonlySet<string>,
  anchorNode: DockNode,
): DockNode | undefined {
  const { slots, anchor } = block;
  const anchorPanels = panelOrder(anchorNode);
  const project = (include: (id: string) => boolean, liveAnchor: DockNode): DockNode | undefined => {
    const entries = slots.flatMap((slot, index) => {
      const node = index === anchor ? liveAnchor : select(slot.node, include);
      return node ? [{ node, share: slot.share }] : [];
    });
    if (!entries.length) return undefined;
    if (entries.length === 1) return canonicalDockTree(entries[0]!.node);
    const shares = usableShares(entries.map(entry => entry.share));
    if (!shares) return undefined;
    return canonicalDockTree(dockBranch(dir, shares, entries.map(entry => entry.node)));
  };
  const expected = project(id => present.has(id), anchorNode);
  if (!expected) return undefined;
  let invalid = false;
  const replaced = replaceDockBlock(tree, expected, matched => {
    const next = project(id => present.has(id) || returning.has(id), normalizeDockTree(matched, anchorPanels));
    if (!next) { invalid = true; return matched; }
    return next;
  });
  return invalid ? undefined : replaced;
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
  const active = groupOf(layout, primary)?.active;
  let next = layout;
  for (const id of returning) next = addPanel(next, id, { panelId: primary, position: 'center' });
  return active ? activatePanel(next, active) : next;
}

export function restorePlacements(tree: DockNode, memory: PlacementMemory, incoming: ReadonlySet<string>, primary: string) {
  let layout = tree;
  const handled = new Set<string>();
  const heights = new Map<string, number>();

  for (const placement of memory.keptPlacements ?? []) {
    if (placement.kind === 'tabs') {
      const returning = new Set(placement.moved.filter(id => incoming.has(id) && !handled.has(id)));
      if (!returning.size) continue;
      const anchor = tabAnchors(placement).find(id => groupOf(layout, id));
      const candidate = anchor === undefined ? joinPrimary(layout, primary, returning) : restoreTabs(layout, placement, returning, anchor);
      if (isValidDockTree(candidate, panelOrder(candidate))) {
        layout = candidate;
        returning.forEach(id => handled.add(id));
      }
      continue;
    }

    let candidate = layout;
    let matched = false;
    let changedContext = false;
    let failed = false;
    const placementHandled = new Set<string>();
    const placementHeights = new Map<string, number>();

    for (const block of placement.blocks) {
      const returning = new Set(splitMembers(block).filter(id => incoming.has(id) && !handled.has(id) && !placementHandled.has(id)));
      if (!returning.size) continue;
      const present = new Set(panelOrder(candidate));
      const anchor = splitAnchors(block).find(id => present.has(id));
      if (anchor === undefined) {
        changedContext = true;
        candidate = joinPrimary(candidate, primary, returning);
        returning.forEach(id => placementHandled.add(id));
        continue;
      }
      const restored = restoreSplitBlock(candidate, placement.dir, block, returning, present, block.slots[block.anchor]!.node);
      if (restored) {
        matched = true;
        candidate = restored;
      } else {
        changedContext = true;
        const anchorGroup = groupOf(candidate, anchor);
        if (!anchorGroup) { failed = true; break; }
        const anchorGroupNode: Group = { type: 'group', panels: anchorGroup.panels, active: anchorGroup.active };
        // Reconcile returning cohort as a unit against the current anchor group + already-restored members first;
        // if an unrelated edit separated already-restored members, place only the new arrivals beside the anchor group.
        const fallback = restoreSplitBlock(candidate, placement.dir, block, returning, present, anchorGroupNode)
          ?? restoreSplitBlock(candidate, placement.dir, block, returning, new Set(), anchorGroupNode);
        if (!fallback) { failed = true; break; }
        candidate = fallback;
      }
      returning.forEach(id => placementHandled.add(id));
      for (const slot of block.slots) {
        if (slot.height !== undefined && slot.node.type === 'group' && returning.has(slot.node.active)) placementHeights.set(slot.node.active, slot.height);
      }
    }
    if (!placementHandled.size || failed) continue;
    if (matched && !changedContext) {
      const ordered = restoreSiblingOrder(candidate, placement.dir, trimSplitOrder(placement.blocks, placement.order), placementHandled);
      if (!ordered) continue;
      candidate = ordered;
    }
    const ids = panelOrder(candidate);
    if (!isValidDockTree(candidate, ids) || ![...placementHandled].every(id => ids.includes(id))) continue;
    layout = candidate;
    placementHandled.forEach(id => handled.add(id));
    placementHeights.forEach((px, id) => heights.set(id, px));
  }
  return { layout, handled, heights };
}
