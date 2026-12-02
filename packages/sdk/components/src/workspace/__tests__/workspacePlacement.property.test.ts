import { afterAll, describe, expect, it } from 'vitest';
import { activatePanel, addPanel, addSplitBefore, groupOf, movePanel, panelOrder, removePanel, resizeBoundary, type DockDropPosition, type DockEdge } from '../../dock/commands';
import { fromEngineLayout, keepStoredSizes, toEngineLayout } from '../../dock/engineModel';
import { canonicalDockTree, dockBranch, dockGroups, isValidDockTree, type DockNode } from '../../dock/schema';
import { NEW_ROW_HEIGHT, ROW_MIN_HEIGHT, topLevelRows, withRowShares } from '../workspaceRows';
import { applyPreset, changeMode, hidePanel, measureWorkspaceRows, purgePanelPlacement, rememberPlacement, resetLayout, sameWorkspaceState, settleRows, updateWorkspacePanels, withAdjustedRowHeights, withRows, type RowEnv, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

type Branch = Extract<DockNode, { type: 'branch' }>;
type Reader = (state: WorkspaceState, spec: WorkspaceSpec) => WorkspaceState;

const PRIMARY = 'trend';
const KEPT_LIMIT = 16;
const RATIO_TOLERANCE = 1e-6;
const SHARE_SUM_TOLERANCE = 0.01;
const MAX_NESTING_DEPTH = 3;
const POSITIONS: readonly DockDropPosition[] = ['left', 'right', 'top', 'bottom', 'center'];

const leaf = (...panels: string[]): DockNode => ({ type: 'group', panels, active: panels[0]! });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir, sizes, children });
const row = (sizes: number[], ...children: DockNode[]) => branch('row', sizes, ...children);
const column = (sizes: number[], ...children: DockNode[]) => branch('column', sizes, ...children);

const stage = (...panelIds: string[]): WorkspaceSpec => ({
  panelIds,
  primaryId: PRIMARY,
  initialMode: 'fit',
  initialPreset: 'base',
  presets: [{ id: 'base', layout: { type: 'group', panels: [PRIMARY] } }],
});

const saved = (layout: DockNode, movedPanels?: Record<string, true | string>): WorkspaceState => ({
  v: 1,
  preset: 'base',
  layout,
  hidden: [],
  ...(movedPanels ? { movedPanels } : {}),
});

const readLive: Reader = (state, spec) => updateWorkspacePanels(state, spec, []);
const readUrl: Reader = (state, spec) => {
  let wire: string | null = null;
  const storage = { getItem: () => wire, setItem: (_key: string, value: string) => { wire = value; } };
  writeWorkspaceState('workspace', state, storage);
  return readWorkspaceState('workspace', spec, storage)!;
};

const readers = [
  ['live', readLive],
  ['URL', readUrl],
] as const;

const groupsOf = (node: DockNode): string[][] => dockGroups(node).map(group => group.panels);

/** Deterministic 32-bit PRNG (Mulberry32). */
function createRng(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number): number => Math.floor(next() * max);
  const pick = <T,>(items: readonly T[]): T => items[int(items.length)]!;
  const shuffle = <T,>(items: readonly T[]): T[] => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    }
    return copy;
  };
  return { next, int, pick, shuffle };
}

type Rng = ReturnType<typeof createRng>;

function reweight(sizes: readonly number[], total = 100): number[] {
  const sum = sizes.reduce((acc, value) => acc + value, 0);
  return sizes.map(value => (value * total) / sum);
}

function sameTreeWithinTol(actual: DockNode, expected: DockNode, tol = RATIO_TOLERANCE): boolean {
  if (actual.type === 'group' || expected.type === 'group') {
    return actual.type === 'group'
      && expected.type === 'group'
      && actual.panels.length === expected.panels.length
      && actual.panels.every((id, index) => id === expected.panels[index]);
  }
  return actual.dir === expected.dir
    && actual.children.length === expected.children.length
    && actual.sizes.every((size, index) => Math.abs(size - expected.sizes[index]!) <= tol)
    && actual.children.every((child, index) => sameTreeWithinTol(child, expected.children[index]!, tol));
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aObj = a as Record<string, unknown>;
    const bObj = b as Record<string, unknown>;
    const aKeys = Object.keys(aObj).filter(k => aObj[k] !== undefined);
    const bKeys = Object.keys(bObj).filter(k => bObj[k] !== undefined);
    return aKeys.length === bKeys.length && aKeys.every(k => Object.hasOwn(bObj, k) && deepEqual(aObj[k], bObj[k]));
  }
  return false;
}

function formatFailure(seed: number, invariant: string, steps: readonly string[], detail: string): string {
  return `[${invariant}] seed=${seed}\nDetail: ${detail}\nSteps:\n  ${steps.join('\n  ')}`;
}

function fail(seed: number, invariant: string, steps: readonly string[], detail: string): never {
  throw new Error(formatFailure(seed, invariant, steps, detail));
}

/** Check tree validity: isValidDockTree, positive shares summing to 100, every shown panel appears once. */
function assertTreeValid(tree: DockNode, shown: readonly string[], seed: number, steps: readonly string[]): void {
  if (!isValidDockTree(tree, shown)) {
    fail(seed, 'Invariant: valid dock tree', steps, `isValidDockTree failed for shown=${JSON.stringify(shown)} tree=${JSON.stringify(tree)}`);
  }
  const checkShares = (node: DockNode) => {
    if (node.type === 'group') return;
    const sum = node.sizes.reduce((acc, value) => acc + value, 0);
    if (!node.sizes.every(size => Number.isFinite(size) && size > 0) || Math.abs(sum - 100) > SHARE_SUM_TOLERANCE) {
      fail(seed, 'Invariant: positive shares', steps, `invalid sizes=${JSON.stringify(node.sizes)} sum=${sum}`);
    }
    node.children.forEach(checkShares);
  };
  checkShares(tree);
  const actualIds = panelOrder(tree);
  if (actualIds.length !== shown.length || new Set(actualIds).size !== shown.length || !shown.every(id => actualIds.includes(id))) {
    fail(seed, 'Invariant: shown panels appear once', steps, `shown=${JSON.stringify(shown)} actual=${JSON.stringify(actualIds)}`);
  }
}

/** The oracle separately compares selected branch slots. Enforce the global cap and singleton ownership here. */
function assertRecordBoundsAndUniqueness(state: WorkspaceState, seed: number, steps: readonly string[]): void {
  const records = state.keptPlacements ?? [];
  const ids = records.map(record => record.absent[0]);
  const scopes = records.map(record => {
    const live = visibleTree(record.snapshot, new Set(panelOrder(record.snapshot).filter(id => id !== record.absent[0])));
    return live && shape(live);
  });
  if (records.length > KEPT_LIMIT || records.some(record => record.absent.length !== 1)
    || new Set(ids).size !== ids.length || new Set(scopes).size !== scopes.length) {
    fail(seed, 'Invariant: at most 16 singleton records with unique panel IDs and branches', steps, JSON.stringify(records));
  }
}

const ORACLE_MIN_SHARE = 0.01;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const shape = (tree: DockNode): string => tree.type === 'group'
  ? JSON.stringify(tree.panels)
  : tree.dir + '(' + tree.children.map(shape).join(',') + ')';

/** Project one branch with the dock's collapse rules, independently of its normalizer. */
function collapse(node: DockNode): DockNode {
  if (node.type === 'group') return node;
  if (node.children.length === 1) return collapse(node.children[0]!);
  const slots = node.children.flatMap((child, index) => {
    const part = collapse(child);
    const weight = node.sizes[index]!;
    return part.type === 'branch' && part.dir === node.dir
      ? part.children.map((item, i) => ({ item, weight: weight * part.sizes[i]! / 100 }))
      : [{ item: part, weight }];
  });
  return branch(node.dir, slots.map(slot => slot.weight), ...slots.map(slot => slot.item));
}

function subtrees(node: DockNode): DockNode[] {
  return node.type === 'group' ? [node] : [node, ...node.children.flatMap(subtrees)];
}

function recordNode(tree: DockNode, record: SpecBranch): DockNode | undefined {
  const inside = panelOrder(record.snapshot).filter(id => id !== record.id);
  const position = subtrees(tree).find(node => {
    if (record.slot.kind === 'tab' && node.type !== 'group') return false;
    const members = panelOrder(node);
    return inside.every(id => members.includes(id)) && members.every(id => !record.outside.has(id));
  });
  const removed = visibleTree(record.snapshot, new Set(inside))!;
  return position && shape(position) === shape(removed) ? position : undefined;
}

/** Solve sum(max(floor, weight * scale)) = budget for the proportional donors. */
function proportionalBudget(weights: readonly number[], budget: number): number[] {
  let lower = 0;
  let upper = 1;
  for (let i = 0; i < 52; i++) {
    const scale = (lower + upper) / 2;
    const spent = sum(weights.map(weight => Math.max(ORACLE_MIN_SHARE, weight * scale)));
    if (spent > budget) upper = scale;
    else lower = scale;
  }
  return weights.map(weight => Math.max(ORACLE_MIN_SHARE, weight * upper));
}

type RecordedSlot =
  | { kind: 'tab'; index: number }
  | { kind: 'split'; dir: Branch['dir']; index: number; share: number; recipient: string; height?: number };

type SpecBranch = {
  id: string;
  snapshot: DockNode;
  outside: ReadonlySet<string>;
  slot: RecordedSlot;
};

function restoreExpected({ id, slot, snapshot }: SpecBranch, live: DockNode, edited: DockNode): DockNode {
  if (slot.kind === 'tab') {
    const group = live as Extract<DockNode, { type: 'group' }>;
    return { ...group, panels: [...group.panels.slice(0, slot.index), id, ...group.panels.slice(slot.index)] };
  }
  const savedBranch = snapshot as Branch;
  const original = savedBranch.children.filter((_, index) => index !== slot.index);
  const parts = original.length === 1 ? [{ node: edited, weight: 100 }] : original.map(child => {
    const ids = panelOrder(child);
    const indices = (live as Branch).children.flatMap((part, index) =>
      panelOrder(part).some(id => ids.includes(id)) ? [index] : []);
    const weights = indices.map(index => (live as Branch).sizes[index]!);
    const children = indices.map(index => (edited as Branch).children[index]!);
    return {
      node: children.length === 1 ? children[0]! : branch(slot.dir, reweight(weights), ...children),
      weight: sum(weights),
    };
  });
  const siblings = parts.map(part => part.node);
  const sizes = parts.map(part => part.weight);
  const recipient = siblings.findIndex(child => panelOrder(child).includes(slot.recipient));
  const savedRecipient = savedBranch.children.findIndex(child => panelOrder(child).includes(slot.recipient));
  const canRepayCredit = sizes[recipient]! + 100 * Number.EPSILON >= savedBranch.sizes[savedRecipient]! + slot.share;
  const desired = canRepayCredit ? slot.share : Math.min(slot.share, 100 - siblings.length * ORACLE_MIN_SHARE);
  const paid = canRepayCredit ? desired : Math.min(desired, Math.max(0, sizes[recipient]! - ORACLE_MIN_SHARE));
  sizes[recipient] = sizes[recipient]! - paid;
  const others = sizes.map((share, index) => ({ share, index }))
    .filter(({ share, index }) => index !== recipient && share > ORACLE_MIN_SHARE);
  const available = sum(others.map(({ share }) => share));
  const extra = Math.min(desired - paid, available - others.length * ORACLE_MIN_SHARE);
  if (extra > 0) {
    proportionalBudget(others.map(({ share }) => share), available - extra).forEach((share, i) => {
      sizes[others[i]!.index] = share;
    });
  }
  return branch(slot.dir,
    [...sizes.slice(0, slot.index), paid + extra, ...sizes.slice(slot.index)],
    ...siblings.slice(0, slot.index), leaf(id), ...siblings.slice(slot.index));
}

/** A branch ledger counts every child's original share exactly once. */
function layoutBudget(node: Branch, shown: ReadonlySet<string>, marks: ReadonlyMap<string, string | true>) {
  const children = node.children.map((child, index) => {
    const ids = panelOrder(child);
    return { index, ids, weight: node.sizes[index]!, visible: ids.some(id => shown.has(id)) };
  });
  const visible = children.filter(child => child.visible);
  const credits = visible.length ? children.flatMap(child => {
    if (child.visible) return [];
    const id = child.ids.filter(panel => marks.has(panel)).at(-1);
    if (id === undefined) return [];
    const hint = marks.get(id);
    const byDistance = (index: number) => Math.abs(index - child.index);
    const target = visible.find(candidate => typeof hint === 'string' && candidate.ids.includes(hint))
      ?? [...visible].sort((a, b) => byDistance(a.index) - byDistance(b.index))[0]!;
    return [{ id, source: child.index, recipient: target.index, amount: child.weight }];
  }) : [];
  return { visible, credits };
}

/** Evaluate visibility and share budgets without constructing or consulting placement records. */
function visibleTree(tree: DockNode, shown: ReadonlySet<string>, marks: ReadonlyMap<string, string | true> = new Map()): DockNode | undefined {
  if (tree.type === 'group') {
    const panels = tree.panels.filter(id => shown.has(id));
    if (!panels.length) return undefined;
    return { ...tree, panels, active: panels.includes(tree.active) ? tree.active : panels[0]! };
  }
  const { visible, credits } = layoutBudget(tree, shown, marks);
  if (!visible.length) return undefined;
  const weights = visible.map(child => child.weight + sum(credits.filter(credit => credit.recipient === child.index).map(credit => credit.amount)));
  return collapse(branch(tree.dir, reweight(weights), ...visible.map(({ index }) => visibleTree(tree.children[index]!, shown, marks)!)));
}

function slotIn(snapshot: DockNode, id: string, recipient?: string, height?: number): RecordedSlot {
  if (snapshot.type === 'group') return { kind: 'tab', index: snapshot.panels.indexOf(id) };
  const index = snapshot.children.findIndex(child => panelOrder(child).includes(id));
  return { kind: 'split', dir: snapshot.dir, index, share: snapshot.sizes[index]!, recipient: recipient!, height };
}

