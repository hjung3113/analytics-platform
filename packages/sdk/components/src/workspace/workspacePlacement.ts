import { isRecord } from '@ap/contracts';
import { groupOf, panelOrder } from '../dock/commands';
import { canonicalDockTree, dockBranch, dockGroups, isValidDockTree, type DockNode } from '../dock/schema';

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
  /** Canonical subtree snapshot from just before the first departure (unmarked departures stripped). */
  snapshot: DockNode;
  /** Currently absent marked panel IDs belonging to `snapshot`. Non-empty, distinct. */
  absent: string[];
  /** Explicit width-transfer targets inside `snapshot` for absent members. */
  targets?: Record<string, string>;
  /** Saved px for panels in departed top-level stack rows. */
  heights?: Record<string, number>;
  /** Actual live recipient of each departing child, keyed by its marked panel IDs. */
  recipients?: Record<string, string>;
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
  new Set(memory.keptPlacements?.flatMap(record => record.absent));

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
    if (node.type === 'branch' && Array.isArray(node.children) && node.children.length <= budget.remaining) {
      if (!Array.isArray(node.sizes) || node.sizes.length !== node.children.length || !usableShares(node.sizes)) return false;
      return node.children.every(child => walk(child, depth + 1));
    }
    return false;
  };
  return walk(raw, 0) && ids.length && isValidDockTree(raw, ids) ? canonicalDockTree(raw as DockNode) : undefined;
}

const livePanelIds = ({ snapshot, absent }: KeptPlacement): string[] => {
  const missing = new Set(absent);
  return panelOrder(snapshot).filter(id => !missing.has(id));
};

function makeRecord(snapshot: DockNode, absent: readonly string[], { targets, heights, recipients }: Omit<KeptPlacement, 'snapshot' | 'absent'> = {}): KeptPlacement | undefined {
  const uniqueAbsent = [...new Set(absent.filter(isPanelId))];
  const snapSet = new Set(panelOrder(snapshot));
  if (!uniqueAbsent.length || uniqueAbsent.length >= snapSet.size || uniqueAbsent.some(id => !snapSet.has(id))) return undefined;

  const cleanTargets = targets
    ? Object.fromEntries(Object.entries(targets).filter(([id, target]) => snapSet.has(id) && snapSet.has(target) && id !== target))
    : {};
  const cleanHeights = heights
    ? Object.fromEntries(Object.entries(heights).flatMap(([id, value]) => {
      const px = rowHeight(value);
      return snapSet.has(id) && px !== undefined ? [[id, px] as const] : [];
    }))
    : {};
  const cleanRecipients = Object.fromEntries(uniqueAbsent.flatMap(id => {
    const target = recipients?.[id];
    return target && snapSet.has(target) && id !== target ? [[id, target]] : [];
  }));
  return {
    snapshot, absent: uniqueAbsent,
    ...(Object.keys(cleanRecipients).length ? { recipients: cleanRecipients } : {}),
    ...(Object.keys(cleanTargets).length ? { targets: cleanTargets } : {}),
    ...(Object.keys(cleanHeights).length ? { heights: cleanHeights } : {}),
  };
}

function readRecord(raw: unknown, movedPanels: Readonly<Record<string, string | true>>): KeptPlacement | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.absent) || raw.absent.length === 0 || raw.absent.length > MAX_RECORD_ENTRIES) return undefined;
  const budget = { remaining: MAX_RECORD_ENTRIES };
  const snapshot = readNode(raw.snapshot, budget);
  if (!snapshot) return undefined;
  const absent = raw.absent.filter(isPanelId);
  if (absent.length !== raw.absent.length || !absent.every(id => Object.hasOwn(movedPanels, id))) return undefined;
  const targets = isRecord(raw.targets)
    ? Object.fromEntries(Object.entries(raw.targets).filter((entry): entry is [string, string] => isPanelId(entry[0]) && isPanelId(entry[1])))
    : undefined;
  const heights = isRecord(raw.heights)
    ? Object.fromEntries(Object.entries(raw.heights).flatMap(([id, value]) => {
      const px = rowHeight(value);
      return isPanelId(id) && px !== undefined ? [[id, px] as const] : [];
    }))
    : undefined;
  const recipients = isRecord(raw.recipients) ? raw.recipients : {};
  return makeRecord(snapshot, absent, {
    targets, heights,
    recipients: Object.fromEntries(absent.flatMap(id => isPanelId(recipients[id]) ? [[id, recipients[id]]] : [])),
  });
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

