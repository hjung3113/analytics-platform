import { flattenOf, insert, removePanels, type Slot } from '../../dock/engine/edit';
import { CAP, FULL, allot, rebase, sumWeights } from '../../dock/engine/shares';
import { isColumn, isStackRowNode, locate, locatePanel, nodeAt, panelOrder, type FreeBranch, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import type { DepartureRecord, WorkspaceState } from './types';

export const departureLimit = 16;
/** Maximum `restorePlacement` attempts when searching for a reopen order across multiple hidden panels. */
export const HIDDEN_RESTORE_BUDGET = 2000;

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

function isSplitStackRowSlot(
  slot: Slot,
): slot is Extract<Slot, { branch: FreeBranch }> & { row: number; collapsed: FreeBranch; remaining: FreeBranch & { dir: 'column' } } {
  return slot.row !== undefined
    && slot.path.length === 0
    && 'branch' in slot
    && slot.collapsed?.dir === 'row'
    && Boolean(slot.remaining && isColumn(slot.remaining) && slot.remaining.children.length >= 2);
}

/** Preset replacement constructs fresh stack rows, ending a hidden stack-row slot's right to regroup them. */
export function endSplitRowRegroup(slot: Slot): Slot {
  if (slot.row === undefined || slot.path.length !== 0 || !('branch' in slot)) return slot;
  if (!isSplitStackRowSlot(slot) && !slot.branch.children.some(isColumn)) return slot;
  const { row: _row, ...rest } = slot;
  return rest;
}

function findSplitStackRow(
  layout: Layout,
  slot: Slot,
): { start: number; remaining: FreeBranch & { dir: 'column' } } | undefined {
  if (layout.mode !== 'stack' || !isSplitStackRowSlot(slot)) return undefined;
  const { remaining } = slot;
  const first = panelOrder(remaining.children[0]!)[0];
  if (first === undefined) return undefined;
  const start = locatePanel(layout, first)?.row;
  if (start === undefined || start + remaining.children.length > layout.rows.length) return undefined;
  const matches = remaining.children.every((child, offset) =>
    sameStructure(layout.rows[start + offset]!.node, child));
  return matches ? { start, remaining } : undefined;
}

function regroupRowGeometry(
  rows: readonly StackRow[],
  remaining: FreeBranch & { dir: 'column' },
): { sizes: number[]; px?: number } {
  if (!rows.every(row => row.px !== undefined)) return { sizes: remaining.sizes };
  const heights = rows.map(row => row.px!);
  const total = sumWeights(heights);
  const matchesSaved = total <= CAP && allot(total, remaining.sizes).every((px, index) => px === heights[index]);
  if (matchesSaved) return { sizes: remaining.sizes, px: total };
  return { sizes: total > FULL ? rebase(heights) : heights, px: total };
}

function restoreSplitStackRow(layout: Layout, panelId: string, slot: Slot): Layout | undefined {
  const match = findSplitStackRow(layout, slot);
  if (!match || layout.mode !== 'stack') return undefined;
  const { start, remaining } = match;
  const count = remaining.children.length;
  const matchedRows = layout.rows.slice(start, start + count);
  const { sizes, px } = regroupRowGeometry(matchedRows, remaining);
  const column: FreeBranch = {
    type: 'branch',
    dir: 'column',
    sizes,
    children: matchedRows.map(({ node }) => node),
  };
  const restored = insert(
    { mode: 'fit', root: column },
    { type: 'group', panels: [panelId], active: panelId },
    { slot, row: 0, path: [], index: replayIndex(slot) },
    { ofTarget: 0 },
  );
  if (restored.layout.mode !== 'fit' || restored.layout.root === column || !isStackRowNode(restored.layout.root)) {
    return undefined;
  }
  const row: StackRow = px === undefined ? { node: restored.layout.root } : { node: restored.layout.root, px };
  return {
    mode: 'stack',
    rows: [...layout.rows.slice(0, start), row, ...layout.rows.slice(start + count)],
  };
}

function restoreSlot(layout: Layout, panelId: string, slot: Slot): Layout | undefined {
  return restorePlacement(layout, { panelId, slot })?.layout ?? restoreSplitStackRow(layout, panelId, slot);
}

function collectNodePanels(node: FreeNode | undefined, out: Set<string>): void {
  if (!node) return;
  if (node.type === 'group') {
    for (const panelId of node.panels) out.add(panelId);
    return;
  }
  for (const child of node.children) collectNodePanels(child, out);
}

function slotMentions(slot: Slot): Set<string> {
  const out = new Set<string>();
  collectNodePanels(slot.remaining, out);
  if ('branch' in slot) {
    collectNodePanels(slot.branch, out);
    collectNodePanels(slot.collapsed, out);
  }
  if (slot.rowsAfter) {
    for (const row of slot.rowsAfter) collectNodePanels(row, out);
  }
  if ('tab' in slot) {
    for (const panelId of slot.tab.group) out.add(panelId);
  }
  for (const panelId of slot.panels) out.delete(panelId);
  return out;
}

function slotInPlace(layout: Layout, slot: Slot): boolean {
  if (slot.rowsAfter) return matchingRows(layout, slot.rowsAfter);
  if (!slot.remaining) return false;
  const split = findSplitStackRow(layout, slot);
  if (split) return split.start === slot.row;
  const root = layout.mode === 'fit' ? layout.root : layout.rows[slot.row ?? 0]?.node;
  const node = root && nodeAt(root, slot.path);
  return Boolean(node && sameStructure(node, slot.remaining));
}

function comparePanelIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function rankPending(layout: Layout, pending: ReadonlyMap<string, Slot>, left: readonly string[]): string[] {
  const ids = [...left].sort(comparePanelIds);
  const mentions = new Map(ids.map(panelId => [panelId, slotMentions(pending.get(panelId)!)]));
  const inPlace = new Map(ids.map(panelId => [panelId, slotInPlace(layout, pending.get(panelId)!)]));
  const dependents = new Map(ids.map(panelId => [
    panelId,
    ids.reduce((count, other) =>
      count + Number(other !== panelId && mentions.get(other)!.has(panelId) && !mentions.get(panelId)!.has(other)), 0),
  ]));
  return ids.sort((a, b) =>
    Number(inPlace.get(b)!) - Number(inPlace.get(a)!)
    || dependents.get(b)! - dependents.get(a)!
    || mentions.get(a)!.size - mentions.get(b)!.size
    || comparePanelIds(a, b));
}

function nodeHasAny(node: FreeNode | undefined, ids: ReadonlySet<string>): boolean {
  if (!node) return false;
  if (node.type === 'group') return node.panels.some(panelId => ids.has(panelId));
  return node.children.some(child => nodeHasAny(child, ids));
}

function slotHasAbsent(slot: Slot, absent: ReadonlySet<string>): boolean {
  if (slot.rowsAfter) return slot.rowsAfter.some(row => nodeHasAny(row, absent));
  if (nodeHasAny(slot.remaining, absent)) return true;
  if ('branch' in slot) return nodeHasAny(slot.branch, absent) || nodeHasAny(slot.collapsed, absent);
  if ('tab' in slot) return slot.tab.group.some(panelId => absent.has(panelId));
  return false;
}

function expandRowWitness(node: FreeNode, absent: ReadonlySet<string>): FreeNode[] {
  const removed = removePanels({ mode: 'fit', root: node }, absent);
  const root = removed.layout?.mode === 'fit' ? removed.layout.root : null;
  if (!root) return [];
  if (isStackRowNode(root)) return [root];
  if (isColumn(root)) return root.children.filter(isStackRowNode);
  return [];
}

function reconstructPreHideBranch(
  slot: Extract<Slot, { branch: FreeBranch }>,
): { preHide: FreeBranch; pathPrefix: number[] } | undefined {
  if (!slot.flatten) return { preHide: slot.branch, pathPrefix: slot.path };
  const { flatten, after, flattenAt, collapsed, remaining } = slot;
  if (!after || flattenAt === undefined || !collapsed || remaining?.type !== 'branch') return undefined;
  const outer = flatten.before.slice(0, -collapsed.sizes.length);
  const count = after.length - outer.length + 1;
  if (!outer.length || count < 2 || flattenAt + count > remaining.children.length) return undefined;
  const preHide: FreeBranch = {
    type: 'branch',
    dir: remaining.dir,
    sizes: outer,
    children: [
      ...remaining.children.slice(0, flattenAt),
      collapsed,
      ...remaining.children.slice(flattenAt + count),
    ],
  };
  return { preHide, pathPrefix: slot.path.slice(0, -1) };
}

/**
 * Drop witness rows/panels absent from both the current layout and pending hidden panels so a slot refreshed
 * during another panel's reopen stays usable if that panel later collapses, floats, or is deleted.
 */
function projectSlot(slot: Slot, absent: ReadonlySet<string>): Slot | undefined {
  if (!absent.size || !slotHasAbsent(slot, absent)) return slot;
  if (slot.rowsAfter) {
    let index = slot.index;
    const rowsAfter: FreeNode[] = [];
    for (const [at, node] of slot.rowsAfter.entries()) {
      const expanded = expandRowWitness(node, absent);
      rowsAfter.push(...expanded);
      if (at < slot.index) index += expanded.length - 1;
    }
    return rowsAfter.length ? { ...slot, index, rowsAfter } : undefined;
  }
  if ('tab' in slot) {
    if (slot.remaining?.type !== 'group') return undefined;
    const panels = slot.remaining.panels.filter(panelId => !absent.has(panelId));
    if (!panels.length) return undefined;
    const active = panels.includes(slot.remaining.active) ? slot.remaining.active : panels[0]!;
    const group = slot.tab.group.filter(panelId => !absent.has(panelId));
    const at = slot.tab.group.slice(0, slot.tab.at).reduce((count, panelId) => count + Number(!absent.has(panelId)), 0);
    return { ...slot, remaining: { type: 'group', panels, active }, tab: { group, at } };
  }
  if ('branch' in slot) {
    if (slot.recipient) return undefined;
    const reconstructed = reconstructPreHideBranch(slot);
    if (!reconstructed) return undefined;
    const withoutAbsent = removePanels({ mode: 'fit', root: reconstructed.preHide }, absent);
    if (!withoutAbsent.layout) return undefined;
    const afterOwn = removePanels(withoutAbsent.layout, new Set(slot.panels));
    const targetId = slot.panels[0];
    const derived = targetId === undefined ? undefined : afterOwn.slots.find(candidate => candidate.panels.includes(targetId));
    if (!derived) return undefined;
    const path = reconstructed.pathPrefix.concat(derived.path);
    return slot.row === undefined ? { ...derived, path } : { ...derived, path, row: slot.row };
  }
  return undefined;
}

function connectedPending(pending: ReadonlyMap<string, Slot>, targetId: string): Map<string, Slot> {
  const footprints = new Map<string, Set<string>>();
  for (const [panelId, candidate] of pending) {
    const set = slotMentions(candidate);
    set.add(panelId);
    footprints.set(panelId, set);
  }
  const component = new Set<string>([targetId]);
  const reached = new Set<string>(footprints.get(targetId));
  let grew = true;
  while (grew) {
    grew = false;
    for (const [panelId, footprint] of footprints) {
      if (component.has(panelId)) continue;
      let overlaps = false;
      for (const member of footprint) {
        if (reached.has(member)) { overlaps = true; break; }
      }
      if (!overlaps) continue;
      component.add(panelId);
      for (const member of footprint) reached.add(member);
      grew = true;
    }
  }
  return new Map([...pending].filter(([panelId]) => component.has(panelId)));
}

/**
 * Restores a panel from its saved slot. For hidden panels (`hidden: true`), virtually restores connected hidden panels
 * with readable slots in a deterministic order independent of `state.panels` key order, seeding the search with a
 * direct target replay as the floor, re-hides the non-target panels (last restored first) with refreshed slots, and
 * falls back to a surviving tab-group member when the target slot cannot be replayed directly. Non-hidden returns
 * (`edge`/`float`/`popout` under `returnTo: 'slot'`) replay the single slot.
 */
export function restoreHiddenPlacement(
  state: WorkspaceState,
  id: string,
  slot: Slot,
  { hidden }: { hidden: boolean },
): WorkspaceState | undefined {
  if (!hidden) {
    const layout = restoreSlot(state.layout, id, slot);
    return layout ? { ...state, layout } : undefined;
  }

  const rawPending = new Map<string, Slot>([[id, slot]]);
  for (const [panelId, intent] of Object.entries(state.panels ?? {})) {
    if (panelId === id || intent.place.at !== 'hidden' || !intent.slot) continue;
    if (locatePanel(state.layout, panelId)) continue;
    rawPending.set(panelId, intent.slot);
  }

  const present = new Set(
    state.layout.mode === 'fit'
      ? panelOrder(state.layout.root)
      : state.layout.rows.flatMap(({ node }) => panelOrder(node)),
  );
  const available = new Set([...present, ...rawPending.keys()]);
  const pending = new Map<string, Slot>();
  for (const [panelId, rawSlot] of rawPending) {
    const absent = new Set<string>();
    for (const witness of slotMentions(rawSlot)) {
      if (!available.has(witness)) absent.add(witness);
    }
    pending.set(panelId, projectSlot(rawSlot, absent) ?? rawSlot);
  }

  const searchPending = connectedPending(pending, id);
  const direct = restoreSlot(state.layout, id, searchPending.get(id)!);
  let budget = HIDDEN_RESTORE_BUDGET;
  let best: { layout: Layout; used: string[] } | undefined = direct ? { layout: direct, used: [id] } : undefined;
  const visited = new Set<string>();
  const solve = (current: Layout, left: readonly string[], used: readonly string[]): { layout: Layout; used: string[] } | undefined => {
    if (used.includes(id) && (!best || used.length > best.used.length)) {
      best = { layout: current, used: [...used] };
    }
    if (!left.length) return { layout: current, used: [...used] };
    const key = JSON.stringify(current);
    if (visited.has(key)) return undefined;
    visited.add(key);
    for (const panelId of rankPending(current, searchPending, left)) {
      if (budget <= 0) return undefined;
      budget--;
      const restored = restoreSlot(current, panelId, searchPending.get(panelId)!);
      if (!restored) continue;
      const done = solve(restored, left.filter(candidate => candidate !== panelId), [...used, panelId]);
      if (done) return done;
    }
    return undefined;
  };

  const solved = solve(state.layout, [...searchPending.keys()], []) ?? best;
  if (solved) {
    const others = solved.used.filter(panelId => panelId !== id).reverse();
    if (!others.length) return { ...state, layout: solved.layout };
    let layout = solved.layout;
    const panels = new Map(Object.entries(state.panels ?? {}));
    for (const panelId of others) {
      const removed = removePanels(layout, new Set([panelId]));
      if (!removed.layout) return undefined;
      layout = removed.layout;
      const refreshed = removed.slots.find(candidate => candidate.panels.includes(panelId));
      const existing = panels.get(panelId);
      if (existing && refreshed) panels.set(panelId, { ...existing, slot: refreshed });
    }
    const { panels: _previous, ...base } = state;
    return panels.size ? { ...base, layout, panels: Object.fromEntries(panels) } : { ...base, layout };
  }

  if ('tab' in slot) {
    const peer = slot.tab.group.find(member => member !== id && locatePanel(state.layout, member) !== undefined);
    if (peer !== undefined) {
      const match = locatePanel(state.layout, peer)!;
      const present = new Set(match.group.panels);
      const tabIndex = slot.tab.group.slice(0, slot.tab.at).reduce((count, member) => count + Number(present.has(member)), 0);
      const placed = insert(
        state.layout,
        { type: 'group', panels: [id], active: id },
        { panelId: peer, position: 'center' },
        { ofTarget: 0 },
        { tabIndex },
      );
      if (placed.layout !== state.layout) return { ...state, layout: placed.layout };
    }
  }
  return undefined;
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