function observations(tree: DockNode, shown: ReadonlySet<string>, marks: ReadonlyMap<string, string | true>, heights: ReadonlyMap<string, number>) {
  const order = panelOrder(tree);
  const candidates = subtrees(tree).flatMap((node): SpecBranch[] => {
    const members = panelOrder(node);
    const outside = new Set(order.filter(id => shown.has(id) && !members.includes(id)));
    const expected = visibleTree(node, shown, marks);
    if (!expected) return [];
    if (node.type === 'group') {
      const id = node.panels.filter(panel => !shown.has(panel) && marks.has(panel)).at(-1);
      if (id === undefined) return [];
      const snapshot = visibleTree(node, new Set([...shown, id]))!;
      return [{ id, outside, snapshot, slot: slotIn(snapshot, id) }];
    }
    const { visible, credits } = layoutBudget(node, shown, marks);
    const chosen = credits.at(-1);
    if (!chosen) return [];
    // The selected slot keeps its debit. All other credits belong to the survivors now.
    const survivors = visible.map(child => ({
      index: child.index,
      node: visibleTree(node.children[child.index]!, shown, marks)!,
      weight: child.weight + sum(credits.filter(credit => credit !== chosen && credit.recipient === child.index).map(credit => credit.amount)),
    }));
    const ordered = [...survivors, { index: chosen.source, node: leaf(chosen.id), weight: chosen.amount }].sort((a, b) => a.index - b.index);
    const snapshot = branch(node.dir, reweight(ordered.map(entry => entry.weight)), ...ordered.map(entry => entry.node));
    const recipient = panelOrder(survivors.find(child => child.index === chosen.recipient)!.node)[0]!;
    const slot = slotIn(snapshot, chosen.id, recipient, heights.get(chosen.id));
    return [{ id: chosen.id, outside, snapshot, slot }];
  });
  // Select the latest marked departure for each surviving node identity.
  const footprint = (record: SpecBranch) => shape(visibleTree(record.snapshot, new Set(order.filter(id => shown.has(id))))!);
  const lastByNode = new Map<string, SpecBranch>();
  for (const candidate of candidates.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))) {
    const key = footprint(candidate);
    lastByNode.delete(key);
    lastByNode.set(key, candidate);
  }
  return [...lastByNode.values()];
}

/** Pass a tree through the dock engine's serialization + `roundShares` rounding path (like `DockEngine` resize reports). */
function engineRoundTrip(tree: DockNode, size: { width: number; height: number } = { width: 1436, height: 900 }): DockNode {
  const panels = panelOrder(tree).map(id => ({ id, title: id }));
  const serialized = toEngineLayout(tree, panels, { width: 100, height: 100 }, size);
  return fromEngineLayout(serialized).tree;
}

/** Round `EngineNode.size` to integer pixels before `fromEngineLayout`, matching browser integer-px layout. */
function engineIntegerPxRoundTrip(tree: DockNode, size: { width: number; height: number } = { width: 1436, height: 900 }): DockNode {
  const panels = panelOrder(tree).map(id => ({ id, title: id }));
  const serialized = toEngineLayout(tree, panels, { width: 100, height: 100 }, size);
  const quantize = (node: typeof serialized.grid.root | typeof serialized.grid.root.data[number]) => {
    node.size = Math.round(node.size);
    if (node.type === 'branch') node.data.forEach(quantize);
  };
  quantize(serialized.grid.root);
  return fromEngineLayout(serialized).tree;
}

/** Simulate an outer-edge drop (`anchor: undefined`) with `keepStoredSizes` (assigns `equalShares` to the edited root branch). */
function outerEdgeDropTree(tree: DockNode, panelId: string, edge: DockEdge): DockNode {
  const dir: 'row' | 'column' = edge === 'left' || edge === 'right' ? 'row' : 'column';
  const before = edge === 'left' || edge === 'top';
  const added = leaf(panelId);
  const raw = canonicalDockTree(branch(dir, [50, 50], ...(before ? [added, tree] : [tree, added])));
  return keepStoredSizes(raw, tree);
}

function joinPrimary(tree: DockNode, ids: readonly string[]): DockNode {
  if (!ids.length) return tree;
  const active = groupOf(tree, PRIMARY)?.active;
  let next = tree;
  for (const id of ids) next = addPanel(next, id, { panelId: PRIMARY, position: 'center' });
  return active ? activatePanel(next, active) : next;
}

function branchAtPath(tree: DockNode, path: readonly number[]): Branch | undefined {
  let node: DockNode = tree;
  for (const step of path) {
    if (node.type !== 'branch' || !node.children[step]) return undefined;
    node = node.children[step]!;
  }
  return node.type === 'branch' ? node : undefined;
}

function collectBranchPaths(tree: DockNode): number[][] {
  const out: number[][] = [];
  const walk = (node: DockNode, path: number[]) => {
    if (node.type === 'group') return;
    out.push(path);
    node.children.forEach((child, idx) => walk(child, [...path, idx]));
  };
  walk(tree, []);
  return out;
}

const scenarioCounts = {
  sequences: 0, steps: 0, restoredSlots: 0, structureFallbacks: 0, resizedRestores: 0,
  sashResizes: 0, windowResizes: 0, stackUserRowResizes: 0, stackSystemProjections: 0,
  simultaneousDepartReturn: 0, capSimultaneousDepartReturn: 0, outerEdgeDrops: 0,
  replacements: 0, evictions: 0, deletesOnTracked: 0, deletesUnrelated: 0,
};

function projectStackRows(tree: DockNode, heights: readonly number[]): DockNode {
  if (tree.type !== 'branch' || tree.dir !== 'column' || tree.children.length !== heights.length) return tree;
  const unitsPerPercent = 10_000;
  const totalUnits = 100 * unitsPerPercent;
  const px = sum(heights);
  const leading = heights.slice(0, -1).map(height => Math.round(height / px * totalUnits));
  return { ...tree, sizes: [...leading, totalUnits - sum(leading)].map(units => units / unitsPerPercent) };
}

function createOracle(
  initialTree: DockNode,
  initialMarks: Record<string, string | true> = {},
  initialStackRows?: readonly number[],
) {
  let tree = initialTree;
  let rows = initialStackRows ? [...initialStackRows] : undefined;
  let tracked: SpecBranch[] = [];
  const marks = new Map(Object.entries(initialMarks));
  const fallback = new Set<string>();
  const resized = new Set<SpecBranch>();

  function discard(predicate: (record: SpecBranch) => boolean) {
    const involvedBranchIndices = new Set<number>();
    tracked = tracked.filter((record, index) => {
      if (!predicate(record)) return true;
      involvedBranchIndices.add(index);
      return false;
    });
    return involvedBranchIndices;
  }

  return {
    get tree() { return tree; },
    get rows() { return rows; },
    get tracked() { return tracked; },

    onActivate(id: string) { tree = activatePanel(tree, id); },

    onMove(id: string, target: string, position: DockDropPosition) {
      tree = movePanel(tree, id, { panelId: target, position });
      marks.set(id, target);
      fallback.delete(id);
      const involvedBranchIndices = discard(record => {
        if (recordNode(tree, record)) return false;
        marks.delete(record.id);
        fallback.add(record.id);
        return true;
      });
      return { involvedBranchIndices };
    },

    onOuterEdgeDrop(id: string, edge: DockEdge) {
      tree = outerEdgeDropTree(tree, id, edge);
      marks.set(id, true);
      fallback.delete(id);
      scenarioCounts.outerEdgeDrops++;
      const involvedBranchIndices = discard(record => {
        if (recordNode(tree, record)) return false;
        marks.delete(record.id);
        fallback.add(record.id);
        return true;
      });
      const droppedTree = tree;
      return { involvedBranchIndices, droppedTree };
    },

    onSashResize(report: DockNode) {
      tree = report;
      scenarioCounts.sashResizes++;
      tracked.forEach(record => resized.add(record));
    },

    onWindowResize() { scenarioCounts.windowResizes++; },

    onStackRows(nextRows: readonly number[], kind: 'user' | 'system') {
      rows = [...nextRows];
      tree = projectStackRows(tree, rows);
      scenarioCounts[kind === 'user' ? 'stackUserRowResizes' : 'stackSystemProjections']++;
      tracked.forEach(record => resized.add(record));
    },

    onCatalogJoin(id: string) {
      const { involvedBeforeIndices } = this.onTransition([...panelOrder(tree), id]);
      return { involvedBranchIndices: involvedBeforeIndices };
    },

    onDelete(id: string, wasLive: boolean) {
      const previousRecords = tracked;
      if (wasLive) tree = removePanel(tree, id);
      marks.delete(id);
      fallback.delete(id);
      for (const [panel, target] of marks) if (target === id) marks.set(panel, true);
      const involvedBranchIndices = discard(record => {
        if (!panelOrder(record.snapshot).includes(id)) return false;
        marks.delete(record.id);
        fallback.add(record.id);
        return true;
      });
      tracked = tracked.map(record => {
        if (!record.outside.has(id)) return record;
        return { ...record, outside: new Set([...record.outside].filter(panel => panel !== id)) };
      });
      // Removing an outside witness changes position metadata but leaves the saved slot intact.
      for (const [index, record] of previousRecords.entries()) {
        if (record.outside.has(id)) involvedBranchIndices.add(index);
      }
      if (involvedBranchIndices.size) scenarioCounts.deletesOnTracked++;
      else if (tracked.length) scenarioCounts.deletesUnrelated++;
      return { involvedBranchIndices };
    },

    onTransition(nextShown: readonly string[], splits: Readonly<Record<string, { before: string; share: number }>> = {}) {
      const before = tree;
      const beforeIds = new Set(panelOrder(before));
      const shown = new Set(nextShown);
      const departing = [...beforeIds].filter(id => !shown.has(id));
      const incoming = nextShown.filter(id => !beforeIds.has(id));
      const previous = tracked;
      const involvedBeforeIndices = new Set<number>();
      const evictedBeforeIndices = new Set<number>();
      const oldHeights = new Map<string, number>();
      if (rows) topLevelRows(before).forEach((row, i) => panelOrder(row).forEach(id => oldHeights.set(id, rows![i]!)));

      if (departing.length && incoming.length) {
        scenarioCounts.simultaneousDepartReturn++;
        if (previous.length === KEPT_LIMIT) scenarioCounts.capSimultaneousDepartReturn++;
      }
      const remaining = visibleTree(before, shown, marks)!;
      const fresh = observations(before, shown, marks, oldHeights);
      const newNodes = new Set(fresh.map(record => recordNode(remaining, record)).filter(Boolean));
      const prior = previous.filter((record, index) => {
        const node = recordNode(remaining, record);
        if (node && !newNodes.has(node)) return true;
        involvedBeforeIndices.add(index);
        scenarioCounts.replacements++;
        return false;
      });

      const recovered = new Map<string, number>();
      const plan = new Map<DockNode, SpecBranch>();
      for (const record of prior.filter(record => incoming.includes(record.id))) {
        involvedBeforeIndices.add(previous.indexOf(record));
        plan.set(recordNode(remaining, record)!, record);
      }
      const restoredIds = new Set([...plan.values()].map(record => record.id));
      const assemble = (node: DockNode): DockNode => {
        const record = plan.get(node);
        const edited = node.type === 'branch' ? { ...node, children: node.children.map(assemble) } : node;
        if (!record) return edited;
        if (record.slot.kind === 'split' && record.slot.height !== undefined) recovered.set(record.id, record.slot.height);
        scenarioCounts.restoredSlots++;
        if (resized.has(record)) scenarioCounts.resizedRestores++;
        return restoreExpected(record, node, edited);
      };
      tree = collapse(assemble(remaining));
      const ordinary = incoming.filter(id => !restoredIds.has(id));
      const tabJoins: string[] = [];
      for (const id of ordinary) {
        const split = splits[id];
        if (split && !marks.has(id) && !fallback.has(id) && panelOrder(tree).includes(split.before)) {
          tree = addSplitBefore(tree, id, split.before, split.share);
        } else {
          tabJoins.push(id);
        }
      }
      tree = joinPrimary(tree, tabJoins);
      scenarioCounts.structureFallbacks += tabJoins.filter(id => marks.has(id) || fallback.has(id)).length;

      const absent = [...prior, ...fresh].filter(record => {
        if (!shown.has(record.id) && recordNode(tree, record)) return true;
        const index = previous.indexOf(record);
        if (index >= 0) involvedBeforeIndices.add(index);
        return false;
      });
      const overflow = Math.max(0, absent.length - KEPT_LIMIT);
      for (const record of absent.slice(0, overflow)) {
        const index = previous.indexOf(record);
        if (index >= 0) evictedBeforeIndices.add(index);
      }
      scenarioCounts.evictions += overflow;
      tracked = absent.slice(overflow);
      const retained = new Set(tracked.map(record => record.id));
      for (const id of marks.keys()) {
        if (!shown.has(id) && !retained.has(id)) {
          marks.delete(id);
          fallback.add(id);
        }
      }
      for (const id of tabJoins) {
        marks.delete(id);
        fallback.delete(id);
      }

      if (rows) {
        rows = topLevelRows(tree).map(row => {
          const ids = panelOrder(row);
          const existing = ids.map(id => oldHeights.get(id)).find(px => px !== undefined);
          const returned = ids.map(id => recovered.get(id)).find(px => px !== undefined);
          return Math.max(ROW_MIN_HEIGHT, existing ?? returned ?? NEW_ROW_HEIGHT);
        });
        tree = projectStackRows(tree, rows);
      }
      return { involvedBeforeIndices, evictedBeforeIndices };
    },

    onDepart(shown: ReadonlySet<string>) {
      return this.onTransition(panelOrder(tree).filter(id => shown.has(id)));
    },

    onReturn(incoming: readonly string[]) {
      return this.onTransition([...panelOrder(tree), ...incoming]);
    },
  };
}

