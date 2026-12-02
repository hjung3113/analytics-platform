import { describe, expect, it } from 'vitest';
import { activatePanel, groupOf, movePanel, panelOrder, type DockDropPosition } from '../../dock/commands';
import { canonicalDockTree, dockGroups, isValidDockTree, normalizeDockTree, type DockNode } from '../../dock/schema';
import { keptPanelIds, purgePanelPlacement, rememberPlacement } from '../workspacePlacement';
import { hidePanel, sameWorkspaceState, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState } from '../workspaceState';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

type KeptPlacement = NonNullable<WorkspaceState['keptPlacements']>[number];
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

function sameStructure(actual: DockNode, expected: DockNode): boolean {
  if (actual.type === 'group' || expected.type === 'group') {
    return actual.type === 'group'
      && expected.type === 'group'
      && actual.panels.length === expected.panels.length
      && actual.panels.every((id, index) => id === expected.panels[index]);
  }
  return actual.dir === expected.dir
    && actual.children.length === expected.children.length
    && actual.children.every((child, index) => sameStructure(child, expected.children[index]!));
}

function samePanelSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every(id => b.includes(id));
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

function recordMembers(record: KeptPlacement): string[] {
  if (record.kind === 'tabs') return record.moved;
  const splitIds = record.blocks.flatMap(block =>
    block.slots.flatMap((slot, index) => (index === block.anchor ? [] : panelOrder(slot.node))));
  return [...splitIds, ...(record.fallback ?? [])];
}

function recordReferencedIds(record: KeptPlacement): Set<string> {
  if (record.kind === 'tabs') return new Set(record.group.panels);
  return new Set([...record.order.flat(), ...(record.fallback ?? [])]);
}

function formatFailure(seed: number, invariant: string, steps: readonly string[], detail: string): string {
  return `[${invariant}] seed=${seed}\nDetail: ${detail}\nSteps:\n  ${steps.join('\n  ')}`;
}

function fail(seed: number, invariant: string, steps: readonly string[], detail: string): never {
  throw new Error(formatFailure(seed, invariant, steps, detail));
}

/** Check Invariant 5: tree validity, strictly positive shares summing to 100, every shown panel appears once. */
function assertTreeValid(tree: DockNode, shown: readonly string[], seed: number, steps: readonly string[]): void {
  if (!isValidDockTree(tree, shown)) {
    fail(seed, 'Invariant 5: valid dock tree', steps, `isValidDockTree failed for shown=${JSON.stringify(shown)} tree=${JSON.stringify(tree)}`);
  }
  const checkShares = (node: DockNode) => {
    if (node.type === 'group') return;
    const sum = node.sizes.reduce((acc, value) => acc + value, 0);
    if (!node.sizes.every(size => Number.isFinite(size) && size > 0) || Math.abs(sum - 100) > SHARE_SUM_TOLERANCE) {
      fail(seed, 'Invariant 5: positive shares', steps, `invalid sizes=${JSON.stringify(node.sizes)} sum=${sum}`);
    }
    node.children.forEach(checkShares);
  };
  checkShares(tree);
  const actualIds = panelOrder(tree);
  if (actualIds.length !== shown.length || new Set(actualIds).size !== shown.length || !shown.every(id => actualIds.includes(id))) {
    fail(seed, 'Invariant 5: shown panels appear once', steps, `shown=${JSON.stringify(shown)} actual=${JSON.stringify(actualIds)}`);
  }
}

/** Lowest common ancestor branch of two distinct panels in a tree, with the child indices holding each panel. */
function findLca(tree: DockNode, a: string, b: string): { branch: Branch; indexA: number; indexB: number } | undefined {
  if (tree.type === 'group') return undefined;
  let indexA = -1;
  let indexB = -1;
  for (let i = 0; i < tree.children.length; i++) {
    const ids = panelOrder(tree.children[i]!);
    if (ids.includes(a)) indexA = i;
    if (ids.includes(b)) indexB = i;
  }
  if (indexA < 0 || indexB < 0) return undefined;
  if (indexA === indexB) return findLca(tree.children[indexA]!, a, b);
  return { branch: tree, indexA, indexB };
}

/** Check whether a recorded slot node matches a live subtree or contiguous flattened slice when projected to `present`. */
function matchesLiveSlot(tree: DockNode, slotNode: DockNode, present: ReadonlySet<string>): boolean {
  const ids = panelOrder(slotNode).filter(id => present.has(id));
  if (!ids.length) return false;
  const expected = ids.length === panelOrder(slotNode).length ? slotNode : normalizeDockTree(slotNode, ids);

  const eq = (a: DockNode, b: DockNode): boolean => {
    if (a.type === 'group') return b.type === 'group' && samePanelSet(a.panels, b.panels);
    return b.type === 'branch'
      && a.dir === b.dir
      && a.children.length === b.children.length
      && a.children.every((child, index) => eq(child, b.children[index]!));
  };

  let matched = false;
  const walk = (node: DockNode) => {
    if (matched) return;
    if (eq(node, expected)) { matched = true; return; }
    if (node.type === 'group') return;
    if (expected.type === 'branch' && node.dir === expected.dir) {
      for (let start = 0; start <= node.children.length - expected.children.length; start++) {
        const slice = node.children.slice(start, start + expected.children.length);
        if (slice.every((child, index) => eq(child, expected.children[index]!))) {
          matched = true;
          return;
        }
      }
    }
    node.children.forEach(walk);
  };
  walk(tree);
  return matched;
}

