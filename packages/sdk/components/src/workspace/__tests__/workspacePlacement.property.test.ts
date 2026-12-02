import { afterAll, describe, expect, it } from 'vitest';
import { activatePanel, addPanel, groupOf, movePanel, panelOrder, removePanel, resizeBoundary, type DockDropPosition, type DockEdge } from '../../dock/commands';
import { fromEngineLayout, keepStoredSizes, toEngineLayout } from '../../dock/engineModel';
import { canonicalDockTree, dockBranch, dockGroups, isValidDockTree, type DockNode } from '../../dock/schema';
import { purgePanelPlacement, rememberPlacement } from '../workspacePlacement';
import { NEW_ROW_HEIGHT, reconcileRows, ROW_MIN_HEIGHT, topLevelRows, withRowShares } from '../workspaceRows';
import { changeMode, hidePanel, measureWorkspaceRows, sameWorkspaceState, settleRows, updateWorkspacePanels, withRows, type RowEnv, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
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

/** Extract live branch panel IDs owned by a persisted record (works for both new and legacy record shapes). */
function persistedBranchPanels(record: unknown): string[] {
  const raw = record as Record<string, unknown>;
  if ('expected' in raw && raw.expected && typeof raw.expected === 'object') {
    return panelOrder(raw.expected as DockNode);
  }
  if (raw.kind === 'tabs') {
    const group = raw.group as Extract<DockNode, { type: 'group' }>;
    const moved = raw.moved as string[];
    return group.panels.filter(id => !moved.includes(id));
  }
  if (raw.kind === 'split') {
    const blocks = raw.blocks as Array<{ anchor: number; slots: Array<{ node: DockNode }> }>;
    return blocks.flatMap(block => panelOrder(block.slots[block.anchor]!.node));
  }
  return [];
}

/** Extract absent panel IDs from a persisted record (works for both new and legacy record shapes). */
function persistedAbsentIds(record: unknown): string[] {
  const raw = record as Record<string, unknown>;
  if (Array.isArray(raw.absent)) return raw.absent as string[];
  if (raw.kind === 'tabs') return raw.moved as string[];
  if (raw.kind === 'split') {
    const blocks = raw.blocks as Array<{ anchor: number; slots: Array<{ node: DockNode }> }>;
    const fallback = (raw.fallback as string[] | undefined) ?? [];
    return [...blocks.flatMap(block => block.slots.flatMap((slot, idx) => (idx === block.anchor ? [] : panelOrder(slot.node)))), ...fallback];
  }
  return [];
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

/** Assert at most one record per branch (no two records own overlapping live branch panels) and record count <= 16. */
function assertRecordBoundsAndUniqueness(state: WorkspaceState, seed: number, steps: readonly string[]): void {
  const records = state.keptPlacements ?? [];
  if (records.length > KEPT_LIMIT) {
    fail(seed, 'Invariant: record count <= 16', steps, `keptPlacements.length=${records.length}`);
  }
  const seenBranchPanel = new Map<string, number>();
  const seenAbsent = new Map<string, number>();
  for (let i = 0; i < records.length; i++) {
    for (const id of persistedBranchPanels(records[i])) {
      const prev = seenBranchPanel.get(id);
      if (prev !== undefined) {
        fail(seed, 'Invariant: at most one record per branch', steps,
          `Records #${prev} and #${i} both cover branch panel "${id}":\n  rec[${prev}]=${JSON.stringify(records[prev])}\n  rec[${i}]=${JSON.stringify(records[i])}`);
      }
      seenBranchPanel.set(id, i);
    }
    for (const id of persistedAbsentIds(records[i])) {
      const prev = seenAbsent.get(id);
      if (prev !== undefined) {
        fail(seed, 'Invariant: absent panel in at most one record', steps,
          `Panel "${id}" appears in absent sets of records #${prev} and #${i}`);
      }
      seenAbsent.set(id, i);
    }
  }
}

// ---------------------------------------------------------------------------
// Independent spec oracle (no matching/planning logic from workspacePlacement)
// ---------------------------------------------------------------------------

type MemberSpan = { parent: Branch | undefined; start: number; end: number; node: DockNode };

/** Locate a branch in `tree` purely by its live member set (no share or `expected` tree matching). */
function locateByMembers(tree: DockNode, members: ReadonlySet<string>): MemberSpan | undefined {
  if (members.size === 0) return undefined;
  const walk = (node: DockNode, parent: Branch | undefined, index: number): MemberSpan | undefined => {
    const ids = panelOrder(node);
    if (ids.length === members.size && ids.every(id => members.has(id))) {
      return { parent, start: index, end: index + 1, node };
    }
    if (node.type === 'group') return undefined;
    for (let start = 0; start < node.children.length; start++) {
      let count = 0;
      for (let end = start + 1; end <= node.children.length; end++) {
        const childIds = panelOrder(node.children[end - 1]!);
        if (!childIds.every(id => members.has(id))) break;
        count += childIds.length;
        if (count === members.size && end - start >= 2 && end - start < node.children.length) {
          const slice = node.children.slice(start, end);
          const sliceSizes = reweight(node.sizes.slice(start, end));
          return { parent: node, start, end, node: dockBranch(node.dir, sliceSizes, slice) };
        }
      }
    }
    for (let i = 0; i < node.children.length; i++) {
      const found = walk(node.children[i]!, node, i);
      if (found) return found;
    }
    return undefined;
  };
  return walk(tree, undefined, 0);
}

function preserveLiveActive(replacement: DockNode, live: DockNode): DockNode {
  const activeByPanel = new Map<string, string>();
  for (const g of dockGroups(live)) {
    for (const id of g.panels) activeByPanel.set(id, g.active);
  }
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'branch') return { ...node, children: node.children.map(walk) };
    for (const id of node.panels) {
      const active = activeByPanel.get(id);
      if (active !== undefined && node.panels.includes(active)) return { ...node, active };
    }
    return node;
  };
  return walk(replacement);
}

function spliceSpan(tree: DockNode, span: MemberSpan, replacement: DockNode): DockNode {
  const withActive = preserveLiveActive(replacement, span.node);
  if (!span.parent) return canonicalDockTree(withActive);
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'group') return node;
    if (node === span.parent) {
      const share = node.sizes.slice(span.start, span.end).reduce((sum, value) => sum + value, 0);
      const children = [...node.children];
      const sizes = [...node.sizes];
      children.splice(span.start, span.end - span.start, withActive);
      sizes.splice(span.start, span.end - span.start, share);
      return canonicalDockTree(dockBranch(node.dir, sizes, children));
    }
    return { ...node, children: node.children.map(walk) };
  };
  return canonicalDockTree(walk(tree));
}

/**
 * Pure share-removal primitive for spec expectations: keeps `keep`, transfers marked departing children's
 * shares to their target sibling (following chains, else nearest survivor), and reweights unmarked departures.
 */
