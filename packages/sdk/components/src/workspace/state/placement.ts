import { flattenOf, insert, type Slot } from '../../dock/engine/edit';
import { sumWeights } from '../../dock/engine/shares';
import { locate, locatePanel, nodeAt, panelOrder, type FreeNode, type Layout } from '../../dock/engine/tree';
import type { DepartureRecord, WorkspaceState } from './types';

export const departureLimit = 16;

export function sameProportions(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false;
  const leftSum = BigInt(sumWeights(left));
  const rightSum = BigInt(sumWeights(right));
  return left.every((value, index) => {
    const peer = right[index];
    return peer !== undefined && BigInt(value) * rightSum === BigInt(peer) * leftSum;
  });
}

/** Strict geometry equality: same structure, tab order, and normalized branch split proportions (ignoring active tab). */
export function sameGeometry(left: FreeNode, right: FreeNode): boolean {
  if (left === right) return true;
  if (left.type === 'group') {
    return right.type === 'group'
      && left.panels.length === right.panels.length
      && left.panels.every((id, index) => id === right.panels[index]);
  }
  return right.type === 'branch'
    && left.dir === right.dir
    && sameProportions(left.sizes, right.sizes)
    && left.children.every((child, index) => {
      const peer = right.children[index];
      return peer !== undefined && sameGeometry(child, peer);
    });
}

export function sameStructure(left: FreeNode, right: FreeNode, { ignoreTabOrder = false } = {}): boolean {
  if (left === right) return true;
  if (left.type === 'group') {
    return right.type === 'group' && left.panels.length === right.panels.length
      && left.panels.every((id, index) => ignoreTabOrder ? right.panels.includes(id) : id === right.panels[index]);
  }
  return right.type === 'branch' && left.dir === right.dir && left.children.length === right.children.length
    && left.children.every((child, index) => {
      const peer = right.children[index];
      return peer !== undefined && sameStructure(child, peer, { ignoreTabOrder });
    });
}

function findMatchingNode(layout: Layout, slot: Slot, outside?: readonly string[]) {
  const { remaining } = slot;
  if (!remaining) return undefined;
  // A root split uses the whole fit root. A tab slot follows its surviving group into a split.
  if (!outside && layout.mode === 'fit' && slot.row === undefined && slot.path.length === 0 && !('tab' in slot)) {
    return sameStructure(layout.root, remaining) ? { path: [], row: 0 } : undefined;
  }
  const first = panelOrder(remaining)[0];
  if (first === undefined) return undefined;
  const match = locatePanel(layout, first);
  if (!match) return undefined;
  const { row } = match;
  let node = layout.mode === 'fit' ? layout.root : layout.rows[row]?.node;
  const path: number[] = [];
  const inside = outside && panelOrder(remaining);
  // Pick the outermost node containing the saved members and no outside
  // witness. A changed shape at that position ends the match.
  const hasPosition = (candidate: FreeNode) => {
    if (!outside || !inside) return sameStructure(candidate, remaining);
    if ('tab' in slot && candidate.type !== 'group') return false;
    const ids = panelOrder(candidate);
    return inside.every(id => ids.includes(id)) && ids.every(id => !outside.includes(id));
  };
  for (const index of [...match.path, undefined]) {
    if (!node) break;
    if (hasPosition(node)) return sameStructure(node, remaining) ? { path, row } : undefined;
    if (index === undefined || node.type !== 'branch') break;
    node = node.children[index];
    path.push(index);
  }
  return undefined;
}

function matchingRows(layout: Layout, expected: FreeNode[]): boolean {
  return layout.mode === 'stack' && expected.length === layout.rows.length
    && expected.every((node, index) => {
      const row = layout.rows[index];
      return row !== undefined && sameStructure(node, row.node);
    });
}

export function matchesPlacement(layout: Layout, { slot, outside }: DepartureRecord): boolean {
  if (slot.rowsAfter) return matchingRows(layout, slot.rowsAfter);
  return findMatchingNode(layout, slot, outside) !== undefined;
}

function replayIndex(slot: Slot): number {
  if ('tab' in slot) {
    const earlier = new Set(slot.tab.group.slice(0, slot.tab.at));
    return slot.remaining?.type === 'group' ? slot.remaining.panels.reduce((sum, id) => sum + Number(earlier.has(id)), 0) : slot.tab.at;
  }
  if (!('branch' in slot) || slot.collapsed || slot.remaining?.type !== 'branch') return slot.index;
  const earlier = new Set(slot.branch.children.slice(0, slot.index).flatMap(panelOrder));
  return slot.remaining.children.reduce((sum, child) => sum + Number(panelOrder(child).some((id) => earlier.has(id))), 0);
}

