import { isRecord } from '@ap/contracts';
import { groupOf, panelOrder } from '../dock/commands';
import { canonicalDockTree, dockBranch, isValidDockTree, normalizeDockTree, type DockNode } from '../dock/schema';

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

type Branch = Extract<DockNode, { type: 'branch' }>;
type LiveMatch = { parent: Branch | undefined; start: number; end: number; node: DockNode };

export type KeptPlacement = {
  /** The original branch restricted to the returning panel and the surviving panels. */
  snapshot: DockNode;
  absent: [string];
  /** A panel in the sibling that received the departing split's share. */
  recipient?: string;
  height?: number;
  structureChanged?: true;
};

export type PlacementMemory = {
  /** A dock edit marked this panel. A string names the group it split from or joined. */
  movedPanels?: Record<string, string | true>;
  /** Oldest first, at most 16 records, at most one per branch. */
  keptPlacements?: KeptPlacement[];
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

export const keptPanelIds = (memory: PlacementMemory): Set<string> =>
  new Set(memory.keptPlacements?.map(record => record.absent[0]));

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
  const record = makeRecord(snapshot, id, isPanelId(recipient) ? recipient : undefined, height);
  return record && raw.structureChanged === true ? { ...record, structureChanged: true } : record;
}

const memoryOf = (movedPanels: Record<string, string | true>, keptPlacements: KeptPlacement[]): PlacementMemory => ({
  ...(Object.keys(movedPanels).length ? { movedPanels } : {}),
  ...(keptPlacements.length ? { keptPlacements } : {}),
});

export function readPlacementMemory(raw: Record<string, unknown>): PlacementMemory {
  const movedPanels = isRecord(raw.movedPanels)
    ? Object.fromEntries(Object.entries(raw.movedPanels).filter((entry): entry is [string, string | true] =>
      isPanelId(entry[0]) && (entry[1] === true || isPanelId(entry[1]))))
    : {};
  const keptPlacements = Array.isArray(raw.keptPlacements)
    ? raw.keptPlacements.flatMap(value => { const record = readRecord(value, movedPanels); return record ? [record] : []; }).slice(-KEPT_PLACEMENT_LIMIT)
    : [];
  return memoryOf(movedPanels, keptPlacements);
}

/** Capture and replay compare split direction, child order and tab membership. */
function sameStructure(a: DockNode, b: DockNode): boolean {
  if (a.type === 'group' || b.type === 'group') {
    return a.type === 'group' && b.type === 'group'
      && a.panels.length === b.panels.length && a.panels.every((id, index) => id === b.panels[index]);
  }
  return a.dir === b.dir && a.children.length === b.children.length
    && a.children.every((child, index) => sameStructure(child, b.children[index]!));
}

/** Locate `expected` in `tree` as an exact node or a contiguous flattened slice of a same-direction branch. */
function findExpected(tree: DockNode, expected: DockNode): LiveMatch | undefined {
  let found: LiveMatch | undefined;
  const walk = (node: DockNode, parent: Branch | undefined, index: number) => {
    if (found) return;
    if (sameStructure(node, expected)) { found = { parent, start: index, end: index + 1, node }; return; }
    if (node.type === 'group') return;
    if (expected.type === 'branch' && node.dir === expected.dir && expected.children.length < node.children.length) {
      for (let start = 0; start <= node.children.length - expected.children.length; start++) {
        const end = start + expected.children.length;
        const slice = node.children.slice(start, end);
        if (slice.every((child, at) => sameStructure(child, expected.children[at]!))) {
          found = { parent: node, start, end, node: dockBranch(node.dir, reweight(node.sizes.slice(start, end)), slice) };
          return;
        }
      }
    }
    node.children.forEach((child, at) => walk(child, node, at));
  };
  walk(tree, undefined, 0);
  return found;
}

