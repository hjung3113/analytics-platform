import { isRecord } from '@ap/contracts';
import { activatePanel, addPanel, addSplitBeside, groupOf, panelOrder, replaceDockBlock, restoreSiblingOrder, type DockEdge } from '../dock/commands';
import { canonicalDockTree, dockBranch, isValidDockTree, normalizeDockTree, type DockNode } from '../dock/schema';

/** A taller stored value is corrupt. */
export const MAX_STORED_ROW_PX = 20000;
/** Room for a prefix and five-character escapes for each UTF-16 unit of a saved instance ID. */
export const WORKSPACE_PANEL_ID = /^[a-z][a-z0-9._-]{0,1023}$/;
const KEPT_PLACEMENT_LIMIT = 16;
const MAX_DOCK_DEPTH = 32;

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

function readNode(raw: unknown): DockNode | undefined {
  const ids = [...namedIds(raw)];
  return ids.length > 0 && ids.every(isPanelId) && isValidDockTree(raw, ids) ? raw as DockNode : undefined;
}

function readPlacement(raw: unknown): KeptPlacement | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.kind === 'tabs') {
    const group = readNode(raw.group);
    if (group?.type !== 'group' || !Array.isArray(raw.moved)) return undefined;
    const moved = [...new Set(raw.moved.filter((id): id is string => isPanelId(id) && group.panels.includes(id)))];
    return moved.length > 0 && moved.length < group.panels.length ? { kind: 'tabs', group, moved } : undefined;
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

function reweight(sizes: readonly number[], total = 100): number[] {
  const sum = sizes.reduce((weight, size) => weight + size, 0);
  return sizes.map(size => (size * total) / sum);
}

function rowHeight(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_STORED_ROW_PX ? Math.round(value) : undefined;
}

function forgetMember(placement: KeptPlacement, id: string): KeptPlacement[] {
  if (!members(placement).includes(id)) return [placement];
  if (placement.kind === 'tabs') {
    const moved = placement.moved.filter(member => member !== id);
    const group = select(placement.group, panel => panel !== id) as Group;
    return moved.length ? [{ ...placement, moved, group }] : [];
  }
  const blocks = placement.blocks.flatMap(block => {
    const slots: Slot[] = [];
    let anchor = block.anchor;
    block.slots.forEach((slot, index) => {
      const node = select(slot.node, panel => panel !== id);
      if (node) slots.push({ ...slot, node });
      else if (index < block.anchor) anchor--;
    });
    return slots.length > 1 ? [{ anchor, slots }] : [];
  });
  const order = placement.order.map(ids => ids.filter(panel => panel !== id)).filter(ids => ids.length > 0);
  return blocks.length ? [{ ...placement, blocks, order }] : [];
}

/** A new user edit supersedes that panel's old placement, including its membership in a partially restored split. */
export function forgetPlacement<T extends PlacementMemory>(state: T, id: string): T {
  if (!Object.hasOwn(state.movedPanels ?? {}, id)) return state;
  const { movedPanels, keptPlacements, ...rest } = state;
  const marks = { ...movedPanels };
  delete marks[id];
  return { ...rest, ...memoryOf(marks, keptPlacements?.flatMap(placement => forgetMember(placement, id)) ?? []) } as T;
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
 * Project the old tree onto this stage in one pass. Transfer each empty moved split's share against the
 * original branch, while its anchor still has an index even if its own children are also departing.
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
    const sizes = [...node.sizes];
    const departed = new Map<number, { index: number; slot: Slot }[]>();
    const survivors = children.flatMap((child, index) => child ? [{ index, ids: panelOrder(child) }] : []);
    for (const [index, child] of node.children.entries()) {
      if (children[index]) continue;
      const leaving = select(child, id => Object.hasOwn(moved, id));
      if (!leaving || survivors.length === 0) continue;
      const ids = panelOrder(leaving);
      const hints = ids.flatMap(id => {
        const record = previous.get(id);
        const target = moved[id];
        if (record) return record;
        return typeof target === 'string' ? [target] : [];
      });
      const target = survivors.find(candidate => candidate.ids.some(id => hints.includes(id)))
        ?? survivors.reduce((closest, next) => Math.abs(index - next.index) < Math.abs(index - closest.index) ? next : closest);
      sizes[target.index]! += sizes[index]!;
      const fresh = select(leaving, id => !previous.has(id));
      if (!fresh) continue;
      const height = child.type === 'group' && child.panels.length === 1 ? rowHeight(heights.get(child.active)) : undefined;
      const entry = { index, slot: { node: fresh, share: node.sizes[index]!, ...(height === undefined ? {} : { height }) } };
      const siblings = departed.get(target.index);
      if (siblings) siblings.push(entry);
      else departed.set(target.index, [entry]);
    }
    const blocks = Array.from(departed, ([anchor, entries]) => {
      const ordered = [...entries, { index: anchor, slot: { node: canonicalDockTree(children[anchor]!), share: node.sizes[anchor]! } }]
        .sort((a, b) => a.index - b.index);
      return { anchor: ordered.findIndex(item => item.index === anchor), slots: ordered.map(item => item.slot) };
    });
    if (blocks.length) {
      const fresh = new Map([...departed.values()].flat().map(({ index, slot }) => [index, slot.node]));
      const order = children.flatMap((child, index) => {
        const kept = child ?? fresh.get(index);
        return kept ? [panelOrder(kept)] : [];
      });
      records.push({ kind: 'split', dir: node.dir, blocks, order });
    }

    const remaining = children.flatMap((child, index) => child ? [{ child, size: sizes[index]! }] : []);
    if (!remaining.length) return undefined;
    return dockBranch(node.dir, reweight(remaining.map(item => item.size)), remaining.map(item => item.child));
  };
  const layout = walk(tree);
  return { layout: layout && canonicalDockTree(layout), memory: memoryOf(moved, records) };
}