/** Check whether any branch in `tree` has a departing panel whose live branch cleanly matches an existing split record. */
function findMatchingSplitRecordForBranch(
  records: readonly KeptPlacement[],
  node: Branch,
  departingIndices: ReadonlySet<number>,
  survived: readonly boolean[],
): boolean {
  const liveIds = node.children.map(panelOrder);
  const liveSet = new Set(liveIds.flat());
  for (const record of records) {
    if (record.kind !== 'split' || record.dir !== node.dir) continue;
    const orderSets = record.order;
    const ranks = new Map(orderSets.flatMap((ids, rank) => ids.map(id => [id, rank] as const)));
    // Check that live children already in record.order preserve strictly increasing historical order.
    let lastRank = -1;
    let orderOk = true;
    for (let i = 0; i < node.children.length; i++) {
      const childIds = liveIds[i]!;
      const matched = orderSets.findIndex(entry => samePanelSet(entry, childIds));
      if (matched !== -1) {
        if (matched <= lastRank) { orderOk = false; break; }
        lastRank = matched;
      }
    }
    if (!orderOk) continue;
    const departingPanelIds = new Set([...departingIndices].flatMap(idx => liveIds[idx]!));
    const blocksCompatible = record.blocks.every(block =>
      block.slots.every(slot => !panelOrder(slot.node).some(id => departingPanelIds.has(id))));
    if (!blocksCompatible) continue;
    const blockMatched = record.blocks.some(block => {
      const anchorSlot = block.slots[block.anchor]!;
      if (!matchesLiveSlot(node, anchorSlot.node, liveSet)) return false;
      const anchorIds = panelOrder(anchorSlot.node).filter(id => liveSet.has(id));
      const anchorInBranch = node.children.some((child, idx) => survived[idx] && panelOrder(child).some(id => anchorIds.includes(id)));
      if (!anchorInBranch) return false;
      const hasLiveMember = block.slots.some((slot, idx) =>
        idx !== block.anchor && panelOrder(slot.node).some(id => liveSet.has(id)) && matchesLiveSlot(node, slot.node, liveSet));
      if (hasLiveMember) return true;
      return [...departingIndices].some(idx => {
        const ids = liveIds[idx]!;
        const r = ranks.get(ids[0]!);
        return r !== undefined && orderSets.some(entry => samePanelSet(entry, ids));
      });
    });
    if (blockMatched) return true;
  }
  return false;
}

