// The places of all panels of a workspace whose steps lack some of them (`awayIds`, #4493). `state.layout` is what is on screen;
// `state.wholeLayout` also holds the panels that are not: the step lacks them, or the user hid, floated or collapsed them.
// - A panel that leaves the screen changes nothing here, so it comes back as it was left.
// - A command that gives a panel a place runs here with the same target (`placeInWhole`), and the screen is this layout without the absent panels, at
//   the sizes the dock gave it on screen. A command that moves nothing on screen moves nothing here.
// - Every other edit keeps the places. Its sizes, tab order and front tabs are carried in (`carryWhole`). What the screen did by itself (space lent, a
//   tab in front of an absent one) is no edit.
// - The screen is `whole` without the absent panels, except that the main result of a step may come to the front of its group there.
// - A panel on screen that `whole` does not hold is one nobody placed. It opens at its declared place at every visit, until the first command of the
//   user takes it in. It enters beside everything that its neighbour on screen stands for: the widest part of the whole that shows only that
//   neighbour there (`widestPart`), so it opens no split a person made. In Stack that part never goes past the row that holds the neighbour; in Fit
//   it may reach the whole width or height. A height mode the user returns to takes in its newer panels in the same way (`withPlacesOf`).
// - Row heights that only a minimum or a measurement raised are shown and not carried.
import { itemAt, lastAt } from '../../itemAt';
import { activate, insert, insertDrop, removePanels, type Part, type Share, type Target } from '../../dock/engine/edit';
import { CAP, FULL, allot, rebase, refine, sumWeights } from '../../dock/engine/shares';
import { locate, locatePanel, nodeAt, panelOrder, readingOrder, type FreeBranch, type FreeGroup, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import { intentOf, layoutPanelOrder } from './layoutPanels';
import { sameStructure } from './placement';
import { NEW_ROW_HEIGHT, fitFromStack, keepRowPx, layoutRows } from './rows';
import type { WorkspaceSpec, WorkspaceState } from './types';

export const half: Share = { ofTarget: FULL / 2 };
type Ids = ReadonlySet<string>;
/** The absent panels of a layout, and the track beside each that takes its space meanwhile. */
type Absence = { ids: Ids; creditOf: (departed: FreeNode, parent: FreeBranch) => number | undefined };

/**
 * Weights are integers, so the same shares at another scale differ by a rounding step or two of the coarser one. Below a tenth of `FULL` a step
 * no longer counts as rounding: with weights of 1 and 1 any resize would pass.
 */
function sameRatios(left: readonly number[], right: readonly number[], steps = 3): boolean {
  const [mine, theirs] = [sumWeights(left), sumWeights(right)];
  return left.every((size, index) => Math.abs(size / mine - itemAt(right, index) / theirs) < steps / Math.max(FULL / 10, Math.min(mine, theirs, FULL)));
}

export const wholeOf = (state: WorkspaceState): Layout => state.wholeLayout ?? state.layout;

/** The track that takes the space of `departed`: the one it was taken from, or for a panel the user moved the nearest. */
export function credit(state: WorkspaceState, spec: WorkspaceSpec, departed: FreeNode, parent: FreeBranch, gone: Ids): number | undefined {
  if (state.layout.mode === 'stack' && parent.dir === 'column') return undefined;
  const ids = panelOrder(departed);
  const id = ids.filter((panelId) => state.memory?.marked?.includes(panelId)).at(-1) ?? ids.at(-1);
  if (id === undefined) return undefined;
  const split = spec.panelSplits?.[id];
  const index = parent.children.indexOf(departed);
  const marked = state.memory?.marked?.includes(id);
  const declared = parent.dir === 'row' && split && 'before' in split ? [split.before] : [];
  const receivers = state.memory?.receivers;
  const explicit = receivers && Object.hasOwn(receivers, id) ? receivers[id] : undefined;
  if (!marked && !(explicit ?? declared).length) return undefined;
  const living = parent.children.map((node) => panelOrder(node).some((panelId) => !gone.has(panelId)));
  const target = parent.children.findIndex((node, at) => living[at] && (explicit ?? declared).some((anchor) => locate(node, anchor)));
  if (target >= 0) return target;
  if (!marked) return undefined;
  for (let distance = 1; distance < living.length; distance++) {
    if (living[index + distance]) return index + distance;
    if (living[index - distance]) return index - distance;
  }
  return undefined;
}

function absenceIn(whole: Layout, shown: Ids, state: WorkspaceState, spec: WorkspaceSpec): Absence {
  const ids = new Set(layoutPanelOrder(whole).filter(id => !shown.has(id)));
  const { marked, receivers } = state.memory ?? {};
  // All others share the space of a panel the user put away; a step's own panel gives it back to the panels it was taken from.
  // This reads the state and not the step's declaration, because every step must see the same arrangement.
  const lends = (id: string) => (intentOf(state, id)?.place.at ?? 'free') === 'free' || (!!receivers?.[id] && !marked?.includes(id));
  return { ids, creditOf: (departed, parent) =>
    panelOrder(departed).some(lends) ? credit({ ...state, layout: whole }, spec, departed, parent, ids) : undefined };
}

const without = (layout: Layout, { ids, creditOf }: Absence) => removePanels(layout, ids, creditOf, { activeFallback: 'first' }).layout;

function shownPart(node: FreeNode, absent: Absence): FreeNode | null {
  const part = without({ mode: 'fit', root: node }, absent);
  return part?.mode === 'fit' ? part.root : null;
}

/**
 * A panel the menu dropped while it was hidden, floated or collapsed loses that state, and its place with it: without the state the others would
 * no longer share its space as they do on screen.
 */
export function withoutDroppedPutAway(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  if (!spec.awayIds || !state.wholeLayout) return state;
  const ids = new Set(layoutPanelOrder(state.wholeLayout).filter(id => !spec.panelIds.includes(id) && !spec.awayIds?.has(id)
    && (intentOf(state, id)?.place.at ?? 'free') !== 'free'));
  const shown = new Set(layoutPanelOrder(state.wholeLayout).filter(id => !ids.has(id)));
  const whole = ids.size ? project(state.wholeLayout, shown, state, spec) : null;
  return whole ? { ...state, wholeLayout: whole } : state;
}

/** `whole` as it looks with only `shown` on screen; `null` when it holds none of them. */
export function project(whole: Layout, shown: Ids, state: WorkspaceState, spec: WorkspaceSpec): Layout | null {
  return without(whole, absenceIn(whole, shown, state, spec));
}

const frontOf = (layout: Layout, id: string) => locatePanel(layout, id)?.group.active;

/** `layout` with the front tab `choose` names for each group; without one the group keeps its own. */
function withFronts(layout: Layout, choose: (group: FreeGroup) => string | undefined): Layout {
  const groups = nodesOf(layout).flatMap(readingOrder);
  return groups.reduce((next, group) => activate(next, choose(group) ?? group.active), layout);
}

/** The panel of `group` that is in front in `from`, other than one of `except`. */
function frontIn(from: Layout, { panels, active }: FreeGroup, except: readonly string[] = []): string | undefined {
  const fronts = panels.filter(id => !except.includes(id) && frontOf(from, id) === id);
  return fronts.includes(active) ? active : fronts[0];
}

/** `into` with the tabs in front that are in front in `from`, also where the main result came to the front by itself. */
export const keepFronts = (into: Layout, from: Layout): Layout => withFronts(into, group => frontIn(from, group));

/** The screen of `state` with only `shown` on it, read from the whole layout; the tabs in front on screen stay there. */
export function screenWith(state: WorkspaceState, shown: Ids, spec: WorkspaceSpec): Layout | null {
  const layout = project(wholeOf(state), shown, state, spec);
  return layout && keepFronts(layout, state.layout);
}

/**
 * `state` with the front tabs its whole layout gives the screen: the one in front there, or the first while that one is absent. Only the main result
 * of this step may stand in front instead, and a group of panels nobody placed has its own.
 */
export function withOwnFronts(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  const { wholeLayout: whole } = state;
  if (!spec.awayIds || !whole) return state;
  const layout = withFronts(state.layout, group => group.active === spec.primaryId || !group.panels.some(id => locatePanel(whole, id)) ? undefined
    : frontIn(whole, group) ?? group.panels[0]);
  return layout === state.layout ? state : withWhole({ ...state, layout }, whole);
}

/**
 * `next` with the front tabs of `whole`, except where the command from `before` to `after` put another tab in front. It did not when the tab that was
 * in front only left the group: the one that stands in for it is no choice.
 */
function carryFronts(next: Layout, whole: Layout, before: Layout, after: Layout, moved: readonly string[]): Layout {
  return withFronts(next, group => {
    const own = frontIn(whole, group, moved);
    const shown = group.panels.find(id => locatePanel(after, id));
    const front = shown && frontOf(after, shown);
    if (front === undefined) return own;
    const old = frontOf(before, front);
    const chosen = moved.includes(front) || (old !== front && (old === undefined || frontOf(after, old) === front));
    return own === undefined || chosen ? front : own;
  });
}

/** The same splits, sizes and groups. Front tabs are carried on their own (`carryFronts`). */
function sameNode(left: FreeNode, right: FreeNode): boolean {
  if (left === right) return true;
  if (left.type === 'group') return right.type === 'group' && left.panels.length === right.panels.length
    && left.panels.every((id, index) => id === right.panels[index]);
  return right.type === 'branch' && left.dir === right.dir && left.children.length === right.children.length
    && left.sizes.every((size, index) => size === right.sizes[index]) && left.children.every((child, index) => sameNode(child, itemAt(right.children, index)));
}

const nodesOf = (layout: Layout): FreeNode[] => layout.mode === 'fit' ? [layout.root] : layout.rows.map(({ node }) => node);

/** The same splits and tab groups. Sizes, front tabs and, unless asked for, tab order are not compared. */
function sameSplits(left: Layout | null, right: Layout, { ignoreTabOrder } = { ignoreTabOrder: true }): boolean {
  if (left?.mode !== right.mode) return false;
  const [mine, theirs] = [nodesOf(left), nodesOf(right)];
  return mine.length === theirs.length && mine.every((node, index) => sameStructure(node, itemAt(theirs, index), { ignoreTabOrder }));
}

/** `node` with the sizes and tab order of `view`, which is its shown part. An absent track keeps its ratio to the shown one beside it. */
function fitNode(node: FreeNode, view: FreeNode, absent: Absence): FreeNode {
  if (!panelOrder(node).some(id => absent.ids.has(id))) return sameNode(node, view) ? node : view;
  if (node.type === 'group') {
    if (view.type !== 'group') return node;
    let at = 0;
    const panels = node.panels.map(id => absent.ids.has(id) ? id : view.panels[at++] ?? id);
    return panels.every((id, index) => id === node.panels[index]) ? node : { ...node, panels };
  }
  const parts = node.children.map(child => shownPart(child, absent));
  const living = parts.flatMap((part, index) => part ? [{ index, part }] : []);
  const children = [...node.children];
  let { sizes } = node;
  if (living.length === 1) {
    const { index } = itemAt(living, 0);
    children[index] = fitNode(itemAt(node.children, index), view, absent);
  } else if (view.type === 'branch') {
    let from = 0;
    const tracks = living.map(({ index, part }) => {
      // A track left with a split of this direction stands in `view` as the tracks of that split.
      const count = part.type === 'branch' && part.dir === node.dir ? part.children.length : 1;
      const segment = { ...view, sizes: view.sizes.slice(from, from + count), children: view.children.slice(from, from + count) };
      from += count;
      children[index] = fitNode(itemAt(node.children, index), count === 1 ? itemAt(segment.children, 0) : segment, absent);
      return { index, weight: sumWeights(segment.sizes) };
    });
    sizes = fitSizes(node, tracks, absent);
  }
  return sizes === node.sizes && children.every((child, index) => child === node.children[index]) ? node : { ...node, sizes, children };
}

/**
 * The sizes of `node` once its shown tracks weigh `weight`. Each stands for itself and for the absent tracks that lend it their space. An absent
 * track that lends to all of them keeps its ratio to the nearest shown one, so the panels of another step scale together.
 */
function fitSizes(node: FreeBranch, tracks: readonly { index: number; weight: number }[], { creditOf }: Absence): number[] {
  const members = tracks.map(({ index }) => [index]);
  const followers = tracks.map((): number[] => []);
  for (const [index, child] of node.children.entries()) {
    if (tracks.some(track => track.index === index)) continue;
    const receiver = creditOf(child, node);
    const lentTo = tracks.findIndex(track => track.index === receiver);
    const nearest = tracks.reduce((best, track, at) => Math.abs(track.index - index) < Math.abs(itemAt(tracks, best).index - index) ? at : best, 0);
    if (lentTo >= 0) itemAt(members, lentTo).push(index);
    else itemAt(followers, nearest).push(index);
  }
  const weightOf = (sizes: readonly number[], indices: readonly number[]) => sumWeights(indices.map(index => itemAt(sizes, index)));
  const held = members.map(indices => weightOf(node.sizes, indices));
  const wanted = tracks.map(({ weight }) => weight);
  if (sameRatios(held, wanted)) return node.sizes;
  // Tracks that are a small part of `node` need finer weights to hold the shares they have on screen.
  const factor = Math.min(Math.floor(CAP / sumWeights(node.sizes)), Math.ceil(FULL / sumWeights(held)));
  const sizes = factor > 1 ? refine(node.sizes, factor) : [...node.sizes];
  const asked = allot(sumWeights(members.map(indices => weightOf(sizes, indices))), wanted);
  for (const [at, indices] of members.entries()) {
    const scale = itemAt(asked, at) / weightOf(sizes, indices);
    // Beside a track that was next to nothing the scale has no bound, and `rebase` is exact only for weights up to `CAP`.
    for (const index of itemAt(followers, at)) sizes[index] = Math.min(CAP, Math.max(1, Math.round(itemAt(sizes, index) * scale)));
    const weights = allot(Math.max(indices.length, itemAt(asked, at)), indices.map(index => itemAt(sizes, index)));
    indices.forEach((index, member) => { sizes[index] = Math.max(1, itemAt(weights, member)); });
  }
  return sumWeights(sizes) > CAP ? rebase(sizes) : sizes;
}

/** `whole` with the sizes and tab order of `view`, which has the same splits and groups. A row as tall as in `was` keeps its own height. */
function fitLayout(whole: Layout, view: Layout, was: Layout | undefined, absent: Absence, spec: WorkspaceSpec): Layout {
  if (whole.mode === 'fit') {
    const root = view.mode === 'fit' ? fitNode(whole.root, view.root, absent) : whole.root;
    return root === whole.root ? whole : { mode: 'fit', root };
  }
  const viewRows = layoutRows(view);
  const wasRows = was?.mode === 'stack' ? was.rows : [];
  let from = 0;
  const rows = whole.rows.map((row): StackRow => {
    const part = shownPart(row.node, absent);
    if (!part) return row;
    // A row left with a column stands in `view` as the rows of that column.
    const split = part.type === 'branch' && part.dir === 'column' ? part : undefined;
    const own = viewRows.slice(from, from + (split?.children.length ?? 1));
    from += own.length;
    const parts = split?.sizes ?? [1];
    const old = row.px === undefined ? undefined : allot(row.px, parts);
    // The first height a row gets is its own, also when it was measured. As the rows of a column on screen it gets none.
    const unchanged = own.map(({ node, px }, at) => (split || old) && wasRows.some(other => other.px === px && samePanels(other.node, node))
      || (old !== undefined && (px === old[at] || px === keepRowPx(itemAt(old, at), node, spec))));
    const kept = !unchanged.includes(false);
    // A row just made beside rows with a height has none yet. It counts as a new row, so the others keep theirs.
    const heights = kept || own.every(({ px }) => px === undefined) ? undefined
      : own.map(({ px }, at) => (unchanged[at] ? old?.[at] : undefined) ?? px ?? NEW_ROW_HEIGHT);
    const node = fitNode(row.node, split ? { ...split, sizes: heights ?? parts, children: own.map(({ node: child }) => child) } : itemAt(own, 0).node, absent) as StackRow['node'];
    const px = heights ? sumWeights(heights) : kept ? row.px : undefined;
    return node === row.node && px === row.px ? row : { node, ...(px === undefined ? {} : { px }) };
  });
  return rows.every((row, index) => row === whole.rows[index]) ? whole : { mode: 'stack', rows };
}

const samePanels = (left: FreeNode, right: FreeNode) => {
  const [mine, theirs] = [panelOrder(left), panelOrder(right)];
  return mine.length === theirs.length && mine.every(id => theirs.includes(id));
};
const heightOf = (layout: Layout | null, node: FreeNode): number | undefined =>
  layout?.mode === 'stack' ? layout.rows.find(row => samePanels(row.node, node))?.px : undefined;

/** `whole` with the height a row has in `view` where it has none of its own. A row that stands in `view` as the rows of its column gets none. */
function withFirstHeights(whole: Layout, view: Layout, absent: Absence): Layout {
  if (whole.mode !== 'stack') return whole;
  const rows = whole.rows.map((row): StackRow => {
    const part = row.px === undefined ? shownPart(row.node, absent) : null;
    const px = part ? heightOf(view, part) : undefined;
    return px === undefined ? row : { ...row, px };
  });
  return rows.every((row, index) => row === whole.rows[index]) ? whole : { mode: 'stack', rows };
}

/** A command that gives `ids` a place, as the person named it on screen. `native` is a drop, after which the dock shares the split out equally. */
export type Placement = { ids: string[]; target: Target; tabIndex?: number; native?: boolean };
type Place = { target: Target; at?: { tabIndex: number } };

/** `group` at the place, by the dock's own command. `before` is `rest` with the panels of the group where they were. */
export const insertAtPlace = (before: Layout, rest: Layout, group: FreeGroup, { target, at }: Place, native = false): Layout =>
  native ? insertDrop(before, rest, group, target, at) : insert(rest, group, target, half, at).layout;

/** The position in the group of `panelId` in `rest` of the one named `tabIndex` among `tabs`: before the same tab, or right after the last one. */
function tabIn(rest: Layout, panelId: string, tabs: readonly string[], tabIndex: number): number {
  const all = locatePanel(rest, panelId)?.group.panels ?? [];
  const next = tabs.slice(tabIndex).find(id => all.includes(id));
  return next === undefined ? all.indexOf(lastAt(tabs.filter(id => all.includes(id)))) + 1 : all.indexOf(next);
}

/**
 * The place named on `screen`, in the terms of `rest`: more panels, and like `screen` without the panels that get the place. A panel and an outer
 * edge are the same in both. A row or a tab is counted on screen, so it is found again from the one that follows there. A row of its own stays one
 * in `rest`, unless it is between two rows of one column there: that is a place beside a panel of the column.
 */
function placeIn(rest: Layout, screen: Layout, { target, tabIndex }: Pick<Placement, 'target' | 'tabIndex'>): Place {
  const rows = layoutRows(screen).map(({ node }) => node);
  const rowOf = (node: FreeNode) => layoutRows(rest).findIndex(row => locate(row.node, itemAt(panelOrder(node), 0)));
  const newRow = (at: number): Place => {
    const [above, below] = [rows[at - 1], rows[at]];
    if (!below) return { target: { rowAt: layoutRows(rest).length } };
    if (!above || rowOf(above) !== rowOf(below)) return { target: { rowAt: rowOf(below) } };
    return { target: above.type === 'group' ? { panelId: above.active, position: 'bottom' } : { panelId: itemAt(panelOrder(below), 0), position: 'top' } };
  };
  if ('rowAt' in target) return newRow(target.rowAt);
  if ('below' in target) return newRow(target.below);
  if ('root' in target) return { target };
  const own = locatePanel(screen, target.panelId);
  if (rest.mode === 'stack' && own?.path.length === 0 && (target.position === 'top' || target.position === 'bottom')) {
    // Above the row of a panel is right above it, and not below the row before.
    const place = newRow(target.position === 'top' ? own.row : own.row + 1);
    const row = rowOf(own.group);
    return 'rowAt' in place.target ? { target: { rowAt: target.position === 'top' ? row : row + 1 } } : { target };
  }
  return tabIndex === undefined ? { target } : { target, at: { tabIndex: tabIn(rest, target.panelId, own?.group.panels ?? [], tabIndex) } };
}

/** `whole` after the command that gave panels a place on the screen `before`. */
function placeInWhole(whole: Layout, before: Layout, { ids, native, target, tabIndex }: Placement): Layout {
  const moved = new Set(ids);
  const [rest, screen] = [whole, before].map(layout => removePanels(layout, moved).layout) as [Layout | null, Layout | null];
  if (!rest || !screen) return whole;
  const group: FreeGroup = { type: 'group', panels: ids, active: itemAt(ids, 0) };
  const number = 'rowAt' in target ? target.rowAt : 'below' in target ? target.below : 0;
  // A row past the last one on screen is the last, also when the panel leaves its row as several.
  const place = placeIn(rest, screen, { target: number >= layoutRows(before).length ? { rowAt: Infinity } : target, tabIndex });
  if (rest.mode === 'fit' || !('root' in place.target) || place.target.root === 'top' || place.target.root === 'bottom') return insertAtPlace(whole, rest, group, place, native);
  // In Stack the dock takes a side edge for that of the first row, so the rows above the first one on screen stay out of it.
  const first = rest.rows.findIndex(({ node }) => locate(node, itemAt(layoutPanelOrder(screen), 0)));
  const placed = insertAtPlace(whole, { mode: 'stack', rows: rest.rows.slice(first) }, group, place, native);
  return placed.mode === 'stack' ? { mode: 'stack', rows: [...rest.rows.slice(0, first), ...placed.rows] } : whole;
}

/**
 * The widest part of `rest` that shows only the panels `ids`, of those that are `shown`. An absent track of a split that shows other panels too is no
 * part of it, because on screen they all have its space. Where others stand between the panels, it is the smallest part that holds them all. In Stack
 * the part stays in the row that holds the panels. When they stand in several rows, it is in the last of these for a place `after` them, or else
 * in the first.
 */
function widestPart(rest: Layout, ids: readonly string[], shown: Ids, after: boolean): Part {
  const row = locatePanel(rest, after ? lastAt(ids) : itemAt(ids, 0))?.row ?? 0;
  const showsOthers = (part: FreeNode) => panelOrder(part).some(id => shown.has(id) && !ids.includes(id));
  const holds = (part: FreeNode) => ids.some(id => locate(part, id));
  /** Whether some of its tracks hold the panels without the others. */
  const narrows = (part: FreeNode): part is FreeBranch => part.type === 'branch' && showsOthers(part) && !part.children.every(holds);
  const path: number[] = [];
  let node = itemAt(nodesOf(rest), row);
  while (narrows(node)) {
    const { children } = node;
    const held = children.map(holds);
    const [from, to] = [held.indexOf(true), held.lastIndexOf(true) + 1];
    const child = itemAt(children, from);
    if (to - from > 1 || !narrows(child)) return { row, path, tracks: [from, to] };
    path.push(from);
    node = child;
  }
  return { row, path: [] };
}

/** `rest` with `id` at the place it has in `seen`, which holds no other panel that `rest` lacks: in its tab group, or beside its neighbour. */
function withPlaceOf(rest: Layout, seen: Layout, id: string): Layout {
  const unit: FreeGroup = { type: 'group', panels: [id], active: id };
  const root = seen.mode === 'fit' ? seen.root : fitFromStack(seen.rows);
  const { group = unit, path = [] } = locate(root, id) ?? {};
  const mates = group.panels.filter(other => other !== id);
  const [mate] = mates;
  if (mate !== undefined) return insert(rest, unit, { panelId: mate, position: 'center' }, half, { tabIndex: tabIn(rest, mate, mates, group.panels.indexOf(id)) }).layout;
  const parent = nodeAt(root, path.slice(0, -1));
  // With no panel in common neither says where the other goes.
  if (!path.length || parent?.type !== 'branch') return insert(rest, unit, { rowAt: layoutRows(rest).length }, half).layout;
  const index = lastAt(path);
  const at = index ? index - 1 : 1;
  const after = at < index;
  const [start, end] = parent.dir === 'row' ? ['left', 'right'] as const : ['top', 'bottom'] as const;
  const part = widestPart(rest, panelOrder(itemAt(parent.children, at)), new Set(layoutPanelOrder(seen)), after);
  const w = itemAt(parent.sizes, index);
  return insert(rest, unit, { part, position: after ? end : start }, { exact: { w, of: w + itemAt(parent.sizes, at) } }).layout;
}

/** `into` with the panels only `from` holds, each at the place it has there. */
export function withPlacesOf(into: Layout, from: Layout): Layout {
  const there = new Set(layoutPanelOrder(into));
  const missing = layoutPanelOrder(from).filter(id => !there.has(id));
  return missing.reduce((rest, id, at) => {
    const seen = removePanels(from, new Set(missing.slice(at + 1))).layout;
    return seen ? withPlaceOf(rest, seen, id) : rest;
  }, into);
}

/** `whole` after its shown part became `view` from `was`, apart from the front tabs and the places a command gave. */
export function carryView(whole: Layout, view: Layout, state: WorkspaceState, spec: WorkspaceSpec, was = view): Layout {
  const shown = new Set(layoutPanelOrder(view));
  const known = new Set(layoutPanelOrder(whole));
  const old = layoutPanelOrder(was);
  const absent = absenceIn(whole, shown, state, spec);
  const unplaced = [...shown].some(id => !known.has(id));
  // Panels were only put away or opened, so the screen was read from `whole` (`screenWith`). Only a first height may be new.
  if (!unplaced && (old.length !== shown.size || old.some(id => !shown.has(id)))) return withFirstHeights(whole, view, absent);
  // When the screen became another arrangement altogether, the absent panels open where they stand in the old one, or else at their declared place.
  const fitting = (each: Layout) => sameSplits(project(each, shown, state, spec), view) ? each : undefined;
  const next = fitting(unplaced ? withPlacesOf(whole, view) : whole) ?? fitting(withPlacesOf(view, whole));
  return next ? fitLayout(next, view, was, absenceIn(next, shown, state, spec), spec) : view;
}

/** `state` with `whole`, which is stored only while it says more than the screen: other panels, another tab in front than the main result, or a height a minimum raised. */
export function withWhole(state: WorkspaceState, whole: Layout): WorkspaceState {
  const { wholeLayout, ...rest } = state;
  const held = layoutPanelOrder(whole);
  const heights = state.layout.mode === 'stack' ? state.layout.rows.map(({ px }) => px) : [];
  if (held.length === layoutPanelOrder(state.layout).length && held.every(id => frontOf(state.layout, id) === frontOf(whole, id))
    && (whole.mode === 'fit' || whole.rows.every(({ px }, index) => px === undefined || px === heights[index]))) return wholeLayout ? rest : state;
  return wholeLayout === whole ? state : { ...rest, wholeLayout: whole };
}

/**
 * Carry the edit of the screen from `before` to `after` into the whole. `placement` is the place the edit gave, if it gave one. Where the whole then
 * gives the screen another arrangement than the dock did, `settle` gives the new rows there their first height.
 */
export function carryWhole(before: WorkspaceState, after: WorkspaceState, spec: WorkspaceSpec,
  placement?: Placement, settle = (state: WorkspaceState) => state,
): WorkspaceState {
  if (!spec.awayIds) return after;
  const whole = wholeOf(before);
  if (whole.mode !== after.layout.mode) return withWhole(after, after.layout);
  // Without absent panels the screen is the whole.
  const absent = layoutPanelOrder(whole).some(id => !locatePanel(after.layout, id));
  const given = absent && !sameSplits(before.layout, after.layout, { ignoreTabOrder: false }) ? placement : undefined;
  let state = after;
  let next: Layout;
  if (given) {
    next = placeInWhole(whole, before.layout, given);
    const gone = absenceIn(next, new Set(layoutPanelOrder(after.layout)), after, spec);
    const seen = without(next, gone);
    if (sameSplits(seen, after.layout)) next = fitLayout(next, after.layout, undefined, gone, spec);
    else if (seen) {
      const layout = keepFronts(seen, after.layout);
      state = settle({ ...after, layout });
      if (state.layout !== layout) next = fitLayout(next, state.layout, layout, gone, spec);
    }
  } else next = carryView(whole, after.layout, after, spec, before.layout);
  const fronted = carryFronts(next, whole, before.layout, state.layout, given?.ids ?? []);
  return withWhole(withHeights(state, fronted, spec), fronted);
}

/** `state` with the height `whole` gives a row that has none on screen yet: beside an absent panel, a height for one row of a column is one for all. */
function withHeights(state: WorkspaceState, whole: Layout, spec: WorkspaceSpec): WorkspaceState {
  const { layout } = state;
  if (layout.mode !== 'stack' || layout === whole || layout.rows.every(({ px }) => px !== undefined)) return state;
  const given = project(whole, new Set(layoutPanelOrder(layout)), state, spec);
  const rows = layout.rows.map((row): StackRow => {
    const px = row.px ?? heightOf(given, row.node);
    return px === row.px || px === undefined ? row : { ...row, px };
  });
  return rows.every((row, index) => row === layout.rows[index]) ? state : { ...state, layout: { mode: 'stack', rows } };
}

/**
 * Front tabs are not compared: the main result of the step that stored the layout came to the front by itself. Rounding adds up where nested
 * splits became one, so more steps are allowed than one split needs; a pixel is hundreds of them.
 */
function sameShares(left: FreeNode, right: FreeNode): boolean {
  if (left.type === 'group' || right.type === 'group') return left.type === right.type;
  return sameRatios(left.sizes, right.sizes, 12) && left.children.every((child, index) => sameShares(child, itemAt(right.children, index)));
}

/** Whether `screen` already shows `staged`: the same groups, shares and row heights. A row without a height yet may have one on screen. */
export function alreadyShown(staged: Layout, screen: Layout): boolean {
  if (staged.mode !== screen.mode) return false;
  const [mine, theirs] = [nodesOf(staged), nodesOf(screen)];
  return mine.length === theirs.length && mine.every((node, index) => sameStructure(node, itemAt(theirs, index)) && sameShares(node, itemAt(theirs, index)))
    && (staged.mode === 'fit' || screen.mode === 'fit' || staged.rows.every(({ px }, index) => px === undefined || px === itemAt(screen.rows, index).px));
}

/**
 * Whether `whole` still belongs to the stored `layout`: without the absent panels it is that layout without the panels nobody placed. A version
 * that does not know the field may have edited the layout since. Rows may be taller on screen, because minimums and measurements raise them.
 */
export function agreesWithLayout(whole: Layout, state: WorkspaceState, spec: WorkspaceSpec): boolean {
  const { layout } = state;
  const held = new Set(layoutPanelOrder(whole));
  const mine = project(whole, new Set(layoutPanelOrder(layout)), state, spec);
  const unplaced = new Set(layoutPanelOrder(layout).filter(id => !held.has(id)));
  // A panel nobody placed took its space from one neighbour (`placeByPreset`), also in a column inside a Stack row.
  const theirs = without(layout, { ids: unplaced, creditOf: (departed, parent) =>
    credit({ ...state, layout: { mode: 'fit', root: parent } }, spec, departed, parent, unplaced) });
  if (!mine || !theirs) return mine === theirs;
  if (!sameSplits(mine, theirs)) return false;
  const nodes = nodesOf(theirs);
  if (!nodesOf(mine).every((node, index) => sameShares(node, itemAt(nodes, index)))) return false;
  if (mine.mode === 'fit' || theirs.mode === 'fit') return true;
  // One pixel is the rounding of a row shared out over the column it was.
  return mine.rows.every(({ px }, index) => px === undefined || px <= (itemAt(theirs.rows, index).px ?? Infinity) + 1);
}
