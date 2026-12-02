import { isRecord } from '@ap/contracts';
import { groupOf, panelOrder } from '../dock/commands';
import { ENGINE_RESIZE_FLOOR, ENGINE_SHARE_STEP } from '../dock/engineModel';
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
/**
 * Share comparison tolerance derived from `engineModel`'s `roundShares` step (`ENGINE_SHARE_STEP = 0.01`) and
 * `DockEngine`'s `ENGINE_RESIZE_FLOOR` (`0.05`): absorbs engine rounding and integer-px drift while rejecting
 * every real user sash resize (`>= 0.05`).
 */
export const SHARE_TOLERANCE = ENGINE_RESIZE_FLOOR - ENGINE_SHARE_STEP;

type Branch = Extract<DockNode, { type: 'branch' }>;
type LiveMatch = { parent: Branch | undefined; start: number; end: number; node: DockNode };

export type KeptPlacement = {
  /** Canonical subtree snapshot from just before the first departure (unmarked departures stripped). */
  snapshot: DockNode;
  /** Observed canonical live subtree after the latest capture or partial replay on this record. */
  expected: DockNode;
  /** Currently absent marked panel IDs belonging to `snapshot`. Non-empty, distinct. */
  absent: string[];
  /** Explicit width-transfer targets inside `snapshot` for absent members. */
  targets?: Record<string, string>;
  /** Saved stack row px for lone top-level row panels in `snapshot`. */
  heights?: Record<string, number>;
};

export type PlacementMemory = {
  /** A dock edit marked this panel. A string names the group it split from or joined. */
  movedPanels?: Record<string, string | true>;
  /** Oldest first, at most 16 records, at most one per branch. */
  keptPlacements?: KeptPlacement[];
  /** A returned lone stack row keeps its saved px until row measurement commits them. */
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
  || (memory.keptPlacements ?? []).some(record => panelOrder(record.expected).some(id => named.has(id) && !shown.has(id)));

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

function makeRecord(snapshot: DockNode, expected: DockNode, absent: readonly string[], targets?: Record<string, string>, heights?: Record<string, number>): KeptPlacement | undefined {
  const uniqueAbsent = [...new Set(absent.filter(isPanelId))];
  if (!uniqueAbsent.length || uniqueAbsent.length > MAX_RECORD_ENTRIES) return undefined;
  const snapIds = panelOrder(snapshot);
  const expIds = panelOrder(expected);
  if (expIds.length + uniqueAbsent.length !== snapIds.length) return undefined;
  const snapSet = new Set(snapIds);
  const expSet = new Set(expIds);
  if (expSet.size !== expIds.length || uniqueAbsent.some(id => !snapSet.has(id) || expSet.has(id))) return undefined;

  const cleanTargets = targets
    ? Object.fromEntries(Object.entries(targets).filter(([id, target]) => snapSet.has(id) && snapSet.has(target) && id !== target))
    : {};
  const cleanHeights = heights
    ? Object.fromEntries(Object.entries(heights).flatMap(([id, value]) => {
      const px = rowHeight(value);
      return snapSet.has(id) && px !== undefined ? [[id, px] as const] : [];
    }))
    : {};
  return {
    snapshot, expected, absent: uniqueAbsent,
    ...(Object.keys(cleanTargets).length ? { targets: cleanTargets } : {}),
    ...(Object.keys(cleanHeights).length ? { heights: cleanHeights } : {}),
  };
}

function readRecord(raw: unknown, movedPanels: Readonly<Record<string, string | true>>): KeptPlacement | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.absent) || raw.absent.length === 0 || raw.absent.length > MAX_RECORD_ENTRIES) return undefined;
  const budget = { remaining: MAX_RECORD_ENTRIES };
  const snapshot = readNode(raw.snapshot, budget);
  const expected = readNode(raw.expected, budget);
  if (!snapshot || !expected) return undefined;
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
  return makeRecord(snapshot, expected, absent, targets, heights);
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

