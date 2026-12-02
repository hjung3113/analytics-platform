import { afterAll, describe, expect, it } from 'vitest';
import { activatePanel, addPanel, groupOf, movePanel, panelOrder, removePanel, type DockDropPosition } from '../../dock/commands';
import { canonicalDockTree, dockBranch, dockGroups, isValidDockTree, type DockNode } from '../../dock/schema';
import { purgePanelPlacement, rememberPlacement } from '../workspacePlacement';
import { hidePanel, sameWorkspaceState, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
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
// Independent strict oracle model
// ---------------------------------------------------------------------------

type OracleMatch = { parent: Branch | undefined; start: number; end: number; node: DockNode };

function findOracleExpected(tree: DockNode, expected: DockNode): OracleMatch | undefined {
  let found: OracleMatch | undefined;
  const walk = (node: DockNode, parent: Branch | undefined, index: number) => {
    if (found) return;
    if (sameTreeWithinTol(node, expected)) {
      found = { parent, start: index, end: index + 1, node };
      return;
    }
    if (node.type === 'group') return;
    if (expected.type === 'branch' && node.dir === expected.dir && expected.children.length < node.children.length) {
      for (let start = 0; start <= node.children.length - expected.children.length; start++) {
        const end = start + expected.children.length;
        const slice = node.children.slice(start, end);
        const sliceSizes = reweight(node.sizes.slice(start, end));
        if (sliceSizes.every((size, at) => Math.abs(size - expected.sizes[at]!) <= RATIO_TOLERANCE)
          && slice.every((child, at) => sameTreeWithinTol(child, expected.children[at]!))) {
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

function preserveActive(replacement: DockNode, live: DockNode): DockNode {
  const activeMap = new Map<string, string>();
  for (const g of dockGroups(live)) {
    for (const id of g.panels) activeMap.set(id, g.active);
  }
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'branch') return { ...node, children: node.children.map(walk) };
    for (const id of node.panels) {
      const active = activeMap.get(id);
      if (active !== undefined && node.panels.includes(active)) return { ...node, active };
    }
    return node;
  };
  return walk(replacement);
}

function replaceOracleMatch(tree: DockNode, match: OracleMatch, replacement: DockNode): DockNode {
  const withActive = preserveActive(replacement, match.node);
  if (!match.parent) return canonicalDockTree(withActive);
  const walk = (node: DockNode): DockNode => {
    if (node.type === 'group') return node;
    if (node === match.parent) {
      const share = node.sizes.slice(match.start, match.end).reduce((sum, value) => sum + value, 0);
      const children = [...node.children];
      const sizes = [...node.sizes];
      children.splice(match.start, match.end - match.start, withActive);
      sizes.splice(match.start, match.end - match.start, share);
      return canonicalDockTree(dockBranch(node.dir, sizes, children));
    }
    return { ...node, children: node.children.map(walk) };
  };
  return canonicalDockTree(walk(tree));
}

function oracleProject(
  tree: DockNode,
  keep: ReadonlySet<string>,
  targets: ReadonlyMap<string, string | true>,
): DockNode | undefined {
  const walk = (node: DockNode): DockNode | undefined => {
    if (node.type === 'group') {
      const staying = node.panels.filter(id => keep.has(id));
      if (!staying.length) return undefined;
      return { type: 'group', panels: staying, active: staying.includes(node.active) ? node.active : staying[0]! };
    }
    const projected = node.children.map(walk);
    const survivors = projected.flatMap((child, idx) => (child ? [idx] : []));
    if (!survivors.length) return undefined;

    const childRanks = new Map<string, number>(node.children.flatMap((child, idx) => panelOrder(child).map(id => [id, idx] as const)));
    const directTarget = new Map<number, number>();
    const markedDeparting: number[] = [];

    for (let idx = 0; idx < node.children.length; idx++) {
      if (projected[idx]) continue;
      const markedIds = panelOrder(node.children[idx]!).filter(id => targets.has(id));
      if (!markedIds.length) continue;
      markedDeparting.push(idx);
      let departingMatch: number | undefined;
      let chosen: number | undefined;
      for (const id of markedIds) {
        const hint = targets.get(id);
        if (typeof hint !== 'string') continue;
        const matchIdx = childRanks.get(hint);
        if (matchIdx === undefined || matchIdx === idx) continue;
        if (projected[matchIdx]) { chosen = matchIdx; break; }
        if (departingMatch === undefined) departingMatch = matchIdx;
      }
      const target = chosen ?? departingMatch;
      if (target !== undefined) directTarget.set(idx, target);
    }

    const nearestSurvivor = (index: number): number =>
      survivors.reduce((closest, next) => (Math.abs(index - next) < Math.abs(index - closest) ? next : closest));
    const resolveRecipient = (index: number): number => {
      const visited = new Set<number>();
      let cur = index;
      while (!projected[cur] && !visited.has(cur)) {
        visited.add(cur);
        const next = directTarget.get(cur);
        if (next === undefined) break;
        cur = next;
      }
      return projected[cur] ? cur : nearestSurvivor(cur);
    };

    const added = new Map<number, number>();
    for (const idx of markedDeparting) {
      const recipient = resolveRecipient(idx);
      added.set(recipient, (added.get(recipient) ?? 0) + node.sizes[idx]!);
    }
    const remaining = projected.flatMap((child, idx) => (child ? [{ child, size: node.sizes[idx]! + (added.get(idx) ?? 0) }] : []));
    return canonicalDockTree(dockBranch(node.dir, reweight(remaining.map(item => item.size)), remaining.map(item => item.child)));
  };
  return walk(tree);
}

function oracleJoinPrimary(tree: DockNode, ids: readonly string[]): DockNode {
  if (!ids.length) return tree;
  const active = groupOf(tree, PRIMARY)?.active;
  let next = tree;
  for (const id of ids) next = addPanel(next, id, { panelId: PRIMARY, position: 'center' });
  return active ? activatePanel(next, active) : next;
}

type OracleBranch = {
  id: number;
  snapshot: DockNode;
  expected: DockNode;
  absent: Set<string>;
  targets: Map<string, string | true>;
  touched: boolean;
};

type ScenarioCounts = {
  sequences: number;
  steps: number;
  cleanFullRestores: number;
  cleanPartialRestores: number;
  touchedTabFallbacks: number;
  unrelatedEditsPreserved: number;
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
  validExtensions: 0,
  invalidReplacements: 0,
  capMixedExtendAndNew: 0,
  capEditReplaceNoEvict: 0,
  evictions: 0,
  deletesOnTracked: 0,
  deletesUnrelated: 0,
};

function createOracle(initialTree: DockNode, initialMarks: Record<string, string | true> = {}) {
  let tree = initialTree;
  const marks = new Map<string, string | true>(Object.entries(initialMarks));
  let tracked: OracleBranch[] = [];
  let nextBranchId = 1;
  // Track branches that stayed untouched across an unrelated edit elsewhere so we can count unrelatedEditsPreserved on restore.
  const survivedUnrelatedEdit = new Set<number>();

  const noteUnrelatedEdit = (involvedIds: ReadonlySet<number>) => {
    for (const b of tracked) {
      if (!b.touched && !involvedIds.has(b.id)) survivedUnrelatedEdit.add(b.id);
    }
  };

  const resolveSnapshotTargets = (node: DockNode, keepInSnapshot: ReadonlySet<string>, departingIds: ReadonlySet<string>): Map<string, string | true> => {
    const out = new Map<string, string | true>();
    const walk = (cur: DockNode) => {
      if (cur.type === 'group') return;
      const childIds = cur.children.map(panelOrder);
      const childSurvivesInSnap = cur.children.map((_, idx) => childIds[idx]!.filter(id => keepInSnapshot.has(id)));
      const childRanks = new Map<string, number>(childIds.flatMap((ids, idx) => ids.map(id => [id, idx] as const)));
      for (let idx = 0; idx < cur.children.length; idx++) {
        for (const id of childIds[idx]!) {
          if (!departingIds.has(id) || !marks.has(id)) continue;
          const hint = marks.get(id)!;
          if (typeof hint === 'string') {
            const targetIdx = childRanks.get(hint);
            if (targetIdx !== undefined && targetIdx !== idx && childSurvivesInSnap[targetIdx]!.length > 0) {
              out.set(id, childSurvivesInSnap[targetIdx]!.includes(hint) ? hint : childSurvivesInSnap[targetIdx]![0]!);
              continue;
            }
          }
          if (!out.has(id)) out.set(id, true);
        }
        walk(cur.children[idx]!);
      }
    };
    walk(node);
    return out;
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
      const kept: OracleBranch[] = [];
      tracked.forEach((b, idx) => {
        const expIds = panelOrder(b.expected);
        const touchesBranch = expIds.includes(id)
          || (expIds.includes(target) && (b.snapshot.type === 'branch' || position === 'center'));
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

    onUnrelatedTab(id: string, target: string): { involvedBranchIndices: Set<number> } {
      tree = movePanel(tree, id, { panelId: target, position: 'center' });
      const involvedBranchIndices = new Set<number>();
      const involvedIds = new Set<number>();
      tracked.forEach((b, idx) => {
        const expIds = panelOrder(b.expected);
        if (expIds.includes(id) || expIds.includes(target)) {
          involvedBranchIndices.add(idx);
          involvedIds.add(b.id);
        }
      });
      noteUnrelatedEdit(involvedIds);
      return { involvedBranchIndices };
    },

    onCatalogJoin(addedId: string): { involvedBranchIndices: Set<number> } {
      tree = oracleJoinPrimary(tree, [addedId]);
      const involvedBranchIndices = new Set<number>();
      const involvedIds = new Set<number>();
      tracked.forEach((b, idx) => {
        if (panelOrder(b.expected).includes(PRIMARY)) {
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
      for (const [k, v] of marks) {
        if (v === target) marks.set(k, true);
      }
      const involvedBranchIndices = new Set<number>();
      const involvedIds = new Set<number>();
      const next: OracleBranch[] = [];
      tracked.forEach((b, idx) => {
        if (panelOrder(b.snapshot).includes(target)) {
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

    onDepart(shownAfter: ReadonlySet<string>): {
      involvedBeforeIndices: Set<number>;
      evictedBeforeIndices: Set<number>;
      extendedCount: number;
      replacedCount: number;
      freshCreatedCount: number;
    } {
      const beforeTree = tree;
      const beforeTracked = tracked;
      const beforeIndexById = new Map<number, number>(beforeTracked.map((b, idx) => [b.id, idx]));
      const involvedBeforeIndices = new Set<number>();
      const captured = new Set<string>();
      const working: Array<OracleBranch | undefined> = [...beforeTracked];
      const extendedOrigExpected = new Map<number, DockNode>();
      const createdThisWalk = new Set<number>();
      let extendedCount = 0;
      let replacedCount = 0;
      let freshCreatedCount = 0;

      // Phase 1: check existing tracked branches whose expected subtree has departing panels.
      for (let i = 0; i < working.length; i++) {
        const b = working[i];
        if (!b) continue;
        const expIds = panelOrder(b.expected);
        const departingInB = expIds.filter(id => !shownAfter.has(id));
        if (!departingInB.length) continue;
        if (b.touched) {
          involvedBeforeIndices.add(i);
          working[i] = undefined;
          continue;
        }
        const match = findOracleExpected(beforeTree, b.expected);
        if (!match) {
          involvedBeforeIndices.add(i);
          working[i] = undefined;
          continue;
        }
        const hasSurvivor = expIds.some(id => shownAfter.has(id));
        if (!hasSurvivor) continue; // Let enclosing branch absorb b in Phase 2.
        const unmarkedDeparting = departingInB.filter(id => !marks.has(id));
        const markedDeparting = departingInB.filter(id => marks.has(id));
        if (unmarkedDeparting.length > 0) {
          involvedBeforeIndices.add(i);
          if (markedDeparting.length > 0) {
            working[i] = undefined;
            continue;
          }
          const unmarkedSet = new Set(unmarkedDeparting);
          const breaksGroupOrTarget = [...b.targets.values()].some(target => typeof target === 'string' && unmarkedSet.has(target))
            || dockGroups(b.snapshot).some(group => group.panels.some(id => unmarkedSet.has(id)) && group.panels.some(id => b.absent.has(id)));
          const snapKeep = new Set(panelOrder(b.snapshot).filter(id => !unmarkedSet.has(id)));
          const strippedSnap = breaksGroupOrTarget ? undefined : oracleProject(b.snapshot, snapKeep, new Map());
          const strippedExp = breaksGroupOrTarget ? undefined : oracleProject(match.node, shownAfter, new Map());
          working[i] = strippedSnap && strippedExp ? { ...b, snapshot: strippedSnap, expected: strippedExp } : undefined;
          continue;
        }
        // Valid extension in place.
        const projectedExpected = oracleProject(match.node, shownAfter, marks)!;
        const extraTargets = resolveSnapshotTargets(match.node, new Set(panelOrder(match.node)), new Set(markedDeparting));
        const nextTargets = new Map(b.targets);
        for (const [k, v] of extraTargets) if (!nextTargets.has(k)) nextTargets.set(k, v);
        extendedOrigExpected.set(b.id, b.expected);
        working[i] = {
          ...b,
          expected: projectedExpected,
          absent: new Set([...b.absent, ...markedDeparting]),
          targets: nextTargets,
        };
        markedDeparting.forEach(id => captured.add(id));
        involvedBeforeIndices.add(i);
        extendedCount += 1;
        scenarioCounts.validExtensions += 1;
      }

      // Phase 2: bottom-up capture of remaining fresh marked departures.
      const walk = (node: DockNode): DockNode | undefined => {
        if (node.type === 'group') {
          const staying = node.panels.filter(id => shownAfter.has(id));
          if (!staying.length) return undefined;
          const fresh = node.panels.filter(id => !shownAfter.has(id) && marks.has(id) && !captured.has(id));
          const projected: DockNode = { type: 'group', panels: staying, active: staying.includes(node.active) ? node.active : staying[0]! };
          if (fresh.length) {
            const nodeIds = new Set(node.panels);
            let replacedAny = false;
            for (let i = 0; i < working.length; i++) {
              const b = working[i];
              if (!b) continue;
              if (panelOrder(b.expected).some(id => nodeIds.has(id))) {
                const origIdx = beforeIndexById.get(b.id);
                if (origIdx !== undefined) involvedBeforeIndices.add(origIdx);
                working[i] = undefined;
                replacedAny = true;
              }
            }
            const keepInSnap = new Set([...staying, ...fresh]);
            const snapPanels = node.panels.filter(id => keepInSnap.has(id));
            const snap: DockNode = { type: 'group', panels: snapPanels, active: snapPanels.includes(node.active) ? node.active : snapPanels[0]! };
            const newId = nextBranchId++;
            createdThisWalk.add(newId);
            working.push({
              id: newId,
              snapshot: snap,
              expected: projected,
              absent: new Set(fresh),
              targets: new Map(),
              touched: false,
            });
            fresh.forEach(id => captured.add(id));
            if (replacedAny) { replacedCount += 1; scenarioCounts.invalidReplacements += 1; }
            else freshCreatedCount += 1;
          }
          return projected;
        }

        const projectedChildren = node.children.map(walk);
        const hasSurvivor = projectedChildren.some(Boolean);
        if (!hasSurvivor) return undefined;

        const freshMarked: string[] = [];
        node.children.forEach((child, idx) => {
          if (projectedChildren[idx]) return;
          for (const id of panelOrder(child)) {
            if (marks.has(id) && !captured.has(id)) freshMarked.push(id);
          }
        });

        const projected = oracleProject(node, shownAfter, marks)!;
        if (freshMarked.length) {
          const nodeIds = new Set(panelOrder(node));
          const keepInSnap = new Set([...panelOrder(node).filter(id => shownAfter.has(id)), ...freshMarked]);
          let snap = oracleProject(node, keepInSnap, marks)!;
          const snapTargets = resolveSnapshotTargets(node, keepInSnap, new Set(freshMarked));
          const absorbedIndices: number[] = [];
          const absorbedBranches: OracleBranch[] = [];
          let droppedOverlap = false;

          for (let i = 0; i < working.length; i++) {
            const b = working[i];
            if (!b) continue;
            const lookupExpected = extendedOrigExpected.get(b.id) ?? b.expected;
            const bExpIds = panelOrder(lookupExpected);
            if (!bExpIds.some(id => nodeIds.has(id))) continue;
            const origIdx = beforeIndexById.get(b.id);
            if (origIdx !== undefined) involvedBeforeIndices.add(origIdx);

            const allInNode = bExpIds.every(id => nodeIds.has(id));
            const fromThisWalk = createdThisWalk.has(b.id);
            const matchInNode = !fromThisWalk && !b.touched && allInNode ? findOracleExpected(node, lookupExpected) : undefined;
            const isSameDirDirectChild = matchInNode !== undefined
              && b.snapshot.type === 'branch'
              && b.snapshot.dir === node.dir
              && matchInNode.parent === node;
            const hasUnmarkedDepInB = !fromThisWalk && bExpIds.some(id => !shownAfter.has(id) && !marks.has(id));
            const eligible = fromThisWalk ? allInNode : (matchInNode !== undefined && !isSameDirDirectChild && !hasUnmarkedDepInB);
            const matchInSnap = eligible ? findOracleExpected(snap, lookupExpected) : undefined;

            if (matchInSnap) {
              snap = replaceOracleMatch(snap, matchInSnap, b.snapshot);
              absorbedIndices.push(i);
              absorbedBranches.push(b);
            } else {
              working[i] = undefined;
              droppedOverlap = true;
            }
          }

          const combinedAbsent = new Set([...absorbedBranches.flatMap(b => [...b.absent]), ...freshMarked]);
          const combinedTargets = new Map<string, string | true>();
          for (const b of absorbedBranches) for (const [k, v] of b.targets) combinedTargets.set(k, v);
          for (const [k, v] of snapTargets) if (!combinedTargets.has(k)) combinedTargets.set(k, v);

          const nextBranch: OracleBranch = {
            id: absorbedBranches[0]?.id ?? nextBranchId++,
            snapshot: snap,
            expected: projected,
            absent: combinedAbsent,
            targets: combinedTargets,
            touched: false,
          };
          createdThisWalk.add(nextBranch.id);

          if (absorbedIndices.length) {
            working[absorbedIndices[0]!] = nextBranch;
            for (let k = 1; k < absorbedIndices.length; k++) working[absorbedIndices[k]!] = undefined;
          } else {
            working.push(nextBranch);
            if (droppedOverlap) { replacedCount += 1; scenarioCounts.invalidReplacements += 1; }
            else freshCreatedCount += 1;
          }
          freshMarked.forEach(id => captured.add(id));
        }

        return projected;
      };

      walk(beforeTree);
      const beforeTreeIds = new Set(panelOrder(beforeTree));
      tree = oracleProject(beforeTree, shownAfter, marks)!;

      const compacted = working.filter((b): b is OracleBranch => {
        if (!b) return false;
        const expIds = panelOrder(b.expected);
        if (expIds.some(id => beforeTreeIds.has(id)) && !expIds.some(id => shownAfter.has(id))) {
          const origIdx = beforeIndexById.get(b.id);
          if (origIdx !== undefined) involvedBeforeIndices.add(origIdx);
          return false;
        }
        return true;
      });
      const evictedBeforeIndices = new Set<number>();
      if (compacted.length > KEPT_LIMIT) {
        const dropCount = compacted.length - KEPT_LIMIT;
        for (let i = 0; i < dropCount; i++) {
          const origIdx = beforeIndexById.get(compacted[i]!.id);
          if (origIdx !== undefined) evictedBeforeIndices.add(origIdx);
          scenarioCounts.evictions += 1;
        }
        tracked = compacted.slice(dropCount);
      } else {
        tracked = compacted;
      }

      // Mirror keepAbsentPlacements: prune marks for absent panels no longer retained in any record.
      pruneAbsentMarks();

      if (beforeTracked.length === KEPT_LIMIT && extendedCount > 0 && freshCreatedCount > 0) {
        scenarioCounts.capMixedExtendAndNew += 1;
      }
      if (beforeTracked.length === KEPT_LIMIT && replacedCount > 0 && evictedBeforeIndices.size === 0) {
        scenarioCounts.capEditReplaceNoEvict += 1;
      }

      return { involvedBeforeIndices, evictedBeforeIndices, extendedCount, replacedCount, freshCreatedCount };
    },

    onReturn(returning: readonly string[]): { involvedBeforeIndices: Set<number> } {
      const returningSet = new Set(returning);
      const involvedBeforeIndices = new Set<number>();
      const restoredPanels = new Set<string>();
      const nextTracked: OracleBranch[] = [];

      // Fixed-point pass over returning valid records.
      const pending = tracked.map((b, idx) => ({ b, idx, handled: false }));
      let progressed = true;
      while (progressed) {
        progressed = false;
        for (const item of pending) {
          if (item.handled) continue;
          const b = item.b;
          const retInB = [...b.absent].filter(id => returningSet.has(id));
          if (!retInB.length) continue;
          if (b.touched) continue;
          const match = findOracleExpected(tree, b.expected);
          if (!match) continue;
          involvedBeforeIndices.add(item.idx);
          const stillAbsent = new Set([...b.absent].filter(id => !returningSet.has(id)));
          const keep = new Set(panelOrder(b.snapshot).filter(id => !stillAbsent.has(id)));
          const restoredSubtree = oracleProject(b.snapshot, keep, b.targets)!;
          tree = replaceOracleMatch(tree, match, restoredSubtree);
          retInB.forEach(id => restoredPanels.add(id));
          if (stillAbsent.size === 0) {
            scenarioCounts.cleanFullRestores += 1;
            if (survivedUnrelatedEdit.has(b.id)) {
              scenarioCounts.unrelatedEditsPreserved += 1;
              survivedUnrelatedEdit.delete(b.id);
            }
          } else {
            scenarioCounts.cleanPartialRestores += 1;
            if (survivedUnrelatedEdit.has(b.id)) {
              scenarioCounts.unrelatedEditsPreserved += 1;
              survivedUnrelatedEdit.delete(b.id);
            }
            nextTracked.push({ ...b, absent: stillAbsent, expected: restoredSubtree });
          }
          item.handled = true;
          progressed = true;
        }
      }

      for (const item of pending) {
        if (item.handled) continue;
        const b = item.b;
        const retInB = [...b.absent].filter(id => returningSet.has(id));
        if (retInB.length) {
          // Touched / invalid record dropped; its returning panels join primary as tabs.
          involvedBeforeIndices.add(item.idx);
          scenarioCounts.touchedTabFallbacks += 1;
          continue;
        }
        nextTracked.push(b);
      }

      // Preserve original age order of surviving records.
      const indexById = new Map(tracked.map((b, idx) => [b.id, idx]));
      nextTracked.sort((a, b) => indexById.get(a.id)! - indexById.get(b.id)!);
      tracked = nextTracked;

      // Every non-restored returning panel joins primary as a tab in `returning` order.
      const tabJoiners = returning.filter(id => !restoredPanels.has(id));
      tree = oracleJoinPrimary(tree, tabJoiners);
      pruneAbsentMarks();
      return { involvedBeforeIndices };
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
    let action: 'move' | 'depart' | 'return' | 'catalog_join' | 'unrelated_tab' | 'activate' | 'delete';
    if (step < 3 && movable.length > 0 && roll < 0.7) {
      action = 'move';
    } else if (roll < 0.28 && movable.length > 0) {
      action = 'move';
    } else if (roll < 0.56 && movable.length > 0) {
      action = 'depart';
    } else if (roll < 0.80 && absent.length > 0) {
      action = 'return';
    } else if (roll < 0.88) {
      action = 'catalog_join';
    } else if (roll < 0.93 && movable.length > 0) {
      action = 'unrelated_tab';
    } else if (roll < 0.96) {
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

  it.each(readers)('%s share validity tolerance: restores within 1e-6 and drops on a 1e-3 share drift', (_reader, read) => {
    const startLayout = row([40, 30, 30], leaf('trend'), leaf('a'), leaf('b'));
    const away = read(saved(startLayout, { a: 'trend' }), stage('trend', 'b'));
    expect(sameTreeWithinTol(away.layout, row([70, 30], leaf('trend'), leaf('b')))).toBe(true);

    // Drift of 5e-7 (<= 1e-6) still passes validity and restores exact snapshot.
    const withinTol = { ...away, layout: row([70 + 5e-7, 30 - 5e-7], leaf('trend'), leaf('b')) };
    expect(sameTreeWithinTol(read(withinTol, stage('trend', 'a', 'b')).layout, startLayout)).toBe(true);

    // Drift of 1e-3 (> 1e-6) is an intervening resize: record drops and a joins primary as a tab.
    const drifted = { ...away, layout: row([70.001, 29.999], leaf('trend'), leaf('b')) };
    const afterDrift = read(drifted, stage('trend', 'a', 'b'));
    expect(groupsOf(afterDrift.layout)).toEqual([['trend', 'a'], ['b']]);
    expect(sameTreeWithinTol(afterDrift.layout, row([70.001, 29.999], leaf('trend', 'a'), leaf('b')))).toBe(true);
  });
});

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

  afterAll(() => {
    // Print deterministic scenario class counts for verification reports.
    console.info('[#3451 property counts]', JSON.stringify(scenarioCounts));
  });
});
