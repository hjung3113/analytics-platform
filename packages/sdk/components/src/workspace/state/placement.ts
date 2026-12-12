import { flattenOf, insert, type Slot } from '../../dock/engine/edit';
import { locate, locatePanel, nodeAt, panelOrder, type FreeNode, type Layout } from '../../dock/engine/tree';
import type { DepartureRecord, WorkspaceState } from './types';

export const departureLimit = 16;

export function sameStructure(left: FreeNode, right: FreeNode, { ignoreTabOrder = false } = {}): boolean {
  if (left === right) return true;
  if (left.type === 'group') {
    return right.type === 'group' && left.panels.length === right.panels.length
      && left.panels.every((id, index) => ignoreTabOrder ? right.panels.includes(id) : id === right.panels[index]);
  }
  return right.type === 'branch' && left.dir === right.dir && left.children.length === right.children.length
    && left.children.every((child, index) => sameStructure(child, right.children[index]!, { ignoreTabOrder }));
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
  let node = layout.mode === 'fit' ? layout.root : layout.rows[row]!.node;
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
    if (hasPosition(node)) return sameStructure(node, remaining) ? { path, row } : undefined;
    if (index === undefined || node.type !== 'branch') break;
    node = node.children[index]!;
    path.push(index);
  }
  return undefined;
}

function matchingRows(layout: Layout, expected: FreeNode[]): boolean {
  return layout.mode === 'stack' && expected.length === layout.rows.length
    && expected.every((node, index) => sameStructure(node, layout.rows[index]!.node));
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

/** Keep the newest recoverable departure per changed branch, in departure order. */
export function captureDepartures(
  { layout, slots }: { layout: Layout | null; slots: Slot[] },
  previous: readonly DepartureRecord[],
  marked: readonly string[],
  before?: Layout,
): DepartureRecord[] {
  if (!layout) return [];
  const result = previous.filter(record => matchesPlacement(layout, record));
  const markedIds = new Set(marked);
  const present = layout.mode === 'fit' ? panelOrder(layout.root) : layout.rows.flatMap(({ node }) => panelOrder(node));
  const captured = slots.flatMap((slot) => {
    const moved = slot.panels.reduce<string | undefined>((latest, id) => markedIds.has(id) ? id : latest, undefined);
    // Ordinary arrivals append. Remember a departing tab if that would change its order among surviving tabs.
    const remaining = slot.remaining;
    const beforeSurvivor = 'tab' in slot && remaining?.type === 'group'
      && slot.tab.group.length === remaining.panels.length + 1
      && slot.tab.group.slice(slot.tab.at + 1).some(id => remaining.panels.includes(id));
    const tab = beforeSurvivor ? slot.panels[0] : undefined;
    const panelId = moved ?? tab;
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
    captured.sort((left, right) => index.get(left.panelId)! - index.get(right.panelId)!);
  }
  for (const record of captured) {
    const { panelId, slot } = record;
    const sameBranch = (prior: Slot) => {
      if (Boolean(flattenOf(prior)) !== Boolean(flattenOf(slot))) return false;
      if (prior.rowsAfter && slot.rowsAfter) return true;
      return prior.remaining && slot.remaining && sameStructure(prior.remaining, slot.remaining);
    };
    const previousIndex = result.findIndex((record) => sameBranch(record.slot) || record.panelId === panelId);
    if (previousIndex >= 0) result.splice(previousIndex, 1);
    result.push(record);
  }
  return result;
}