/** A fit root column becomes the stack row list, so its departure follows that boundary. */
export function projectDeparturesToStack(state: WorkspaceState, layout: Extract<Layout, { mode: 'stack' }>): WorkspaceState {
  if (state.layout.mode !== 'fit' || !state.memory?.departures) return { ...state, layout };
  const root = state.layout.root;
  const rowsAfter = layout.rows.map(({ node }) => node);
  const departures = state.memory.departures.map((record) => {
    const { slot } = record;
    if (!('branch' in slot) || slot.branch.dir !== 'column' || slot.path.length !== 0
      || slot.flatten || !slot.remaining || !sameStructure(root, slot.remaining)) return record;
    const earlier = new Set(slot.branch.children.slice(0, slot.index).flatMap(panelOrder));
    const index = rowsAfter.filter((node) => panelOrder(node).some((id) => earlier.has(id))).length;
    return { panelId: record.panelId, slot: { panels: slot.panels, path: [], index, share: {}, rowsAfter } };
  });
  return { ...state, layout, memory: { ...state.memory, departures } };
}

type PlacementTarget =
  | { slot: Slot; below: number }
  | { slot: Slot; path: number[]; row: number; index: number };

export function placementTarget(layout: Layout, { slot, outside }: DepartureRecord): PlacementTarget | undefined {
  if (slot.rowsAfter && matchingRows(layout, slot.rowsAfter)) {
    return { slot, below: slot.index };
  }
  const match = findMatchingNode(layout, slot, outside);
  return match && { slot, ...match, index: replayIndex(slot) };
}

export function restorePlacement(layout: Layout, record: DepartureRecord, target = placementTarget(layout, record), options?: { deferFlatten: boolean }) {
  if (!target) return undefined;
  const id = record.panelId;
  const next = insert(layout, { type: 'group', panels: [id], active: id }, { ...target, ...options }, { ofTarget: 0 });
  return next.layout === layout ? undefined : next;
}

/** Apply matches made on the same tree, working from rightmost descendants toward their ancestors. */
export function comparePlacementTargets(left: PlacementTarget, right: PlacementTarget): number {
  if ('below' in left) return 'below' in right ? right.below - left.below : 1;
  if ('below' in right) return -1;
  if (left.row !== right.row) return right.row - left.row;
  for (const [depth, index] of left.path.entries()) {
    const peer = right.path[depth];
    if (peer === undefined) return -1;
    if (peer !== index) return peer - index;
  }
  return right.path.length - left.path.length;
}

function sameOriginBranch(left: Slot, right: Slot): boolean {
  if (Boolean(flattenOf(left)) !== Boolean(flattenOf(right))) return false;
  if (left.row !== right.row) return false;
  if (left.rowsAfter && right.rowsAfter) return true;
  if (!left.remaining || !right.remaining || !sameStructure(left.remaining, right.remaining)) return false;
  if ('tab' in left && 'tab' in right) {
    return left.tab.group.length === right.tab.group.length
      && left.tab.group.every((id, index) => id === right.tab.group[index]);
  }
  if ('branch' in left && 'branch' in right) {
    return sameStructure(left.branch, right.branch)
      && left.branch.dir === right.branch.dir
      && left.branch.sizes.length === right.branch.sizes.length
      && left.branch.sizes.every((size, index) => size === right.branch.sizes[index]);
  }
  return false;
}

/** Adjust an uncredited branch departure's denominator while sibling departures from the same branch remain away. */
export function siblingAdjustedRecord(record: DepartureRecord, stillAway: readonly DepartureRecord[]): DepartureRecord {
  const { slot } = record;
  if (!('branch' in slot) || slot.recipient !== undefined || flattenOf(slot) || slot.collapsed) return record;
  const stillAwayWeight = stillAway.reduce((sum, other) => {
    if (other.panelId === record.panelId || !sameOriginBranch(slot, other.slot)) return sum;
    return 'branch' in other.slot && other.slot.recipient === undefined ? sum + other.slot.share.w : sum;
  }, 0);
  if (stillAwayWeight === 0) return record;
  const of = slot.share.of - stillAwayWeight;
  return of > slot.share.w ? { ...record, slot: { ...slot, share: { w: slot.share.w, of } } } : record;
}