function restoreSplit(tree: DockNode, dir: Direction, block: SplitBlock, returning: ReadonlySet<string>, present: ReadonlySet<string>): DockNode | undefined {
  const { slots, anchor } = block;
  const anchorSlot = slots[anchor]!;
  const anchorPanels = panelOrder(anchorSlot.node);
  const project = (include: (id: string) => boolean, anchorNode: DockNode) => {
    const entries = slots.flatMap((slot, index) => {
      const node = index === anchor ? anchorNode : select(slot.node, include);
      return node ? [{ node, share: slot.share }] : [];
    });
    return canonicalDockTree(dockBranch(dir, reweight(entries.map(entry => entry.share)), entries.map(entry => entry.node)));
  };
  const expected = project(id => present.has(id), anchorSlot.node);
  return replaceDockBlock(tree, expected, matched => project(id => present.has(id) || returning.has(id), normalizeDockTree(matched, anchorPanels)));
}

function fallbackSplit(tree: DockNode, dir: Direction, block: SplitBlock, returning: ReadonlySet<string>, anchor: string): DockNode {
  const { slots, anchor: anchorIndex } = block;
  const before: DockEdge = dir === 'row' ? 'left' : 'top';
  const after: DockEdge = dir === 'row' ? 'right' : 'bottom';
  const origin = slots[anchorIndex]!;
  const arrivals = slots.flatMap((slot, index) => {
    const ids = panelOrder(slot.node).filter(id => returning.has(id));
    return index === anchorIndex || !ids.length ? [] : [{ slot, index, ids }];
  });
  const beforeAnchor = arrivals.filter(item => item.index < anchorIndex);
  const afterAnchor = arrivals.filter(item => item.index > anchorIndex).reverse();
  let weight = arrivals.reduce((total, { slot }) => total + slot.share, origin.share);
  let layout = tree;
  // Each insertion takes from the still-unallocated anchor share. Insert after it from the farthest slot first.
  for (const { slot, index, ids: [first, ...rest] } of [...beforeAnchor, ...afterAnchor]) {
    const share = (slot.share * 100) / weight;
    weight -= slot.share;
    layout = addSplitBeside(layout, first!, { anchor, position: index < anchorIndex ? before : after, share });
    for (const id of rest) layout = addPanel(layout, id, { panelId: first!, position: 'center' });
  }
  return layout;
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
  const arrivals = (ids: string[]) => {
    const returning = new Set(ids.filter(id => incoming.has(id)));
    returning.forEach(id => handled.add(id));
    return returning;
  };
  for (const placement of memory.keptPlacements ?? []) {
    if (placement.kind === 'tabs') {
      const returning = arrivals(placement.moved);
      if (!returning.size) continue;
      const anchor = tabAnchors(placement).find(id => groupOf(layout, id));
      layout = anchor === undefined ? joinPrimary(layout, primary, returning) : restoreTabs(layout, placement, returning, anchor);
      continue;
    }
    let matched = false;
    let changedContext = false;
    for (const block of placement.blocks) {
      const returning = arrivals(splitMembers(block));
      if (!returning.size) continue;
      const present = new Set(panelOrder(layout));
      const anchor = splitAnchors(block).find(id => present.has(id));
      if (anchor === undefined) {
        changedContext = true;
        layout = joinPrimary(layout, primary, returning);
        continue;
      }
      const restored = restoreSplit(layout, placement.dir, block, returning, present);
      if (restored) {
        matched = true;
        layout = restored;
      } else {
        changedContext = true;
        layout = fallbackSplit(layout, placement.dir, block, returning, anchor);
      }
      for (const slot of block.slots) {
        if (slot.height !== undefined && slot.node.type === 'group' && returning.has(slot.node.active)) heights.set(slot.node.active, slot.height);
      }
    }
    if (matched && !changedContext) layout = restoreSiblingOrder(layout, placement.dir, placement.order);
  }
  return { layout, handled, heights };
}
