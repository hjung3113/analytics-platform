// The other height mode's layout, kept so that a 화면 맞춤 / 아래로 쌓기 switch gives the user's own sizes back (#4493, ADR-0130).
// `layout` is the mode the user left. `entered` is the mode they switched to as it was written; only its structure is read, to tell
// whether the user has since rearranged it. A user's edit is recorded into `layout` at the command (`recordUserEdit`), so an automatic
// change (a hide crediting a neighbour, row minimums, an arrival) can never overwrite a kept size.
import { removePanels, type Target } from '../../dock/engine/edit';
import { allot, rebase, sumWeights } from '../../dock/engine/shares';
import { panelOrder, type FreeBranch, type FreeGroup, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import { layoutPanelOrder } from './layoutPanels';
import { sameStructure } from './placement';
import { layoutRows } from './rows';
import type { Command, OtherMode, WorkspaceState } from './types';

/** `layout` without `ids`; `null` when nothing is left. */
const without = (layout: Layout, ids: ReadonlySet<string>): Layout | null => removePanels(layout, ids).layout;

/**
 * True while the current layout is still the arrangement this mode was entered with. Panels that have since left or arrived are not
 * compared, except that an arrival the user placed themselves since then counts as a rearrangement.
 */
export function stillEntered(current: Layout, { entered, placed = [] }: OtherMode): boolean {
  const now = new Set(layoutPanelOrder(current));
  const then = new Set(layoutPanelOrder(entered));
  const arrived = [...now].filter(id => !then.has(id));
  if (arrived.some(id => placed.includes(id))) return false;
  const left = without(current, new Set(arrived));
  const right = without(entered, new Set([...then].filter(id => !now.has(id))));
  if (!left || !right || left.mode !== right.mode) return false;
  const rows = layoutRows(right);
  const own = layoutRows(left);
  return own.length === rows.length && own.every((row, index) => {
    const peer = rows[index];
    return !!peer && sameStructure(row.node, peer.node, { ignoreTabOrder: true });
  });
}

/**
 * Note a hand placement of panels that were not there when this mode was entered. The workspace's own placement marks cannot say
 * this: they also hold placements made before then.
 */
export function recordPlacement(kept: OtherMode, ids: readonly string[]): OtherMode {
  const then = new Set(layoutPanelOrder(kept.entered));
  const placed = [...new Set([...kept.placed ?? [], ...ids.filter(id => !then.has(id))])];
  return placed.length === (kept.placed?.length ?? 0) ? kept : { ...kept, placed };
}

/** Note that a command gave `ids` the place `target`: beside or with a panel they took their space from it. */
export function mark(state: WorkspaceState, ids: readonly string[], target: Target): WorkspaceState {
  const { receivers, ...memory } = state.memory ?? {};
  const recipient = 'panelId' in target ? [target.panelId] : [];
  const next = new Map(Object.entries(receivers ?? {}));
  for (const id of ids) {
    if (recipient.length) next.set(id, recipient);
    else next.delete(id);
  }
  const otherMode = state.otherMode && recordPlacement(state.otherMode, ids);
  return { ...state, ...(otherMode ? { otherMode } : {}), memory: {
    ...memory, marked: [...new Set([...(memory.marked ?? []), ...ids])],
    ...(next.size ? { receivers: Object.fromEntries(next) } : {}),
  } };
}

/** Drop a permanently deleted panel from the record; a layout left empty drops it whole. */
export function withoutDeleted(kept: OtherMode, id: string): OtherMode | undefined {
  const ids = new Set([id]);
  const layout = without(kept.layout, ids);
  const entered = without(kept.entered, ids);
  if (!layout || !entered) return undefined;
  const placed = kept.placed?.filter(other => other !== id);
  if (layout === kept.layout && entered === kept.entered && placed?.length === kept.placed?.length) return kept;
  return { preset: kept.preset, layout, entered, ...(placed?.length ? { placed } : {}) };
}

/** The commands through which a user changes a width, a front tab or a tab order. Everything else leaves the kept layout alone. */
function isUserEdit(command: Command): boolean {
  if (command.type === 'engineEdit') {
    const { kind } = command.edit;
    return kind === 'activate' || kind === 'resize' || kind === 'resizeBoundary' || kind === 'drop' || kind === 'structure';
  }
  return command.type === 'activate' || command.type === 'move' || command.type === 'split' || command.type === 'moveBelow';
}

/** Apply what this command changed in the current mode to the kept layout of the other one. */
export function recordUserEdit(before: WorkspaceState, after: WorkspaceState, command: Command): WorkspaceState {
  const kept = after.otherMode;
  if (!kept || before.layout === after.layout || before.layout.mode !== after.layout.mode || !isUserEdit(command)) return after;
  const layout = carryUserEdit(before.layout, after.layout, kept.layout);
  return layout === kept.layout ? after : { ...after, otherMode: { ...kept, layout } };
}

const nodesOf = (node: FreeNode): FreeNode[] => node.type === 'group' ? [node] : [node, ...node.children.flatMap(nodesOf)];
/** Every node inside a row. A Fit root column's row heights and a Stack layout's row list are not nodes, so they are never carried. */
const rowNodes = (layout: Layout) => layoutRows(layout).flatMap(row => nodesOf(row.node));

/** Widths, front tabs and tab orders the edit changed, matched to the kept layout by the panels a node holds. */
function carryUserEdit(before: Layout, after: Layout, kept: Layout): Layout {
  const current = new Set(layoutPanelOrder(after));
  const shared = new Set(layoutPanelOrder(kept).filter(id => current.has(id)));
  const earlier = rowNodes(before);
  let next = kept;
  for (const node of rowNodes(after)) {
    const old = earlier.find(candidate => sameStructure(candidate, node, { ignoreTabOrder: true }));
    if (!old) continue;
    if (node.type === 'group' && old.type === 'group') next = carryTabs(old, node, next, shared);
    else if (node.type === 'branch' && old.type === 'branch' && !sameRatios(old.sizes, node.sizes)) next = carryWidths(node, next, shared);
  }
  return next;
}

function sameRatios(left: readonly number[], right: readonly number[]): boolean {
  const [leftSum, rightSum] = [sumWeights(left), sumWeights(right)];
  // Weight totals are at most CAP, so both products are exact integers.
  return left.every((size, index) => size * rightSum === (right[index] ?? 0) * leftSum);
}

function carryTabs(old: FreeGroup, node: FreeGroup, kept: Layout, shared: ReadonlySet<string>): Layout {
  const mine = node.panels.filter(id => shared.has(id));
  const peer = rowNodes(kept).find((candidate): candidate is FreeGroup => candidate.type === 'group'
    && candidate.panels.filter(id => shared.has(id)).length === mine.length && mine.every(id => candidate.panels.includes(id)));
  if (!peer || !mine.length) return kept;
  let at = 0;
  const reordered = old.panels.some((id, index) => id !== node.panels[index]);
  const panels = reordered ? peer.panels.map(id => shared.has(id) ? mine[at++] ?? id : id) : peer.panels;
  const active = old.active !== node.active && panels.includes(node.active) ? node.active : peer.active;
  if (active === peer.active && panels.every((id, index) => id === peer.panels[index])) return kept;
  return swapNode(kept, peer, { type: 'group', panels, active });
}

/** A branch's new width ratios go to the kept branch holding the same panels; a panel only the kept one has keeps its width. */
function carryWidths(node: FreeBranch, kept: Layout, shared: ReadonlySet<string>): Layout {
  const prune = (branch: FreeNode) => {
    const pruned = without({ mode: 'fit', root: branch }, new Set(panelOrder(branch).filter(id => !shared.has(id))));
    return pruned?.mode === 'fit' ? pruned.root : undefined;
  };
  const mine = prune(node);
  if (mine?.type !== 'branch') return kept;
  const keys = (branch: FreeBranch) => branch.children.map(child => JSON.stringify(panelOrder(child).filter(id => shared.has(id)).sort()));
  const nodeKeys = keys(node);
  for (const peer of rowNodes(kept)) {
    if (peer.type !== 'branch' || peer.dir !== node.dir) continue;
    const theirs = prune(peer);
    if (!theirs || !sameStructure(mine, theirs, { ignoreTabOrder: true })) continue;
    const pairs = keys(peer).flatMap((key, at) => {
      const weight = key === '[]' ? undefined : node.sizes[nodeKeys.indexOf(key)];
      return weight === undefined ? [] : [{ at, weight }];
    });
    if (pairs.length < 2) continue;
    const exact = pairs.length === peer.children.length && pairs.length === node.children.length;
    const sizes = exact ? pairs.map(({ weight }) => weight) : rebase(peer.sizes);
    if (!exact) {
      const shares = allot(sumWeights(pairs.map(({ at }) => sizes[at] ?? 0)), pairs.map(({ weight }) => weight));
      pairs.forEach(({ at }, index) => { sizes[at] = Math.max(1, shares[index] ?? 0); });
    }
    return sameRatios(sizes, peer.sizes) ? kept : swapNode(kept, peer, { ...peer, sizes });
  }
  return kept;
}

/** Replace `from` (by reference) with a node of the same kind. */
function swapNode(layout: Layout, from: FreeNode, to: FreeNode): Layout {
  const swap = (node: FreeNode): FreeNode => {
    if (node === from) return to;
    if (node.type === 'group') return node;
    const children = node.children.map(swap);
    return children.some((child, index) => child !== node.children[index]) ? { ...node, children } : node;
  };
  if (layout.mode === 'fit') return { mode: 'fit', root: swap(layout.root) };
  return { mode: 'stack', rows: layout.rows.map(row => ({ ...row, node: swap(row.node) as StackRow['node'] })) };
}
