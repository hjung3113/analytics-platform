import { isRecord } from '@ap/contracts';
import { panelOrder } from '../dock/commands';
import { canonicalDockTree, dockBranch, dockGroups, equalDockTrees, isValidDockTree, normalizeDockTree, type DockNode } from '../dock/schema';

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
/** Smallest positive share the engine can report, in percentage points. */
const MIN_REPLAY_SHARE = 0.01;
/** Floating-point error for a balance expressed as a percentage of 100. */
const SHARE_ROUNDOFF = 100 * Number.EPSILON;

type Branch = Extract<DockNode, { type: 'branch' }>;

export type KeptPlacement = {
  /** The original branch restricted to the returning panel and the surviving panels. */
  snapshot: DockNode;
  absent: [string];
  /** A panel in the sibling that received the departing split's share. */
  recipient?: string;
  height?: number;
  /** Surviving panels outside a split mark its boundary, even if its ancestors collapse. */
  outside?: string[];
};

export type PlacementMemory = {
  /** A dock edit marked this panel. A string names the group it split from or joined. */
  movedPanels?: Record<string, string | true>;
  /** Oldest first, at most 16 records, at most one per branch. */
  keptPlacements?: KeptPlacement[];
  /** Departed marked panels without a valid slot bypass all declarations on return. */
  tabOnReturn?: string[];
  /** A returned stack row keeps its saved px until row measurement commits them. */
  pendingRowHeights?: Record<string, number>;
};

const isPanelId = (value: unknown): value is string => typeof value === 'string' && WORKSPACE_PANEL_ID.test(value);
const sumOf = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const reweight = (sizes: readonly number[], total = 100): number[] => {
  const sum = sumOf(sizes);
  return sizes.map(size => (size * total) / sum);
};

/** Every ID named by a raw layout, including IDs outside the current stage. */
export function namedIds(raw: unknown, found = new Set<string>(), depth = 0): Set<string> {
  if (!isRecord(raw) || depth > MAX_DOCK_DEPTH) return found;
  if (Array.isArray(raw.panels)) raw.panels.forEach(id => { if (typeof id === 'string') found.add(id); });
  if (Array.isArray(raw.children)) raw.children.forEach(child => { namedIds(child, found, depth + 1); });
  return found;
}

export const hasTrackedDeparture = (memory: PlacementMemory, named: ReadonlySet<string>, shown: ReadonlySet<string>): boolean =>
  Object.keys(memory.movedPanels ?? {}).some(id => named.has(id) && !shown.has(id))
  || (memory.keptPlacements ?? []).some(record => livePanelIds(record).some(id => named.has(id) && !shown.has(id)));