function assertUninvolvedDeepEqual(
  before: WorkspaceState,
  after: WorkspaceState,
  involvedBeforeIndices: ReadonlySet<number>,
  evictedBeforeIndices: ReadonlySet<number>,
  seed: number,
  steps: readonly string[],
): void {
  const beforeRecs = before.keptPlacements ?? [];
  const afterRecs = after.keptPlacements ?? [];

  for (let i = 0; i < beforeRecs.length; i++) {
    if (involvedBeforeIndices.has(i) || evictedBeforeIndices.has(i)) continue;
    if (!afterRecs.some(candidate => deepEqual(candidate, beforeRecs[i]))) {
      fail(seed, 'Invariant: uninvolved records deep-equal', steps,
        `Uninvolved record #${i} changed or vanished:\n  before=${JSON.stringify(beforeRecs[i])}\n  afterRecs=${JSON.stringify(afterRecs)}`);
    }
  }
  if (evictedBeforeIndices.size > 0) {
    if (afterRecs.length !== KEPT_LIMIT) {
      fail(seed, 'Invariant: eviction only at cap 16', steps,
        `Evicted ${JSON.stringify([...evictedBeforeIndices])} but afterRecs.length=${afterRecs.length}`);
    }
    const maxEvicted = Math.max(...evictedBeforeIndices);
    for (let i = 0; i < maxEvicted; i++) {
      if (!involvedBeforeIndices.has(i) && !evictedBeforeIndices.has(i)) {
        fail(seed, 'Invariant: oldest-only eviction', steps,
          `Evicted index ${maxEvicted} while older uninvolved index ${i} survived`);
      }
    }
  }
}

function treeDepth(node: DockNode): number {
  if (node.type === 'group') return 0;
  return 1 + Math.max(...node.children.map(treeDepth));
}

function buildRandomTree(rng: Rng, panelIds: readonly string[]): DockNode {
  const split = (ids: string[], depth: number, forbiddenDir?: 'row' | 'column'): DockNode => {
    if (ids.length === 1 || depth >= MAX_NESTING_DEPTH || (ids.length <= 3 && rng.next() < 0.35)) {
      const active = rng.pick(ids);
      return { type: 'group', panels: ids, active };
    }
    let dir: 'row' | 'column';
    if (forbiddenDir === 'row') dir = 'column';
    else if (forbiddenDir === 'column') dir = 'row';
    else dir = rng.pick(['row', 'column']);
    const maxParts = Math.min(ids.length, 4);
    const parts = 2 + rng.int(maxParts - 1);
    const buckets: string[][] = Array.from({ length: parts }, () => []);
    ids.forEach((id, idx) => {
      if (idx < parts) buckets[idx]!.push(id);
      else buckets[rng.int(parts)]!.push(id);
    });
    const weights = buckets.map(() => 10 + rng.int(40));
    const sum = weights.reduce((a, b) => a + b, 0);
    const sizes = weights.map(w => (w / sum) * 100);
    return canonicalDockTree(branch(dir, sizes, ...buckets.map(bucket => split(bucket, depth + 1, dir))));
  };
  return split(rng.shuffle(panelIds), 0);
}

/**
 * Build a state with `count` distinct unrelated branch records via real departures (format-independent).
 * Anchors `u0..u{count-1}` live in a separate bottom strip so they never overlap `mainTree`.
 */
function buildCapPrefix(
  mainTree: DockNode,
  mainMarks: Record<string, string | true>,
  count: number,
  read: Reader,
): { state: WorkspaceState; anchors: string[]; items: string[] } {
  const anchors = Array.from({ length: count }, (_, i) => `u${i}`);
  const items = Array.from({ length: count }, (_, i) => `item-${i}`);
  const strip = row(
    reweight(anchors.map(() => 1)),
    ...anchors.map((u, i) => column([50, 50], leaf(u), leaf(items[i]!))),
  );
  const fullTree = canonicalDockTree(column([80, 20], mainTree, strip));
  const marks: Record<string, string | true> = {
    ...Object.fromEntries(items.map((id, i) => [id, anchors[i]!] as const)),
    ...mainMarks,
  };
  const livePanels = [...panelOrder(mainTree), ...anchors];
  const away = read(saved(fullTree, marks), stage(...livePanels));
  return { state: away, anchors, items };
}

/** Run one seeded random sequence with the strict oracle. */
function runSeededSequence(seed: number): void {
  scenarioCounts.sequences += 1;
  const rng = createRng(seed);
  const steps: string[] = [];
  const nearCap = rng.next() < 0.25;
  const panelCount = 4 + rng.int(4); // 4..7 panels
  const basePanels = [PRIMARY, ...Array.from({ length: panelCount - 1 }, (_, i) => `p${i + 1}`)];
  const initialMain = buildRandomTree(rng, basePanels);

  let stateLive: WorkspaceState;
  let stateUrl: WorkspaceState;
  let oracle: ReturnType<typeof createOracle>;
  let shown: string[];
  const universe = new Set(basePanels);
  const capAnchors = new Set<string>();
  const capItems: string[] = [];

  if (nearCap) {
    const count = KEPT_LIMIT - 1;
    const anchors = Array.from({ length: count }, (_, i) => `u${i}`);
    const items = Array.from({ length: count }, (_, i) => `item-${i}`);
    const strip = row(
      reweight(anchors.map(() => 1)),
      ...anchors.map((u, i) => column([50, 50], leaf(u), leaf(items[i]!))),
    );
    const fullTree = canonicalDockTree(column([80, 20], initialMain, strip));
    const initMarks = Object.fromEntries(items.map((id, i) => [id, anchors[i]!] as const));
    const initSpec = stage(...basePanels, ...anchors);
    stateLive = readLive(saved(fullTree, initMarks), initSpec);
    stateUrl = readUrl(saved(fullTree, initMarks), initSpec);
    oracle = createOracle(fullTree, initMarks);
    oracle.onDepart(new Set([...basePanels, ...anchors]));
    shown = [...basePanels, ...anchors];
    anchors.forEach(a => capAnchors.add(a));
    items.forEach(id => { capItems.push(id); universe.add(id); });
  } else {
    stateLive = saved(initialMain);
    stateUrl = saved(initialMain);
    oracle = createOracle(initialMain);
    shown = [...basePanels];
  }

  let catalogSeq = 0;
  let viewport: { width: number; height: number } | undefined;
  steps.push(`init nearCap=${nearCap} tree=${JSON.stringify(oracle.tree)}`);
  assertTreeValid(stateLive.layout, shown, seed, steps);
  assertRecordBoundsAndUniqueness(stateLive, seed, steps);
  if (!sameWorkspaceState(stateLive, stateUrl)) {
    fail(seed, 'Invariant: live and URL agree', steps, 'Diverged at init');
  }
  if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
    fail(seed, 'Oracle: init tree mismatch', steps, `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
  }

  const stepCount = 8 + rng.int(7); // 8..14 steps
  for (let step = 0; step < stepCount; step++) {
    scenarioCounts.steps += 1;
    const absent = [...universe].filter(id => !shown.includes(id));
    const mainLive = shown.filter(id => !capAnchors.has(id));
    const movable = mainLive.filter(id => id !== PRIMARY);
    const markedLive = movable.filter(id => Object.hasOwn(stateLive.movedPanels ?? {}, id));

    const roll = rng.next();
    let action: 'move' | 'depart' | 'return' | 'depart_and_return' | 'sash_resize' | 'outer_edge_drop' | 'catalog_join' | 'unrelated_tab' | 'activate' | 'delete';
    if (step < 3 && movable.length > 0 && roll < 0.65) {
      action = 'move';
    } else if (roll < 0.22 && movable.length > 0) {
      action = 'move';
    } else if (roll < 0.44 && movable.length > 0) {
      action = 'depart';
    } else if (roll < 0.62 && absent.length > 0) {
      action = 'return';
    } else if (roll < 0.72 && movable.length > 0 && absent.length > 0) {
      action = 'depart_and_return';
    } else if (roll < 0.80) {
      action = 'sash_resize';
    } else if (roll < 0.85) {
      action = 'outer_edge_drop';
    } else if (roll < 0.90) {
      action = 'catalog_join';
    } else if (roll < 0.94 && movable.length > 0) {
      action = 'unrelated_tab';
    } else if (roll < 0.97) {
      action = 'activate';
    } else if (movable.length > 0 || absent.length > 0) {
      action = 'delete';
    } else {
      action = 'move';
    }

    if (action === 'move' && mainLive.length >= 2) {
      const id = rng.pick(movable.length ? movable : mainLive);
      const targets = mainLive.filter(candidate => candidate !== id);
      if (!targets.length) continue;
      const target = rng.pick(targets);
      const position = rng.pick(POSITIONS);
      // Skip no-op tab move inside the same group (only changes active tab).
      if (position === 'center' && groupOf(stateLive.layout, id)?.panels.includes(target)) continue;
      const candidateTree = movePanel(stateLive.layout, id, { panelId: target, position });
      if (treeDepth(candidateTree) > MAX_NESTING_DEPTH + 2) continue;

      const before = stateLive;
      stateLive = rememberPlacement({ ...stateLive, layout: candidateTree }, id, target);
      stateUrl = rememberPlacement({ ...stateUrl, layout: movePanel(stateUrl.layout, id, { panelId: target, position }) }, id, target);
      const { involvedBranchIndices } = oracle.onMove(id, target, position);
      steps.push(`move ${id} -> ${position} of ${target}`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRecordBoundsAndUniqueness(stateLive, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, involvedBranchIndices, new Set(), seed, steps);
      if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
        fail(seed, 'Oracle: move tree mismatch', steps, `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
      }
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant: live and URL agree', steps, 'Diverged after move');
      }
      continue;
    }

    if (action === 'activate') {
      const multiGroups = dockGroups(stateLive.layout).filter(g => g.panels.length > 1);
      if (!multiGroups.length) continue;
      const group = rng.pick(multiGroups);
      const nextActive = rng.pick(group.panels);
      const before = stateLive;
      stateLive = { ...stateLive, layout: activatePanel(stateLive.layout, nextActive) };
      stateUrl = { ...stateUrl, layout: activatePanel(stateUrl.layout, nextActive) };
      oracle.onActivate(nextActive);
      steps.push(`activate ${nextActive}`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, new Set(), new Set(), seed, steps);
      continue;
    }

    if (action === 'catalog_join') {
      const addedId = `cat${catalogSeq++}`;
      const before = stateLive;
      shown = [...shown, addedId];
      const spec = stage(...shown);
      stateLive = readLive(stateLive, spec);
      stateUrl = readUrl(stateUrl, spec);
      const { involvedBranchIndices } = oracle.onCatalogJoin(addedId);
      steps.push(`catalog_join ${addedId}`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRecordBoundsAndUniqueness(stateLive, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, involvedBranchIndices, new Set(), seed, steps);
      if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
        fail(seed, 'Oracle: catalog_join mismatch', steps, `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
      }
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant: live and URL agree', steps, 'Diverged after catalog_join');
      }
      continue;
    }

    if (action === 'unrelated_tab' && mainLive.length >= 2) {
      const unmoved = movable.filter(id => !Object.hasOwn(stateLive.movedPanels ?? {}, id));
      if (!unmoved.length) continue;
      const id = rng.pick(unmoved);
      const targets = mainLive.filter(candidate => candidate !== id && !groupOf(stateLive.layout, id)?.panels.includes(candidate));
      if (!targets.length) continue;
      const target = rng.pick(targets);
      const before = stateLive;
      stateLive = rememberPlacement({ ...stateLive, layout: movePanel(stateLive.layout, id, { panelId: target, position: 'center' }) }, id, target);
      stateUrl = rememberPlacement({ ...stateUrl, layout: movePanel(stateUrl.layout, id, { panelId: target, position: 'center' }) }, id, target);
      const { involvedBranchIndices } = oracle.onMove(id, target, 'center');
      steps.push(`unrelated_tab ${id} -> center of ${target}`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, involvedBranchIndices, new Set(), seed, steps);
      continue;
    }

    if (action === 'delete') {
      const mainAbsent = absent.filter(id => !capItems.includes(id));
      const candidates = [...new Set([...movable, ...mainAbsent])];
      if (!candidates.length) continue;
      const target = rng.pick(candidates);
      const before = stateLive;
      const isLive = shown.includes(target);
      stateLive = purgePanelPlacement(isLive ? hidePanel(stateLive, target, PRIMARY) : stateLive, target);
      stateUrl = purgePanelPlacement(isLive ? hidePanel(stateUrl, target, PRIMARY) : stateUrl, target);
      if (isLive) shown = shown.filter(id => id !== target);
      universe.delete(target);
      const { involvedBranchIndices } = oracle.onDelete(target, isLive);
      steps.push(`delete ${target} (wasLive=${isLive})`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRecordBoundsAndUniqueness(stateLive, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, involvedBranchIndices, new Set(), seed, steps);
      if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
        fail(seed, 'Oracle: delete tree mismatch', steps, `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
      }
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant: live and URL agree', steps, 'Diverged after delete');
      }
      continue;
    }

    if (action === 'sash_resize' && seed % 3 === 0) {
      viewport = { width: 641 + step, height: 401 + step };
      const before = stateLive;
      // Container-only changes never publish a layout in DockEngine.
      oracle.onWindowResize();
      steps.push(`window_resize ${viewport.width}x${viewport.height}`);
      assertUninvolvedDeepEqual(before, stateLive, new Set(), new Set(), seed, steps);
      continue;
    }

    if (action === 'sash_resize') {
      const paths = collectBranchPaths(stateLive.layout).filter(path => {
        const b = branchAtPath(stateLive.layout, path);
        return b !== undefined && b.sizes.some((s, i) => i + 1 < b.sizes.length && s + b.sizes[i + 1]! >= 25);
      });
      if (!paths.length) continue;
      const chosenPath = rng.pick(paths);
      const targetBranch = branchAtPath(stateLive.layout, chosenPath)!;
      const validSashes = targetBranch.sizes.flatMap((s, i) => (i + 1 < targetBranch.sizes.length && s + targetBranch.sizes[i + 1]! >= 25 ? [i] : []));
      const sashIndex = rng.pick(validSashes);
      const left = targetBranch.sizes[sashIndex]!;
      const right = targetBranch.sizes[sashIndex + 1]!;
      const maxGrow = right - 10;
      const maxShrink = left - 10;
      const delta = maxGrow >= 1 && (maxShrink < 1 || rng.next() < 0.5)
        ? 1 + rng.int(Math.max(1, Math.floor(Math.min(10, maxGrow))))
        : -(1 + rng.int(Math.max(1, Math.floor(Math.min(10, maxShrink)))));
      const before = stateLive;
      const container = viewport ?? (seed % 2 === 0 ? { width: 841 + step, height: 640 + step } : undefined);
      const edited = resizeBoundary(stateLive.layout, chosenPath, sashIndex, delta, [10, 10]);
      const report = container ? engineIntegerPxRoundTrip(edited, container) : engineRoundTrip(edited);
      oracle.onSashResize(report);
      stateLive = { ...stateLive, layout: report };
      stateUrl = { ...stateUrl, layout: report };
      steps.push(`sash_resize path=[${chosenPath.join(',')}] sash=${sashIndex} delta=${delta}`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, new Set(), new Set(), seed, steps);
      continue;
    }

    if (action === 'outer_edge_drop') {
      const edges: readonly DockEdge[] = ['left', 'right', 'top', 'bottom'];
      const edge = rng.pick(edges);
      const floatId = `flt${catalogSeq++}`;
      const before = stateLive;
      const { involvedBranchIndices, droppedTree } = oracle.onOuterEdgeDrop(floatId, edge);
      stateLive = rememberPlacement({ ...stateLive, layout: droppedTree }, floatId);
      stateUrl = rememberPlacement({ ...stateUrl, layout: droppedTree }, floatId);
      shown = [...shown, floatId];
      universe.add(floatId);
      steps.push(`outer_edge_drop ${floatId} -> ${edge}`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRecordBoundsAndUniqueness(stateLive, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, involvedBranchIndices, new Set(), seed, steps);
      if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
        fail(seed, 'Oracle: outer_edge_drop mismatch', steps, `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
      }
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant: live and URL agree', steps, 'Diverged after outer_edge_drop');
      }
      continue;
    }

    if (action === 'depart_and_return' && movable.length > 0 && absent.length > 0) {
      const depPool = markedLive.length > 0 && rng.next() < 0.75 ? markedLive : movable;
      const depCount = 1 + rng.int(Math.min(2, depPool.length));
      const departing = rng.shuffle(depPool).slice(0, depCount);
      const retPool = rng.next() < 0.5 && capItems.some(id => absent.includes(id))
        ? absent.filter(id => capItems.includes(id))
        : absent;
      const retCount = 1 + rng.int(Math.min(2, retPool.length));
      const returning = rng.shuffle(retPool).slice(0, retCount);
      const before = stateLive;
      const nextShown = [...shown.filter(id => !departing.includes(id)), ...returning];
      const spec = stage(...nextShown);

      stateLive = readLive(before, spec);
      stateUrl = readUrl(stateUrl, spec);
      shown = nextShown;
      const { involvedBeforeIndices, evictedBeforeIndices } = oracle.onTransition(nextShown);
      steps.push(`depart_and_return depart=[${departing.join(', ')}] return=[${returning.join(', ')}]`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRecordBoundsAndUniqueness(stateLive, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, involvedBeforeIndices, evictedBeforeIndices, seed, steps);
      if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
        fail(seed, 'Oracle: simultaneous depart+return mismatch', steps,
          `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
      }
      if ((stateLive.keptPlacements?.length ?? 0) !== oracle.tracked.length) {
        fail(seed, 'Oracle: simultaneous depart+return record count mismatch', steps,
          `expected=${oracle.tracked.length} actual=${stateLive.keptPlacements?.length ?? 0}\nactualRecs=${JSON.stringify(stateLive.keptPlacements)}`);
      }
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant: live and URL agree', steps,
          `live=${JSON.stringify(stateLive)}\nurl=${JSON.stringify(stateUrl)}`);
      }
      continue;
    }

    if (action === 'depart' && movable.length > 0) {
      const pool = markedLive.length > 0 && rng.next() < 0.75 ? markedLive : movable;
      const count = 1 + rng.int(pool.length);
      const departing = rng.shuffle(pool).slice(0, count);
      const before = stateLive;
      const nextShown = shown.filter(id => !departing.includes(id));
      const shownAfter = new Set(nextShown);
      const spec = stage(...nextShown);

      stateLive = readLive(before, spec);
      stateUrl = readUrl(stateUrl, spec);
      shown = nextShown;
      const { involvedBeforeIndices, evictedBeforeIndices } = oracle.onDepart(shownAfter);
      steps.push(`depart [${departing.join(', ')}] -> shown=[${shown.filter(id => !capAnchors.has(id)).join(', ')}]`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRecordBoundsAndUniqueness(stateLive, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, involvedBeforeIndices, evictedBeforeIndices, seed, steps);
      if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
        fail(seed, 'Oracle: depart tree mismatch', steps,
          `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
      }
      if ((stateLive.keptPlacements?.length ?? 0) !== oracle.tracked.length) {
        fail(seed, 'Oracle: depart record count mismatch', steps,
          `expected=${oracle.tracked.length} actual=${stateLive.keptPlacements?.length ?? 0}\nactualRecs=${JSON.stringify(stateLive.keptPlacements)}`);
      }
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant: live and URL agree', steps,
          `live=${JSON.stringify(stateLive)}\nurl=${JSON.stringify(stateUrl)}`);
      }
      continue;
    }

    if (action === 'return' && absent.length > 0) {
      const mainAbsent = absent.filter(id => !capItems.includes(id));
      const pool = mainAbsent.length > 0 && rng.next() < 0.85 ? mainAbsent : absent;
      const count = rng.next() < 0.45 ? pool.length : 1 + rng.int(pool.length);
      const returning = rng.shuffle(pool).slice(0, count);
      const before = stateLive;
      const nextShown = [...shown, ...returning];
      const spec = stage(...nextShown);

      stateLive = readLive(before, spec);
      stateUrl = readUrl(stateUrl, spec);
      shown = nextShown;
      const { involvedBeforeIndices } = oracle.onReturn(returning);
      steps.push(`return [${returning.join(', ')}] -> shown=[${shown.filter(id => !capAnchors.has(id)).join(', ')}]`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRecordBoundsAndUniqueness(stateLive, seed, steps);
      assertUninvolvedDeepEqual(before, stateLive, involvedBeforeIndices, new Set(), seed, steps);
      if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
        fail(seed, 'Oracle: strict return outcome mismatch', steps,
          `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
      }
      if ((stateLive.keptPlacements?.length ?? 0) !== oracle.tracked.length) {
        fail(seed, 'Oracle: return record count mismatch', steps,
          `expected=${oracle.tracked.length} actual=${stateLive.keptPlacements?.length ?? 0}\nactualRecs=${JSON.stringify(stateLive.keptPlacements)}`);
      }
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant: live and URL agree', steps,
          `live=${JSON.stringify(stateLive)}\nurl=${JSON.stringify(stateUrl)}`);
      }
    }
  }
}

