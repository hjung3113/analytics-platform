import { flattenOf, insert, removePanels, type Slot } from '../../dock/engine/edit';
import { sumWeights } from '../../dock/engine/shares';
import { locate, locatePanel, nodeAt, panelOrder, type FreeBranch, type FreeNode, type Layout } from '../../dock/engine/tree';
import type { DepartureRecord, WorkspaceState } from './types';

export type CreditFn = (departed: FreeNode, parent: FreeBranch, gone: ReadonlySet<string>) => number | undefined;

function layoutIds(layout: Layout): string[] {
  return layout.mode === 'fit' ? panelOrder(layout.root) : layout.rows.flatMap(({ node }) => panelOrder(node));
}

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

function captureOne(
  layout: Layout,
  panelId: string,
  gone: ReadonlySet<string>,
  creditFn?: CreditFn,
): { layout: Layout | null; record?: DepartureRecord } {
  const removal = removePanels(
    layout,
    new Set([panelId]),
    creditFn ? (departed, parent) => creditFn(departed, parent, gone) : undefined,
    { activeFallback: 'first' },
  );
  const slot = removal.slots.find((candidate) => candidate.panels.includes(panelId));
  if (!removal.layout || !slot) return { layout: removal.layout };
  const root = layout.mode === 'fit' ? layout.root : layout.rows[slot.row ?? 0]?.node;
  const origin = root && nodeAt(root, slot.path);
  const isB2 = flattenOf(slot);
  const present = layoutIds(removal.layout);
  const outside = origin && !isB2 && !slot.rowsAfter
    ? present.filter((id) => !locate(origin, id))
    : undefined;
  return {
    layout: removal.layout,
    record: { panelId, slot, ...(outside ? { outside } : {}) },
  };
}

/**
 * Remove `leavingIds` one at a time in reading order of `layout`, pushing each single-panel
 * inverse record onto `existing`. `creditFn` sees `allGone` so a share is never credited to a
 * panel that is also leaving.
 */
export function captureAway(
  layout: Layout,
  existing: readonly DepartureRecord[],
  leavingIds: ReadonlySet<string>,
  allGone: ReadonlySet<string>,
  creditFn?: CreditFn,
): { layout: Layout | null; away: DepartureRecord[] } {
  const ordered = layoutIds(layout).filter((id) => leavingIds.has(id));
  if (!ordered.length) return { layout, away: [...existing] };
  let current: Layout | null = layout;
  const away = existing.filter((record) => !leavingIds.has(record.panelId));
  for (const panelId of ordered) {
    if (!current) break;
    const step = captureOne(current, panelId, allGone, creditFn);
    if (!step.layout) return { layout: null, away };
    current = step.layout;
    if (step.record) away.push(step.record);
  }
  return { layout: current, away: away.length > departureLimit ? away.slice(-departureLimit) : away };
}

/**
 * Unwind and re-seat `memory.away` records (oldest departure first) for panel return,
 * permanent deletion, or arranged mode conversion. Every restore runs against the exact
 * layout shape its slot was captured from.
 */
export function reseatAway(
  layout: Layout,
  away: readonly DepartureRecord[],
  options: {
    returning?: ReadonlySet<string>;
    dropped?: ReadonlySet<string>;
    convert?: (layout: Layout) => Layout;
    creditFn?: CreditFn;
  },
): { layout: Layout; away: DepartureRecord[]; restored: Set<string>; failed: Set<string> } {
  const returning = options.returning ?? new Set<string>();
  const dropped = options.dropped ?? new Set<string>();
  const restored = new Set<string>();
  const failed = new Set<string>();
  if (!away.length) {
    return { layout: options.convert ? options.convert(layout) : layout, away: [], restored, failed };
  }

  let from = away.length;
  if (dropped.size || options.convert) {
    from = 0;
  } else {
    for (let i = 0; i < away.length; i++) {
      const record = away[i];
      if (record && returning.has(record.panelId)) {
        from = i;
        break;
      }
    }
  }
  if (from === away.length) return { layout, away: [...away], restored, failed };

  const prefix = away.slice(0, from);
  const tail = away.slice(from);
  let current = layout;
  const unwound: DepartureRecord[] = [];
  let broken = false;

  for (let i = tail.length - 1; i >= 0; i--) {
    const record = tail[i];
    if (!record) continue;
    const applied = restorePlacement(current, record);
    if (!applied) {
      if (returning.has(record.panelId)) failed.add(record.panelId);
      broken = true;
      break;
    }
    current = applied.layout;
    unwound.push(record);
    if (returning.has(record.panelId)) restored.add(record.panelId);
  }
  unwound.reverse();

  if (broken) {
    for (const record of tail) {
      if (returning.has(record.panelId) && !restored.has(record.panelId)) failed.add(record.panelId);
    }
    const toReRemove = unwound.filter((record) => !returning.has(record.panelId) && !dropped.has(record.panelId));
    const gone = new Set(toReRemove.map((record) => record.panelId));
    const kept: DepartureRecord[] = [];
    for (const record of toReRemove) {
      const step = captureOne(current, record.panelId, gone, options.creditFn);
      if (!step.layout) break;
      current = step.layout;
      if (step.record) kept.push(step.record);
    }
    return { layout: current, away: kept, restored, failed };
  }

  if (dropped.size) {
    const dropPresent = new Set([...dropped].filter((id) => locatePanel(current, id) !== undefined));
    if (dropPresent.size) {
      const removed = removePanels(current, dropPresent);
      if (removed.layout) current = removed.layout;
    }
  }

  if (options.convert) {
    current = options.convert(current);
  }

  const stillAway = unwound.filter((record) => !returning.has(record.panelId) && !dropped.has(record.panelId));
  const allGone = new Set(stillAway.map((record) => record.panelId));
  const kept: DepartureRecord[] = [];
  for (const record of stillAway) {
    const step = captureOne(current, record.panelId, allGone, options.creditFn);
    if (!step.layout) break;
    current = step.layout;
    if (step.record) kept.push(step.record);
  }

  const nextAway = [...prefix, ...kept];
  return {
    layout: current,
    away: nextAway.length > departureLimit ? nextAway.slice(-departureLimit) : nextAway,
    restored,
    failed,
  };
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
  const present = layoutIds(layout);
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
    const order = layoutIds(before);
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
    const previousIndex = result.findIndex((prior) => prior.panelId === panelId || sameBranch(prior.slot));
    if (previousIndex >= 0) result.splice(previousIndex, 1);
    result.push(record);
  }
  return result;
}