/** Reweights shares to 100 and rejects degenerate inputs whose resulting shares collapse under floating-point arithmetic. */
function usableShares(shares: readonly number[]): number[] | undefined {
  if (shares.length < 2 || !shares.every(share => typeof share === 'number' && Number.isFinite(share) && share > 0)) return undefined;
  const weights = reweight(shares, 100);
  const total = sumOf(weights);
  if (!Number.isFinite(total) || Math.abs(total - 100) > SHARE_SUM_TOLERANCE) return undefined;
  return weights.every(weight => Number.isFinite(weight) && weight >= MIN_USABLE_SHARE && 100 - weight >= MIN_USABLE_SHARE) ? weights : undefined;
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

/** Bound optional trees before handing them to the recursive dock validator, and reject degenerate branch shares. */
function readNode(raw: unknown): DockNode | undefined {
  let remaining = MAX_RECORD_ENTRIES;
  const ids: string[] = [];
  const walk = (node: unknown, depth: number): boolean => {
    if (!isRecord(node) || depth > MAX_DOCK_DEPTH || --remaining < 0) return false;
    if (node.type === 'group' && Array.isArray(node.panels) && node.panels.length <= remaining) {
      remaining -= node.panels.length;
      if (!node.panels.every(isPanelId)) return false;
      ids.push(...node.panels);
      return true;
    }
    if (node.type === 'branch' && Array.isArray(node.children) && node.children.length <= remaining) {
      if (!Array.isArray(node.sizes) || node.sizes.length !== node.children.length || !usableShares(node.sizes)) return false;
      return node.children.every(child => walk(child, depth + 1));
    }
    return false;
  };
  return walk(raw, 0) && ids.length && isValidDockTree(raw, ids) ? raw as DockNode : undefined;
}

const livePanelIds = ({ snapshot, absent: [id] }: KeptPlacement): string[] =>
  panelOrder(snapshot).filter(panel => panel !== id);

function makeRecord(snapshot: DockNode, id: string, recipient?: string, height?: number): KeptPlacement | undefined {
  const members = panelOrder(snapshot);
  if (members.length < 2 || !members.includes(id)) return undefined;
  if (snapshot.type === 'branch' && !snapshot.children.some(child => child.type === 'group'
    && child.panels.length === 1 && child.panels[0] === id)) return undefined;
  return {
    snapshot, absent: [id],
    ...(snapshot.type === 'branch' && recipient && recipient !== id && members.includes(recipient) ? { recipient } : {}),
    ...(height === undefined ? {} : { height }),
  };
}

function readRecord(raw: unknown, moved: Record<string, string | true>): KeptPlacement | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.absent) || raw.absent.length !== 1) return undefined;
  const [id] = raw.absent;
  if (!isPanelId(id) || !Object.hasOwn(moved, id)) return undefined;
  const snapshot = readNode(raw.snapshot);
  if (!snapshot) return undefined;
  // Read scalar fields and the earlier v1 single-panel records. Cohorts have no single recorded slot.
  const recipient = raw.recipient ?? (isRecord(raw.recipients) ? raw.recipients[id] : undefined)
    ?? (isRecord(raw.targets) ? raw.targets[id] : undefined) ?? moved[id];
  const height = rowHeight(raw.height ?? (isRecord(raw.heights) ? raw.heights[id] : undefined));
  if (raw.structureChanged === true) return undefined;
  const record = makeRecord(snapshot, id, isPanelId(recipient) ? recipient : undefined, height);
  if (!record || snapshot.type === 'group') return record;
  const inside = new Set(panelOrder(snapshot));
  if (!Array.isArray(raw.outside) || raw.outside.length > MAX_RECORD_ENTRIES
    || !raw.outside.every(panel => isPanelId(panel) && !inside.has(panel))) return undefined;
  return { ...record, outside: [...new Set<string>(raw.outside)] };
}

const memoryOf = (movedPanels: Record<string, string | true>, keptPlacements: KeptPlacement[], tabOnReturn: readonly string[] = []): PlacementMemory => ({
  ...(Object.keys(movedPanels).length ? { movedPanels } : {}),
  ...(keptPlacements.length ? { keptPlacements } : {}),
  ...(tabOnReturn.length ? { tabOnReturn: [...tabOnReturn] } : {}),
});

export function readPlacementMemory(raw: Record<string, unknown>): PlacementMemory {
  const movedPanels = isRecord(raw.movedPanels)
    ? Object.fromEntries(Object.entries(raw.movedPanels).filter((entry): entry is [string, string | true] =>
      isPanelId(entry[0]) && (entry[1] === true || isPanelId(entry[1]))))
    : {};
  const keptPlacements = Array.isArray(raw.keptPlacements)
    ? raw.keptPlacements.flatMap(value => { const record = readRecord(value, movedPanels); return record ? [record] : []; }).slice(-KEPT_PLACEMENT_LIMIT)
    : [];
  const tabOnReturn = Array.isArray(raw.tabOnReturn) ? [...new Set(raw.tabOnReturn.filter(isPanelId))] : [];
  return memoryOf(movedPanels, keptPlacements, tabOnReturn);
}

/**
 * Find the recorded split's position from its inside and outside panel IDs.
 * Descend through ancestors that still contain an outside witness. The first
 * node inside that boundary is the whole branch, including any newly added
 * children. A tab slot's position is its surviving group.
 */