/** Count how many brand-new records a departure step genuinely needs (excluding branches updating an existing record). */
function countGenuineNewRecords(before: WorkspaceState, shownAfter: ReadonlySet<string>): number {
  const moved = before.movedPanels ?? {};
  const records = before.keptPlacements ?? [];
  const existingMembers = keptPanelIds(before);
  let needed = 0;
  const walk = (node: DockNode): boolean => {
    if (node.type === 'group') {
      const staying = node.panels.filter(id => shownAfter.has(id));
      const freshLeaving = node.panels.filter(id => !shownAfter.has(id) && Object.hasOwn(moved, id) && !existingMembers.has(id));
      if (!staying.length) return false;
      if (freshLeaving.length) needed += 1;
      return true;
    }
    const survived = node.children.map(walk);
    if (!survived.some(Boolean)) return false;
    const departingIndices = new Set<number>();
    node.children.forEach((child, idx) => {
      if (survived[idx]) return;
      const hasFresh = panelOrder(child).some(id => Object.hasOwn(moved, id) && !existingMembers.has(id));
      if (hasFresh) departingIndices.add(idx);
    });
    if (departingIndices.size && !findMatchingSplitRecordForBranch(records, node, departingIndices, survived)) {
      needed += 1;
    }
    return true;
  };
  walk(before.layout);
  return needed;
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

function makeUnrelatedRecord(id: string): KeptPlacement {
  return {
    kind: 'split',
    dir: 'row',
    order: [[PRIMARY], [id]],
    blocks: [{ anchor: 0, slots: [{ node: leaf(PRIMARY), share: 50 }, { node: leaf(id), share: 50 }] }],
  };
}

/** Check Invariant 2 on a return step: no crossing unrelated sibling on changed anchor, no splitting intact anchor. */
function assertReturnPlacementInvariant(
  before: WorkspaceState,
  after: WorkspaceState,
  incoming: readonly string[],
  seed: number,
  steps: readonly string[],
): void {
  const liveBefore = new Set(panelOrder(before.layout));
  const incomingSet = new Set(incoming);
  const owned = new Set<string>();
  const primaryGroupAfter = groupOf(after.layout, PRIMARY)?.panels ?? [];

  // Existing live tab groups must never be split apart by returning panels.
  for (const group of dockGroups(before.layout)) {
    const first = group.panels[0]!;
    const afterGroup = groupOf(after.layout, first)?.panels ?? [];
    for (const member of group.panels) {
      if (!afterGroup.includes(member)) {
        fail(seed, 'Invariant 2: anchor group kept intact', steps,
          `Live group ${JSON.stringify(group.panels)} was split apart: ${member} not in ${JSON.stringify(afterGroup)}`);
      }
    }
  }

  const priorReturningByAnchor = new Map<string, string[]>();
  const noteReturnedAt = (anchorPanel: string, added: readonly string[]) => {
    const list = priorReturningByAnchor.get(anchorPanel) ?? [];
    list.push(...added);
    priorReturningByAnchor.set(anchorPanel, list);
  };
  for (const record of before.keptPlacements ?? []) {
    const ids = recordMembers(record);
    if (ids.some(id => owned.has(id))) continue;
    ids.forEach(id => owned.add(id));
    const recReturning = ids.filter(id => incomingSet.has(id));
    if (record.kind === 'tabs') {
      if (recReturning.length) {
        const anchor = record.group.panels.find(id => !record.moved.includes(id) && liveBefore.has(id)) ?? PRIMARY;
        noteReturnedAt(anchor, recReturning);
      }
      continue;
    }

    const fallbackReturning = (record.fallback ?? []).filter(id => incomingSet.has(id));
    if (fallbackReturning.length) noteReturnedAt(PRIMARY, fallbackReturning);

    for (const block of record.blocks) {
      const blockMembers = block.slots.flatMap((slot, index) => (index === block.anchor ? [] : panelOrder(slot.node)));
      const returningMembers = blockMembers.filter(id => incomingSet.has(id));
      if (!returningMembers.length) continue;

      const anchorSlot = block.slots[block.anchor]!;
      const anchorAllIds = panelOrder(anchorSlot.node);
      const survivingAnchors = anchorAllIds.filter(id => liveBefore.has(id));
      if (!survivingAnchors.length) {
        noteReturnedAt(PRIMARY, returningMembers);
        continue;
      }

      // Did an earlier unrelated returning record in this same step modify one of this anchor's surviving panels?
      const modifiedByUnrelatedEarlierRecord = survivingAnchors.some(anchorPanel =>
        (priorReturningByAnchor.get(anchorPanel) ?? []).some(added => !anchorAllIds.includes(added)));

      const anchorIntactBefore = !modifiedByUnrelatedEarlierRecord && matchesLiveSlot(before.layout, anchorSlot.node, liveBefore);
      const anchorIntactWithRelated = anchorIntactBefore;

      for (const panel of returningMembers) {
        const panelGroupAfter = groupOf(after.layout, panel)?.panels ?? [];
        const joinedPrimaryAsTab = panelGroupAfter.length > 1 && primaryGroupAfter.includes(panel);
        if (joinedPrimaryAsTab) continue;

        const firstAnchor = survivingAnchors[0]!;
        const lca = findLca(after.layout, panel, firstAnchor);
        if (!lca) continue; // joined same group as anchor

        if (!anchorIntactBefore && !modifiedByUnrelatedEarlierRecord) {
          // Anchor changed -> group fallback must place panel adjacent to anchor (only block cohort members allowed between).
          const allowedBetween = new Set([...blockMembers, ...survivingAnchors, ...anchorAllIds]);
          const low = Math.min(lca.indexA, lca.indexB);
          const high = Math.max(lca.indexA, lca.indexB);
          for (let mid = low + 1; mid < high; mid++) {
            const midPanels = panelOrder(lca.branch.children[mid]!);
            if (midPanels.some(id => !allowedBetween.has(id))) {
              fail(seed, 'Invariant 2: changed anchor never crosses unrelated sibling', steps,
                `Returning ${panel} landed across unrelated sibling ${JSON.stringify(midPanels)} from changed anchor ${firstAnchor}. layout=${JSON.stringify(after.layout)}`);
            }
          }
        } else if (anchorIntactWithRelated && survivingAnchors.length > 1) {
          // Intact multi-group anchor -> returning split must not split anchor members apart.
          if (lca.branch.dir !== record.dir) {
            const anchorChildPanels = panelOrder(lca.branch.children[lca.indexB]!);
            if (!survivingAnchors.every(id => anchorChildPanels.includes(id))) {
              fail(seed, 'Invariant 2: intact anchor never split apart', steps,
                `Returning ${panel} split intact anchor ${JSON.stringify(survivingAnchors)}: child held ${JSON.stringify(anchorChildPanels)}, layout=${JSON.stringify(after.layout)}`);
            }
          } else {
            // In same direction, anchor members must all lie on the same side of panel without panel splitting them.
            const panelAt = lca.indexA;
            const anchorIndices = survivingAnchors.map(id =>
              lca.branch.children.findIndex(child => panelOrder(child).includes(id)));
            const allLeft = anchorIndices.every(idx => idx >= 0 && idx < panelAt);
            const allRight = anchorIndices.every(idx => idx > panelAt);
            if (!allLeft && !allRight) {
              fail(seed, 'Invariant 2: intact anchor never split apart', steps,
                `Returning ${panel} (child ${panelAt}) split intact anchor ${JSON.stringify(survivingAnchors)} across indices ${JSON.stringify(anchorIndices)}. layout=${JSON.stringify(after.layout)}`);
            }
          }
        }
      }

      // Record this block's returning panels against its anchor panels for subsequent records in this step.
      for (const anchorPanel of survivingAnchors) {
        const list = priorReturningByAnchor.get(anchorPanel) ?? [];
        list.push(...returningMembers);
        priorReturningByAnchor.set(anchorPanel, list);
      }
    }
  }
}

/** Check Invariant 3 (cap & oldest-only eviction) and Invariant 4 (uninvolved records/marks deep-equal). */
function assertRetentionAndIsolation(
  before: WorkspaceState,
  after: WorkspaceState,
  info:
    | { kind: 'move'; panelId: string }
    | { kind: 'activate' }
    | { kind: 'delete'; panelId: string }
    | { kind: 'stage'; shownBefore: ReadonlySet<string>; shownAfter: ReadonlySet<string>; genuineNewRecords: number },
  seed: number,
  steps: readonly string[],
): void {
  const beforeRecs = before.keptPlacements ?? [];
  const afterRecs = after.keptPlacements ?? [];
  const beforeMarks = before.movedPanels ?? {};
  const afterMarks = after.movedPanels ?? {};

  // Invariant 3a: cap <= 16
  if (afterRecs.length > KEPT_LIMIT) {
    fail(seed, 'Invariant 3: record count <= 16', steps, `keptPlacements.length=${afterRecs.length}`);
  }

  if (info.kind === 'activate') {
    if (!deepEqual(beforeRecs, afterRecs) || !deepEqual(beforeMarks, afterMarks)) {
      fail(seed, 'Invariant 4: uninvolved unchanged on activate', steps,
        `before=${JSON.stringify({ movedPanels: beforeMarks, keptPlacements: beforeRecs })} after=${JSON.stringify({ movedPanels: afterMarks, keptPlacements: afterRecs })}`);
    }
    return;
  }

  if (info.kind === 'move') {
    for (const rec of beforeRecs) {
      if (recordMembers(rec).includes(info.panelId)) continue;
      if (!afterRecs.some(candidate => deepEqual(candidate, rec))) {
        fail(seed, 'Invariant 4: uninvolved record unchanged on move', steps,
          `Record ${JSON.stringify(rec)} altered when moving ${info.panelId}`);
      }
    }
    for (const [id, mark] of Object.entries(beforeMarks)) {
      if (id === info.panelId) continue;
      if (!deepEqual(afterMarks[id], mark)) {
        fail(seed, 'Invariant 4: uninvolved mark unchanged on move', steps,
          `Mark for ${id} changed from ${JSON.stringify(mark)} to ${JSON.stringify(afterMarks[id])} when moving ${info.panelId}`);
      }
    }
    return;
  }

  if (info.kind === 'delete') {
    if (afterRecs.length > beforeRecs.length) {
      fail(seed, 'Invariant 3: delete never grows record count', steps,
        `Delete of ${info.panelId} grew records from ${beforeRecs.length} to ${afterRecs.length}`);
    }
    for (const rec of beforeRecs) {
      if (recordReferencedIds(rec).has(info.panelId)) continue;
      if (!afterRecs.some(candidate => deepEqual(candidate, rec))) {
        fail(seed, 'Invariant 4: uninvolved record unchanged on Delete', steps,
          `Record ${JSON.stringify(rec)} altered when deleting ${info.panelId}`);
      }
    }
    for (const [id, mark] of Object.entries(beforeMarks)) {
      if (id === info.panelId || mark === info.panelId) continue;
      if (!deepEqual(afterMarks[id], mark)) {
        fail(seed, 'Invariant 4: uninvolved mark unchanged on Delete', steps,
          `Mark for ${id} changed from ${JSON.stringify(mark)} to ${JSON.stringify(afterMarks[id])} when deleting ${info.panelId}`);
      }
    }
    return;
  }

  // Stage transition (departure and/or return)
  const returningIds = new Set([...info.shownAfter].filter(id => !info.shownBefore.has(id)));
  const departingIds = new Set([...info.shownBefore].filter(id => !info.shownAfter.has(id)));
  const liveBeforeIds = info.shownBefore;

  const isInvolvedRecord = (rec: KeptPlacement): boolean => {
    const recMembers = recordMembers(rec);
    if (recMembers.some(id => returningIds.has(id) || departingIds.has(id))) return true;
    const refs = recordReferencedIds(rec);
    // A record sharing its live branch with a departing panel can be legitimately updated in place.
    if ([...departingIds].some(id => refs.has(id))) return true;
    if (rec.kind === 'split' && departingIds.size > 0) {
      // Check if any anchor of this record lives in a branch that had a departure.
      const walkCheck = (node: DockNode): boolean => {
        if (node.type === 'group') return false;
        const hasDepartingChild = node.children.some(child => panelOrder(child).every(id => !info.shownAfter.has(id))
          && panelOrder(child).some(id => Object.hasOwn(beforeMarks, id)));
        if (hasDepartingChild && node.dir === rec.dir) {
          const branchIds = new Set(panelOrder(node));
          if (rec.blocks.some(block => panelOrder(block.slots[block.anchor]!.node).some(id => branchIds.has(id)))) return true;
        }
        return node.children.some(walkCheck);
      };
      if (walkCheck(before.layout)) return true;
    }
    return false;
  };

  // Identify records from beforeRecs that were neither returned nor involved, and check which disappeared.
  const maxEvictions = Math.max(0, beforeRecs.length + info.genuineNewRecords - KEPT_LIMIT);
  const evictedIndices: number[] = [];
  for (let i = 0; i < beforeRecs.length; i++) {
    const rec = beforeRecs[i]!;
    if (isInvolvedRecord(rec)) continue;
    const stillExact = afterRecs.some(candidate => deepEqual(candidate, rec));
    if (!stillExact) {
      evictedIndices.push(i);
    }
  }

  if (evictedIndices.length > 0) {
    // Invariant 3b & 4: eviction is only allowed when capacity was genuinely exceeded, afterRecs.length === 16,
    // and only the oldest records are evicted.
    if (maxEvictions === 0) {
      fail(seed, 'Invariant 4: uninvolved record unchanged (no cap overflow)', steps,
        `Uninvolved record(s) at indices ${JSON.stringify(evictedIndices)} vanished/changed without cap overflow (before=${beforeRecs.length}, genuineNew=${info.genuineNewRecords}, after=${afterRecs.length}). vanished=${JSON.stringify(evictedIndices.map(i => beforeRecs[i]))}`);
    }
    if (afterRecs.length !== KEPT_LIMIT) {
      fail(seed, 'Invariant 3: eviction only at 16 accepted records', steps,
        `Evicted uninvolved indices ${JSON.stringify(evictedIndices)} while afterRecs.length=${afterRecs.length}`);
    }
    if (evictedIndices.length > maxEvictions) {
      fail(seed, 'Invariant 3: evicted more than overflow count', steps,
        `Evicted ${evictedIndices.length} uninvolved records when maxEvictions=${maxEvictions}`);
    }
    // Every evicted uninvolved record must be strictly older than every surviving uninvolved record.
    const oldestSurvivingUninvolved = beforeRecs.findIndex((rec, idx) => !isInvolvedRecord(rec) && !evictedIndices.includes(idx));
    if (oldestSurvivingUninvolved !== -1 && evictedIndices.some(idx => idx > oldestSurvivingUninvolved)) {
      fail(seed, 'Invariant 3: only oldest record evicted', steps,
        `Evicted newer index in ${JSON.stringify(evictedIndices)} while older uninvolved index ${oldestSurvivingUninvolved} survived`);
    }
  }

  // Invariant 4 for marks: marks of panels not evicted, not deleted, and not co-members of a dropped involved record remain deep-equal.
  const evictedMemberIds = new Set(evictedIndices.flatMap(i => recordMembers(beforeRecs[i]!)));
  const involvedRecordMembers = new Set(beforeRecs.filter(isInvolvedRecord).flatMap(recordMembers));
  const retainedAfter = keptPanelIds(after);
  for (const [id, mark] of Object.entries(beforeMarks)) {
    if (evictedMemberIds.has(id) && !info.shownAfter.has(id)) continue;
    if (involvedRecordMembers.has(id) && !info.shownAfter.has(id) && !retainedAfter.has(id)) continue;
    // A live panel or a still-retained absent panel (or an uninvolved absent panel without overflow) must keep its exact mark.
    if (info.shownAfter.has(id) || retainedAfter.has(id) || (!liveBeforeIds.has(id) && !evictedMemberIds.has(id) && maxEvictions === 0)) {
      if (!deepEqual(afterMarks[id], mark)) {
        fail(seed, 'Invariant 4: uninvolved mark unchanged on stage change', steps,
          `Mark for ${id} changed from ${JSON.stringify(mark)} to ${JSON.stringify(afterMarks[id])}`);
      }
    }
  }
}

/** Run one seeded random sequence exercising moves, departures, partial/full returns, deletes, and anchor edits. */
function runSeededSequence(seed: number): void {
  const rng = createRng(seed);
  const steps: string[] = [];
  const nearCap = rng.next() < 0.25;
  const panelCount = 4 + rng.int(4); // 4..7 panels
  const basePanels = [PRIMARY, ...Array.from({ length: panelCount - 1 }, (_, i) => `p${i + 1}`)];
  const initialTree = buildRandomTree(rng, basePanels);

  let stateLive = saved(initialTree);
  if (nearCap) {
    const oldIds = Array.from({ length: KEPT_LIMIT - 1 }, (_, i) => `item-${i}`);
    stateLive = {
      ...stateLive,
      movedPanels: Object.fromEntries(oldIds.map(id => [id, PRIMARY] as const)),
      keptPlacements: oldIds.map(makeUnrelatedRecord),
    };
  }
  let stateUrl: WorkspaceState = JSON.parse(JSON.stringify(stateLive)) as WorkspaceState;
  let shown = [...basePanels];
  const universe = new Set(basePanels);
  let catalogSeq = 0;

  steps.push(`init nearCap=${nearCap} tree=${JSON.stringify(initialTree)}`);
  assertTreeValid(stateLive.layout, shown, seed, steps);

  // Track a clean cohort departure across real steps in the sequence until invalidated by an unrelated edit.
  type CleanCohort = { originalLayout: DockNode; originalShown: string[]; departed: Set<string> };
  let activeCohort: CleanCohort | undefined;

  const stepCount = 8 + rng.int(7); // 8..14 steps
  for (let step = 0; step < stepCount; step++) {
    const absent = [...universe].filter(id => !shown.includes(id));
    const movable = shown.filter(id => id !== PRIMARY);
    const markedLive = movable.filter(id => Object.hasOwn(stateLive.movedPanels ?? {}, id));

    // Bias early steps toward moves/splits to build rich nested shapes (F3-1, F3-2, F3-3, F3-4).
    const roll = rng.next();
    let action: 'move' | 'depart' | 'return' | 'catalog_join' | 'unrelated_tab' | 'activate' | 'delete';
    if (step < 3 && movable.length > 0 && roll < 0.7) {
      action = 'move';
    } else if (roll < 0.30 && movable.length > 0) {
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

    if (action === 'move' && shown.length >= 2) {
      const id = rng.pick(movable.length ? movable : shown);
      const targets = shown.filter(candidate => candidate !== id);
      if (!targets.length) continue;
      const target = rng.pick(targets);
      const position = rng.pick(POSITIONS);
      const candidateTree = movePanel(stateLive.layout, id, { panelId: target, position });
      if (treeDepth(candidateTree) > MAX_NESTING_DEPTH + 1) continue;
      const before = stateLive;
      stateLive = rememberPlacement({ ...stateLive, layout: candidateTree }, id, target);
      stateUrl = rememberPlacement({ ...stateUrl, layout: movePanel(stateUrl.layout, id, { panelId: target, position }) }, id, target);
      activeCohort = undefined;
      steps.push(`move ${id} -> ${position} of ${target}`);
      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRetentionAndIsolation(before, stateLive, { kind: 'move', panelId: id }, seed, steps);
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant 6: live and URL equal', steps, 'Diverged after move');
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
      steps.push(`activate ${nextActive}`);
      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRetentionAndIsolation(before, stateLive, { kind: 'activate' }, seed, steps);
      continue;
    }

    if (action === 'catalog_join') {
      const addedId = `cat${catalogSeq++}`;
      const before = stateLive;
      const shownBefore = new Set(shown);
      shown = [...shown, addedId];
      const shownAfter = new Set(shown);
      const spec = stage(...shown);
      stateLive = readLive(stateLive, spec);
      stateUrl = readUrl(stateUrl, spec);
      activeCohort = undefined;
      steps.push(`catalog_join ${addedId}`);
      assertTreeValid(stateLive.layout, shown, seed, steps);
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant 6: live and URL equal', steps,
          `live=${JSON.stringify(stateLive)}\nurl=${JSON.stringify(stateUrl)}`);
      }
      assertRetentionAndIsolation(before, stateLive, { kind: 'stage', shownBefore, shownAfter, genuineNewRecords: 0 }, seed, steps);
      continue;
    }

    if (action === 'unrelated_tab' && shown.length >= 2) {
      // Touch an existing anchor group by moving an unmoved panel (or a fresh panel) into it as a tab without marking.
      const unmoved = movable.filter(id => !Object.hasOwn(stateLive.movedPanels ?? {}, id));
      if (!unmoved.length) continue;
      const id = rng.pick(unmoved);
      const targets = shown.filter(candidate => candidate !== id);
      const target = rng.pick(targets);
      const nextTree = movePanel(stateLive.layout, id, { panelId: target, position: 'center' });
      stateLive = { ...stateLive, layout: nextTree };
      stateUrl = { ...stateUrl, layout: movePanel(stateUrl.layout, id, { panelId: target, position: 'center' }) };
      activeCohort = undefined;
      steps.push(`unrelated_tab ${id} -> center of ${target}`);
      assertTreeValid(stateLive.layout, shown, seed, steps);
      continue;
    }

    if (action === 'delete') {
      const candidates = [...new Set([...movable, ...absent])];
      if (!candidates.length) continue;
      const target = rng.pick(candidates);
      const before = stateLive;
      const isLive = shown.includes(target);
      stateLive = purgePanelPlacement(isLive ? hidePanel(stateLive, target, PRIMARY) : stateLive, target);
      stateUrl = purgePanelPlacement(isLive ? hidePanel(stateUrl, target, PRIMARY) : stateUrl, target);
      if (isLive) shown = shown.filter(id => id !== target);
      universe.delete(target);
      activeCohort = undefined;
      steps.push(`delete ${target} (wasLive=${isLive})`);
      assertTreeValid(stateLive.layout, shown, seed, steps);
      assertRetentionAndIsolation(before, stateLive, { kind: 'delete', panelId: target }, seed, steps);
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant 6: live and URL equal', steps, 'Diverged after delete');
      }
      continue;
    }

    if (action === 'depart' && movable.length > 0) {
      // Frequently pick all-marked subsets so clean cohorts & nested departures are thoroughly exercised.
      const pool = markedLive.length > 0 && rng.next() < 0.75 ? markedLive : movable;
      const count = 1 + rng.int(pool.length);
      const departing = rng.shuffle(pool).slice(0, count);
      const before = stateLive;
      const shownBefore = new Set(shown);
      const nextShown = shown.filter(id => !departing.includes(id));
      const shownAfter = new Set(nextShown);
      const genuineNew = countGenuineNewRecords(before, shownAfter);
      const spec = stage(...nextShown);

      stateLive = readLive(before, spec);
      stateUrl = readUrl(stateUrl, spec);
      shown = nextShown;
      steps.push(`depart [${departing.join(', ')}] -> shown=[${shown.join(', ')}]`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant 6: live and URL equal', steps,
          `live=${JSON.stringify(stateLive)}\nurl=${JSON.stringify(stateUrl)}`);
      }
      assertRetentionAndIsolation(before, stateLive, { kind: 'stage', shownBefore, shownAfter, genuineNewRecords: genuineNew }, seed, steps);

      // Invariant 1 & 2 clean cohort probes: when all departing panels are marked and none were already in keptPlacements.
      const priorKept = keptPanelIds(before);
      const allMarkedFresh = departing.every(id => Object.hasOwn(before.movedPanels ?? {}, id) && !priorKept.has(id));
      if (allMarkedFresh) {
        const mergedWithPriorAbsent = (stateLive.keptPlacements ?? []).some(rec => {
          const recIds = recordMembers(rec);
          return recIds.some(id => departing.includes(id)) && recIds.some(id => priorKept.has(id));
        });
        if (!mergedWithPriorAbsent) {
          activeCohort = { originalLayout: before.layout, originalShown: [...shownBefore], departed: new Set(departing) };
        } else {
          activeCohort = undefined;
        }

        // Probe 1 (Invariant 1): simultaneous return immediately restores original order & ratios within 1e-6
        // (or exact structure when merged into a cohort that still has earlier absent members).
        const probeAllLive = readLive(stateLive, stage(...shownBefore));
        const probeAllUrl = readUrl(stateUrl, stage(...shownBefore));
        if (!sameWorkspaceState(probeAllLive, probeAllUrl)) {
          fail(seed, 'Invariant 6: live and URL equal (probe simultaneous return)', steps,
            `live=${JSON.stringify(probeAllLive)}\nurl=${JSON.stringify(probeAllUrl)}`);
        }
        if (mergedWithPriorAbsent) {
          if (!sameStructure(probeAllLive.layout, before.layout)) {
            fail(seed, 'Invariant 2: merged cohort return restores exact structure', steps,
              `expected=${JSON.stringify(before.layout)}\nactual=${JSON.stringify(probeAllLive.layout)}`);
          }
        } else if (!sameTreeWithinTol(probeAllLive.layout, before.layout)) {
          fail(seed, 'Invariant 1: cohort simultaneous return restores order and ratios', steps,
            `expected=${JSON.stringify(before.layout)}\nactual=${JSON.stringify(probeAllLive.layout)}`);
        }

        // Probe 2 (Invariant 2 + Invariant 1): partial return lands at exact remaining-based position,
        // and completing the return restores original order & ratios within 1e-6.
        if (departing.length >= 2) {
          const subCount = 1 + rng.int(departing.length - 1);
          const subset = rng.shuffle(departing).slice(0, subCount);
          const partialShown = [...shown, ...subset];
          const probePartialLive = readLive(stateLive, stage(...partialShown));
          const probePartialUrl = readUrl(stateUrl, stage(...partialShown));
          if (!sameWorkspaceState(probePartialLive, probePartialUrl)) {
            fail(seed, 'Invariant 6: live and URL equal (probe partial return)', steps,
              `subset=${JSON.stringify(subset)}`);
          }
          const expectedPartial = normalizeDockTree(before.layout, partialShown);
          if (!sameStructure(probePartialLive.layout, expectedPartial)) {
            fail(seed, 'Invariant 2: partial return exact remaining-based position', steps,
              `subset=${JSON.stringify(subset)}\nexpectedStructure=${JSON.stringify(expectedPartial)}\nactual=${JSON.stringify(probePartialLive.layout)}`);
          }
          const probeComplete = readLive(probePartialLive, stage(...shownBefore));
          const targetLayout = mergedWithPriorAbsent ? probeAllLive.layout : before.layout;
          if (!sameTreeWithinTol(probeComplete.layout, targetLayout)) {
            fail(seed, 'Invariant 1: staged cohort return restores order and ratios', steps,
              `subset=${JSON.stringify(subset)}\nawayKept=${JSON.stringify(stateLive.keptPlacements)}\npartialKept=${JSON.stringify(probePartialLive.keptPlacements)}\npartial=${JSON.stringify(probePartialLive.layout)}\nexpected=${JSON.stringify(targetLayout)}\nactual=${JSON.stringify(probeComplete.layout)}`);
          }
        }
      } else {
        activeCohort = undefined;
      }
      continue;
    }

    if (action === 'return' && absent.length > 0) {
      const count = rng.next() < 0.45 ? absent.length : 1 + rng.int(absent.length);
      const returning = rng.shuffle(absent).slice(0, count);
      const before = stateLive;
      const shownBefore = new Set(shown);
      const nextShown = [...shown, ...returning];
      const shownAfter = new Set(nextShown);
      const spec = stage(...nextShown);

      stateLive = readLive(before, spec);
      stateUrl = readUrl(stateUrl, spec);
      shown = nextShown;
      steps.push(`return [${returning.join(', ')}] -> shown=[${shown.join(', ')}]`);

      assertTreeValid(stateLive.layout, shown, seed, steps);
      if (!sameWorkspaceState(stateLive, stateUrl)) {
        fail(seed, 'Invariant 6: live and URL equal', steps,
          `live=${JSON.stringify(stateLive)}\nurl=${JSON.stringify(stateUrl)}`);
      }
      assertReturnPlacementInvariant(before, stateLive, returning, seed, steps);
      assertRetentionAndIsolation(before, stateLive, { kind: 'stage', shownBefore, shownAfter, genuineNewRecords: 0 }, seed, steps);

      if (activeCohort) {
        const subsetOfCohort = returning.every(id => activeCohort!.departed.has(id));
        if (subsetOfCohort) {
          returning.forEach(id => activeCohort!.departed.delete(id));
          if (activeCohort.departed.size === 0) {
            if (!sameTreeWithinTol(stateLive.layout, activeCohort.originalLayout)) {
              fail(seed, 'Invariant 1: cohort return in sequence restores order and ratios', steps,
                `expected=${JSON.stringify(activeCohort.originalLayout)}\nactual=${JSON.stringify(stateLive.layout)}`);
            }
            activeCohort = undefined;
          } else {
            const expectedPartial = normalizeDockTree(activeCohort.originalLayout, shown);
            if (!sameStructure(stateLive.layout, expectedPartial)) {
              fail(seed, 'Invariant 2: partial return in sequence exact remaining-based position', steps,
                `expectedStructure=${JSON.stringify(expectedPartial)}\nactual=${JSON.stringify(stateLive.layout)}`);
            }
          }
        } else {
          activeCohort = undefined;
        }
      }
    }
  }
}