/** After restoring one departure, move surviving sibling records from the same origin branch onto the updated node. */
export function reanchorSiblingDepartures(
  records: readonly DepartureRecord[],
  restored: DepartureRecord,
  target: PlacementTarget,
  nextLayout: Layout,
): DepartureRecord[] {
  let changed = false;
  if ('below' in target) {
    if (nextLayout.mode !== 'stack') return records as DepartureRecord[];
    const rowsAfter = nextLayout.rows.map(({ node }) => node);
    const next = records.map((other) => {
      if (other.panelId === restored.panelId || !sameOriginBranch(restored.slot, other.slot)) return other;
      changed = true;
      const index = target.below <= other.slot.index ? other.slot.index + 1 : other.slot.index;
      return { ...other, slot: { ...other.slot, index, rowsAfter } };
    });
    return changed ? next : records as DepartureRecord[];
  }
  const root = nextLayout.mode === 'fit' ? nextLayout.root : nextLayout.rows[target.row]?.node;
  const updated = root && nodeAt(root, target.path);
  if (!updated) return records as DepartureRecord[];
  const next = records.map((other) => {
    if (other.panelId === restored.panelId || !sameOriginBranch(restored.slot, other.slot)) return other;
    if ('tab' in other.slot && updated.type === 'group') {
      changed = true;
      return { ...other, slot: { ...other.slot, remaining: updated } };
    }
    if ('branch' in other.slot && updated.type === 'branch') {
      changed = true;
      if (other.slot.collapsed) {
        const { collapsed: _collapsed, survivorWeight: _weight, ...uncollapsed } = other.slot;
        return { ...other, slot: { ...uncollapsed, remaining: updated } };
      }
      return { ...other, slot: { ...other.slot, remaining: updated } };
    }
    return other;
  });
  return changed ? next : records as DepartureRecord[];
}

/** Keep the newest recoverable departure per changed branch, in departure order.
 * Panels in `keepMultiple` (e.g. `awayPanels`) retain one record per panel even when departing the same surviving branch. */
export function captureDepartures(
  { layout, slots }: { layout: Layout | null; slots: Slot[] },
  previous: readonly DepartureRecord[],
  marked: readonly string[],
  before?: Layout,
  options?: { keepMultiple?: ReadonlySet<string> },
): DepartureRecord[] {
  if (!layout) return [];
  const keepMultiple = options?.keepMultiple;
  const result = previous.filter(record => matchesPlacement(layout, record));
  const markedIds = new Set(marked);
  const present = layout.mode === 'fit' ? panelOrder(layout.root) : layout.rows.flatMap(({ node }) => panelOrder(node));
  const captured = slots.flatMap((slot) => {
    const panelId = slot.panels.reduce<string | undefined>((latest, id) => markedIds.has(id) ? id : latest, undefined);
    if (panelId === undefined) return [];
    const root = before?.mode === 'fit' ? before.root : before?.rows[slot.row ?? 0]?.node;
    const origin = root && nodeAt(root, slot.path);
    const isB2 = flattenOf(slot);
    const outside = origin && !isB2 && !slot.rowsAfter
      ? present.filter(id => !locate(origin, id)) : undefined;
    const record = { panelId, slot, ...(outside ? { outside } : {}) };
    return matchesPlacement(layout, record) ? [record] : [];
  });
  if (before) {
    const order = before.mode === 'fit' ? panelOrder(before.root) : before.rows.flatMap(({ node }) => panelOrder(node));
    const index = new Map(order.map((id, at) => [id, at]));
    captured.sort((left, right) => {
      const a = index.get(left.panelId);
      const b = index.get(right.panelId);
      if (a === undefined) return b === undefined ? 0 : 1;
      return b === undefined ? -1 : a - b;
    });
  }
  for (const record of captured) {
    const { panelId, slot } = record;
    const sameBranch = (prior: Slot) => {
      if (Boolean(flattenOf(prior)) !== Boolean(flattenOf(slot))) return false;
      if (prior.rowsAfter && slot.rowsAfter) return true;
      return prior.remaining && slot.remaining && sameStructure(prior.remaining, slot.remaining);
    };
    const previousIndex = result.findIndex((prior) => prior.panelId === panelId
      || (sameBranch(prior.slot) && !(keepMultiple?.has(panelId) && keepMultiple.has(prior.panelId))));
    if (previousIndex >= 0) result.splice(previousIndex, 1);
    result.push(record);
  }
  return result;
}