function preserveLiveActive(replacement: DockNode, live: DockNode): DockNode {
  const liveActive = new Map(dockGroups(live).flatMap(group => group.panels.map(id => [id, group.active] as const)));
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'branch') return { ...node, children: node.children.map(walk) };
    const active = node.panels.map(id => liveActive.get(id)).find(id => id !== undefined && node.panels.includes(id));
    return active === undefined ? node : { ...node, active };
  };
  return walk(replacement);
}

function replaceMatch(tree: DockNode, match: LiveMatch, replacement: DockNode): DockNode {
  const withActive = preserveLiveActive(replacement, match.node);
  if (!match.parent) return canonicalDockTree(withActive);
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'group') return node;
    if (node !== match.parent) return { ...node, children: node.children.map(walk) };
    const children = [...node.children];
    const sizes = [...node.sizes];
    const span = match.end - match.start;
    children.splice(match.start, span, withActive);
    sizes.splice(match.start, span, sumOf(node.sizes.slice(match.start, match.end)));
    return canonicalDockTree(dockBranch(node.dir, sizes, children));
  };
  return canonicalDockTree(walk(tree));
}

/** The preceding survivor wins ties. Explicit targets can lead through other departing children. */
function departureRecipients(node: Branch, present: ReadonlySet<number>, moved: Readonly<Record<string, string | true>>): Map<number, number> {
  const childRanks = new Map(node.children.flatMap((child, index) => panelOrder(child).map(id => [id, index] as const)));
  const directTarget = new Map<number, number>();
  const markedDeparting: number[] = [];

  for (let index = 0; index < node.children.length; index++) {
    if (present.has(index)) continue;
    const markedIds = panelOrder(node.children[index]!).filter(id => Object.hasOwn(moved, id));
    if (!markedIds.length) continue;
    markedDeparting.push(index);
    let fallbackTarget: number | undefined;
    for (const id of markedIds) {
      const hint = moved[id];
      const matchIndex = typeof hint === 'string' ? childRanks.get(hint) : undefined;
      if (matchIndex === undefined || matchIndex === index) continue;
      if (present.has(matchIndex)) { directTarget.set(index, matchIndex); fallbackTarget = undefined; break; }
      if (fallbackTarget === undefined) fallbackTarget = matchIndex;
    }
    if (fallbackTarget !== undefined) directTarget.set(index, fallbackTarget);
  }

  const survivors = [...present];
  const nearestSurvivor = (index: number) =>
    survivors.reduce((closest, next) => (Math.abs(index - next) < Math.abs(index - closest) ? next : closest));
  const resolveRecipient = (index: number): number => {
    const visited = new Set<number>();
    let current = index;
    while (!present.has(current) && !visited.has(current)) {
      visited.add(current);
      const next = directTarget.get(current);
      if (next === undefined) break;
      current = next;
    }
    return present.has(current) ? current : nearestSurvivor(current);
  };

  return new Map(markedDeparting.map(index => [index, resolveRecipient(index)]));
}

/**
 * Project a departure: keeps `keep`, transfers the share of each marked departing
 * child in one pass to its resolved recipient (following target chains, else nearest survivor), and reweights unmarked departures.
 */