/** Deliberate at-cap generator: one capture both replaces an existing record AND creates a new record for another branch. */
function runCapReplacementAndNewSequence(seed: number): void {
  scenarioCounts.sequences += 1;
  const rng = createRng(seed);
  const steps: string[] = [];

  // Branch A: row([s0, s1, s2], trend, a1, a2) with a1, a2 marked.
  // Branch B: row([t0, t1], b0, b1) with b1 marked.
  const wA = reweight([20 + rng.int(30), 15 + rng.int(25), 15 + rng.int(25)]);
  const wB = reweight([30 + rng.int(30), 20 + rng.int(30)]);
  const branchA = row(wA, leaf(PRIMARY), leaf('a1'), leaf('a2'));
  const branchB = row(wB, leaf('b0'), leaf('b1'));
  const mainTree = column([50, 50], branchA, branchB);

  const count = KEPT_LIMIT - 1;
  const anchors = Array.from({ length: count }, (_, i) => `u${i}`);
  const items = Array.from({ length: count }, (_, i) => `item-${i}`);
  const strip = row(reweight(anchors.map(() => 1)), ...anchors.map((u, i) => column([50, 50], leaf(u), leaf(items[i]!))));
  const fullTree = canonicalDockTree(column([80, 20], mainTree, strip));
  const initMarks: Record<string, string | true> = {
    ...Object.fromEntries(items.map((id, i) => [id, anchors[i]!] as const)),
    a1: PRIMARY,
    a2: PRIMARY,
    b1: 'b0',
  };

  // Step 0: depart item-0..item-14 -> 15 unrelated records.
  const allLive0 = [PRIMARY, 'a1', 'a2', 'b0', 'b1', ...anchors];
  let stateLive = readLive(saved(fullTree, initMarks), stage(...allLive0));
  let stateUrl = readUrl(saved(fullTree, initMarks), stage(...allLive0));
  const oracle = createOracle(fullTree, initMarks);
  oracle.onDepart(new Set(allLive0));
  steps.push('depart 15 unrelated items -> 15 records');
  assertRecordBoundsAndUniqueness(stateLive, seed, steps);

  // Step 1: depart a1 from branch A -> 16 records (cap reached!).
  const live1 = [PRIMARY, 'a2', 'b0', 'b1', ...anchors];
  let before = stateLive;
  stateLive = readLive(before, stage(...live1));
  stateUrl = readUrl(stateUrl, stage(...live1));
  let dep = oracle.onDepart(new Set(live1));
  steps.push('depart a1 -> 16 records (at cap)');
  assertRecordBoundsAndUniqueness(stateLive, seed, steps);
  assertUninvolvedDeepEqual(before, stateLive, dep.involvedBeforeIndices, dep.evictedBeforeIndices, seed, steps);
  expect(stateLive.keptPlacements).toHaveLength(KEPT_LIMIT);

  // Step 2 (the deliberate case!): in ONE capture, depart a2 (replaces the record for branch A) AND b1 (creates new 17th record for branch B).
  // Exactly item-0 (oldest) must be evicted; item-1..item-14, branch A (with a2), and branch B (with b1) survive at cap 16!
  const live2 = [PRIMARY, 'b0', ...anchors];
  before = stateLive;
  stateLive = readLive(before, stage(...live2));
  stateUrl = readUrl(stateUrl, stage(...live2));
  dep = oracle.onDepart(new Set(live2));
  steps.push('depart [a2, b1] -> replace branch A + new record for branch B at cap -> evict only item-0');

  assertTreeValid(stateLive.layout, live2, seed, steps);
  assertRecordBoundsAndUniqueness(stateLive, seed, steps);
  assertUninvolvedDeepEqual(before, stateLive, dep.involvedBeforeIndices, dep.evictedBeforeIndices, seed, steps);
  if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
    fail(seed, 'Oracle: cap mixed depart mismatch', steps, `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
  }
  if (!sameWorkspaceState(stateLive, stateUrl)) {
    fail(seed, 'Invariant: live and URL agree', steps, 'Diverged after cap mixed depart');
  }

  // Step 3: return item-0 (must join primary as tab), item-1 (must restore split beside u1), and [a1, a2, b1] (a1 joins primary, a2 and b1 restore).
  const returning = rng.shuffle(['item-0', 'item-1', 'a1', 'a2', 'b1']);
  const live3 = [...live2, ...returning];
  before = stateLive;
  stateLive = readLive(before, stage(...live3));
  stateUrl = readUrl(stateUrl, stage(...live3));
  const ret = oracle.onReturn(returning);
  steps.push(`return [${returning.join(', ')}]`);

  assertTreeValid(stateLive.layout, live3, seed, steps);
  assertRecordBoundsAndUniqueness(stateLive, seed, steps);
  assertUninvolvedDeepEqual(before, stateLive, ret.involvedBeforeIndices, new Set(), seed, steps);
  if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
    fail(seed, 'Oracle: cap mixed return mismatch', steps, `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
  }
  if (!sameWorkspaceState(stateLive, stateUrl)) {
    fail(seed, 'Invariant: live and URL agree', steps, 'Diverged after cap mixed return');
  }
}