function pruneWithShareTransfer(
  tree: DockNode,
  keep: ReadonlySet<string>,
  hints: ReadonlyMap<string, string | true>,
): DockNode | undefined {
  const walk = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') {
      const staying = node.panels.filter(id => keep.has(id));
      return staying.length ? { type: 'group', panels: staying, active: staying.includes(node.active) ? node.active : staying[0]! } : undefined;
    }
    const keptChildren = node.children.map(walk);
    const survivorIndices = keptChildren.flatMap((child, idx) => (child ? [idx] : []));
    if (!survivorIndices.length) return undefined;

    const ownerOf = new Map<string, number>();
    node.children.forEach((child, idx) => panelOrder(child).forEach(id => ownerOf.set(id, idx)));

    const hop = new Map<number, number>();
    const markedGone: number[] = [];
    for (let idx = 0; idx < node.children.length; idx++) {
      if (keptChildren[idx]) continue;
      const markedIds = panelOrder(node.children[idx]!).filter(id => hints.has(id));
      if (!markedIds.length) continue;
      markedGone.push(idx);
      let chainFallback: number | undefined;
      for (const id of markedIds) {
        const hint = hints.get(id);
        const targetIdx = typeof hint === 'string' ? ownerOf.get(hint) : undefined;
        if (targetIdx === undefined || targetIdx === idx) continue;
        if (keptChildren[targetIdx]) { hop.set(idx, targetIdx); chainFallback = undefined; break; }
        if (chainFallback === undefined) chainFallback = targetIdx;
      }
      if (chainFallback !== undefined) hop.set(idx, chainFallback);
    }

    const nearest = (idx: number) =>
      survivorIndices.reduce((best, next) => (Math.abs(idx - next) < Math.abs(idx - best) ? next : best));
    const bonus = new Map<number, number>();
    for (const idx of markedGone) {
      const seen = new Set<number>();
      let cur = idx;
      while (!keptChildren[cur] && !seen.has(cur)) {
        seen.add(cur);
        const next = hop.get(cur);
        if (next === undefined) break;
        cur = next;
      }
      const recipient = keptChildren[cur] ? cur : nearest(cur);
      bonus.set(recipient, (bonus.get(recipient) ?? 0) + node.sizes[idx]!);
    }
    const items = keptChildren.flatMap((child, idx) => (child ? [{ child, size: node.sizes[idx]! + (bonus.get(idx) ?? 0) }] : []));
    return canonicalDockTree(dockBranch(node.dir, reweight(items.map(item => item.size)), items.map(item => item.child)));
  };
  return walk(tree);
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

type SpecBranch = {
  id: number;
  /** Subtree snapshot as it was just before the first departure (safe unmarked departures stripped). */
  beforeTree: DockNode;
  /** Currently absent marked panel IDs belonging to `beforeTree`. */
  absent: Set<string>;
  /** Saved width-transfer target hints for absent members. */
  hints: Map<string, string | true>;
  /** Saved stack row px for lone top-level row panels in `beforeTree`. */
  heights: Map<string, number>;
  /** Set when a commanded edit changes this branch's subtree (resize of its sash, tab edit, catalog join, etc.). */
  touched: boolean;
};

type ScenarioCounts = {
  sequences: number;
  steps: number;
  cleanFullRestores: number;
  cleanPartialRestores: number;
  touchedTabFallbacks: number;
  unrelatedEditsPreserved: number;
  unrelatedSashResizes: number;
  touchedSashResizes: number;
  stackPartialReturns: number;
  simultaneousDepartReturn: number;
  capSimultaneousDepartReturn: number;
  twoStepNestedDepartures: number;
  outerEdgeDrops: number;
  validExtensions: number;
  invalidReplacements: number;
  capMixedExtendAndNew: number;
  capEditReplaceNoEvict: number;
  evictions: number;
  deletesOnTracked: number;
  deletesUnrelated: number;
};

const scenarioCounts: ScenarioCounts = {
  sequences: 0,
  steps: 0,
  cleanFullRestores: 0,
  cleanPartialRestores: 0,
  touchedTabFallbacks: 0,
  unrelatedEditsPreserved: 0,
  unrelatedSashResizes: 0,
  touchedSashResizes: 0,
  stackPartialReturns: 0,
  simultaneousDepartReturn: 0,
  capSimultaneousDepartReturn: 0,
  twoStepNestedDepartures: 0,
  outerEdgeDrops: 0,
  validExtensions: 0,
  invalidReplacements: 0,
  capMixedExtendAndNew: 0,
  capEditReplaceNoEvict: 0,
  evictions: 0,
  deletesOnTracked: 0,
  deletesUnrelated: 0,
};

function liveMembersOf(b: SpecBranch): string[] {
  return panelOrder(b.beforeTree).filter(id => !b.absent.has(id));
}

function resolveHintsInNode(
  node: DockNode,
  keepInSnap: ReadonlySet<string>,
  departingIds: ReadonlySet<string>,
  marks: ReadonlyMap<string, string | true>,
): Map<string, string | true> {
  const out = new Map<string, string | true>();
  const walk = (cur: DockNode) => {
    if (cur.type === 'group') return;
    const childPanels = cur.children.map(panelOrder);
    const snapPanels = childPanels.map(ids => ids.filter(id => keepInSnap.has(id)));
    const childOf = new Map<string, number>();
    childPanels.forEach((ids, idx) => ids.forEach(id => childOf.set(id, idx)));
    cur.children.forEach((child, idx) => {
      for (const id of childPanels[idx]!) {
        if (!departingIds.has(id) || !marks.has(id)) continue;
        const hint = marks.get(id)!;
        const targetIdx = typeof hint === 'string' ? childOf.get(hint) : undefined;
        const candidates = targetIdx !== undefined && targetIdx !== idx ? snapPanels[targetIdx]! : [];
        if (candidates.length) out.set(id, candidates.includes(hint as string) ? (hint as string) : candidates[0]!);
        else if (!out.has(id)) out.set(id, true);
      }
      walk(child);
    });
  };
  walk(node);
  return out;
}

/**
 * Independent spec oracle: tracks per-branch `{ beforeTree, absent, touched }` directly from commanded edits.
 * Never imports or mirrors `workspacePlacement.ts` matching, `expected`, or Phase-1/2 capture logic.
 */