function replaceMatch(tree: DockNode, match: LiveMatch, replacement: DockNode): DockNode {
  if (!match.parent) return canonicalDockTree(replacement);
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'group') return node;
    if (node !== match.parent) return { ...node, children: node.children.map(walk) };
    const children = [...node.children];
    const sizes = [...node.sizes];
    const span = match.end - match.start;
    children.splice(match.start, span, replacement);
    sizes.splice(match.start, span, sumOf(node.sizes.slice(match.start, match.end)));
    return dockBranch(node.dir, sizes, children);
  };
  return canonicalDockTree(walk(tree));
}

/** Prefer a surviving anchor; among equidistant siblings prefer the preceding one. */
function recipientIndex(node: Branch, index: number, survivors: readonly number[], hint: string | true): number {
  const anchor = typeof hint === 'string' ? survivors.find(at => panelOrder(node.children[at]!).includes(hint)) : undefined;
  return anchor ?? survivors.reduce((closest, next) => Math.abs(index - next) < Math.abs(index - closest) ? next : closest);
}

/** Sizes and active tabs do not affect which live node represents the saved placement. */
function expectedStructure(record: KeptPlacement): DockNode {
  return normalizeDockTree(record.snapshot, livePanelIds(record));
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
  const desired = Math.min(Math.max(MIN_REPLAY_SHARE, snapshot.sizes[returning]!), 100 - survivors.length * MIN_REPLAY_SHARE);
  const shortfall = takeBackShare(sizes, survivors.indexOf(recipientSlot), desired);
  const children = sections.map(section => section.child);
  sizes.splice(returning, 0, Math.max(MIN_REPLAY_SHARE, desired - shortfall));
  children.splice(returning, 0, snapshot.children[returning]!);
  return dockBranch(snapshot.dir, sizes, children);
}

/** A new user edit supersedes that panel's old placement. */
export function forgetPlacement<T extends PlacementMemory>(state: T, id: string): T {
  if (!Object.hasOwn(state.movedPanels ?? {}, id) && !(state.keptPlacements ?? []).some(r => r.absent[0] === id)) return state;
  const { movedPanels, keptPlacements, ...rest } = state;
  const marks = { ...movedPanels };
  delete marks[id];
  return { ...rest, ...memoryOf(marks, (keptPlacements ?? []).filter(record => record.absent[0] !== id)) } as T;
}

/** SDK Delete ends the ID's lifetime across marks, pending row heights, and every record referencing it. */
export function purgePanelPlacement<T extends PlacementMemory>(state: T, id: string): T {
  const { movedPanels, keptPlacements, pendingRowHeights, ...rest } = state;
  const marks = { ...movedPanels };
  delete marks[id];
  for (const [panel, target] of Object.entries(marks)) if (target === id) marks[panel] = true;
  const kept = (keptPlacements ?? []).filter(record => !panelOrder(record.snapshot).includes(id));
  const pending = { ...pendingRowHeights };
  delete pending[id];
  return { ...rest, ...memoryOf(marks, kept), ...(Object.keys(pending).length ? { pendingRowHeights: pending } : {}) } as T;
}

/** Mark `id` as user-moved and drop any kept branch record whose live subtree was edited by this move. */
export function rememberPlacement<T extends PlacementMemory>(state: T, id: string, anchor?: string): T {
  const { keptPlacements, ...rest } = forgetPlacement(state, id);
  const layout = (state as { layout?: DockNode }).layout;
  const kept = (keptPlacements ?? []).filter(record => {
    const expIds = livePanelIds(record);
    if (expIds.includes(id)) return false;
    if (anchor !== undefined && expIds.includes(anchor)) {
      return record.snapshot.type === 'group' && layout !== undefined && !groupOf(layout, anchor)?.panels.includes(id);
    }
    if (anchor === undefined && layout?.type === 'branch') {
      const expected = expectedStructure(record);
      const flat = expected.type === 'branch' && expected.dir === layout.dir;
      if (!flat && (record.snapshot.type !== 'branch' || record.snapshot.dir !== layout.dir)) return true;
      const expChildren = flat ? expected.children : [expected];
      const expSets = expChildren.map(child => new Set(panelOrder(child)));
      const touchesRootBranch = layout.children.some((_, start) => start + expSets.length <= layout.children.length
        && expSets.every((set, at) => {
          const ids = panelOrder(layout.children[start + at]!);
          return ids.length === set.size && ids.every(panelId => set.has(panelId));
        }));
      if (touchesRootBranch) return false;
    }
    return true;
  });
  return { ...rest, ...memoryOf({ ...rest.movedPanels, [id]: anchor ?? true }, kept) } as T;
}