describe('#3451 placement fixtures F3-1, F3-3, F3-4 and F4-1..F4-3', () => {
  it.each(readers)('%s F3-1: restores only the last marked panel from a departed subtree', (_reader, read) => {
    const layout = row([40, 40, 20], leaf('trend'), column([50, 50], leaf('b'), row([50, 50], leaf('c'), leaf('d'))), leaf('other'));
    const away = read(saved(layout, { b: 'trend', c: 'b', d: 'trend' }), stage('trend', 'other'));
    expect(away.layout).toEqual(row([80, 20], leaf('trend'), leaf('other')));
    const back = read(away, stage('trend', 'b', 'c', 'd', 'other'));
    expect(back.layout).toEqual(row([40, 40, 20], leaf('trend', 'b', 'c'), leaf('d'), leaf('other')));
  });


  it.each(readers)('%s F3-3: replacing a branch record at capacity uses the same slot', (_reader, read) => {
    const mainRow = row([20, 10, 15, 25, 30], leaf('trend'), leaf('b'), leaf('c'), leaf('x'), leaf('y'));
    const { state: start, anchors, items } = buildCapPrefix(mainRow, { b: 'trend', c: 'trend', x: 'y' }, KEPT_LIMIT - 1, read);
    expect(start.keptPlacements).toHaveLength(KEPT_LIMIT - 1);

    const withoutB = read(start, stage('trend', 'c', 'x', 'y', ...anchors));
    expect(withoutB.keptPlacements).toHaveLength(KEPT_LIMIT);
    const withoutBCX = read(withoutB, stage('trend', 'y', ...anchors));
    expect(withoutBCX.keptPlacements).toHaveLength(KEPT_LIMIT);
    expect(withoutBCX.layout.type === 'branch' && sameTreeWithinTol(withoutBCX.layout.children[0]!, row([45, 55], leaf('trend'), leaf('y')))).toBe(true);

    const withOldest = read(withoutBCX, stage('trend', 'y', ...anchors, items[0]!));
    expect(groupOf(withOldest.layout, items[0]!)?.panels).toEqual([items[0]!]);
    expect(groupOf(withOldest.layout, 'trend')?.panels).toEqual(['trend']);

    const restoredAll = read(withoutBCX, stage('trend', 'b', 'c', 'x', 'y', ...anchors));
    expect(restoredAll.layout.type === 'branch' && sameTreeWithinTol(restoredAll.layout.children[0]!, row([45, 25, 30], leaf('trend', 'b', 'c'), leaf('x'), leaf('y')))).toBe(true);
  });

  it.each(readers)('%s F3-4: falls back to primary tab after a catalog tab edits the anchor branch (owner decision 2026-12-02, #3495)', (_reader, read) => {
    const start = row([80, 20], leaf('trend', 'd', 'other'), leaf('third'));
    let state = saved(start);
    state = rememberPlacement({ ...state, layout: movePanel(state.layout, 'd', { panelId: 'trend', position: 'right' }) }, 'd', 'trend');
    state = rememberPlacement({ ...state, layout: movePanel(state.layout, 'other', { panelId: 'd', position: 'left' }) }, 'other', 'd');
    expect(state.layout).toEqual(row([40, 20, 20, 20], leaf('trend'), leaf('other'), leaf('d'), leaf('third')));

    const away = read(state, stage('trend', 'other', 'third'));
    expect(away.layout).toEqual(row([60, 20, 20], leaf('trend'), leaf('other'), leaf('third')));

    const withAdded = read(away, stage('trend', 'added', 'other', 'third'));
    expect(withAdded.layout).toEqual(row([60, 20, 20], leaf('trend', 'added'), leaf('other'), leaf('third')));

    const returned = read(withAdded, stage('trend', 'added', 'other', 'third', 'd'));
    expect(groupsOf(returned.layout)).toEqual([['trend', 'added', 'd'], ['other'], ['third']]);
    expect(sameTreeWithinTol(returned.layout, row([60, 20, 20], leaf('trend', 'added', 'd'), leaf('other'), leaf('third')))).toBe(true);
  });

  it.each(readers)('%s F4-1: simultaneous tab departures keep the last tab in tree order', (_reader, read) => {
    const layout = row([50, 50], leaf('trend'), leaf('a', 'b', 'other'));
    const away = read(saved(layout, { a: 'other', b: 'other' }), stage('trend', 'other'));
    const back = read(away, stage('trend', 'other', 'b', 'a'));
    expect(back.layout).toEqual(row([50, 50], leaf('trend', 'a'), { type: 'group', panels: ['b', 'other'], active: 'other' }));
  });

  it.each(readers)('%s F4-2: drops stale branch record on intervening catalog tab edit so cap never evicts item-0', (_reader, read) => {
    const mainRow = row([20, 10, 15, 25, 30], leaf('trend'), leaf('b'), leaf('c'), leaf('x'), leaf('y'));
    const { state: start, anchors, items } = buildCapPrefix(mainRow, { b: 'trend', c: 'trend', x: 'y' }, KEPT_LIMIT - 1, read);

    const withoutB = read(start, stage('trend', 'c', 'x', 'y', ...anchors));
    expect(withoutB.keptPlacements).toHaveLength(KEPT_LIMIT);

    // Intervening edit: catalog tab `added` joins `trend`.
    const withAdded = read(withoutB, stage('trend', 'added', 'c', 'x', 'y', ...anchors));
    expect(withAdded.layout.type === 'branch'
      && sameTreeWithinTol(withAdded.layout.children[0]!, row([30, 15, 25, 30], leaf('trend', 'added'), leaf('c'), leaf('x'), leaf('y')))).toBe(true);

    // c and x depart: old [b] record is dropped and replaced by one fresh record for x.
    // Never two records for one branch -> item-0 is NOT evicted at the 16-record cap.
    const withoutBCX = read(withAdded, stage('trend', 'added', 'y', ...anchors));
    expect(withoutBCX.keptPlacements).toHaveLength(KEPT_LIMIT);
    assertRecordBoundsAndUniqueness(withoutBCX, 42, ['F4-2 after c,x depart']);

    // item-0 survived and restores as its own split beside u0.
    const withOldest = read(withoutBCX, stage('trend', 'added', 'y', ...anchors, items[0]!));
    expect(groupOf(withOldest.layout, items[0]!)?.panels).toEqual([items[0]!]);
    expect(groupOf(withOldest.layout, 'trend')?.panels).toEqual(['trend', 'added']);

    // x takes its share from y. c joins the primary tabs.
    const restoredCX = read(withoutBCX, stage('trend', 'added', 'c', 'x', 'y', ...anchors));
    expect(restoredCX.layout.type === 'branch'
      && sameTreeWithinTol(restoredCX.layout.children[0]!, row([45, 25, 30], leaf('trend', 'added', 'c'), leaf('x'), leaf('y')))).toBe(true);

    // b lost its kept placement and joins primary as a tab.
    const withB = read(restoredCX, stage('trend', 'added', 'c', 'x', 'y', 'b', ...anchors));
    expect(groupOf(withB.layout, 'b')?.panels).toEqual(['trend', 'added', 'c', 'b']);
  });

  it.each(readers)('%s F4-3: drops older record after explicit move and restores the fresh live order and shares', (_reader, read) => {
    const startLayout = row([20, 20, 30, 30], leaf('p'), leaf('trend'), leaf('q'), leaf('y'));
    const withoutQ = read(saved(startLayout, { q: 'y' }), stage('p', 'trend', 'y'));
    expect(sameTreeWithinTol(withoutQ.layout, row([20, 20, 60], leaf('p'), leaf('trend'), leaf('y')))).toBe(true);

    // Explicit user move: split p to the left of y.
    const moved = rememberPlacement(
      { ...withoutQ, layout: movePanel(withoutQ.layout, 'p', { panelId: 'y', position: 'left' }) },
      'p',
      'y',
    );
    const editedLive = row([25, 37.5, 37.5], leaf('trend'), leaf('p'), leaf('y'));
    expect(sameTreeWithinTol(moved.layout, editedLive)).toBe(true);

    // p debits y while q stays absent.
    const withoutP = read(moved, stage('trend', 'y'));
    expect(sameTreeWithinTol(withoutP.layout, row([25, 75], leaf('trend'), leaf('y')))).toBe(true);
    const returnedP = read(withoutP, stage('trend', 'p', 'y'));
    expect(sameTreeWithinTol(returnedP.layout, row([25, 37.5, 37.5], leaf('trend'), leaf('p'), leaf('y')))).toBe(true);

    // q later returns and joins primary as a tab.
    const returnedQ = read(returnedP, stage('trend', 'p', 'y', 'q'));
    expect(sameTreeWithinTol(returnedQ.layout, row([25, 37.5, 37.5], leaf('trend', 'q'), leaf('p'), leaf('y')))).toBe(true);
  });

  it.each(readers)('%s restores the recorded share and keeps the other sibling after a user sash resize', (_reader, read) => {
    const start = row([40, 30, 30], leaf('trend'), leaf('a'), leaf('b'));
    const away = read(saved(start, { a: 'trend' }), stage('trend', 'b'));
    expect(sameTreeWithinTol(away.layout, row([70, 30], leaf('trend'), leaf('b')))).toBe(true);

    for (const delta of [0.05, -15]) {
      const resized = engineRoundTrip(resizeBoundary(away.layout, [], 0, delta, [10, 10])) as Branch;
      const back = read({ ...away, layout: resized }, stage('trend', 'a', 'b'));
      expect(groupsOf(back.layout)).toEqual([['trend'], ['a'], ['b']]);
      const [first, returned, last] = (back.layout as Branch).sizes;
      expect(returned).toBeCloseTo(30, 10);
      expect(first).toBeCloseTo(resized.sizes[0]! - 30, 10);
      expect(last).toBeCloseTo(resized.sizes[1]!, 10);
    }
  });


  it.each(readers)('%s joins a returning panel as a tab after an explicit split edits its branch', (_reader, read) => {
    const layout = row([20, 30, 50], leaf('trend'), leaf('a'), leaf('b'));
    const away = read(saved(layout, { a: 'trend' }), stage('trend', 'b'));
    const split = movePanel(away.layout, 'b', { panelId: 'trend', position: 'top' });
    const edited = rememberPlacement({ ...away, layout: split }, 'b', 'trend');
    expect(groupOf(read(edited, stage('trend', 'a', 'b')).layout, 'a')?.panels).toEqual(['trend', 'a']);
  });

  it.each(readers)('%s falls back to tabs when catalog membership changes the branch structure', (_reader, read) => {
    const layout = row([20, 30, 50], leaf('trend'), leaf('a'), leaf('b'));
    const away = read(saved(layout, { a: 'trend' }), stage('trend', 'b'));
    const edited = read(away, stage('trend', 'b', 'new'));
    expect(groupOf(read(edited, stage('trend', 'a', 'b', 'new')).layout, 'a')?.panels).toEqual(['trend', 'new', 'a']);
  });
});

const stackStage = (...panelIds: string[]): WorkspaceSpec => ({
  panelIds,
  primaryId: PRIMARY,
  initialMode: 'stack',
  initialPreset: 'base',
  presets: [{ id: 'base', layout: { type: 'group', panels: [PRIMARY] } }],
});

describe('#3451 fixed transition order and return fallbacks', () => {
  it.each(readers)('%s F9-1 restores the anchor of an incoming declaration', (_reader, read) => {
    const original = row([60, 40], leaf('trend'), leaf('a'));
    const away = read(saved(original, { a: 'trend' }), stage('trend'));
    const back = read(away, { ...stage('trend', 'a', 'x'), panelSplits: { x: { before: 'a', share: 25 } } });
    expect(groupsOf(back.layout)).toEqual([['trend'], ['x'], ['a']]);
  });

  it.each(readers.flatMap(([reader, read]) => [true, false].map(declared => ({ reader, read, declared }))))(
    '$reader F9-1 restores before an ordinary arrival with unrelated declaration=$declared', ({ read, declared }) => {
      const original = column([70, 30], row([50, 30, 20], leaf('trend'), leaf('a'), leaf('b')), leaf('q'));
      const away = read(saved(original, { a: 'trend' }), stage('trend', 'b', 'q'));
      const back = read(away, declared
        ? { ...stage('trend', 'a', 'b', 'q', 'x', 'y'), panelSplits: { y: { before: 'q', share: 25 } } }
        : stage('trend', 'a', 'b', 'q', 'x'));
      const firstBranch = (back.layout as Branch).children[0];
      expect(firstBranch).toEqual(row([50, 30, 20], leaf('trend', 'x'), leaf('a'), leaf('b')));
      expect(groupsOf(back.layout)).toEqual([['trend', 'x'], ['a'], ['b'], ...(declared ? [['y']] : []), ['q']]);
    },
  );

  it.each(readers)('%s F9-2 ignores a saved record missing its position', (_reader, read) => {
    const away = read(saved(row([60, 40], leaf('trend'), leaf('a')), { a: 'trend' }), stage('trend'));
    const [{ outside: _outside, ...record }] = away.keptPlacements!;
    const back = read({ ...away, keptPlacements: [record] }, {
      ...stage('trend', 'a', 'x'), panelSplits: { x: { before: 'trend', share: 25 } },
    });
    expect(groupsOf(back.layout)).toEqual([['x'], ['trend', 'a']]);
  });

  it.each(readers)('%s F9-2 explicit root position uses the whole live root', (_reader, read) => {
    const away = read(saved(row([60, 40], leaf('trend'), leaf('a')), { a: 'trend' }), stage('trend'));
    const [{ outside, ...record }] = away.keptPlacements!;
    expect(outside).toEqual([]);
    const panelSplits = { x: { before: 'trend', share: 25 } };
    const edited = read(away, { ...stage('trend', 'x'), panelSplits });
    const back = read({ ...edited, keptPlacements: [{ ...record, outside: [] }] }, {
      ...stage('trend', 'a', 'x'), panelSplits,
    });
    expect(groupsOf(back.layout)).toEqual([['x'], ['trend', 'a']]);
  });

  it.each(readers)('%s F9-2 reads a v1 layout with no placement fields', (_reader, read) => {
    const original = saved(row([60, 40], leaf('trend'), leaf('b')));
    expect(read(original, stage('trend', 'b'))).toEqual(original);
  });

  it.each(readers.flatMap(([reader, read]) => (['stack split-before', 'stack below', 'stack shared row', 'fit split-before'] as const)
    .map(declaration => ({ reader, read, declaration }))))(
    '$reader F9-3 Delete keeps tab fallback through $declaration', ({ read, declaration }) => {
      const fit = declaration === 'fit split-before';
      const spec = fit ? stage : stackStage;
      const tree = (fit ? row : column)([40, 30, 30], leaf('trend'), leaf('a'), leaf('b'));
      const start = saved(tree, { a: 'trend', b: 'trend' });
      const away = read(fit ? start : withRows(start, 'stack', [400, 300, 300]), spec('trend', 'b'));
      expect(away.keptPlacements?.[0]?.absent).toEqual(['a']);
      const deleted = purgePanelPlacement(away, 'b');
      const placement = {
        'stack split-before': { panelSplits: { a: { before: 'trend', share: 25 } } },
        'stack below': { below: ['a'] },
        'stack shared row': { sharedRows: [{ id: 'a-row', panels: ['a'] }] },
        'fit split-before': { panelSplits: { a: { before: 'trend', share: 25 } } },
      }[declaration];
      expect(groupsOf(read(deleted, { ...spec('trend', 'a'), ...placement }).layout)).toEqual([['trend', 'a']]);
      expect(deleted.tabOnReturn).toEqual(['a']);
      expect(deleted.movedPanels).toBeUndefined();
      expect(deleted.keptPlacements).toBeUndefined();
    },
  );

  it.each(readers.flatMap(([reader, read]) => [[0.005, 0.005, 99.99], [0.00390625, 0.0078125, 99.98828125]]
    .map(sizes => ({ reader, read, sizes }))))(
    '$reader F9-4 repays the exact untouched shares $sizes', ({ read, sizes }) => {
      const original = row(sizes, leaf('trend'), leaf('a'), leaf('b'));
      const away = read(saved(original, { a: 'trend' }), stage('trend', 'b'));
      expect(read(away, stage('trend', 'a', 'b')).layout).toEqual(original);
    },
  );

  it.each(readers)('%s F9-6 restores tab order while keeping the live active tab', (_reader, read) => {
    const original = leaf('trend', 'a', 'b');
    const away = read(saved(original, { a: 'trend' }), stage('trend', 'b'));
    const edited = { ...away, layout: activatePanel(away.layout, 'b') };
    expect(read(edited, stage('trend', 'a', 'b')).layout).toEqual(activatePanel(original, 'b'));
  });
});