function projectNode(
  tree: DockNode, keep: ReadonlySet<string>, moved: Readonly<Record<string, string | true>>,
  onTransfer?: (departing: DockNode, recipient: DockNode) => void,
  onTabDeparture?: (departed: string, staying: string) => void,
): DockNode | undefined {
  const walk = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') {
      const staying = node.panels.filter(id => keep.has(id));
      if (onTabDeparture && staying.length < node.panels.length && staying.length) {
        node.panels.filter(id => !keep.has(id)).forEach(id => onTabDeparture(id, staying[0]!));
      }
      return staying.length ? { type: 'group', panels: staying, active: staying.includes(node.active) ? node.active : staying[0]! } : undefined;
    }
    const projected = node.children.map(walk);
    const survivors = projected.flatMap((child, index) => (child ? [index] : []));
    if (!survivors.length) return undefined;

    const transfers = departureRecipients(node, new Set(survivors), moved);
    const added = new Map<number, number>();
    for (const [index, recipient] of transfers) {
      onTransfer?.(node.children[index]!, projected[recipient]!);
      added.set(recipient, (added.get(recipient) ?? 0) + node.sizes[index]!);
    }
    const remaining = projected.flatMap((child, index) => (child ? [{ child, size: node.sizes[index]! + (added.get(index) ?? 0) }] : []));
    return canonicalDockTree(dockBranch(node.dir, reweight(remaining.map(item => item.size)), remaining.map(item => item.child)));
  };
  return walk(tree);
}

/** The live shape is the snapshot with absent members removed. No observed shares need to be stored. */
function expectedStructure(record: KeptPlacement): DockNode {
  return projectNode(record.snapshot, new Set(livePanelIds(record)), {})!;
}

/** Distribute a budget proportionally, fixing undersized children at the engine floor before rescaling. */
function allocateShares(weights: readonly number[], budget: number): number[] {
  const shares = reweight(weights, budget);
  const fixed = new Set<number>();
  let remaining = budget;
  let total = sumOf(weights);
  while (true) {
    const undersized = shares.flatMap((share, index) => share < MIN_REPLAY_SHARE && !fixed.has(index) ? [index] : []);
    if (!undersized.length) return shares;
    for (const index of undersized) {
      fixed.add(index);
      shares[index] = MIN_REPLAY_SHARE;
      remaining -= MIN_REPLAY_SHARE;
      total -= weights[index]!;
    }
    for (let index = 0; index < shares.length; index++) {
      if (!fixed.has(index)) shares[index] = weights[index]! * remaining / total;
    }
  }
}

/**
 * Debit the recipient down to its minimum, then distribute any shortfall by current size.
 * When the other donors reach their minima, the remaining shortfall is returned.
 */
function takeBackShare(sizes: number[], floors: readonly number[], recipient: number, share: number, donors: readonly number[]): number {
  if (recipient >= 0) {
    const taken = Math.min(share, Math.max(0, sizes[recipient]! - floors[recipient]!));
    sizes[recipient] = sizes[recipient]! - taken;
    share -= taken;
  }
  let available = donors.filter(index => index !== recipient && sizes[index]! > floors[index]!);
  while (share > Number.EPSILON && available.length) {
    const total = sumOf(available.map(index => sizes[index]!));
    const constrained = available.filter(index => sizes[index]! * share / total >= sizes[index]! - floors[index]!);
    if (!constrained.length) {
      for (const index of available) sizes[index] = sizes[index]! - sizes[index]! * share / total;
      return 0;
    }
    for (const index of constrained) {
      share -= sizes[index]! - floors[index]!;
      sizes[index] = floors[index]!;
    }
    available = available.filter(index => !constrained.includes(index));
  }
  return Math.max(0, share);
}