function matchingNode(tree: DockNode, record: KeptPlacement): DockNode | undefined {
  const ids = livePanelIds(record);
  const expected = normalizeDockTree(record.snapshot, ids);
  const matches = (node: DockNode) => equalDockTrees(node, expected, { sizes: false, ignoreActive: true });
  if (record.snapshot.type === 'group') {
    const group = dockGroups(tree).find(candidate => candidate.panels.includes(ids[0]!));
    return group && matches(group) ? group : undefined;
  }
  if (!record.outside) return undefined;
  const outside = new Set(record.outside);
  const contains = (node: DockNode) => {
    const panels = new Set(panelOrder(node));
    return ids.every(id => panels.has(id));
  };
  if (!contains(tree)) return undefined;
  let node = tree;
  while (node.type === 'branch' && panelOrder(node).some(id => outside.has(id))) {
    const child: DockNode | undefined = node.children.find(contains);
    if (!child) break;
    node = child;
  }
  return matches(node) ? node : undefined;
}

/** Prefer a surviving anchor; among equidistant siblings prefer the preceding one. */
function recipientIndex(node: Branch, index: number, survivors: readonly number[], hint: string | true): number {
  const anchor = typeof hint === 'string' ? survivors.find(at => panelOrder(node.children[at]!).includes(hint)) : undefined;
  return anchor ?? survivors.reduce((closest, next) => Math.abs(index - next) < Math.abs(index - closest) ? next : closest);
}

/**
 * Debit the recipient down to its minimum, then distribute any shortfall by current size.
 * When the other donors reach their minima, the remaining shortfall is returned.
 */
function takeBackShare(sizes: number[], recipient: number, share: number): number {
  const taken = Math.min(share, Math.max(0, sizes[recipient]! - MIN_REPLAY_SHARE));
  sizes[recipient] = sizes[recipient]! - taken;
  share -= taken;
  let available = sizes.flatMap((size, index) => index !== recipient && size > MIN_REPLAY_SHARE ? [index] : []);
  while (share > Number.EPSILON && available.length) {
    const total = sumOf(available.map(index => sizes[index]!));
    const constrained = available.filter(index => sizes[index]! * share / total >= sizes[index]! - MIN_REPLAY_SHARE);
    if (!constrained.length) {
      for (const index of available) sizes[index] = sizes[index]! - sizes[index]! * share / total;
      return 0;
    }
    for (const index of constrained) {
      share -= sizes[index]! - MIN_REPLAY_SHARE;
      sizes[index] = MIN_REPLAY_SHARE;
    }
    available = available.filter(index => !constrained.includes(index));
  }
  return Math.max(0, share);
}

/** Reinsert the singleton slot, keeping the live sizes and child layouts of surviving slots. */
function restoreSlot(record: KeptPlacement, live: DockNode): DockNode {
  const { snapshot, absent: [id], recipient } = record;
  if (snapshot.type === 'group') return { ...snapshot, active: (live as typeof snapshot).active };

  const returning = snapshot.children.findIndex(child => child.type === 'group' && child.panels[0] === id);
  const survivors = snapshot.children.flatMap((_, index) => index === returning ? [] : [index]);
  const split = live as Branch;
  let start = 0;
  const sections = survivors.map(index => {
    if (survivors.length === 1) return { weight: 100, child: live };
    const child = snapshot.children[index]!;
    // A flattened child occupies a contiguous slice of the live branch.
    const count = child.type === 'branch' && child.dir === snapshot.dir ? child.children.length : 1;
    const end = start + count;
    const shares = split.sizes.slice(start, end);
    const section = count === 1 ? split.children[start]! : dockBranch(snapshot.dir, reweight(shares), split.children.slice(start, end));
    start = end;
    return { weight: sumOf(shares), child: section };
  });

  const sizes = sections.map(section => section.weight);
  const recipientSlot = recipientIndex(snapshot, returning, survivors, recipient ?? true);
  const recipientSection = survivors.indexOf(recipientSlot);
  const recorded = snapshot.sizes[returning]!;
  const balance = snapshot.sizes[recipientSlot]!;
  const credit = sizes[recipientSection]! - (balance + recorded);
  let repaid = recorded;
  if (Math.abs(credit) <= SHARE_ROUNDOFF) {
    sizes[recipientSection] = balance;
  } else if (credit > 0) {
    sizes[recipientSection] = sizes[recipientSection]! - recorded;
  } else {
    const desired = Math.min(recorded, 100 - survivors.length * MIN_REPLAY_SHARE);
    repaid = desired - takeBackShare(sizes, recipientSection, desired);
  }
  const children = sections.map(section => section.child);
  sizes.splice(returning, 0, repaid);
  children.splice(returning, 0, snapshot.children[returning]!);
  return dockBranch(snapshot.dir, sizes, children);
}