describe('#3451 direct branch restoration', () => {
  it.each(readers)('%s F8-1 joins as a tab after an unmarked sibling leaves', (_reader, read) => {
    const original = row([25, 25, 25, 25], leaf('trend'), leaf('a'), leaf('b'), leaf('c'));
    const away = read(saved(original, { a: 'trend' }), stage('trend', 'b', 'c'));
    const edited = read(away, stage('trend', 'c'));
    expect(groupsOf(read(edited, stage('trend', 'a', 'c')).layout)).toEqual([['trend', 'a'], ['c']]);
  });

  it.each(readers)('%s F8-1 joins as a tab after a declared sibling is added', (_reader, read) => {
    const original = row([50, 25, 25], leaf('trend'), leaf('a'), leaf('b'));
    const panelSplits = { x: { before: 'trend', share: 25 } };
    const away = read(saved(original, { a: 'trend' }), stage('trend', 'b'));
    const edited = read(away, { ...stage('trend', 'b', 'x'), panelSplits });
    expect(groupsOf(read(edited, { ...stage('trend', 'a', 'b', 'x'), panelSplits }).layout))
      .toEqual([['x'], ['trend', 'a'], ['b']]);
  });

  it.each(readers)('%s F8-1 joins as a tab after a declared bottom row is added', (_reader, read) => {
    const original = column([40, 35, 25], leaf('trend'), leaf('a'), leaf('b'));
    const away = read(withRows(saved(original, { a: 'trend' }), 'stack', [400, 350, 250]), stackStage('trend', 'b'));
    const edited = read(away, { ...stackStage('trend', 'b', 'x'), below: ['x'] });
    expect(groupsOf(read(edited, { ...stackStage('trend', 'a', 'b', 'x'), below: ['x'] }).layout))
      .toEqual([['trend', 'a'], ['b'], ['x']]);
  });

  it.each(readers.flatMap(([reader, read]) => (['split-before', 'below', 'shared row'] as const)
    .map(declaration => ({ reader, read, declaration }))))('$reader F8-2 superseded $declaration joins as a tab', ({ read, declaration }) => {
    const direction = declaration === 'split-before' ? row : column;
    const spec = declaration === 'split-before' ? stage : stackStage;
    const original = direction([30, 30, 40], leaf('trend'), leaf('a'), leaf('b'));
    const start = saved(original, { a: 'trend', b: 'trend' });
    const first = read(direction === row ? start : withRows(start, 'stack', [300, 300, 400]), spec('trend', 'b'));
    const away = read(first, spec('trend'));
    const declarations = {
      'split-before': { panelSplits: { a: { before: 'trend', share: 25 } } },
      below: { below: ['a'] },
      'shared row': { sharedRows: [{ id: 'a-row', panels: ['a'] }] },
    };
    const both = read(away, { ...spec('trend', 'a', 'b'), ...declarations[declaration] });
    expect(groupsOf(both.layout)).toEqual([['trend', 'a'], ['b']]);
  });

  it.each(readers)('%s clears the tab fallback on return, Delete, preset or reset', (_reader, read) => {
    const original = column([30, 30, 40], leaf('trend'), leaf('a'), leaf('b'));
    const first = read(saved(original, { a: 'trend', b: 'trend' }), stage('trend', 'b'));
    const away = read(first, stage('trend'));
    const spec = { ...stage('trend', 'a'), below: ['a'] };
    const preset = spec.presets[0]!;
    expect(away.tabOnReturn).toContain('a');
    const returned = read(away, spec);
    expect(returned.tabOnReturn).not.toContain('a');
    for (const cleared of [purgePanelPlacement(away, 'a'), applyPreset(away, preset), resetLayout(away, preset)]) {
      expect(cleared.tabOnReturn).toBeUndefined();
      expect(groupsOf(read(cleared, spec).layout)).toEqual([['trend'], ['a']]);
    }
  });

  it.each(readers)('%s F8-3 selects the last departure across nested splits', (_reader, read) => {
    const inner = column([50, 50], leaf('x'), leaf('z'));
    const marks = { b: 'x', z: 'x' };
    const insideLast = column([50, 50], leaf('trend'), row([50, 50], leaf('b'), inner));
    const away = read(saved(insideLast, marks), stage('trend', 'x'));
    expect(away.keptPlacements?.map(record => record.absent[0])).toEqual(['z']);
    expect(groupsOf(read(away, stage('trend', 'b', 'x', 'z')).layout)).toEqual([['trend', 'b'], ['x'], ['z']]);

    const outsideLast = column([50, 50], leaf('trend'), row([50, 50], inner, leaf('b')));
    const reverse = read(saved(outsideLast, marks), stage('trend', 'x'));
    expect(reverse.keptPlacements?.map(record => record.absent[0])).toEqual(['b']);
    expect(groupsOf(read(reverse, stage('trend', 'b', 'x', 'z')).layout)).toEqual([['trend', 'z'], ['x'], ['b']]);
  });

  it.each(readers)('%s F8-5 returns a recorded share below the donor minimum exactly', (_reader, read) => {
    const original = row([0.005, 60, 39.995], leaf('a'), leaf('trend'), leaf('b'));
    const away = read(saved(original, { a: 'trend' }), stage('trend', 'b'));
    expect(sameTreeWithinTol(read(away, stage('trend', 'a', 'b')).layout, original)).toBe(true);
  });

  it.each(readers)('%s reopens an original two-child split after its collapse to one child', (_reader, read) => {
    const original = row([65, 35], leaf('trend'), leaf('a'));
    const away = read(saved(original, { a: 'trend' }), stage('trend'));
    expect(away.layout).toEqual(leaf('trend'));
    expect(read(away, stage('trend', 'a')).layout).toEqual(original);
  });
});

describe('#3451 recipient-based replay', () => {
  it.each(readers)('%s repeats six untouched split round trips without drift', (_reader, read) => {
    const cases = [
      [row([40, 30, 30], leaf('trend'), leaf('d'), leaf('e')), { d: 'e' }, ['trend', 'e']],
      [column([40, 30, 30], leaf('trend'), leaf('d'), row([25, 75], leaf('e'), leaf('f'))), { d: true }, ['trend', 'e', 'f']],
      [row([50, 50], leaf('trend'), column([40, 30, 30], leaf('e'), leaf('d'), leaf('f'))), { d: 'f' }, ['trend', 'e', 'f']],
    ] as const;
    for (const [original, marks, visible] of cases) {
      let state = saved(original, marks);
      for (let trip = 0; trip < 6; trip++) {
        state = read(read(state, stage(...visible)), stage(...panelOrder(original)));
        expect(state.layout).toEqual(original);
      }
    }
  });

  it.each(readers)('%s takes the recorded share from the resized recipient alone', (_reader, read) => {
    const original = row([40, 30, 30], leaf('trend'), leaf('d'), leaf('e'));
    const away = read(saved(original, { d: 'e' }), stage('trend', 'e'));
    expect(away.layout).toEqual(row([40, 60], leaf('trend'), leaf('e')));
    const resized = resizeBoundary(away.layout, [], 0, 10, [10, 10]);
    expect(read({ ...away, layout: resized }, stage('trend', 'd', 'e')).layout)
      .toEqual(row([50, 30, 20], leaf('trend'), leaf('d'), leaf('e')));
  });

  it.each(readers)('%s spreads only the recipient shortfall proportionally among other siblings', (_reader, read) => {
    const original = row([40, 30, 10, 20], leaf('trend'), leaf('d'), leaf('e'), leaf('f'));
    const away = read(saved(original, { d: 'e' }), stage('trend', 'e', 'f'));
    const resized = resizeBoundary(away.layout, [], 0, 20, [10, 10]);
    const back = read({ ...away, layout: resized }, stage('trend', 'd', 'e', 'f'));
    expect((back.layout as Branch).sizes).toEqual([52.4925, 30, 0.01, 17.4975].map(value => expect.closeTo(value, 9)));
  });

  it.each(readers)('%s takes back a flattened recipient’s share across its live children', (_reader, read) => {
    const nested = column([50, 50], leaf('gone'), row([60, 40], leaf('x'), leaf('y')));
    const initial = row([30, 40, 30], leaf('d'), nested, leaf('trend'));
    const away = read(saved(initial, { d: 'x' }), stage('x', 'y', 'trend'));
    expect(sameTreeWithinTol(away.layout, row([42, 28, 30], leaf('x'), leaf('y'), leaf('trend')))).toBe(true);
    const resized = row([50, 20, 30], leaf('x'), leaf('y'), leaf('trend'));
    const back = read({ ...away, layout: resized }, stage('x', 'y', 'trend', 'd'));
    expect(sameTreeWithinTol(back.layout, row([30, 200 / 7, 80 / 7, 30], leaf('d'), leaf('x'), leaf('y'), leaf('trend')))).toBe(true);
  });

  it.each(readers)('%s joins as a tab after a catalog edit even if the old shape later reappears', (_reader, read) => {
    const initial = row([40, 30, 30], leaf('trend'), leaf('d'), leaf('e'));
    const away = read(saved(initial, { d: 'e' }), stage('trend', 'e'));
    const edited = read(away, stage('trend', 'e', 'catalog'));
    const reverted = read(edited, stage('trend', 'e'));
    expect(reverted.layout).toEqual(away.layout);
    expect(read(reverted, stage('trend', 'd', 'e')).layout).toEqual(row([40, 60], leaf('trend', 'd'), leaf('e')));
  });

  it.each(readers)('%s only the last one restores across staggered departures', (_reader, read) => {
    const original = row([25, 20, 15, 25, 15], leaf('trend'), leaf('b'), leaf('d'), leaf('e'), leaf('f'));
    const first = read(saved(original, { b: 'trend', d: 'e' }), stage('trend', 'd', 'e', 'f'));
    const away = read(first, stage('trend', 'e', 'f'));
    expect(away.layout).toEqual(row([45, 40, 15], leaf('trend'), leaf('e'), leaf('f')));
    const last = read(away, stage('trend', 'd', 'e', 'f'));
    expect(last.layout).toEqual(row([45, 15, 25, 15], leaf('trend'), leaf('d'), leaf('e'), leaf('f')));
    const both = read(away, stage('trend', 'b', 'd', 'e', 'f'));
    expect(both.layout).toEqual(row([45, 15, 25, 15], leaf('trend', 'b'), leaf('d'), leaf('e'), leaf('f')));
    expect(both).toEqual(read(last, stage('trend', 'b', 'd', 'e', 'f')));
  });

  it.each(readers)('%s F7-1: the last departure records its resized share and the earlier one joins as a tab', (_reader, read) => {
    const initial = row([20, 20, 20, 40], leaf('trend'), leaf('b'), leaf('c'), leaf('d'));
    const first = read(saved(initial, { b: 'trend', c: 'd' }), stage('trend', 'b', 'd'));
    const resized = engineRoundTrip(resizeBoundary(first.layout, [], 0, -10, [10, 10]));
    const away = read({ ...first, layout: resized }, stage('trend', 'd'));
    const last = read(away, stage('trend', 'b', 'd'));
    expect(last.layout).toEqual(row([10, 30, 60], leaf('trend'), leaf('b'), leaf('d')));
    expect(read(last, stage('trend', 'b', 'c', 'd')).layout)
      .toEqual(row([10, 30, 60], leaf('trend', 'c'), leaf('b'), leaf('d')));
  });

  it.each(readers)('%s F7-2: returning a discarded tab cannot reopen its old split', (_reader, read) => {
    const initial = row([30, 40, 30], leaf('a', 'b'), leaf('trend'), leaf('r'));
    const away = read(saved(initial, { a: 'r', b: 'r', r: 'trend' }), stage('trend'));
    const beforeSwap = read(away, stage('trend', 'a', 'r'));
    expect(beforeSwap.layout).toEqual(row([70, 30], leaf('trend', 'a'), leaf('r')));
    const expected = row([70, 30], leaf('trend', 'b'), leaf('r'));
    expect(read(beforeSwap, stage('trend', 'b', 'r')).layout).toEqual(expected);
    const afterDeparture = read(beforeSwap, stage('trend', 'r'));
    expect(read(afterDeparture, stage('trend', 'b', 'r')).layout).toEqual(expected);
  });

  it.each(readers)('%s restores only the latest stack row at its recorded px', (_reader, read) => {
    const original = column([40, 30, 30], leaf('trend'), leaf('a'), leaf('b'));
    const stacked = withRows(saved(original, { a: 'trend', b: 'a' }), 'stack', [400, 300, 300]);
    const first = read(stacked, stackStage('trend', 'a'));
    expect(first.rows).toEqual([400, 300]);
    const away = read(first, stackStage('trend'));
    expect(away.rows).toEqual([400]);
    const intermediate = read(away, stackStage('trend', 'a'));
    const both = read(away, stackStage('trend', 'a', 'b'));
    expect(intermediate.rows).toEqual([400, 300]);
    expect(both.rows).toEqual([400, 300]);
    expect(groupsOf(both.layout)).toEqual([['trend', 'b'], ['a']]);
    expect(both).toEqual(read(intermediate, stackStage('trend', 'a', 'b')));
  });

  it.each(readers)('%s stack departure does not grow any row', (_reader, read) => {
    const original = column([40, 30, 30], leaf('trend'), leaf('d'), leaf('e'));
    const stacked = withRows(saved(original, { d: 'trend' }), 'stack', [400, 300, 300]);
    const away = read(stacked, stackStage('trend', 'e'));
    expect(groupsOf(away.layout)).toEqual([['trend'], ['e']]);
    expect(away.rows).toEqual([400, 300]);
  });

  it.each(readers)('%s stack user resize kept while the returning row recovers its recorded px', (_reader, read) => {
    const original = column([40, 30, 30], leaf('trend'), leaf('d'), leaf('e'));
    const stacked = withRows(saved(original, { d: 'trend' }), 'stack', [400, 300, 300]);
    const away = read(stacked, stackStage('trend', 'e'));
    const resized = withRows(away, 'stack', [450, 350]);
    const back = read(resized, stackStage('trend', 'd', 'e'));
    expect(groupsOf(back.layout)).toEqual([['trend'], ['d'], ['e']]);
    expect(back.rows).toEqual([450, 300, 350]);
  });

  it.each(readers)('%s keeps surviving stack row px after a measured height cap', (_reader, read) => {
    const original = column([40, 30, 30], leaf('trend'), leaf('d'), leaf('e'));
    const stacked = withRows(saved(original, { d: 'trend' }), 'stack', [400, 300, 300]);
    const away = read(stacked, stackStage('trend', 'e'));
    const capped = withAdjustedRowHeights(away, [350, 300], []);
    expect(read(capped, stackStage('trend', 'd', 'e')).rows).toEqual([350, 300, 300]);
  });

  it.each(readers)('%s restores exact stack rows across six untouched round trips', (_reader, read) => {
    const original = column([40, 30, 30], leaf('trend'), leaf('d'), leaf('e'));
    let state = withRows(saved(original, { d: 'e' }), 'stack', [400, 300, 300]);
    const awayHeights = [];
    for (let trip = 0; trip < 6; trip++) {
      const away = read(state, stackStage('trend', 'e'));
      awayHeights.push(away.rows);
      state = read(away, stackStage('trend', 'd', 'e'));
      expect(state.rows).toEqual([400, 300, 300]);
      expect(state.layout).toEqual(original);
    }
    expect(awayHeights).toEqual(Array.from({ length: 6 }, () => [400, 300]));
  });
});