/** Restore one panel, passing current shares through unchanged splits and reopening its missing ancestors. */
function restoreShares(
  record: KeptPlacement, live: DockNode, stillAbsent: ReadonlySet<string>, recipients: Record<string, string>,
): DockNode {
  const liveIds = new Set(panelOrder(live));
  const marks = Object.fromEntries<string | true>(record.absent.map(id => [id, record.targets?.[id] ?? true]));
  const restore = (node: DockNode, current?: DockNode): DockNode | undefined => {
    if (node.type === 'group') {
      const panels = node.panels.filter(id => !stillAbsent.has(id));
      return panels.length ? { ...node, panels, active: panels.includes(node.active) ? node.active : panels[0]! } : undefined;
    }
    const members = node.children.map(panelOrder);
    const included = members.flatMap((ids, index) => ids.some(id => !stillAbsent.has(id)) ? [index] : []);
    if (!included.length) return undefined;
    if (!current) {
      const visible = new Set(included.flatMap(index => members[index]!.filter(id => !stillAbsent.has(id))));
      // Reopening part of a subtree projects its own recorded shares. Remember where
      // its still-absent children's shares landed, just as on a real departure.
      return projectNode(node, visible, marks, (gone, recipient) => {
        const anchor = panelOrder(recipient)[0]!;
        for (const id of panelOrder(gone)) recipients[id] = anchor;
      });
    }
    if (included.length === 1) return restore(node.children[included[0]!]!, current);

    const present = new Set(included.filter(index => members[index]!.some(id => liveIds.has(id))));
    const sizes = node.sizes.map(() => 0);
    let cursor = 0;
    const restored = included.map(index => {
      const child = node.children[index]!;
      if (!present.has(index)) return restore(child)!;
      if (present.size === 1 || current.type === 'group') {
        sizes[index] = 100;
        return restore(child, current)!;
      }

      const liveCount = members[index]!.filter(id => liveIds.has(id)).length;
      const start = cursor;
      let count = 0;
      while (count < liveCount) count += panelOrder(current.children[cursor++]!).length;
      const weights = current.sizes.slice(start, cursor);
      sizes[index] = sumOf(weights);
      const section = cursor === start + 1
        ? current.children[start]!
        : dockBranch(current.dir, reweight(weights), current.children.slice(start, cursor));
      return restore(child, section)!;
    });

    const returning = included.find(index => !present.has(index));
    if (returning !== undefined) {
      const known = present.size === 1 ? [...present][0] : [...present].find(index =>
        members[returning]!.some(id => members[index]!.includes(recipients[id] ?? '')));
      const recipient = known ?? departureRecipients(node, present, marks).get(returning) ?? -1;
      const floors = sizes.map(() => MIN_REPLAY_SHARE);
      const recorded = node.sizes.some(value => value < MIN_REPLAY_SHARE) ? allocateShares(node.sizes, 100) : node.sizes;
      const desired = recorded[returning]!;
      const missing = takeBackShare(sizes, floors, recipient, desired, [...present]);
      sizes[returning] = Math.max(MIN_REPLAY_SHARE, desired - missing);
    }
    return dockBranch(node.dir, included.map(index => sizes[index]!), restored);
  };
  return canonicalDockTree(restore(record.snapshot, live)!);
}

/** Resolve width-transfer target hints against `node` before unmarked departures are stripped, mapping onto surviving snapshot panels. */
function resolveTargets(node: DockNode, keepInSnap: ReadonlySet<string>, departingIds: ReadonlySet<string>, moved: Readonly<Record<string, string | true>>): Record<string, string> {
  const targets: Record<string, string> = {};
  const walk = (current: DockNode) => {
    if (current.type === 'group') return;
    const childIds = current.children.map(panelOrder);
    const childSnapIds = childIds.map(ids => ids.filter(id => keepInSnap.has(id)));
    const childRanks = new Map(childIds.flatMap((ids, index) => ids.map(id => [id, index] as const)));
    current.children.forEach((child, index) => {
      for (const id of childIds[index]!) {
        const hint = departingIds.has(id) ? moved[id] : undefined;
        const targetIndex = typeof hint === 'string' ? childRanks.get(hint) : undefined;
        const candidates = targetIndex !== undefined && targetIndex !== index ? childSnapIds[targetIndex]! : [];
        if (candidates.length) targets[id] = candidates.includes(hint as string) ? (hint as string) : candidates[0]!;
      }
      walk(child);
    });
  };
  walk(node);
  return targets;
}

function collectHeights(existing: Record<string, number> | undefined, ids: readonly string[], heights: ReadonlyMap<string, unknown>): Record<string, number> | undefined {
  const merged: Record<string, number> = { ...existing };
  for (const id of ids) {
    const px = rowHeight(heights.get(id));
    if (px !== undefined) merged[id] = px;
  }
  return Object.keys(merged).length ? merged : undefined;
}