/** The single validity comparison shared by capture and replay: structure, order, tab groups, and shares within `SHARE_TOLERANCE`. */
function sameDockNode(a: DockNode, b: DockNode): boolean {
  if (a.type === 'group' || b.type === 'group') {
    return a.type === 'group' && b.type === 'group'
      && a.panels.length === b.panels.length && a.panels.every((id, index) => id === b.panels[index]);
  }
  return a.dir === b.dir && a.children.length === b.children.length
    && a.sizes.every((size, index) => Math.abs(size - b.sizes[index]!) <= SHARE_TOLERANCE)
    && a.children.every((child, index) => sameDockNode(child, b.children[index]!));
}

/** Locate `expected` in `tree` as an exact node or a contiguous flattened slice of a same-direction branch. */
function findExpected(tree: DockNode, expected: DockNode): LiveMatch | undefined {
  let found: LiveMatch | undefined;
  const walk = (node: DockNode, parent: Branch | undefined, index: number) => {
    if (found) return;
    if (sameDockNode(node, expected)) { found = { parent, start: index, end: index + 1, node }; return; }
    if (node.type === 'group') return;
    if (expected.type === 'branch' && node.dir === expected.dir && expected.children.length < node.children.length) {
      for (let start = 0; start <= node.children.length - expected.children.length; start++) {
        const end = start + expected.children.length;
        const slice = node.children.slice(start, end);
        const sliceSizes = reweight(node.sizes.slice(start, end));
        if (sliceSizes.every((size, at) => Math.abs(size - expected.sizes[at]!) <= SHARE_TOLERANCE)
          && slice.every((child, at) => sameDockNode(child, expected.children[at]!))) {
          found = { parent: node, start, end, node: dockBranch(node.dir, sliceSizes, slice) };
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

/**
 * The one removal function shared by capture and replay: keeps `keep`, transfers the share of each marked departing
 * child in one pass to its resolved recipient (following target chains, else nearest survivor), and reweights unmarked departures.
 */
function projectNode(tree: DockNode, keep: ReadonlySet<string>, moved: Readonly<Record<string, string | true>>): DockNode | undefined {
  const walk = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') {
      const staying = node.panels.filter(id => keep.has(id));
      return staying.length ? { type: 'group', panels: staying, active: staying.includes(node.active) ? node.active : staying[0]! } : undefined;
    }
    const projected = node.children.map(walk);
    const survivors = projected.flatMap((child, index) => (child ? [index] : []));
    if (!survivors.length) return undefined;

    const childRanks = new Map(node.children.flatMap((child, index) => panelOrder(child).map(id => [id, index] as const)));
    const directTarget = new Map<number, number>();
    const markedDeparting: number[] = [];

    for (let index = 0; index < node.children.length; index++) {
      if (projected[index]) continue;
      const markedIds = panelOrder(node.children[index]!).filter(id => Object.hasOwn(moved, id));
      if (!markedIds.length) continue;
      markedDeparting.push(index);
      let fallbackTarget: number | undefined;
      for (const id of markedIds) {
        const hint = moved[id];
        const matchIndex = typeof hint === 'string' ? childRanks.get(hint) : undefined;
        if (matchIndex === undefined || matchIndex === index) continue;
        if (projected[matchIndex]) { directTarget.set(index, matchIndex); fallbackTarget = undefined; break; }
        if (fallbackTarget === undefined) fallbackTarget = matchIndex;
      }
      if (fallbackTarget !== undefined) directTarget.set(index, fallbackTarget);
    }

    const nearestSurvivor = (index: number) =>
      survivors.reduce((closest, next) => (Math.abs(index - next) < Math.abs(index - closest) ? next : closest));
    const resolveRecipient = (index: number): number => {
      const visited = new Set<number>();
      let current = index;
      while (!projected[current] && !visited.has(current)) {
        visited.add(current);
        const next = directTarget.get(current);
        if (next === undefined) break;
        current = next;
      }
      return projected[current] ? current : nearestSurvivor(current);
    };

    const added = new Map<number, number>();
    for (const index of markedDeparting) {
      const recipient = resolveRecipient(index);
      added.set(recipient, (added.get(recipient) ?? 0) + node.sizes[index]!);
    }
    const remaining = projected.flatMap((child, index) => (child ? [{ child, size: node.sizes[index]! + (added.get(index) ?? 0) }] : []));
    return canonicalDockTree(dockBranch(node.dir, reweight(remaining.map(item => item.size)), remaining.map(item => item.child)));
  };
  return walk(tree);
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
    const expIds = panelOrder(record.expected);
    if (expIds.includes(id)) return false;
    if (anchor !== undefined && expIds.includes(anchor)) {
      return record.snapshot.type === 'group' && layout !== undefined && !groupOf(layout, anchor)?.panels.includes(id);
    }
    if (anchor === undefined && layout?.type === 'branch'
      && ((record.snapshot.type === 'branch' && record.snapshot.dir === layout.dir)
        || (record.expected.type === 'branch' && record.expected.dir === layout.dir))) {
      const expChildren = record.expected.type === 'branch' && record.expected.dir === layout.dir ? record.expected.children : [record.expected];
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
 * In stack mode, `withRowShares` projects row px onto root-column `layout.sizes`. Keep any root-column (or contiguous
 * root-column slice) record's `expected` aligned with that projection so the next stage read sees the real stack shares.
 */
export function syncStackExpected<T extends PlacementMemory & { layout: DockNode }>(state: T, preRowLayout: DockNode): T {
  const records = state.keptPlacements;
  if (!records?.length || preRowLayout === state.layout
    || preRowLayout.type !== 'branch' || preRowLayout.dir !== 'column'
    || state.layout.type !== 'branch' || state.layout.dir !== 'column'
    || preRowLayout.children.length !== state.layout.children.length) return state;
  const root = state.layout;
  let changed = false;
  const next = records.map(record => {
    const { expected } = record;
    if (expected.type !== 'branch' || expected.dir !== 'column') return record;
    const len = expected.children.length;
    if (len > preRowLayout.children.length) return record;
    for (let start = 0; start <= preRowLayout.children.length - len; start++) {
      const end = start + len;
      const preSliceSizes = len === preRowLayout.children.length ? preRowLayout.sizes : reweight(preRowLayout.sizes.slice(start, end));
      const matched = preSliceSizes.every((size, at) => Math.abs(size - expected.sizes[at]!) <= SHARE_TOLERANCE)
        && preRowLayout.children.slice(start, end).every((child, at) => sameDockNode(child, expected.children[at]!));
      if (!matched) continue;
      const updatedExpected: DockNode = len === root.children.length
        ? root
        : dockBranch('column', reweight(root.sizes.slice(start, end)), root.children.slice(start, end));
      if (sameDockNode(expected, updatedExpected)) return record;
      changed = true;
      return { ...record, expected: updatedExpected };
    }
    return record;
  });
  return changed ? { ...state, keptPlacements: next } : state;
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
): { layout: DockNode | undefined; memory: PlacementMemory } {
  const moved = memory.movedPanels ?? {};
  const working: Array<KeptPlacement | undefined> = [...(memory.keptPlacements ?? [])];
  const extendedOriginals = new Map<KeptPlacement, DockNode>();
  const createdThisWalk = new Set<KeptPlacement>();
  const captured = new Set<string>();

  // Phase 1: validate existing records whose expected subtree has departing panels.
  for (let index = 0; index < working.length; index++) {
    const record = working[index];
    if (!record) continue;
    const expIds = panelOrder(record.expected);
    const departingInR = expIds.filter(id => !shown.has(id));
    if (!departingInR.length) continue;

    const match = findExpected(tree, record.expected);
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
      const strippedExp = safeToStrip ? projectNode(match.node, shown, {}) : undefined;
      const stripped = strippedSnap && strippedExp ? makeRecord(strippedSnap, strippedExp, record.absent, record.targets, record.heights) : undefined;
      working[index] = stripped;
      if (stripped) extendedOriginals.set(stripped, record.expected);
      continue;
    }

    const projected = projectNode(match.node, shown, moved);
    const extraTargets = projected ? resolveTargets(match.node, new Set(panelOrder(match.node)), new Set(markedDeparting), moved) : undefined;
    const extended = projected
      ? makeRecord(record.snapshot, projected, [...record.absent, ...markedDeparting], { ...extraTargets, ...record.targets }, collectHeights(record.heights, markedDeparting, heights))
      : undefined;
    working[index] = extended;
    if (extended) {
      extendedOriginals.set(extended, record.expected);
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
      working.forEach((existing, index) => { if (existing && panelOrder(existing.expected).some(id => nodeIds.has(id))) working[index] = undefined; });
      const snapPanels = node.panels.filter(id => staying.includes(id) || fresh.includes(id));
      const snap: DockNode = { type: 'group', panels: snapPanels, active: snapPanels.includes(node.active) ? node.active : snapPanels[0]! };
      const projected: DockNode = { type: 'group', panels: staying, active: staying.includes(node.active) ? node.active : staying[0]! };
      const created = makeRecord(snap, projected, fresh);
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
    const projected = projectNode(node, shown, moved);
    if (!snap || !projected) return true;

    const freshTargets = resolveTargets(node, keepInSnap, new Set(freshMarked), moved);
    const absorbedIndices: number[] = [];
    const absorbedRecords: KeptPlacement[] = [];

    for (let index = 0; index < working.length; index++) {
      const existing = working[index];
      if (!existing) continue;
      const lookupExpected = extendedOriginals.get(existing) ?? existing.expected;
      const expIds = panelOrder(lookupExpected);
      if (!expIds.some(id => nodeIds.has(id))) continue;

      const allInNode = expIds.every(id => nodeIds.has(id));
      const fromThisWalk = createdThisWalk.has(existing);
      const matchInNode = !fromThisWalk && allInNode ? findExpected(node, lookupExpected) : undefined;
      const hasOtherSurvivor = matchInNode !== undefined
        && survived.some((ok, childIdx) => ok && (childIdx < matchInNode.start || childIdx >= matchInNode.end));
      const freshTargetsMatch = freshMarked.some(id => {
        const hint = moved[id];
        return hint === true || expIds.includes(hint as string);
      });
      const isSameDirDirectChild = matchInNode?.parent === node
        && existing.snapshot.type === 'branch'
        && existing.snapshot.dir === node.dir
        && !hasOtherSurvivor
        && freshTargetsMatch;
      const hasUnmarkedDep = !fromThisWalk && !extendedOriginals.has(existing) && expIds.some(id => !shown.has(id) && !Object.hasOwn(moved, id));
      const matchInSnap = (fromThisWalk ? allInNode : (matchInNode !== undefined && !isSameDirDirectChild && !hasUnmarkedDep))
        ? findExpected(snap, existing.expected) : undefined;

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
    const created = makeRecord(snap, projected, [...absorbedRecords.flatMap(record => record.absent), ...freshMarked], mergedTargets, collectHeights(absorbedHeights, freshMarked, heights));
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
    const expIds = panelOrder(record.expected);
    return !(expIds.some(id => treeIds.has(id)) && !expIds.some(id => shown.has(id)));
  });
  return { layout: projectNode(tree, shown, moved), memory: memoryOf(moved, records) };
}

function replayPass(tree: DockNode, records: readonly KeptPlacement[], incoming: ReadonlySet<string>) {
  let layout = tree;
  const handled = new Set<string>();
  const failed = new Set<string>();
  const heights = new Map<string, number>();
  const pending = records.map((record, index) => ({ record, index, done: false }));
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
      const match = findExpected(layout, record.expected);
      if (!match) continue;

      const stillAbsent = record.absent.filter(id => !incoming.has(id));
      const keep = new Set(panelOrder(record.snapshot).filter(id => !stillAbsent.includes(id)));
      const replayTargets = Object.fromEntries(stillAbsent.map(id => [id, record.targets?.[id] ?? true] as const));
      const restored = projectNode(record.snapshot, keep, replayTargets);
      if (!restored) continue;

      layout = replaceMatch(layout, match, restored);
      returning.forEach(id => { handled.add(id); const px = record.heights?.[id]; if (px !== undefined) heights.set(id, px); });
      if (stillAbsent.length) {
        const updated = makeRecord(record.snapshot, restored, stillAbsent, record.targets, record.heights);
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