const STACK_ENV: RowEnv = {
  minimum: () => ROW_MIN_HEIGHT,
  maximum: 2000,
  baseline: 720,
  oneRow: 720,
};

describe('#3451 round-5 findings fixtures F5-1..F5-4, F5-6, F5-7', () => {
  it.each(readers)('%s F5-1/F6-2: restores a nested panel after sub-1000px rounding and a resize elsewhere', (_reader, read) => {
    const inner = column([100 / 3, 100 / 3, 100 / 3], leaf('trend'), leaf('a'), leaf('b'));
    const original = row([50, 50], inner, column([50, 50], leaf('c'), leaf('d')));
    const away = read(saved(original, { a: 'trend' }), stage('trend', 'b', 'c', 'd'));
    const unrelated = resizeBoundary(away.layout, [1], 0, 15, [10, 10]);
    const reported = engineIntegerPxRoundTrip(unrelated, { width: 1440, height: 400 }) as Branch;
    const live = reported.children[0] as Branch;
    expect(live.sizes).toEqual([66.75, 33.25]);
    const result = read({ ...away, layout: reported }, stage('trend', 'a', 'b', 'c', 'd'));
    expect(groupsOf(result.layout)).toEqual([['trend'], ['a'], ['b'], ['c'], ['d']]);
    const [trend, a, b] = ((result.layout as Branch).children[0] as Branch).sizes;
    expect(a).toBeCloseTo(100 / 3, 10);
    expect(trend).toBeCloseTo(66.75 - 100 / 3, 10);
    expect(b).toBeCloseTo(33.25, 10);
  });

  it.each(readers)('%s restores after container and ancestor resizes while preserving live shares', (_reader, read) => {
    const inner = row([30, 30, 40], leaf('trend'), leaf('a'), leaf('b'));
    const original = column([50, 50], inner, leaf('c'));
    const away = read(saved(original, { a: 'trend' }), stage('trend', 'b', 'c'));
    const ancestor = resizeBoundary(away.layout, [], 0, 15, [10, 10]);
    const rounded = engineIntegerPxRoundTrip(ancestor, { width: 741, height: 620 }) as Branch;
    const live = rounded.children[0] as Branch;
    // A container-only layout emits no persisted resize report. The next sash report uses the new geometry.
    const windowOnly = read(away, stage('trend', 'a', 'b', 'c'));
    expect(groupsOf(windowOnly.layout)).toEqual([['trend'], ['a'], ['b'], ['c']]);
    const beforeWindow = (away.layout as Branch).children[0] as Branch;
    const [windowTrend, windowReturning, windowB] = ((windowOnly.layout as Branch).children[0] as Branch).sizes;
    expect(windowReturning).toBeCloseTo(30, 10);
    expect(windowTrend).toBeCloseTo(beforeWindow.sizes[0]! - 30, 10);
    expect(windowB).toBeCloseTo(beforeWindow.sizes[1]!, 10);

    const back = read({ ...away, layout: rounded }, stage('trend', 'a', 'b', 'c'));
    expect(groupsOf(back.layout)).toEqual([['trend'], ['a'], ['b'], ['c']]);
    expect((back.layout as Branch).sizes).toEqual(rounded.sizes);
    const [trend, a, b] = ((back.layout as Branch).children[0] as Branch).sizes;
    expect(a).toBeCloseTo(30, 10);
    expect(trend).toBeCloseTo(live.sizes[0]! - 30, 10);
    expect(b).toBeCloseTo(live.sizes[1]!, 10);
  });

  it.each(readers.flatMap(([reader, read]) => ([['pointer', 456], ['keyboard', 424]] as const)
    .map(([gesture, height]) => ({ reader, read, gesture, height }))))('$reader F6-1: $gesture row resize keeps live px and restores the recorded row px', ({ read, height }) => {
    const original = column([40, 30, 30], leaf('trend'), leaf('a'), leaf('b'));
    const stacked = withRows(saved(original, { a: 'trend' }), 'stack', [400, 300, 300]);
    const away = read(stacked, stackStage('trend', 'b'));
    // Both row separator gestures publish the changed row and the untouched heights through withRows.
    const resized = withRows(away, 'stack', [height, 300]);
    expect(resized.keptPlacements).toEqual(away.keptPlacements);
    const back = read(resized, stackStage('trend', 'a', 'b'));
    expect(groupsOf(back.layout)).toEqual([['trend'], ['a'], ['b']]);
    expect(back.rows).toEqual([height, 300, 300]);
  });

  it.each(readers)('%s restores one panel in a departed split stack row at its recorded px', (_reader, read) => {
    const split = row([65, 35], leaf('a'), leaf('b'));
    const original = column([40, 35, 25], leaf('trend'), split, leaf('c'));
    const stacked = withRows(saved(original, { a: 'trend', b: 'a' }), 'stack', [400, 350, 250]);
    const away = read(stacked, stackStage('trend', 'c'));
    const resized = withRows(away, 'stack', [460, 250]);
    const back = read(resized, stackStage('trend', 'a', 'b', 'c'));
    expect(groupsOf(back.layout)).toEqual([['trend', 'a'], ['b'], ['c']]);
    expect((back.layout as Branch).children[1]).toEqual(leaf('b'));
    expect(back.rows).toEqual([460, 350, 250]);
  });

  it.each(readers)('%s uses the recorded stack row height over a separate shared row preference', (_reader, read) => {
    const sharedRows = [{ id: 'shared', panels: ['a'] }];
    const original = column([40, 35, 25], leaf('trend'), leaf('a'), leaf('b'));
    const stacked = withRows({
      ...saved(original, { a: 'trend' }),
      sharedRowSizes: [{ id: 'shared', height: 520 }],
    }, 'stack', [400, 350, 250]);
    const away = read(stacked, { ...stackStage('trend', 'b'), sharedRows });
    const back = read(away, { ...stackStage('trend', 'a', 'b'), sharedRows });
    expect(back.rows).toEqual([400, 350, 250]);
  });

  it.each(readers)('%s F5-2: measureWorkspaceRows, changeMode, and settleRows preserve the root-column structure across row projections', (_reader, read) => {
    const orig = column([40, 30, 30], leaf('trend'), leaf('a'), leaf('b'));
    const startStack: WorkspaceState = withRows(saved(orig, { a: 'trend', b: 'trend' }), 'stack', [400, 300, 300]);

    // measureWorkspaceRows commits measured heights on a rowless stack state carrying a root-column record.
    const awayA = read(startStack, stackStage('trend', 'b'));
    const rowless = withRows(awayA, 'stack');
    const measured = measureWorkspaceRows(rowless, { ...STACK_ENV, baseline: 1000 });
    const afterMeasure = read(measured, stackStage('trend', 'a', 'b'));
    expect(groupsOf(afterMeasure.layout)).toEqual([['trend'], ['a'], ['b']]);

    // 3. changeMode fit -> stack rewrites root-column shares via withRowShares.
    const fitAway = read(saved(orig, { a: 'trend' }), stage('trend', 'b'));
    const switchedToStack = changeMode(fitAway, 'stack', stackStage('trend', 'b'), { ...STACK_ENV, baseline: 600 });
    const afterModeSwitch = read(switchedToStack, stackStage('trend', 'a', 'b'));
    expect(groupsOf(afterModeSwitch.layout)).toEqual([['trend'], ['a'], ['b']]);

    // 4. Measuring and settling rows cannot recover a branch flattened into its ancestor.
    const sliceOrig = column([50, 50], leaf('top'), row([50, 50], leaf('wrap'), column([75, 10, 15], leaf('trend'), leaf('a'), leaf('b'))));
    const sliceAwayA = read(withRows(saved(sliceOrig, { a: 'trend' }), 'stack', [400, 400]), stackStage('top', 'wrap', 'trend', 'b'));
    const sliceCollapsed = read(sliceAwayA, stackStage('top', 'trend', 'b'));
    const measuredSlice = measureWorkspaceRows(sliceCollapsed, STACK_ENV);
    const settledSlice = settleRows(
      measuredSlice,
      { ...measuredSlice, layout: activatePanel(measuredSlice.layout, 'top') },
      'keep',
      STACK_ENV,
    );
    const afterSettle = read(settledSlice, stackStage('top', 'trend', 'a', 'b'));
    expect(groupsOf(afterSettle.layout)).toEqual([['top'], ['trend', 'a'], ['b']]);
  });

  it.each(readers)('%s F5-3: a new outer placement does not absorb descendant panels', (_reader, read) => {
    const initial = row([50, 50], column([40, 30, 30], leaf('trend'), leaf('a'), leaf('b')), leaf('c'));
    const first = read(saved(initial, { a: 'trend', b: 'trend', c: 'trend' }), stage('trend', 'b', 'c'));
    const away = read(first, stage('trend'));
    const back = read(away, stage('trend', 'a', 'b', 'c'));
    expect(back.layout).toEqual(row([50, 50], leaf('trend', 'a', 'b'), leaf('c')));
  });

  it.each(readers)('%s F5-4/F7-3: cap eviction removes only the oldest record that is still away', (_reader, read) => {
    // 1. Full return of oldest R0 + 2 new departures at cap 16.
    const liveTwo = row([50, 50], column([50, 50], leaf('u16'), leaf('item-16')), column([50, 50], leaf('u17'), leaf('item-17')));
    const main = row([40, 60], leaf('trend'), liveTwo);
    const { state: atCap, anchors, items } = buildCapPrefix(main, { 'item-16': 'u16', 'item-17': 'u17' }, KEPT_LIMIT, read);
    expect(atCap.keptPlacements).toHaveLength(KEPT_LIMIT);

    const simultaneousFull = read(atCap, stage('trend', 'u16', 'u17', ...anchors, items[0]!));
    expect(simultaneousFull.keptPlacements).toHaveLength(KEPT_LIMIT);
    expect(groupOf(simultaneousFull.layout, items[0]!)?.panels).toEqual([items[0]!]);
    expect(groupOf(simultaneousFull.layout, 'trend')?.panels).toEqual(['trend']);
    // item-1 (oldest non-returning) was evicted -> joins primary as tab when returning later.
    const item1Back = read(simultaneousFull, stage('trend', 'u16', 'u17', ...anchors, items[0]!, items[1]!));
    expect(groupOf(item1Back.layout, items[1]!)?.panels).toEqual(['trend', items[1]!]);


  });

  it.each(readers)('%s F7-3: at capacity a return plus one departure evicts no record', (_reader, read) => {
    const main = row([40, 60], leaf('trend'), column([50, 50], leaf('u16'), leaf('item-16')));
    const { state: atCap, anchors, items } = buildCapPrefix(main, { 'item-16': 'u16' }, KEPT_LIMIT, read);
    const swap = read(atCap, stage('trend', 'u16', ...anchors, items[0]!));
    expect(swap.keptPlacements).toHaveLength(KEPT_LIMIT);
    expect(groupOf(swap.layout, items[0]!)?.panels).toEqual([items[0]!]);
    const oldestBack = read(swap, stage('trend', 'u16', ...anchors, items[0]!, items[1]!));
    expect(groupOf(oldestBack.layout, items[1]!)?.panels).toEqual([items[1]!]);
  });

  it.each(readers)('%s F5-6: preserves untouched descendant record after unmarked orthogonal collapse', (_reader, read) => {
    const start = row([20, 30, 50], leaf('trend'), leaf('other'), column([50, 50], leaf('top'), row([50, 50], leaf('x'), leaf('y'))));
    const step1 = read(saved(start, { y: 'x', other: 'trend' }), stage('trend', 'other', 'top', 'x'));
    const step2 = read(step1, stage('trend', 'other', 'x'));
    const step3 = read(step2, stage('trend', 'x'));
    const back = read(step3, stage('trend', 'other', 'x', 'y'));
    expect(groupOf(back.layout, 'y')?.panels).toEqual(['y']);
    expect(groupsOf(back.layout)).toEqual([['trend'], ['other'], ['x'], ['y']]);
    expect(sameTreeWithinTol(back.layout, row([20, 30, 25, 25], leaf('trend'), leaf('other'), leaf('x'), leaf('y')))).toBe(true);
  });

  it.each(readers)('%s F6-3: the later outer slot supersedes a descendant at the same collapsed node', (_reader, read) => {
    const start = row([50, 50], leaf('other'), column([50, 50], leaf('top'), row([50, 50], leaf('trend'), leaf('y'))));
    const awayY = read(saved(start, { y: 'trend', other: 'trend' }), stage('trend', 'other', 'top'));
    const collapsed = read(awayY, stage('trend', 'other'));
    const awayOther = read(collapsed, stage('trend'));
    const returned = read(awayOther, stage('trend', 'other', 'y'));
    expect(groupsOf(returned.layout)).toEqual([['other'], ['trend', 'y']]);
  });

  it.each(readers)('%s F5-7: outer-edge drop with equalShares invalidates root branch instead of false-positive restoring', (_reader, read) => {
    const start = row([25, 25, 50], leaf('trend'), leaf('a'), leaf('b'));
    const away = read(saved(start, { a: 'trend' }), stage('trend', 'b'));
    expect(sameTreeWithinTol(away.layout, row([50, 50], leaf('trend'), leaf('b')))).toBe(true);

    const droppedLayout = outerEdgeDropTree(away.layout, 'f', 'right');
    expect(droppedLayout).toEqual(row([33.33, 33.33, 33.34], leaf('trend'), leaf('b'), leaf('f')));
    const afterDrop = rememberPlacement({ ...away, layout: droppedLayout }, 'f');
    const returned = read(afterDrop, stage('trend', 'b', 'f', 'a'));
    expect(groupsOf(returned.layout)).toEqual([['trend', 'a'], ['b'], ['f']]);
  });
});