/** A new user edit supersedes that panel's old placement. */
export function forgetPlacement<T extends PlacementMemory>(state: T, id: string): T {
  if (!Object.hasOwn(state.movedPanels ?? {}, id) && !(state.keptPlacements ?? []).some(r => r.absent.includes(id))) return state;
  const { movedPanels, keptPlacements, ...rest } = state;
  const marks = { ...movedPanels };
  delete marks[id];
  return { ...rest, ...memoryOf(marks, (keptPlacements ?? []).filter(record => !record.absent.includes(id))) } as T;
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

export function keepAbsentPlacements(memory: PlacementMemory, known: ReadonlySet<string>): PlacementMemory {
  const kept = (memory.keptPlacements ?? []).filter(record => record.absent.some(id => !known.has(id)));
  const retained = new Set(kept.flatMap(record => record.absent));
  const marks = Object.fromEntries(Object.entries(memory.movedPanels ?? {}).filter(([id]) => known.has(id) || retained.has(id)));
  return memoryOf(marks, kept);
}

/**
 * Project the old tree onto this stage in one pass and update kept branch records:
 * - valid branch records with marked departures extend in place (keeping snapshot and age);
 * - invalid/edited branch records are dropped and replaced from the current live branch;
 * - one branch always has at most one record.
 */
export function captureDepartures(
  tree: DockNode,
  shown: ReadonlySet<string>,
  memory: PlacementMemory,
  heights: ReadonlyMap<string, unknown>,
) {
  const transfers = new Map<string, string>();
  const tabSuccessors = new Map<string, string>();
  const moved = memory.movedPanels ?? {};
  const layout = projectNode(tree, shown, moved, (source, destination) => {
    const panels = panelOrder(source);
    const recipient = panelOrder(destination)[0]!;
    for (const id of panels) transfers.set(id, recipient);
  }, (id, successor) => tabSuccessors.set(id, successor));
  const working: Array<KeptPlacement | undefined> = (memory.keptPlacements ?? []).map(record => {
    if (!record.recipients) return record;
    const recipients = Object.fromEntries(Object.entries(record.recipients).map(([id, previous]) =>
      [id, transfers.get(previous) ?? tabSuccessors.get(previous) ?? previous]));
    return { ...record, recipients };
  });
  const extendedOriginals = new Map<KeptPlacement, DockNode>();
  const createdThisWalk = new Set<KeptPlacement>();
  const captured = new Set<string>();

  // Phase 1: validate existing records whose expected subtree has departing panels.
  for (let index = 0; index < working.length; index++) {
    const record = working[index];
    if (!record) continue;
    const expIds = livePanelIds(record);
    const departingInR = expIds.filter(id => !shown.has(id));
    if (!departingInR.length) continue;

    const expected = expectedStructure(record);
    const match = findExpected(tree, expected);
    if (!match) { working[index] = undefined; continue; }
    if (!expIds.some(id => shown.has(id))) continue; // Ancestor branch absorbs this record in Phase 2.

    const unmarkedDeparting = departingInR.filter(id => !Object.hasOwn(moved, id));
    const markedDeparting = departingInR.filter(id => Object.hasOwn(moved, id));
    if (unmarkedDeparting.length > 0) {
      const unmarkedSet = new Set(unmarkedDeparting);
      const absentSet = new Set(record.absent);
      const safeToStrip = markedDeparting.length === 0
        && !Object.values(record.targets ?? {}).some(target => unmarkedSet.has(target))
        && !dockGroups(record.snapshot).some(group => group.panels.some(id => unmarkedSet.has(id)) && group.panels.some(id => absentSet.has(id)));
      const strippedSnap = safeToStrip ? projectNode(record.snapshot, new Set(panelOrder(record.snapshot).filter(id => !unmarkedSet.has(id))), {}) : undefined;
      const stripped = strippedSnap ? makeRecord(strippedSnap, record.absent, record) : undefined;
      working[index] = stripped;
      if (stripped) extendedOriginals.set(stripped, expected);
      continue;
    }

    const extraTargets = resolveTargets(match.node, new Set(expIds), new Set(markedDeparting), moved);
    const extended = makeRecord(record.snapshot, [...record.absent, ...markedDeparting], {
      ...record, targets: { ...extraTargets, ...record.targets },
      heights: collectHeights(record.heights, markedDeparting, heights),
    });
    working[index] = extended;
    if (extended) {
      extendedOriginals.set(extended, expected);
      markedDeparting.forEach(id => captured.add(id));
    }
  }

  // Phase 2: bottom-up capture of remaining fresh marked departures.
  const walk = (node: DockNode): boolean => {
    if (node.type === 'group') {
      const staying = node.panels.filter(id => shown.has(id));
      if (!staying.length) return false;
      const fresh = node.panels.filter(id => !shown.has(id) && Object.hasOwn(moved, id) && !captured.has(id));
      if (!fresh.length) return true;
      const nodeIds = new Set(node.panels);
      working.forEach((existing, index) => { if (existing && livePanelIds(existing).some(id => nodeIds.has(id))) working[index] = undefined; });
      const snapPanels = node.panels.filter(id => staying.includes(id) || fresh.includes(id));
      const snap: DockNode = { type: 'group', panels: snapPanels, active: snapPanels.includes(node.active) ? node.active : snapPanels[0]! };
      const created = makeRecord(snap, fresh);
      if (created) { working.push(created); createdThisWalk.add(created); }
      fresh.forEach(id => captured.add(id));
      return true;
    }

    const survived = node.children.map(walk);
    if (!survived.some(Boolean)) return false;

    const freshMarked = node.children.flatMap((child, index) =>
      (survived[index] ? [] : panelOrder(child).filter(id => Object.hasOwn(moved, id) && !captured.has(id))));
    if (!freshMarked.length) return true;

    const nodeIds = new Set(panelOrder(node));
    const keepInSnap = new Set([...panelOrder(node).filter(id => shown.has(id)), ...freshMarked]);
    let snap = projectNode(node, keepInSnap, moved);
    if (!snap) return true;

    const freshTargets = resolveTargets(node, keepInSnap, new Set(freshMarked), moved);
    const absorbedIndices: number[] = [];
    const absorbedRecords: KeptPlacement[] = [];

    for (let index = 0; index < working.length; index++) {
      const existing = working[index];
      if (!existing) continue;
      const expected = expectedStructure(existing);
      const lookupExpected = extendedOriginals.get(existing) ?? expected;
      const expIds = panelOrder(lookupExpected);
      if (!expIds.some(id => nodeIds.has(id))) continue;

      const allInNode = expIds.every(id => nodeIds.has(id));
      const fromThisWalk = createdThisWalk.has(existing);
      const matchInNode = !fromThisWalk && allInNode ? findExpected(node, lookupExpected) : undefined;
      const hasUnmarkedDep = !fromThisWalk && !extendedOriginals.has(existing) && expIds.some(id => !shown.has(id) && !Object.hasOwn(moved, id));
      const matchInSnap = (fromThisWalk ? allInNode : (matchInNode !== undefined && !hasUnmarkedDep))
        ? findExpected(snap, expected) : undefined;

      if (matchInSnap) {
        snap = replaceMatch(snap, matchInSnap, existing.snapshot);
        absorbedIndices.push(index);
        absorbedRecords.push(existing);
      } else {
        working[index] = undefined;
      }
    }

    const mergedTargets = Object.assign({}, freshTargets, ...absorbedRecords.map(record => record.targets));
    const absorbedHeights = absorbedRecords.reduce<Record<string, number> | undefined>((acc, record) => (record.heights ? { ...acc, ...record.heights } : acc), undefined);
    const created = makeRecord(snap, [...absorbedRecords.flatMap(record => record.absent), ...freshMarked], {
      targets: mergedTargets, heights: collectHeights(absorbedHeights, freshMarked, heights),
      recipients: Object.assign({}, ...absorbedRecords.map(record => record.recipients)),
    });
    if (created) {
      createdThisWalk.add(created);
      if (absorbedIndices.length) {
        working[absorbedIndices[0]!] = created;
        absorbedIndices.slice(1).forEach(idx => { working[idx] = undefined; });
      } else {
        working.push(created);
      }
    }
    freshMarked.forEach(id => captured.add(id));
    return true;
  };

  walk(tree);
  const treeIds = new Set(panelOrder(tree));
  const records = working.filter((record): record is KeptPlacement => {
    if (!record) return false;
    const expIds = livePanelIds(record);
    return !(expIds.some(id => treeIds.has(id)) && !expIds.some(id => shown.has(id)));
  });
  const updated = records.map(record => {
    const recipients = Object.fromEntries(record.absent.flatMap(id => {
      const previous = record.recipients?.[id];
      const recipient = transfers.get(id) ?? previous;
      return recipient ? [[id, recipient]] : [];
    }));
    return makeRecord(record.snapshot, record.absent, { ...record, recipients })!;
  });
  return { layout, memory: memoryOf(moved, updated) };
}

function replayPass(tree: DockNode, records: readonly KeptPlacement[], incoming: ReadonlySet<string>) {
  let layout = tree;
  const handled = new Set<string>();
  const failed = new Set<string>();
  const heights = new Map<string, number>();
  const pending = records.map((record, index) => ({ record, index, done: false })).reverse();
  const surviving: { index: number; record: KeptPlacement; returned: boolean }[] = [];

  // Fixed-point pass applies all valid returning records in one transition regardless of arrival or record order.
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const item of pending) {
      if (item.done) continue;
      const { record } = item;
      const returning = record.absent.filter(id => incoming.has(id));
      if (!returning.length || returning.some(id => handled.has(id))) continue;
      const match = findExpected(layout, expectedStructure(record));
      if (!match) continue;

      // Replay the newest departure first. Same-transition departures were captured
      // in tree order, so reversing that order also breaks ties consistently.
      const stillAbsent = new Set(record.absent);
      const recipients = { ...record.recipients };
      let restored = match.node;
      for (const id of returning.reverse()) {
        const step = { ...record, absent: [...stillAbsent] };
        stillAbsent.delete(id);
        restored = restoreShares(step, restored, stillAbsent, recipients);
        handled.add(id);
        const px = record.heights?.[id];
        if (typeof px === 'number') heights.set(id, px);
      }
      layout = replaceMatch(layout, match, restored);
      if (stillAbsent.size) {
        const updated = makeRecord(record.snapshot, [...stillAbsent], { ...record, recipients });
        if (updated) surviving.push({ index: item.index, record: updated, returned: true });
      }
      item.done = true;
      progressed = true;
    }
  }

  for (const item of pending) {
    if (item.done) continue;
    const returning = item.record.absent.filter(id => incoming.has(id));
    if (returning.length) returning.forEach(id => { if (!handled.has(id)) failed.add(id); });
    else surviving.push({ index: item.index, record: item.record, returned: false });
  }

  surviving.sort((a, b) => a.index - b.index);
  return { layout, handled, failed, heights, surviving };
}

export function restorePlacements(tree: DockNode, memory: PlacementMemory, incoming: ReadonlySet<string>) {
  const replay = replayPass(tree, memory.keptPlacements ?? [], incoming);
  let kept = replay.surviving;
  if (kept.length > KEPT_PLACEMENT_LIMIT) {
    let drop = kept.length - KEPT_PLACEMENT_LIMIT;
    const withoutOldest = kept.filter(entry => {
      if (drop > 0 && !entry.returned) { drop -= 1; return false; }
      return true;
    });
    kept = drop > 0 ? withoutOldest.slice(drop) : withoutOldest;
  }
  return {
    layout: replay.layout,
    handled: replay.handled,
    failed: replay.failed,
    heights: replay.heights,
    memory: memoryOf(memory.movedPanels ?? {}, kept.map(({ record }) => record)),
  };
}