describe('#3451 placement fixtures F3-1..F3-4', () => {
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
    const oldIds = Array.from({ length: KEPT_LIMIT - 1 }, (_, i) => `item-${i}`);
    const layout = row([20, 10, 15, 25, 30], leaf('trend'), leaf('b'), leaf('c'), leaf('x'), leaf('y'));
    const start: WorkspaceState = {
      ...saved(layout, {
        ...Object.fromEntries(oldIds.map(id => [id, 'trend'] as const)),
        b: 'trend',
        c: 'trend',
        x: 'y',
      }),
      keptPlacements: oldIds.map(makeUnrelatedRecord),
    };

    const withoutB = read(start, stage('trend', 'c', 'x', 'y'));
    expect(withoutB.keptPlacements).toHaveLength(KEPT_LIMIT);

    // c extends trend/b and x/y adds a compatible block to the SAME branch record at its original age.
    const withoutBCX = read(withoutB, stage('trend', 'y'));
    expect(withoutBCX.keptPlacements).toHaveLength(KEPT_LIMIT);
    expect(sameTreeWithinTol(withoutBCX.layout, row([45, 55], leaf('trend'), leaf('y')))).toBe(true);

    // Oldest unrelated record item-0 survived and returns as its own split, not a primary tab.
    const withOldest = read(withoutBCX, stage('trend', 'y', oldIds[0]!));
    expect(groupsOf(withOldest.layout)).toEqual([['trend'], [oldIds[0]!], ['y']]);

    // Returning b, c, x restores the original [20, 10, 15, 25, 30] row.
    const restoredAll = read(withoutBCX, stage('trend', 'b', 'c', 'x', 'y'));
    expect(sameTreeWithinTol(restoredAll.layout, layout)).toBe(true);
  });

  it.each(readers)('%s F3-4: inserts beside a changed anchor group instead of across an intervening sibling', (_reader, read) => {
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
    expect(groupsOf(returned.layout)).toEqual([['trend', 'added'], ['d'], ['other'], ['third']]);
    expect(sameTreeWithinTol(returned.layout, row([40, 20, 20, 20], leaf('trend', 'added'), leaf('d'), leaf('other'), leaf('third')))).toBe(true);
  });
});

describe('#3451 placement property tests (seeded random sequences)', () => {
  const BATCHES = [
    { name: 'seeds 1..600', start: 1, count: 600 },
    { name: 'seeds 1001..1600', start: 1001, count: 600 },
    { name: 'seeds 2001..2600', start: 2001, count: 600 },
    { name: 'seeds 3001..3600', start: 3001, count: 600 },
  ] as const;

  it.each(BATCHES)('maintains all 6 invariants across $name ($count sequences)', ({ start, count }) => {
    for (let offset = 0; offset < count; offset++) {
      runSeededSequence(start + offset);
    }
  });
});