/** End a panel's old placement before an explicit edit or show. */
export function forgetPlacement<T extends PlacementMemory>(state: T, id: string): T {
  const { movedPanels, keptPlacements, tabOnReturn, ...rest } = state;
  const marks = { ...movedPanels };
  delete marks[id];
  return { ...rest, ...memoryOf(marks, (keptPlacements ?? []).filter(record => record.absent[0] !== id),
    tabOnReturn?.filter(panel => panel !== id)) } as T;
}

/** SDK Delete ends the ID's lifetime across marks, pending row heights, and every record referencing it. */
export function purgePanelPlacement<T extends PlacementMemory>(state: T, id: string): T {
  const { movedPanels, keptPlacements, pendingRowHeights, tabOnReturn, ...rest } = forgetPlacement(state, id);
  const marks = { ...movedPanels };
  const tabs = new Set(tabOnReturn);
  for (const [panel, target] of Object.entries(marks)) if (target === id) marks[panel] = true;
  const kept = (keptPlacements ?? []).flatMap(record => {
    if (panelOrder(record.snapshot).includes(id)) {
      const [absent] = record.absent;
      delete marks[absent];
      tabs.add(absent);
      return [];
    }
    return [record.outside?.includes(id) ? { ...record, outside: record.outside.filter(panel => panel !== id) } : record];
  });
  const pending = { ...pendingRowHeights };
  delete pending[id];
  return { ...rest, ...memoryOf(marks, kept, [...tabs]), ...(Object.keys(pending).length ? { pendingRowHeights: pending } : {}) } as T;
}

/** Mark the edit and invalidate a saved branch that the edit touches. */
export function rememberPlacement<T extends PlacementMemory & { layout: DockNode }>(state: T, id: string, anchor?: string): T {
  const { movedPanels, keptPlacements, tabOnReturn, ...rest } = forgetPlacement(state, id);
  const tabs = new Set(tabOnReturn);
  const marks: Record<string, string | true> = { ...movedPanels, [id]: anchor ?? true };
  const kept = (keptPlacements ?? []).filter(record => {
    if (matchingNode(state.layout, record)) return true;
    const [absent] = record.absent;
    tabs.add(absent);
    delete marks[absent];
    return false;
  });
  return { ...rest, ...memoryOf(marks, kept, [...tabs]) } as T;
}

export const isPlacementReturn = (memory: PlacementMemory, id: string): boolean =>
  Object.hasOwn(memory.movedPanels ?? {}, id) || (memory.tabOnReturn?.includes(id) ?? false);

export function keepAbsentPlacements(
  memory: PlacementMemory, known: ReadonlySet<string>, layout: DockNode, returned: ReadonlySet<string>,
): PlacementMemory {
  const away = layoutNodesByRecord(layout, memory.keptPlacements ?? []);
  const kept = [...away.values()].slice(-KEPT_PLACEMENT_LIMIT);
  const tabs = new Set(memory.tabOnReturn);
  const marks = { ...memory.movedPanels };
  const retained = new Set(kept.map(record => record.absent[0]));
  for (const id of Object.keys(marks)) {
    if (known.has(id) || retained.has(id)) continue;
    tabs.add(id);
    delete marks[id];
  }
  for (const id of returned) { tabs.delete(id); delete marks[id]; }
  return memoryOf(marks, kept, [...tabs]);
}

/** Only the last record naming a live node owns its slot. Map order follows record age. */
function layoutNodesByRecord(tree: DockNode, records: readonly KeptPlacement[]): Map<DockNode, KeptPlacement> {
  const byNode = new Map<DockNode, KeptPlacement>();
  const byPanel = new Map<string, DockNode>();
  for (const record of records) {
    const node = matchingNode(tree, record);
    if (!node) continue;
    const id = record.absent[0];
    const previous = byPanel.get(id);
    if (previous) byNode.delete(previous);
    const replaced = byNode.get(node);
    if (replaced) byPanel.delete(replaced.absent[0]);
    byPanel.set(id, node);
    byNode.delete(node);
    byNode.set(node, record);
  }
  return byNode;
}