function createOracle(
  initialTree: DockNode,
  initialMarks: Record<string, string | true> = {},
  initialStackRows?: readonly number[],
) {
  let tree = initialTree;
  let rows: number[] | undefined = initialStackRows ? [...initialStackRows] : undefined;
  const marks = new Map<string, string | true>(Object.entries(initialMarks));
  let tracked: SpecBranch[] = [];
  let nextBranchId = 1;
  const survivedUnrelatedEdit = new Set<number>();

  const noteUnrelatedEdit = (involvedIds: ReadonlySet<number>) => {
    for (const b of tracked) {
      if (!b.touched && !involvedIds.has(b.id)) survivedUnrelatedEdit.add(b.id);
    }
  };

  const pruneAbsentMarks = () => {
    const liveIds = new Set(panelOrder(tree));
    const retainedAbsent = new Set(tracked.flatMap(b => [...b.absent]));
    for (const id of [...marks.keys()]) {
      if (!liveIds.has(id) && !retainedAbsent.has(id)) marks.delete(id);
    }
  };

  return {
    get tree() { return tree; },
    get rows() { return rows; },
    get tracked() { return tracked; },
    get marks() { return marks; },

    onActivate(panelId: string) {
      tree = activatePanel(tree, panelId);
    },

    onMove(id: string, target: string, position: DockDropPosition): { involvedBranchIndices: Set<number> } {
      tree = movePanel(tree, id, { panelId: target, position });
      marks.set(id, target);
      const involvedBranchIndices = new Set<number>();
      const involvedIds = new Set<number>();
      const kept: SpecBranch[] = [];
      tracked.forEach((b, idx) => {
        const live = liveMembersOf(b);
        const touchesBranch = b.absent.has(id)
          || live.includes(id)
          || (live.includes(target) && (b.beforeTree.type === 'branch' || position === 'center'));
        if (touchesBranch) {
          involvedBranchIndices.add(idx);
          involvedIds.add(b.id);
        } else {
          kept.push(b);
        }
      });
      tracked = kept;
      noteUnrelatedEdit(involvedIds);
      return { involvedBranchIndices };
    },

    onOuterEdgeDrop(id: string, edge: DockEdge): { involvedBranchIndices: Set<number>; droppedTree: DockNode } {
      tree = outerEdgeDropTree(tree, id, edge);
      marks.set(id, true);
      const involvedBranchIndices = new Set<number>();
      const involvedIds = new Set<number>();
      const kept: SpecBranch[] = [];
      tracked.forEach((b, idx) => {
        const live = liveMembersOf(b);
        const span = locateByMembers(tree, new Set(live));
        const touchesRootBranch = tree.type === 'branch'
          && span?.parent === tree
          && ((b.beforeTree.type === 'branch' && b.beforeTree.dir === tree.dir)
            || (!b.touched && span.node.type === 'branch' && span.node.dir === tree.dir));
        if (b.absent.has(id) || live.includes(id) || touchesRootBranch) {
          involvedBranchIndices.add(idx);
          involvedIds.add(b.id);
        } else {
          kept.push(b);
        }
      });
      tracked = kept;
      scenarioCounts.outerEdgeDrops += 1;
      noteUnrelatedEdit(involvedIds);
      return { involvedBranchIndices, droppedTree: tree };
    },

    /** Resize one sash of `branchPath` and pass the whole tree through `fromEngineLayout(toEngineLayout(...))`. */
    onSashResize(branchPath: readonly number[], sashIndex: number, delta: number): {
      resizedTree: DockNode;
      touchedCount: number;
      untouchedCount: number;
    } {
      const beforeTree = tree;
      const targetBranch = branchAtPath(beforeTree, branchPath);
      if (!targetBranch) return { resizedTree: tree, touchedCount: 0, untouchedCount: tracked.filter(b => !b.touched).length };
      const resized = resizeBoundary(beforeTree, branchPath, sashIndex, delta, [10, 10]);
      const engineTree = engineRoundTrip(resized);
      const targetPanels = panelOrder(targetBranch);
      const involvedIds = new Set<number>();
      let touchedCount = 0;
      let untouchedCount = 0;

      for (const b of tracked) {
        if (b.touched) continue;
        const liveSet = new Set(liveMembersOf(b));
        const span = locateByMembers(beforeTree, liveSet);
        const containsResizedBranch = targetPanels.every(id => liveSet.has(id));
        const isAffectedSlice = span !== undefined
          && span.parent === targetBranch
          && span.end - span.start >= 2
          && ((sashIndex >= span.start && sashIndex < span.end) || (sashIndex + 1 >= span.start && sashIndex + 1 < span.end));
        if (containsResizedBranch || isAffectedSlice) {
          b.touched = true;
          involvedIds.add(b.id);
          touchedCount += 1;
        } else {
          untouchedCount += 1;
        }
      }
      tree = engineTree;
      if (touchedCount > 0) scenarioCounts.touchedSashResizes += 1;
      if (untouchedCount > 0) scenarioCounts.unrelatedSashResizes += 1;
      noteUnrelatedEdit(involvedIds);
      return { resizedTree: engineTree, touchedCount, untouchedCount };
    },

    onUnrelatedTab(id: string, target: string): { involvedBranchIndices: Set<number> } {
      tree = movePanel(tree, id, { panelId: target, position: 'center' });
      const involvedBranchIndices = new Set<number>();
      const involvedIds = new Set<number>();
      tracked.forEach((b, idx) => {
        const live = liveMembersOf(b);
        if (live.includes(id) || live.includes(target)) {
          if (live.includes(id) && b.beforeTree.type === 'branch') b.touched = true;
          involvedBranchIndices.add(idx);
          involvedIds.add(b.id);
        }
      });
      noteUnrelatedEdit(involvedIds);
      return { involvedBranchIndices };
    },

    onCatalogJoin(addedId: string): { involvedBranchIndices: Set<number> } {
      tree = joinPrimary(tree, [addedId]);
      const involvedBranchIndices = new Set<number>();
      const involvedIds = new Set<number>();
      tracked.forEach((b, idx) => {
        if (liveMembersOf(b).includes(PRIMARY)) {
          involvedBranchIndices.add(idx);
          involvedIds.add(b.id);
        }
      });
      pruneAbsentMarks();
      noteUnrelatedEdit(involvedIds);
      return { involvedBranchIndices };
    },

    onDelete(target: string, wasLive: boolean): { involvedBranchIndices: Set<number> } {
      if (wasLive) tree = removePanel(tree, target);
      marks.delete(target);
      for (const [k, v] of marks) if (v === target) marks.set(k, true);
      const involvedBranchIndices = new Set<number>();
      const involvedIds = new Set<number>();
      const next: SpecBranch[] = [];
      tracked.forEach((b, idx) => {
        if (panelOrder(b.beforeTree).includes(target)) {
          involvedBranchIndices.add(idx);
          involvedIds.add(b.id);
          scenarioCounts.deletesOnTracked += 1;
        } else {
          next.push(b);
        }
      });
      if (involvedBranchIndices.size === 0 && tracked.length > 0) scenarioCounts.deletesUnrelated += 1;
      tracked = next;
      noteUnrelatedEdit(involvedIds);
      return { involvedBranchIndices };
    },

    /**
     * Unified stage transition supporting depart-only, return-only, and simultaneous depart + return (plus stack mode).
     */
    onTransition(nextShownList: readonly string[]): {
      involvedBeforeIndices: Set<number>;
      evictedBeforeIndices: Set<number>;
      extendedCount: number;
      replacedCount: number;
      freshCreatedCount: number;
    } {
      const beforeTree = tree;
      const beforeRows = rows ? [...rows] : undefined;
      const beforeIds = new Set(panelOrder(beforeTree));
      const nextShown = new Set(nextShownList);
      const departing = [...beforeIds].filter(id => !nextShown.has(id));
      const returning = nextShownList.filter(id => !beforeIds.has(id));
      const shownInBefore = new Set([...beforeIds].filter(id => nextShown.has(id)));
      const beforeTracked = tracked;
      const beforeIndexById = new Map<number, number>(beforeTracked.map((b, idx) => [b.id, idx]));
      const involvedBeforeIndices = new Set<number>();
      const evictedBeforeIndices = new Set<number>();
      let extendedCount = 0;
      let replacedCount = 0;
      let freshCreatedCount = 0;

      if (departing.length > 0 && returning.length > 0) {
        scenarioCounts.simultaneousDepartReturn += 1;
        if (beforeTracked.length === KEPT_LIMIT) scenarioCounts.capSimultaneousDepartReturn += 1;
      }

      // Lone top-level row px before departures (for stack mode).
      const liveRowHeights = new Map<string, number>();
      if (beforeRows) {
        topLevelRows(beforeTree).forEach((rowNode, idx) => {
          if (rowNode.type === 'group' && rowNode.panels.length === 1 && beforeRows[idx] !== undefined) {
            liveRowHeights.set(rowNode.active, beforeRows[idx]!);
          }
        });
      }

      // --- Part A: departures ---
      let working: Array<SpecBranch | undefined> = [...beforeTracked];
      if (departing.length > 0) {
        // Remember each existing branch's live member set before this transition.
        const preLiveById = new Map<number, string[]>(beforeTracked.map(b => [b.id, liveMembersOf(b)]));
        const captured = new Set<string>();
        const createdThisStep = new Set<number>();
        const phase1HandledIds = new Set<number>();

        // 1. Update untouched branches whose live members have departing panels (and at least one survivor).
        for (let i = 0; i < working.length; i++) {
          const b = working[i];
          if (!b) continue;
          const live = preLiveById.get(b.id)!;
          const depInB = live.filter(id => !shownInBefore.has(id));
          if (!depInB.length) continue;
          if (b.touched) {
            involvedBeforeIndices.add(i);
            working[i] = undefined;
            continue;
          }
          const span = locateByMembers(beforeTree, new Set(live));
          if (!span) {
            involvedBeforeIndices.add(i);
            working[i] = undefined;
            continue;
          }
          if (!live.some(id => shownInBefore.has(id))) continue; // Ancestor may absorb.
          const unmarked = depInB.filter(id => !marks.has(id));
          const marked = depInB.filter(id => marks.has(id));
          if (unmarked.length > 0) {
            involvedBeforeIndices.add(i);
            const unmarkedSet = new Set(unmarked);
            const unsafe = marked.length > 0
              || [...b.hints.values()].some(t => typeof t === 'string' && unmarkedSet.has(t))
              || dockGroups(b.beforeTree).some(g => g.panels.some(id => unmarkedSet.has(id)) && g.panels.some(id => b.absent.has(id)));
            if (unsafe) {
              working[i] = undefined;
            } else {
              let stripped = b.beforeTree;
              for (const u of unmarked) stripped = removePanel(stripped, u);
              working[i] = { ...b, beforeTree: stripped };
              phase1HandledIds.add(b.id);
            }
            continue;
          }
          // All departing panels in this untouched branch are marked: extend in place!
          const extraHints = resolveHintsInNode(span.node, new Set(live), new Set(marked), marks);
          const nextHints = new Map(b.hints);
          for (const [k, v] of extraHints) if (!nextHints.has(k)) nextHints.set(k, v);
          const nextHeights = new Map(b.heights);
          for (const id of marked) {
            const px = liveRowHeights.get(id);
            if (px !== undefined) nextHeights.set(id, px);
          }
          working[i] = { ...b, absent: new Set([...b.absent, ...marked]), hints: nextHints, heights: nextHeights };
          phase1HandledIds.add(b.id);
          marked.forEach(id => captured.add(id));
          involvedBeforeIndices.add(i);
          extendedCount += 1;
          scenarioCounts.validExtensions += 1;
        }

        // 2. Bottom-up capture for remaining uncaptured marked departures.
        const walk = (node: DockNode): boolean => {
          if (node.type === 'group') {
            const staying = node.panels.filter(id => shownInBefore.has(id));
            if (!staying.length) return false;
            const fresh = node.panels.filter(id => !shownInBefore.has(id) && marks.has(id) && !captured.has(id));
            if (!fresh.length) return true;
            const nodeSet = new Set(node.panels);
            let replacedAny = false;
            for (let i = 0; i < working.length; i++) {
              const b = working[i];
              if (!b) continue;
              const live = preLiveById.get(b.id) ?? liveMembersOf(b);
              if (live.some(id => nodeSet.has(id))) {
                const origIdx = beforeIndexById.get(b.id);
                if (origIdx !== undefined) involvedBeforeIndices.add(origIdx);
                working[i] = undefined;
                replacedAny = true;
              }
            }
            const snapPanels = node.panels.filter(id => staying.includes(id) || fresh.includes(id));
            const snap: DockNode = { type: 'group', panels: snapPanels, active: snapPanels.includes(node.active) ? node.active : snapPanels[0]! };
            const newId = nextBranchId++;
            createdThisStep.add(newId);
            working.push({ id: newId, beforeTree: snap, absent: new Set(fresh), hints: new Map(), heights: new Map(), touched: false });
            fresh.forEach(id => captured.add(id));
            if (replacedAny) { replacedCount += 1; scenarioCounts.invalidReplacements += 1; }
            else freshCreatedCount += 1;
            return true;
          }

          const survived = node.children.map(walk);
          if (!survived.some(Boolean)) return false;

          const freshMarked = node.children.flatMap((child, idx) =>
            (survived[idx] ? [] : panelOrder(child).filter(id => marks.has(id) && !captured.has(id))));
          if (!freshMarked.length) return true;

          const nodeIds = new Set(panelOrder(node));
          const keepInSnap = new Set([...panelOrder(node).filter(id => shownInBefore.has(id)), ...freshMarked]);
          let snap = pruneWithShareTransfer(node, keepInSnap, marks)!;
          const freshHints = resolveHintsInNode(node, keepInSnap, new Set(freshMarked), marks);
          const absorbedIndices: number[] = [];
          const absorbedBranches: SpecBranch[] = [];
          let droppedOverlap = false;

          for (let i = 0; i < working.length; i++) {
            const b = working[i];
            if (!b) continue;
            const checkIds = preLiveById.get(b.id) ?? liveMembersOf(b);
            if (!checkIds.some(id => nodeIds.has(id))) continue;
            const origIdx = beforeIndexById.get(b.id);
            if (origIdx !== undefined) involvedBeforeIndices.add(origIdx);

            const fromWalk = createdThisStep.has(b.id);
            const allInNode = checkIds.every(id => nodeIds.has(id));
            const hasUnhandledUnmarked = !fromWalk && !phase1HandledIds.has(b.id) && checkIds.some(id => !shownInBefore.has(id) && !marks.has(id));
            const eligible = !b.touched && allInNode && !hasUnhandledUnmarked;
            // In `snap`, the descendant's remaining panels are `liveMembersOf(b)` (or `checkIds` if all its panels are in `freshMarked`).
            const snapMembers = new Set(liveMembersOf(b).filter(id => keepInSnap.has(id)));
            const targetMembers = snapMembers.size > 0 ? snapMembers : new Set(checkIds.filter(id => keepInSnap.has(id)));
            const spanInSnap = eligible ? locateByMembers(snap, targetMembers) : undefined;

            if (spanInSnap) {
              if (phase1HandledIds.has(b.id) && b.absent.size > 0) scenarioCounts.twoStepNestedDepartures += 1;
              snap = spliceSpan(snap, spanInSnap, b.beforeTree);
              absorbedIndices.push(i);
              absorbedBranches.push(b);
            } else {
              working[i] = undefined;
              droppedOverlap = true;
            }
          }

          const combinedAbsent = new Set([...absorbedBranches.flatMap(b => [...b.absent]), ...freshMarked]);
          const combinedHints = new Map<string, string | true>();
          for (const b of absorbedBranches) for (const [k, v] of b.hints) combinedHints.set(k, v);
          for (const [k, v] of freshHints) if (!combinedHints.has(k)) combinedHints.set(k, v);
          const combinedHeights = new Map<string, number>();
          for (const b of absorbedBranches) for (const [k, v] of b.heights) combinedHeights.set(k, v);
          for (const id of freshMarked) {
            const px = liveRowHeights.get(id);
            if (px !== undefined) combinedHeights.set(id, px);
          }

          const nextBranch: SpecBranch = {
            id: absorbedBranches[0]?.id ?? nextBranchId++,
            beforeTree: snap,
            absent: combinedAbsent,
            hints: combinedHints,
            heights: combinedHeights,
            touched: false,
          };
          createdThisStep.add(nextBranch.id);
          if (absorbedIndices.length) {
            working[absorbedIndices[0]!] = nextBranch;
            for (let k = 1; k < absorbedIndices.length; k++) working[absorbedIndices[k]!] = undefined;
          } else {
            working.push(nextBranch);
            if (droppedOverlap) { replacedCount += 1; scenarioCounts.invalidReplacements += 1; }
            else freshCreatedCount += 1;
          }
          freshMarked.forEach(id => captured.add(id));
          return true;
        };

        walk(beforeTree);
        tree = pruneWithShareTransfer(beforeTree, shownInBefore, marks)!;
        working = working.filter(b => {
          if (!b) return false;
          const live = liveMembersOf(b);
          if (live.some(id => beforeIds.has(id)) && !live.some(id => shownInBefore.has(id))) {
            const origIdx = beforeIndexById.get(b.id);
            if (origIdx !== undefined) involvedBeforeIndices.add(origIdx);
            return false;
          }
          return true;
        });
      }

      // --- Part B: returns ---
      const activeBranches = working.filter((b): b is SpecBranch => b !== undefined);
      const returningSet = new Set(returning);
      const restoredPanels = new Set<string>();
      const restoredHeights = new Map<string, number>();
      const returnedBranchIds = new Set<number>();
      let nextTracked: SpecBranch[];

      if (returning.length > 0) {
        const pending = activeBranches.map((b, idx) => ({ b, idx, done: false }));
        const keptAfterReturn: Array<{ idx: number; b: SpecBranch }> = [];
        let progressed = true;
        while (progressed) {
          progressed = false;
          for (const item of pending) {
            if (item.done) continue;
            const { b } = item;
            const retInB = [...b.absent].filter(id => returningSet.has(id));
            if (!retInB.length || b.touched) continue;
            const liveSet = new Set(liveMembersOf(b));
            const span = locateByMembers(tree, liveSet);
            if (!span) continue;

            const origIdx = beforeIndexById.get(b.id);
            if (origIdx !== undefined) involvedBeforeIndices.add(origIdx);
            const stillAbsent = new Set([...b.absent].filter(id => !returningSet.has(id)));
            const keep = new Set(panelOrder(b.beforeTree).filter(id => !stillAbsent.has(id)));
            const restoredSubtree = pruneWithShareTransfer(b.beforeTree, keep, b.hints)!;
            tree = spliceSpan(tree, span, restoredSubtree);
            retInB.forEach(id => {
              restoredPanels.add(id);
              const px = b.heights.get(id);
              if (px !== undefined) restoredHeights.set(id, px);
            });
            if (stillAbsent.size === 0) {
              scenarioCounts.cleanFullRestores += 1;
              if (survivedUnrelatedEdit.has(b.id)) {
                scenarioCounts.unrelatedEditsPreserved += 1;
                survivedUnrelatedEdit.delete(b.id);
              }
            } else {
              scenarioCounts.cleanPartialRestores += 1;
              if (beforeRows) scenarioCounts.stackPartialReturns += 1;
              if (survivedUnrelatedEdit.has(b.id)) {
                scenarioCounts.unrelatedEditsPreserved += 1;
                survivedUnrelatedEdit.delete(b.id);
              }
              keptAfterReturn.push({ idx: item.idx, b: { ...b, absent: stillAbsent } });
              returnedBranchIds.add(b.id);
            }
            item.done = true;
            progressed = true;
          }
        }
        for (const item of pending) {
          if (item.done) continue;
          const retInB = [...item.b.absent].filter(id => returningSet.has(id));
          if (retInB.length) {
            const origIdx = beforeIndexById.get(item.b.id);
            if (origIdx !== undefined) involvedBeforeIndices.add(origIdx);
            scenarioCounts.touchedTabFallbacks += 1;
            continue;
          }
          keptAfterReturn.push({ idx: item.idx, b: item.b });
        }
        keptAfterReturn.sort((a, b) => a.idx - b.idx);
        nextTracked = keptAfterReturn.map(entry => entry.b);
        const tabJoiners = returning.filter(id => !restoredPanels.has(id));
        tree = joinPrimary(tree, tabJoiners);
      } else {
        nextTracked = activeBranches;
      }

      // --- Part C: Cap eviction at 16 (never evict a record returning in this transition) ---
      if (nextTracked.length > KEPT_LIMIT) {
        let drop = nextTracked.length - KEPT_LIMIT;
        const surviving: SpecBranch[] = [];
        for (const b of nextTracked) {
          if (drop > 0 && !returnedBranchIds.has(b.id)) {
            const origIdx = beforeIndexById.get(b.id);
            if (origIdx !== undefined) evictedBeforeIndices.add(origIdx);
            scenarioCounts.evictions += 1;
            drop -= 1;
          } else {
            surviving.push(b);
          }
        }
        nextTracked = drop > 0 ? surviving.slice(drop) : surviving;
      }
      tracked = nextTracked;

      // --- Part D: Stack mode rows reconciliation ---
      if (beforeRows) {
        const nextRowNodes = topLevelRows(tree);
        const matched = reconcileRows(beforeTree, beforeRows, tree, () => ROW_MIN_HEIGHT, 20000);
        rows = matched.map((px, idx) => {
          const rowNode = nextRowNodes[idx]!;
          const savedPx = rowNode.type === 'group' && rowNode.panels.length === 1 ? restoredHeights.get(rowNode.active) : undefined;
          return savedPx ?? px;
        });
        tree = withRowShares(tree, rows);
      }

      pruneAbsentMarks();
      if (beforeTracked.length === KEPT_LIMIT && extendedCount > 0 && freshCreatedCount > 0) {
        scenarioCounts.capMixedExtendAndNew += 1;
      }
      if (beforeTracked.length === KEPT_LIMIT && replacedCount > 0 && evictedBeforeIndices.size === 0) {
        scenarioCounts.capEditReplaceNoEvict += 1;
      }
      return { involvedBeforeIndices, evictedBeforeIndices, extendedCount, replacedCount, freshCreatedCount };
    },

    onDepart(shownAfter: ReadonlySet<string>) {
      const ordered = panelOrder(tree).filter(id => shownAfter.has(id));
      return this.onTransition(ordered);
    },

    onReturn(returning: readonly string[]) {
      return this.onTransition([...panelOrder(tree), ...returning]);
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
      stateLive = { ...stateLive, layout: movePanel(stateLive.layout, id, { panelId: target, position: 'center' }) };
      stateUrl = { ...stateUrl, layout: movePanel(stateUrl.layout, id, { panelId: target, position: 'center' }) };
      const { involvedBranchIndices } = oracle.onUnrelatedTab(id, target);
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
      const { resizedTree } = oracle.onSashResize(chosenPath, sashIndex, delta);
      stateLive = { ...stateLive, layout: resizedTree };
      stateUrl = { ...stateUrl, layout: resizedTree };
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

/** Deliberate at-cap generator: one capture both extends an existing valid record AND creates a new record for another branch. */
function runCapMixedExtendAndNewSequence(seed: number): void {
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

  // Step 2 (the deliberate case!): in ONE capture, depart a2 (extends valid record for branch A) AND b1 (creates new 17th record for branch B).
  // Exactly item-0 (oldest) must be evicted; item-1..item-14, branch A (with a1,a2), and branch B (with b1) survive at cap 16!
  const live2 = [PRIMARY, 'b0', ...anchors];
  before = stateLive;
  stateLive = readLive(before, stage(...live2));
  stateUrl = readUrl(stateUrl, stage(...live2));
  dep = oracle.onDepart(new Set(live2));
  steps.push('depart [a2, b1] -> extend branch A + new record branch B at cap -> evict only item-0');

  assertTreeValid(stateLive.layout, live2, seed, steps);
  assertRecordBoundsAndUniqueness(stateLive, seed, steps);
  assertUninvolvedDeepEqual(before, stateLive, dep.involvedBeforeIndices, dep.evictedBeforeIndices, seed, steps);
  if (!sameTreeWithinTol(stateLive.layout, oracle.tree)) {
    fail(seed, 'Oracle: cap mixed depart mismatch', steps, `expected=${JSON.stringify(oracle.tree)}\nactual=${JSON.stringify(stateLive.layout)}`);
  }
  if (!sameWorkspaceState(stateLive, stateUrl)) {
    fail(seed, 'Invariant: live and URL agree', steps, 'Diverged after cap mixed depart');
  }

  // Step 3: return item-0 (must join primary as tab), item-1 (must restore split beside u1), and [a1, a2, b1] (exact original branch A and B!).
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

describe('#3451 placement fixtures F3-1..F3-4 and F4-1..F4-3', () => {
  it.each(readers)('%s F3-1: restores a retained slot after partial return flattened its live slice', (_reader, read) => {
    const start = row([80, 20], leaf('trend', 'b', 'c', 'd'), leaf('other'));
    let state = saved(start);
    state = rememberPlacement({ ...state, layout: movePanel(state.layout, 'b', { panelId: 'trend', position: 'right' }) }, 'b', 'trend');
    state = rememberPlacement({ ...state, layout: movePanel(state.layout, 'c', { panelId: 'b', position: 'bottom' }) }, 'c', 'b');
    state = rememberPlacement({ ...state, layout: movePanel(state.layout, 'd', { panelId: 'c', position: 'right' }) }, 'd', 'c');
    const original = state.layout;
    expect(original).toEqual(row([40, 40, 20], leaf('trend'), column([50, 50], leaf('b'), row([50, 50], leaf('c'), leaf('d'))), leaf('other')));

    const away = read(state, stage('trend', 'other'));
    expect(away.layout).toEqual(row([80, 20], leaf('trend'), leaf('other')));

    // Simultaneous control
    expect(read(away, stage('trend', 'b', 'c', 'd', 'other')).layout).toEqual(original);

    // Partial return flattens [c, d] into the outer row, then b returns and wraps [c, d] back underneath.
    const partial = read(away, stage('trend', 'c', 'd', 'other'));
    expect(partial.layout).toEqual(row([40, 20, 20, 20], leaf('trend'), leaf('c'), leaf('d'), leaf('other')));

    const restored = read(partial, stage('trend', 'b', 'c', 'd', 'other'));
    expect(restored.layout).toEqual(original);
  });

  it.each(readers)('%s F3-2: resolves an anchor through related returns (simultaneous and both staged orders)', (_reader, read) => {
    const start = row([40, 60], leaf('trend', 'c', 'b', 'd'), leaf('other'));
    let state = saved(start);
    state = rememberPlacement({ ...state, layout: movePanel(state.layout, 'c', { panelId: 'other', position: 'bottom' }) }, 'c', 'other');
    state = rememberPlacement({ ...state, layout: movePanel(state.layout, 'b', { panelId: 'other', position: 'right' }) }, 'b', 'other');
    state = rememberPlacement({ ...state, layout: movePanel(state.layout, 'd', { panelId: 'other', position: 'center' }) }, 'd', 'other');
    const original = state.layout;
    expect(groupsOf(original)).toEqual([['trend'], ['other', 'd'], ['b'], ['c']]);

    const away = read(state, stage('trend', 'other', 'b'));
    expect(away.layout).toEqual(row([40, 30, 30], leaf('trend'), leaf('other'), leaf('b')));

    // Simultaneous return
    const simultaneous = read(away, stage('trend', 'other', 'b', 'c', 'd'));
    expect(sameTreeWithinTol(simultaneous.layout, original)).toBe(true);

    // Staged order 1: d first, then c
    const dFirst = read(away, stage('trend', 'other', 'b', 'd'));
    expect(dFirst.layout).toEqual(row([40, 30, 30], leaf('trend'), leaf('other', 'd'), leaf('b')));
    const thenC = read(dFirst, stage('trend', 'other', 'b', 'c', 'd'));
    expect(sameTreeWithinTol(thenC.layout, original)).toBe(true);

    // Staged order 2: c first, then d
    const cFirst = read(away, stage('trend', 'other', 'b', 'c'));
    expect(cFirst.layout).toEqual(row([40, 60], leaf('trend'), column([50, 50], row([50, 50], leaf('other'), leaf('b')), leaf('c'))));
    const thenD = read(cFirst, stage('trend', 'other', 'b', 'c', 'd'));
    expect(sameTreeWithinTol(thenD.layout, original)).toBe(true);
  });

  it.each(readers)('%s F3-3: updates the retained branch once across existing and new blocks at the 16-record cap', (_reader, read) => {
    const mainRow = row([20, 10, 15, 25, 30], leaf('trend'), leaf('b'), leaf('c'), leaf('x'), leaf('y'));
    const { state: start, anchors, items } = buildCapPrefix(mainRow, { b: 'trend', c: 'trend', x: 'y' }, KEPT_LIMIT - 1, read);
    expect(start.keptPlacements).toHaveLength(KEPT_LIMIT - 1);

    const withoutB = read(start, stage('trend', 'c', 'x', 'y', ...anchors));
    expect(withoutB.keptPlacements).toHaveLength(KEPT_LIMIT);

    // No intervening edit: c and x extend the same branch record at its original age.
    const withoutBCX = read(withoutB, stage('trend', 'y', ...anchors));
    expect(withoutBCX.keptPlacements).toHaveLength(KEPT_LIMIT);
    expect(withoutBCX.layout.type === 'branch' && sameTreeWithinTol(withoutBCX.layout.children[0]!, row([45, 55], leaf('trend'), leaf('y')))).toBe(true);

    // Oldest unrelated record item-0 survived and returns as its own split beside u0, not a primary tab.
    const withOldest = read(withoutBCX, stage('trend', 'y', ...anchors, items[0]!));
    expect(groupOf(withOldest.layout, items[0]!)?.panels).toEqual([items[0]!]);
    expect(groupOf(withOldest.layout, 'trend')?.panels).toEqual(['trend']);

    // Returning b, c, x restores the original [20, 10, 15, 25, 30] row.
    const restoredAll = read(withoutBCX, stage('trend', 'b', 'c', 'x', 'y', ...anchors));
    expect(restoredAll.layout.type === 'branch' && sameTreeWithinTol(restoredAll.layout.children[0]!, mainRow)).toBe(true);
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

  it.each(readers)('%s F4-1: restores split and tab cohorts identically on simultaneous and staged return', (_reader, read) => {
    // Split control: [trend, a, b] at [50, 25, 25], a -> trend, b -> a.
    const splitOriginal = row([50, 25, 25], leaf('trend'), leaf('a'), leaf('b'));
    const splitStart = saved(splitOriginal, { a: 'trend', b: 'a' });
    const splitStep1 = read(splitStart, stage('trend', 'a'));
    expect(sameTreeWithinTol(splitStep1.layout, row([50, 50], leaf('trend'), leaf('a')))).toBe(true);
    const splitStep2 = read(splitStep1, stage('trend'));
    expect(splitStep2.layout).toEqual(leaf('trend'));

    // Simultaneous return
    const splitSimultaneous = read(splitStep2, stage('trend', 'a', 'b'));
    expect(sameTreeWithinTol(splitSimultaneous.layout, splitOriginal)).toBe(true);
    expect(splitSimultaneous.keptPlacements).toBeUndefined();

    // Staged return: a then b
    const splitStagedA = read(splitStep2, stage('trend', 'a'));
    expect(sameTreeWithinTol(splitStagedA.layout, row([50, 50], leaf('trend'), leaf('a')))).toBe(true);
    const splitStagedAB = read(splitStagedA, stage('trend', 'a', 'b'));
    expect(sameTreeWithinTol(splitStagedAB.layout, splitOriginal)).toBe(true);

    // Tab control: [trend] | [a, b] at [50, 50], a -> trend, b -> a.
    const tabOriginal = row([50, 50], leaf('trend'), leaf('a', 'b'));
    const tabStart = saved(tabOriginal, { a: 'trend', b: 'a' });
    const tabStep1 = read(tabStart, stage('trend', 'a'));
    expect(sameTreeWithinTol(tabStep1.layout, row([50, 50], leaf('trend'), leaf('a')))).toBe(true);
    const tabStep2 = read(tabStep1, stage('trend'));
    expect(tabStep2.layout).toEqual(leaf('trend'));

    // Simultaneous return
    const tabSimultaneous = read(tabStep2, stage('trend', 'a', 'b'));
    expect(sameTreeWithinTol(tabSimultaneous.layout, tabOriginal)).toBe(true);

    // Staged return: a then b
    const tabStagedA = read(tabStep2, stage('trend', 'a'));
    expect(sameTreeWithinTol(tabStagedA.layout, row([50, 50], leaf('trend'), leaf('a')))).toBe(true);
    const tabStagedAB = read(tabStagedA, stage('trend', 'a', 'b'));
    expect(sameTreeWithinTol(tabStagedAB.layout, tabOriginal)).toBe(true);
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

    // c and x depart: old [b] record is dropped and replaced by one fresh [c, x] record.
    // Never two records for one branch -> item-0 is NOT evicted at the 16-record cap.
    const withoutBCX = read(withAdded, stage('trend', 'added', 'y', ...anchors));
    expect(withoutBCX.keptPlacements).toHaveLength(KEPT_LIMIT);
    assertRecordBoundsAndUniqueness(withoutBCX, 42, ['F4-2 after c,x depart']);

    // item-0 survived and restores as its own split beside u0.
    const withOldest = read(withoutBCX, stage('trend', 'added', 'y', ...anchors, items[0]!));
    expect(groupOf(withOldest.layout, items[0]!)?.panels).toEqual([items[0]!]);
    expect(groupOf(withOldest.layout, 'trend')?.panels).toEqual(['trend', 'added']);

    // c, x restore to the post-edit branch [30, 15, 25, 30] [trend+added, c, x, y].
    const restoredCX = read(withoutBCX, stage('trend', 'added', 'c', 'x', 'y', ...anchors));
    expect(restoredCX.layout.type === 'branch'
      && sameTreeWithinTol(restoredCX.layout.children[0]!, row([30, 15, 25, 30], leaf('trend', 'added'), leaf('c'), leaf('x'), leaf('y')))).toBe(true);

    // b lost its kept placement and joins primary as a tab.
    const withB = read(restoredCX, stage('trend', 'added', 'c', 'x', 'y', 'b', ...anchors));
    expect(groupOf(withB.layout, 'b')?.panels).toEqual(['trend', 'added', 'b']);
  });

  it.each(readers)('%s F4-3: drops older cohort after explicit move and restores the fresh live order and shares', (_reader, read) => {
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

    // p leaves, then returns while q stays absent -> exact [25, 37.5, 37.5] [trend, p, y].
    const withoutP = read(moved, stage('trend', 'y'));
    expect(sameTreeWithinTol(withoutP.layout, row([25, 75], leaf('trend'), leaf('y')))).toBe(true);
    const returnedP = read(withoutP, stage('trend', 'p', 'y'));
    expect(sameTreeWithinTol(returnedP.layout, editedLive)).toBe(true);

    // q later returns and joins primary as a tab.
    const returnedQ = read(returnedP, stage('trend', 'p', 'y', 'q'));
    expect(sameTreeWithinTol(returnedQ.layout, row([25, 37.5, 37.5], leaf('trend', 'q'), leaf('p'), leaf('y')))).toBe(true);
  });

  it.each(readers)('%s share validity tolerance: restores within engine rounding precision and drops at the 0.05 resize floor', (_reader, read) => {
    const startLayout = row([40, 30, 30], leaf('trend'), leaf('a'), leaf('b'));
    const away = read(saved(startLayout, { a: 'trend' }), stage('trend', 'b'));
    expect(sameTreeWithinTol(away.layout, row([70, 30], leaf('trend'), leaf('b')))).toBe(true);

    // Engine rounding / integer-px drift (0.01 <= SHARE_TOLERANCE) still passes validity and restores exact snapshot.
    const withinTol = { ...away, layout: row([69.99, 30.01], leaf('trend'), leaf('b')) };
    expect(sameTreeWithinTol(read(withinTol, stage('trend', 'a', 'b')).layout, startLayout)).toBe(true);

    // Real user resize at DockEngine's 0.05 resize floor (> SHARE_TOLERANCE): record drops and a joins primary as a tab.
    const resized = { ...away, layout: row([70.05, 29.95], leaf('trend'), leaf('b')) };
    const afterResize = read(resized, stage('trend', 'a', 'b'));
    expect(groupsOf(afterResize.layout)).toEqual([['trend', 'a'], ['b']]);
    expect(sameTreeWithinTol(afterResize.layout, row([70.05, 29.95], leaf('trend', 'a'), leaf('b')))).toBe(true);
  });
});

const stackStage = (...panelIds: string[]): WorkspaceSpec => ({
  panelIds,
  primaryId: PRIMARY,
  initialMode: 'stack',
  initialPreset: 'base',
  presets: [{ id: 'base', layout: { type: 'group', panels: [PRIMARY] } }],
});

const STACK_ENV: RowEnv = {
  minimum: () => ROW_MIN_HEIGHT,
  maximum: 2000,
  baseline: 720,
  oneRow: 720,
};

describe('#3451 round-5 findings fixtures F5-1..F5-4, F5-6, F5-7', () => {
  it.each(readers)('%s F5-1: restores after unrelated sash resize rounds untouched branch via engine; drops on real >=0.05 resize of branch itself', (_reader, read) => {
    // 1. Exact RECHECK5 repro: 100/3 shares rounded by fromEngineLayout (drift 3.33e-3) after resizing unrelated bottom row.
    const topThirds = row([100 / 3, 100 / 3, 100 / 3], leaf('trend'), leaf('a'), leaf('b'));
    const startThirds = column([50, 50], topThirds, row([50, 50], leaf('c'), leaf('d')));
    const awayThirds = read(saved(startThirds, { a: 'trend' }), stage('trend', 'b', 'c', 'd'));
    const resizedBottom = resizeBoundary(awayThirds.layout, [1], 0, 20, [10, 10]);
    const reportedThirds = engineRoundTrip(resizedBottom);
    const returnedThirds = read({ ...awayThirds, layout: reportedThirds }, stage('trend', 'a', 'b', 'c', 'd'));
    expect(returnedThirds.layout.type === 'branch' && sameTreeWithinTol(returnedThirds.layout.children[0]!, topThirds)).toBe(true);
    expect(groupsOf(returnedThirds.layout)).toEqual([['trend'], ['a'], ['b'], ['c'], ['d']]);

    // 2. Integer-px 1436px container rounding: [70, 30] -> 1005px / 431px -> [69.99, 30.01] (drift 0.01).
    const topInt = row([40, 30, 30], leaf('trend'), leaf('a'), leaf('b'));
    const startInt = column([50, 50], topInt, row([50, 50], leaf('c'), leaf('d')));
    const awayInt = read(saved(startInt, { a: 'trend' }), stage('trend', 'b', 'c', 'd'));
    const reportedInt = engineIntegerPxRoundTrip(resizeBoundary(awayInt.layout, [1], 0, 20, [10, 10]), { width: 1436, height: 900 });
    const returnedInt = read({ ...awayInt, layout: reportedInt }, stage('trend', 'a', 'b', 'c', 'd'));
    expect(returnedInt.layout.type === 'branch' && sameTreeWithinTol(returnedInt.layout.children[0]!, topInt)).toBe(true);

    // 3. Real user resize of the branch itself at DockEngine's 0.05 floor -> drops record and joins primary as tab.
    const resizedSelf = { ...awayInt, layout: column([50, 50], row([70.05, 29.95], leaf('trend'), leaf('b')), row([50, 50], leaf('c'), leaf('d'))) };
    const afterSelfResize = read(resizedSelf, stage('trend', 'a', 'b', 'c', 'd'));
    expect(groupsOf(afterSelfResize.layout)).toEqual([['trend', 'a'], ['b'], ['c'], ['d']]);

    // 4. Exact 0.05 resize on [50, 50] (where |50.05 - 50| = 0.04999999999999716 in IEEE-754) -> still rejected.
    const fiftyAway = read(saved(row([25, 25, 50], leaf('trend'), leaf('a'), leaf('b')), { a: 'trend' }), stage('trend', 'b'));
    const fiftyResized = read({ ...fiftyAway, layout: row([50.05, 49.95], leaf('trend'), leaf('b')) }, stage('trend', 'a', 'b'));
    expect(groupsOf(fiftyResized.layout)).toEqual([['trend', 'a'], ['b']]);
  });

  it.each(readers)('%s F5-2: stack-mode partial return, measureWorkspaceRows, changeMode, and settleRows keep root-column expected synced', (_reader, read) => {
    // 1. Exact RECHECK5 partial return on root column.
    const orig = column([40, 30, 30], leaf('trend'), leaf('a'), leaf('b'));
    const startStack: WorkspaceState = withRows(saved(orig, { a: 'trend', b: 'trend' }), 'stack', [400, 300, 300]);
    const awayBoth = read(startStack, stackStage('trend'));
    expect(awayBoth.rows).toEqual([400]);

    const partialA = read(awayBoth, stackStage('trend', 'a'));
    expect(partialA.rows).toEqual([400, 300]);
    expect(groupsOf(partialA.layout)).toEqual([['trend'], ['a']]);

    const restoredB = read(partialA, stackStage('trend', 'a', 'b'));
    expect(restoredB.rows).toEqual([400, 300, 300]);
    expect(groupsOf(restoredB.layout)).toEqual([['trend'], ['a'], ['b']]);

    // 2. measureWorkspaceRows commits measured heights on a rowless stack state carrying a root-column record.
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

    // 4. measureWorkspaceRows + settleRows on a stack state with a flattened root-column slice whose bottom row clamps to ROW_MIN_HEIGHT.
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
    expect(groupsOf(afterSettle.layout)).toEqual([['top'], ['trend'], ['a'], ['b']]);
  });

  it.each(readers)('%s F5-3: 2-step nested departure absorbs Phase-1 extended branch and group descendants', (_reader, read) => {
    // 1. Branch descendant
    const branchOrig = row([50, 50], column([40, 30, 30], leaf('trend'), leaf('a'), leaf('b')), leaf('c'));
    const branchStep1 = read(saved(branchOrig, { a: 'trend', b: 'trend', c: 'trend' }), stage('trend', 'b', 'c'));
    const branchStep2 = read(branchStep1, stage('trend'));
    const branchBack = read(branchStep2, stage('trend', 'a', 'b', 'c'));
    expect(sameTreeWithinTol(branchBack.layout, branchOrig)).toBe(true);

    // 2. Group descendant
    const groupOrig = row([40, 30, 30], leaf('trend'), leaf('other', 'a', 'b'), leaf('c'));
    const groupStep1 = read(saved(groupOrig, { a: 'other', b: 'other', c: 'other' }), stage('trend', 'other', 'b', 'c'));
    const groupStep2 = read(groupStep1, stage('trend', 'other'));
    const groupBack = read(groupStep2, stage('trend', 'other', 'a', 'b', 'c'));
    expect(sameTreeWithinTol(groupBack.layout, groupOrig)).toBe(true);
  });

  it.each(readers)('%s F5-4: cap eviction never removes a record returning in the same transition (full and partial return)', (_reader, read) => {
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

    // 2. Partial return of oldest R0 (absent: ['a', 'b']) + 1 new departure at cap 16.
    const restAnchors = Array.from({ length: KEPT_LIMIT - 1 }, (_, i) => `r${i + 1}`);
    const restItems = Array.from({ length: KEPT_LIMIT - 1 }, (_, i) => `ritem-${i + 1}`);
    const strip = row(
      reweight(Array.from({ length: KEPT_LIMIT }, () => 1)),
      column([40, 30, 30], leaf('u0'), leaf('a'), leaf('b')),
      ...restAnchors.map((u, i) => column([50, 50], leaf(u), leaf(restItems[i]!))),
    );
    const partialTree = canonicalDockTree(column([80, 20], row([50, 50], leaf('trend'), column([50, 50], leaf('u16'), leaf('item-16'))), strip));
    const partialMarks: Record<string, string | true> = {
      a: 'u0', b: 'u0', 'item-16': 'u16',
      ...Object.fromEntries(restItems.map((id, i) => [id, restAnchors[i]!] as const)),
    };
    const partialAtCap = read(saved(partialTree, partialMarks), stage('trend', 'u16', 'item-16', 'u0', ...restAnchors));
    expect(partialAtCap.keptPlacements).toHaveLength(KEPT_LIMIT);

    const partialTrans = read(partialAtCap, stage('trend', 'u16', 'u0', 'a', ...restAnchors));
    expect(partialTrans.keptPlacements).toHaveLength(KEPT_LIMIT);
    expect(groupOf(partialTrans.layout, 'a')?.panels).toEqual(['a']);
    expect(groupOf(partialTrans.layout, 'trend')?.panels).toEqual(['trend']);
    // b's partial record survived eviction (r1/ritem-1 was evicted instead), so b also restores beside u0 and a!
    const thenB = read(partialTrans, stage('trend', 'u16', 'u0', 'a', 'b', ...restAnchors));
    expect(groupOf(thenB.layout, 'b')?.panels).toEqual(['b']);
    expect(groupOf(thenB.layout, 'trend')?.panels).toEqual(['trend']);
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

/** Deliberate stack-mode seeded generator covering root-column partial returns and row share projections (F5-2). */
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
      // Bias toward partial return when >= 2 absent so F5-2 is heavily exercised.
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

  // Step 2: depart [b, c] together (Phase-1 extends inner record + Phase-2 absorbs into outer row).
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

  it('deliberate at-cap generator: single capture extends existing valid record and creates a new branch record (80 seeds)', () => {
    for (let seed = 9001; seed < 9081; seed++) {
      runCapMixedExtendAndNewSequence(seed);
    }
  });

  it('deliberate stack-mode generator: root-column partial returns and row projections (200 seeds)', () => {
    for (let seed = 11001; seed < 11201; seed++) {
      runStackModeSequence(seed);
    }
  });

  it('deliberate 2-step nested departure generator: branch and group descendants (120 seeds)', () => {
    for (let seed = 12001; seed < 12121; seed++) {
      runTwoStepNestedSequence(seed);
    }
  });

  afterAll(() => {
    // Print deterministic scenario class counts for verification reports.
    console.info('[#3451 property counts]', JSON.stringify(scenarioCounts));
  });
});