export function keepAbsentPlacements(memory: PlacementMemory, known: ReadonlySet<string>, layout: DockNode): PlacementMemory {
  const kept = (memory.keptPlacements ?? [])
    .filter(record => !known.has(record.absent[0]))
    .map(record => record.structureChanged || findExpected(layout, expectedStructure(record))
      ? record : { ...record, structureChanged: true as const });
  const retained = new Set(kept.map(record => record.absent[0]));
  const marks = Object.fromEntries(Object.entries(memory.movedPanels ?? {}).filter(([id]) => known.has(id) || retained.has(id)));
  return memoryOf(marks, kept);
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
        // When nested splits collapse to the same scope, the enclosing split owns the slot.
        const expected = expectedStructure(record);
        const sameScope = fresh.findIndex(candidate => sameStructure(expectedStructure(candidate), expected));
        if (sameScope >= 0) fresh.splice(sameScope, 1);
        fresh.push(record);
      }
    }
    return canonicalDockTree(dockBranch(node.dir, reweight(surviving.map(index => weights[index]!)), surviving.map(index => projected[index]!)));
  };

  const layout = walk(tree);
  const newScopes = fresh.map(record => new Set(livePanelIds(record)));
  const retained = (memory.keptPlacements ?? []).flatMap(record => {
    const anchors = livePanelIds(record);
    const gone = anchors.filter(id => !shown.has(id));
    const expected = expectedStructure(record);
    const intact = layout && findExpected(layout, expected);
    if (intact && !record.structureChanged) return [record];
    if (newScopes.some(scope => anchors.some(id => scope.has(id)))) return [];
    if (record.structureChanged || !gone.length || !findExpected(tree, expected)) return [record];
    // An unrelated unmarked sibling can disappear with its own share. A lost recipient or tab
    // neighbour changes the placement itself and the returning panel falls back to a tab.
    const { snapshot, absent: [id], recipient, height } = record;
    if (snapshot.type === 'group' || gone.some(panel => Object.hasOwn(moved, panel) || panel === recipient)) return [record];
    const survivors = new Set(anchors.filter(panel => shown.has(panel)));
    if (!survivors.size) return [];
    survivors.add(id);
    const slots = snapshot.children.flatMap((child, index) => {
      const ids = panelOrder(child).filter(panel => survivors.has(panel));
      return ids.length ? [{ child: normalizeDockTree(child, ids), size: snapshot.sizes[index]! }] : [];
    });
    const trimmedSnapshot = dockBranch(snapshot.dir, reweight(slots.map(slot => slot.size)), slots.map(slot => slot.child));
    const trimmed = makeRecord(trimmedSnapshot, id, recipient, height);
    return trimmed ? [trimmed] : [record];
  });
  return { layout, memory: memoryOf(moved, [...retained, ...fresh]) };
}

export function restorePlacements(tree: DockNode, memory: PlacementMemory, incoming: ReadonlySet<string>) {
  let layout = tree;
  const handled = new Set<string>();
  const failed = new Set<string>();
  const heights = new Map<string, number>();
  const records = memory.keptPlacements ?? [];
  // A newer enclosing slot can reopen a split containing an independent older slot.
  for (const record of [...records].reverse()) {
    const [id] = record.absent;
    if (!incoming.has(id) || handled.has(id)) continue;
    const match = record.structureChanged ? undefined : findExpected(layout, expectedStructure(record));
    if (!match) { failed.add(id); continue; }
    layout = replaceMatch(layout, match, restoreSlot(record, match.node));
    handled.add(id);
    if (record.height !== undefined) heights.set(id, record.height);
  }
  const kept = records.filter(record => !incoming.has(record.absent[0])).slice(-KEPT_PLACEMENT_LIMIT);
  return { layout, handled, failed, heights, memory: memoryOf(memory.movedPanels ?? {}, kept) };
}