/** Project departures and save the last marked panel in tree order at each affected split or tab group. */
export function captureDepartures(
  tree: DockNode,
  shown: ReadonlySet<string>,
  memory: PlacementMemory,
  heights: ReadonlyMap<string, unknown>,
) {
  const moved = memory.movedPanels ?? {};
  const fresh: KeptPlacement[] = [];
  const order = panelOrder(tree);
  const rank = new Map(order.map((id, index) => [id, index]));
  const walk = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') {
      const panels = node.panels.filter(id => shown.has(id));
      if (!panels.length) return undefined;
      const id = node.panels.filter(id => !shown.has(id) && Object.hasOwn(moved, id)).at(-1);
      if (id !== undefined) {
        const kept = node.panels.filter(panel => shown.has(panel) || panel === id);
        const snapshot = { ...node, panels: kept, active: kept.includes(node.active) ? node.active : kept[0]! };
        fresh.push({ snapshot, absent: [id] });
      }
      return { ...node, panels, active: panels.includes(node.active) ? node.active : panels[0]! };
    }
    const projected = node.children.map(walk);
    const surviving = projected.flatMap((child, index) => child ? [index] : []);
    if (!surviving.length) return undefined;
    const weights = node.sizes.slice();
    let last: { id: string; source: number; target: number } | undefined;
    node.children.forEach((child, source) => {
      if (projected[source]) return;
      const id = panelOrder(child).filter(panel => Object.hasOwn(moved, panel)).at(-1);
      if (id === undefined) return;
      const target = recipientIndex(node, source, surviving, moved[id]!);
      weights[target] = weights[target]! + weights[source]!;
      last = { id, source, target };
    });

    if (last) {
      const { id, source, target } = last;
      const recipient = panelOrder(projected[target]!)[0]!;
      const slot: DockNode = { type: 'group', panels: [id], active: id };
      const children = projected.flatMap((child, index) => index === source ? [slot] : child ? [child] : []);
      const sizes = weights.flatMap((weight, index) => {
        if (index === source) return [weight];
        if (!projected[index]) return [];
        return [index === target ? weight - weights[source]! : weight];
      });
      // Keep a flattened recipient's children together in the record, since
      // each received part of the transfer when the engine flattened the split.
      const snapshot = dockBranch(node.dir, reweight(sizes), children);
      const record = makeRecord(snapshot, id, recipient, rowHeight(heights.get(id)));
      if (record) {
        const inside = new Set(panelOrder(snapshot));
        const outside = order.filter(panel => shown.has(panel) && !inside.has(panel));
        if (outside.length <= MAX_RECORD_ENTRIES) fresh.push({ ...record, outside });
      }
    }
    return canonicalDockTree(dockBranch(node.dir, reweight(surviving.map(index => weights[index]!)), surviving.map(index => projected[index]!)));
  };

  const layout = walk(tree);
  // All candidates are ordered by their departing panel in the original tree,
  // including candidates from nested branches that collapse to the same node.
  fresh.sort((a, b) => rank.get(a.absent[0])! - rank.get(b.absent[0])!);
  const kept = layout ? [...layoutNodesByRecord(layout, [...(memory.keptPlacements ?? []), ...fresh]).values()] : [];
  return { layout, memory: memoryOf(moved, kept, memory.tabOnReturn) };
}

export function restorePlacements(tree: DockNode, memory: PlacementMemory, incoming: ReadonlySet<string>) {
  const handled = new Set<string>();
  const heights = new Map<string, number>();
  const records = memory.keptPlacements ?? [];
  const plan = layoutNodesByRecord(tree, records.filter(record => incoming.has(record.absent[0])));
  const apply = (node: DockNode): DockNode => {
    const edited = node.type === 'branch' ? { ...node, children: node.children.map(apply) } : node;
    const record = plan.get(node);
    if (!record) return edited;
    const [id] = record.absent;
    handled.add(id);
    if (record.height !== undefined) heights.set(id, record.height);
    return restoreSlot(record, edited);
  };
  const layout = plan.size ? canonicalDockTree(apply(tree)) : tree;
  const kept = records.filter(record => !incoming.has(record.absent[0]));
  return { layout, handled, heights, memory: { ...memory, keptPlacements: kept } };
}