/** Deliberate stack-mode seeded generator covering root-column staggered returns and row share projections (F5-2). */
function runStackModeSequence(seed: number): void {
  scenarioCounts.sequences += 1;
  const rng = createRng(seed);
  const steps: string[] = [];
  const rowCount = 3 + rng.int(2); // 3..4 top-level rows
  const panelIds = [PRIMARY, ...Array.from({ length: rowCount - 1 }, (_, i) => `r${i + 1}`)];
  const initialRows = panelIds.map(() => 250 + rng.int(250));
  const initialLayout = withRowShares(column(reweight(initialRows), ...panelIds.map(id => leaf(id))), initialRows);
  const marks: Record<string, string | true> = Object.fromEntries(panelIds.slice(1).map(id => [id, PRIMARY] as const));

  let stateLive: WorkspaceState = withRows(saved(initialLayout, marks), 'stack', initialRows);
  let stateUrl: WorkspaceState = withRows(saved(initialLayout, marks), 'stack', initialRows);
  const oracle = createOracle(initialLayout, marks, initialRows);
  let shown = [...panelIds];
  steps.push(`init stack rows=${JSON.stringify(initialRows)}`);

  for (let step = 0; step < 8; step++) {
    scenarioCounts.steps += 1;
    const absent = panelIds.filter(id => !shown.includes(id));
    const movable = shown.filter(id => id !== PRIMARY);
    const roll = rng.next();
    if (absent.length > 0 && roll >= 0.75) {
      const projected = roll >= 0.875;
      const heights = stateLive.rows!.map((px, index) => px + (index === 0 ? 24 + seed % 80 : 0));
      const edit = (state: WorkspaceState) => projected ? withAdjustedRowHeights(state, heights, []) : withRows(state, 'stack', heights);
      const before = stateLive;
      stateLive = edit(stateLive);
      stateUrl = edit(stateUrl);
      oracle.onStackRows(heights, projected ? 'system' : 'user');
      steps.push(`stack ${projected ? 'projection' : 'resize'} [${heights.join(', ')}]`);
      assertUninvolvedDeepEqual(before, stateLive, new Set(), new Set(), seed, steps);
      continue;
    }
    let nextShown: string[];
    if (absent.length === 0 || (movable.length > 0 && roll < 0.45)) {
      const count = 1 + rng.int(movable.length);
      const dep = rng.shuffle(movable).slice(0, count);
      nextShown = shown.filter(id => !dep.includes(id));
      steps.push(`stack depart [${dep.join(', ')}]`);
    } else if (movable.length > 0 && roll < 0.65) {
      const dep = [rng.pick(movable)];
      const ret = [rng.pick(absent)];
      nextShown = [...shown.filter(id => !dep.includes(id)), ...ret];
      steps.push(`stack depart [${dep.join(', ')}] + return [${ret.join(', ')}]`);
    } else {
      // Bias toward one return when >= 2 absent so F5-2 is heavily exercised.
      const count = absent.length >= 2 && rng.next() < 0.7 ? 1 : 1 + rng.int(absent.length);
      const ret = rng.shuffle(absent).slice(0, count);
      nextShown = [...shown, ...ret];
      steps.push(`stack return [${ret.join(', ')}]`);
    }

    const spec = stackStage(...nextShown);
    stateLive = readLive(stateLive, spec);
    stateUrl = readUrl(stateUrl, spec);
    shown = nextShown;
    oracle.onTransition(nextShown);

    assertTreeValid(stateLive.layout, shown, seed, steps);
    assertRecordBoundsAndUniqueness(stateLive, seed, steps);
    if (!sameTreeWithinTol(stateLive.layout, oracle.tree, 1e-3)) {
      fail(seed, 'Oracle: stack mode layout mismatch', steps,
        `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
    }
    if (JSON.stringify(stateLive.rows) !== JSON.stringify(oracle.rows)) {
      fail(seed, 'Oracle: stack mode rows mismatch', steps,
        `expected=${JSON.stringify(oracle.rows)} actual=${JSON.stringify(stateLive.rows)}`);
    }
    if (!sameWorkspaceState(stateLive, stateUrl)) {
      fail(seed, 'Invariant: live and URL agree', steps, 'Stack mode live vs URL diverged');
    }
  }
}

/** Deliberate 2-step nested departure generator (F5-3) across branch and group descendants. */
function runTwoStepNestedSequence(seed: number): void {
  scenarioCounts.sequences += 1;
  const rng = createRng(seed);
  const steps: string[] = [];
  const isGroupDescendant = rng.next() < 0.5;
  const wOuter = reweight([20 + rng.int(30), 20 + rng.int(30), ...(isGroupDescendant ? [20 + rng.int(30)] : [])]);
  const wInner = reweight([20 + rng.int(30), 15 + rng.int(25), 15 + rng.int(25)]);
  const startTree = isGroupDescendant
    ? row(wOuter, leaf(PRIMARY), leaf('other', 'a', 'b'), leaf('c'))
    : row(wOuter, column(wInner, leaf(PRIMARY), leaf('a'), leaf('b')), leaf('c'));
  const anchor = isGroupDescendant ? 'other' : PRIMARY;
  const initMarks: Record<string, string | true> = { a: anchor, b: anchor, c: anchor };
  const all = isGroupDescendant ? [PRIMARY, 'other', 'a', 'b', 'c'] : [PRIMARY, 'a', 'b', 'c'];

  let stateLive = saved(startTree, initMarks);
  let stateUrl = saved(startTree, initMarks);
  const oracle = createOracle(startTree, initMarks);

  // Step 1: depart a (inner record created).
  const s1 = all.filter(id => id !== 'a');
  stateLive = readLive(stateLive, stage(...s1));
  stateUrl = readUrl(stateUrl, stage(...s1));
  oracle.onTransition(s1);
  steps.push('depart [a]');

  // Step 2: depart [b, c] together across two nested scopes.
  const s2 = s1.filter(id => id !== 'b' && id !== 'c');
  stateLive = readLive(stateLive, stage(...s2));
  stateUrl = readUrl(stateUrl, stage(...s2));
  oracle.onTransition(s2);
  steps.push('depart [b, c]');

  // Step 3: return in random staged or simultaneous order.
  const retOrder = rng.shuffle(['a', 'b', 'c']);
  const chunks = rng.next() < 0.5 ? [retOrder] : [[retOrder[0]!], [retOrder[1]!, retOrder[2]!]];
  let shown = [...s2];
  for (const chunk of chunks) {
    shown = [...shown, ...chunk];
    stateLive = readLive(stateLive, stage(...shown));
    stateUrl = readUrl(stateUrl, stage(...shown));
    oracle.onTransition(shown);
    steps.push(`return [${chunk.join(', ')}]`);

    assertTreeValid(stateLive.layout, shown, seed, steps);
    assertRecordBoundsAndUniqueness(stateLive, seed, steps);
    if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
      fail(seed, 'Oracle: 2-step nested departure mismatch', steps,
        `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
    }
    if (!sameWorkspaceState(stateLive, stateUrl)) {
      fail(seed, 'Invariant: live and URL agree', steps, 'Diverged in 2-step nested departure');
    }
  }
}

/** Exercise declared additions and removals at either a root or a nested slot. */
function runDeclarationSequence(seed: number): void {
  scenarioCounts.sequences++;
  const rng = createRng(seed);
  const nested = rng.next() < 0.5;
  const addSibling = rng.next() < 0.5;
  const returnWithEdit = rng.next() < 0.5;
  const [home, returning, sibling] = reweight([20 + rng.int(40), 10 + rng.int(20), 20 + rng.int(30)]);
  const share = 15 + rng.int(40);
  const wrap = (node: DockNode) => nested ? column([70, 30], node, leaf('outside')) : node;
  const outside = nested ? ['outside'] : [];
  const original = wrap(row([home!, returning!, sibling!], leaf(PRIMARY), leaf('a'), leaf('b')));
  const marks = { a: PRIMARY };
  const awayIds = [PRIMARY, 'b', ...outside];
  const [record] = observations(original, new Set(awayIds), new Map(Object.entries(marks)), new Map());
  const editedIds = [PRIMARY, ...addSibling ? ['b', 'extra'] : [], ...outside];
  const panelSplits = { [addSibling ? 'extra' : 'b']: { before: PRIMARY, share } };
  const recipient = home! + returning!;
  const added = recipient * share / 100;
  const edited = wrap(addSibling ? row([added, recipient - added, sibling!], leaf('extra'), leaf(PRIMARY), leaf('b')) : leaf(PRIMARY));
  expect(recordNode(edited, record!)).toBeUndefined();
  const oracle = createOracle(original, marks);
  oracle.onTransition(awayIds);
  if (!returnWithEdit) oracle.onTransition(editedIds, panelSplits);
  oracle.onTransition([...editedIds, 'a'], panelSplits);
  const expected = oracle.tree;
  for (const [reader, read] of readers) {
    const away = read(saved(original, marks), stage(...awayIds));
    const current = returnWithEdit ? away : read(away, { ...stage(...editedIds), panelSplits });
    const back = read(current, { ...stage(...editedIds, 'a'), panelSplits });
    if (!sameTreeWithinTol(back.layout, expected)) {
      fail(seed, `Oracle: ${reader} declaration edit`, [`nested=${nested} add=${addSibling} simultaneous=${returnWithEdit}`],
        `expected=${JSON.stringify(expected)}\nactual=${JSON.stringify(back.layout)}`);
    }
  }
}

/** Exercise an ordinary arrival, an unrelated split, or a declared return after deleting a peer. */
function runFixedOrderSequence(seed: number, scenario: 'ordinary' | 'unrelated split' | 'delete peer'): void {
  scenarioCounts.sequences++;
  const rng = createRng(seed);
  const mark = { a: rng.pick([PRIMARY, 'b']) };
  const original = column([70, 30],
    row(reweight([10 + rng.int(50), 10 + rng.int(50), 10 + rng.int(50)]), leaf(PRIMARY), leaf('a'), leaf('b')),
    leaf('q'));
  const awayIds = [PRIMARY, 'b', 'q'];
  const deletesPeer = scenario === 'delete peer';
  const unrelated = scenario === 'unrelated split';
  const arrivals = deletesPeer ? ['a'] : ['a', 'x', ...unrelated ? ['y'] : []];
  const ids = [...awayIds.filter(id => !deletesPeer || id !== 'b'), ...arrivals];
  const share = 10 + rng.int(80);
  const panelSplits: Record<string, { before: string; share: number }> = {};
  if (deletesPeer) panelSplits.a = { before: PRIMARY, share };
  if (unrelated) panelSplits.y = { before: 'q', share };
  const oracle = createOracle(original, mark);
  oracle.onTransition(awayIds);
  if (deletesPeer) oracle.onDelete('b', true);
  oracle.onTransition(ids, panelSplits);
  for (const [reader, read] of readers) {
    const away = read(saved(original, mark), stage(...awayIds));
    const current = deletesPeer ? purgePanelPlacement(away, 'b') : away;
    const actual = read(current, { ...stage(...ids), panelSplits });
    if (!sameTreeWithinTol(actual.layout, oracle.tree)) {
      fail(seed, `Oracle: ${reader} fixed transition order`, [scenario],
        `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(actual.layout)}`);
    }
  }
}

describe('#3451 strict placement property tests (seeded random sequences)', () => {
  const BATCHES = [
    { name: 'seeds 1..400', start: 1, count: 400 },
    { name: 'seeds 1001..1400', start: 1001, count: 400 },
    { name: 'seeds 2001..2400', start: 2001, count: 400 },
    { name: 'seeds 3001..3400', start: 3001, count: 400 },
  ] as const;

  it.each(BATCHES)('enforces strict oracle and all 5 invariants across $name ($count sequences)', ({ start, count }) => {
    for (let offset = 0; offset < count; offset++) {
      runSeededSequence(start + offset);
    }
  });

  it('deliberate at-cap generator: one transition replaces an existing record and creates a new branch record (80 seeds)', () => {
    for (let seed = 9001; seed < 9081; seed++) {
      runCapReplacementAndNewSequence(seed);
    }
  });

  it('deliberate stack-mode generator: root-column staggered returns and row projections (200 seeds)', () => {
    for (let seed = 11001; seed < 11201; seed++) {
      runStackModeSequence(seed);
    }
  });

  it('deliberate 2-step nested departure generator: branch and group descendants (120 seeds)', () => {
    for (let seed = 12001; seed < 12121; seed++) {
      runTwoStepNestedSequence(seed);
    }
  });

  it('deliberate declaration generator: adds or removes a split sibling while away (80 seeds)', () => {
    for (let seed = 13001; seed < 13081; seed++) runDeclarationSequence(seed);
  });

  it.each(['ordinary', 'unrelated split', 'delete peer'] as const)('fixed order generator: %s (80 seeds)', scenario => {
    for (let seed = 14001; seed <= 14080; seed++) runFixedOrderSequence(seed, scenario);
  });

  it('F6-3: seeded transition 25599 compares each original live node', () => {
    runSeededSequence(25599);
  });

  if (process.env.WORKSPACE_PLACEMENT_SWEEP === '1') {
    it('additional seeds 20001..28000', () => {
      for (let seed = 20001; seed <= 28000; seed++) runSeededSequence(seed);
    }, 60_000);
  }
  if (process.env.WORKSPACE_PLACEMENT_SWEEP === '2') {
    it('additional seeds 31001..36500', () => {
      for (let seed = 31001; seed <= 35000; seed++) runSeededSequence(seed);
      for (let seed = 35001; seed <= 35500; seed++) runStackModeSequence(seed);
      for (let seed = 35501; seed <= 36000; seed++) runTwoStepNestedSequence(seed);
      const scenarios = ['ordinary', 'unrelated split', 'delete peer'] as const;
      for (let seed = 36001; seed <= 36500; seed++) runFixedOrderSequence(seed, scenarios[seed % scenarios.length]!);
    }, 60_000);
  }

  afterAll(() => {
    // Print deterministic scenario class counts for verification reports.
    console.info('[#3451 property counts]', JSON.stringify(scenarioCounts));
  });
});
