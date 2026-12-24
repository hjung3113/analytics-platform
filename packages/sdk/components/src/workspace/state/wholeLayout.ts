// The places of all panels of a workspace whose steps lack some of them (`awayIds`, #4493). `state.layout` is what is on screen;
// `state.wholeLayout` also holds the panels that are not: the step lacks them, or the user hid, floated or collapsed them.
// - A panel that leaves the screen changes nothing here, so it comes back as it was left.
// - An edit on screen is carried in (`carryWhole`) as the difference between the screen before and after it, both read under the same hidden,
//   floated and collapsed panels. What the screen did by itself (space lent, a tab in front of an absent one) is no difference.
// - The screen is `whole` without the absent panels, except that the main result of a step may come to the front of its group there.
// - A panel on screen that `whole` does not hold is one nobody placed. It opens at its declared place at every visit, until the first
//   command of the user takes it in where it stands.
// - Row heights that only a minimum or a measurement raised are shown and not carried.
import { itemAt, lastAt } from '../../itemAt';
import { activate, removePanels } from '../../dock/engine/edit';
import { normalizeTree } from '../../dock/engine/normalize';
import { CAP, FULL, allot, rebase, refine, sumWeights } from '../../dock/engine/shares';
import { locate, locatePanel, panelOrder, readingOrder, type FreeBranch, type FreeGroup, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import { intentOf, layoutPanelOrder } from './layoutPanels';
import { sameStructure } from './placement';
import { NEW_ROW_HEIGHT, fitRows, keepRowPx, layoutRows } from './rows';
import type { WorkspaceSpec, WorkspaceState } from './types';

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

/** The same splits and tab groups. Sizes, tab order and front tabs are not compared. */
function sameSplits(left: Layout | null, right: Layout): boolean {
  if (left?.mode !== right.mode) return false;
  const [mine, theirs] = [nodesOf(left), nodesOf(right)];
  return mine.length === theirs.length && mine.every((node, index) => sameStructure(node, itemAt(theirs, index), { ignoreTabOrder: true }));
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
  if (!absent.ids.size) return view;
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

const spliced = <T>(items: readonly T[], at: number, removed: number, item: T): T[] => [...items.slice(0, at), item, ...items.slice(at + removed)];

/** `branch` with `unit` as a new track beside `index`, taking `share` of it. */
function splitTrack(branch: FreeBranch, index: number, before: boolean, unit: FreeNode, share: number): FreeBranch {
  const sizes = itemAt(branch.sizes, index) < 2 ? refine(branch.sizes, 2) : [...branch.sizes];
  const size = itemAt(sizes, index);
  const taken = Math.min(size - 1, Math.max(1, Math.round(size * share)));
  sizes[index] = size - taken;
  const at = before ? index : index + 1;
  const next = spliced(sizes, at, 0, taken);
  return { ...branch, sizes: sumWeights(next) > CAP ? rebase(next) : next, children: spliced(branch.children, at, 0, unit) };
}

/** A split of `node` and `unit`, which takes `share` of it. */
function splitNode(node: FreeNode, unit: FreeNode, dir: FreeBranch['dir'], before: boolean, share: number): FreeBranch {
  const taken = Math.min(FULL - 1, Math.max(1, Math.round(FULL * share)));
  return { type: 'branch', dir, sizes: before ? [taken, FULL - taken] : [FULL - taken, taken], children: before ? [unit, node] : [node, unit] };
}

type Track = { parent: FreeBranch; index: number };
/** The tracks from the root down to the smallest part of `root` that holds all of `ids`. */
function tracksTo(root: FreeNode, ids: readonly string[]): Track[] {
  const tracks: Track[] = [];
  for (let node = root; node.type === 'branch';) {
    const parent: FreeBranch = node;
    const index = parent.children.findIndex(child => ids.every(id => locate(child, id)));
    if (index < 0) break;
    tracks.push({ parent, index });
    node = itemAt(parent.children, index);
  }
  return tracks;
}

type Side = { dir: FreeBranch['dir']; before: boolean; share: number };
/**
 * Put `unit` beside the smallest part of `root` that holds the panels `anchor`. `seen` are the panels the side was read from: a wider part is
 * as good while it holds no other of them, so a split of that direction there takes `unit` as a track of its own.
 */
function putBeside(root: FreeNode, anchor: Ids, seen: Ids, unit: FreeNode, { dir, before, share }: Side): FreeNode {
  const ids = [...anchor];
  const onlyAnchor = (node: FreeNode) => panelOrder(node).every(id => !seen.has(id) || anchor.has(id));
  const path = tracksTo(root, ids);
  const last = path.at(-1);
  const target = last ? itemAt(last.parent.children, last.index) : root;
  const rebuild = (node: FreeNode, depth: number) => path.slice(0, depth).reduceRight<FreeNode>((child, { parent, index }) =>
    ({ ...parent, children: parent.children.map((old, at) => at === index ? child : old) }), node);
  if (onlyAnchor(target)) {
    for (const [depth, { parent, index }] of [...path.entries()].reverse()) {
      if (parent.dir === dir) return rebuild(splitTrack(parent, index, before, unit, share), depth);
      if (!onlyAnchor(parent)) break;
    }
    return rebuild(splitNode(target, unit, dir, before, share), path.length);
  }
  // Panels of one tab group have no side between them.
  if (target.type === 'group') return root;
  const held = target.children.flatMap((child, at) => ids.some(id => locate(child, id)) ? [at] : []);
  const [start, end] = [itemAt(held, 0), lastAt(held) + 1];
  if (target.dir === dir) return rebuild(splitTrack(target, before ? start : end - 1, before, unit, share), path.length);
  // Only the tracks of the anchor move aside.
  const part: FreeBranch = { ...target, sizes: target.sizes.slice(start, end), children: target.children.slice(start, end) };
  if (part.children.length === target.children.length) return rebuild(splitNode(target, unit, dir, before, share), path.length);
  return rebuild({ ...target, sizes: spliced(target.sizes, start, end - start, sumWeights(part.sizes)),
    children: spliced<FreeNode>(target.children, start, end - start, splitNode(part, unit, dir, before, share)) }, path.length);
}

function withTab(node: FreeNode, id: string, peer: string, after: boolean): FreeNode {
  if (node.type === 'branch') return { ...node, children: node.children.map(child => withTab(child, id, peer, after)) };
  const at = node.panels.indexOf(peer);
  return at < 0 ? node : { ...node, panels: spliced(node.panels, at + Number(after), 0, id) };
}

/** Give `id` in `into` the place it has in `from`: in its tab group, or on that side of the nearest track whose panels `into` holds. */
function copyPlace(into: FreeNode, from: FreeNode, id: string): FreeNode {
  const panels = locate(from, id)?.group.panels ?? [];
  const own = panels.indexOf(id);
  const there = new Set(panelOrder(into));
  const peer = panels.slice(0, own).filter(other => there.has(other)).at(-1) ?? panels.slice(own + 1).find(other => there.has(other));
  if (peer !== undefined) return withTab(into, id, peer, panels.indexOf(peer) < own);
  const unit: FreeGroup = { type: 'group', panels: [id], active: id };
  const seen = new Set(panelOrder(from).filter(other => there.has(other)));
  for (const { parent, index } of tracksTo(from, [id]).reverse()) {
    const nearest = [...parent.children.keys()].filter(at => at !== index).sort((left, right) => Math.abs(left - index) - Math.abs(right - index) || left - right);
    for (const at of nearest) {
      const anchor = new Set(panelOrder(itemAt(parent.children, at)).filter(other => there.has(other)));
      if (!anchor.size) continue;
      const weight = itemAt(parent.sizes, index);
      return putBeside(into, anchor, seen, unit, { dir: parent.dir, before: index < at, share: weight / (weight + itemAt(parent.sizes, at)) });
    }
  }
  return splitNode(into, unit, 'row', false, 0.5);
}

/** A Stack layout as one tree: its row list is the root column. */
const rootOf = (layout: Layout): FreeNode => layout.mode === 'fit' ? layout.root
  : { type: 'branch', dir: 'column', sizes: layout.rows.map(({ px }) => px ?? NEW_ROW_HEIGHT), children: layout.rows.map(({ node }) => node) };

/** `root` in the mode of `like`. A row takes the height of the row of `like` that has one of its panels. */
function layoutFrom(root: FreeNode, like: Layout): Layout {
  if (like.mode === 'fit') return { mode: 'fit', root };
  const heights = new Map(like.rows.flatMap(({ node, px }) => px === undefined ? [] : panelOrder(node).map(id => [id, px] as const)));
  return { mode: 'stack', rows: fitRows(root).map(({ node }) => {
    const px = panelOrder(node).map(id => heights.get(id)).find(height => height !== undefined);
    return px === undefined ? { node } : { node, px };
  }) };
}

/** `into` with the panels only `from` holds, each beside the neighbour it has there. */
export function withPlacesOf(into: Layout, from: Layout): Layout {
  const there = new Set(layoutPanelOrder(into));
  const missing = layoutPanelOrder(from).filter(id => !there.has(id));
  return missing.length ? layoutFrom(missing.reduce((root, id) => copyPlace(root, rootOf(from), id), rootOf(into)), into) : into;
}

/** `upper` above `lower`, each with its own sizes. */
function stacked(upper: Layout, lower: Layout): Layout {
  if (upper.mode === 'stack' && lower.mode === 'stack') return { mode: 'stack', rows: [...upper.rows, ...lower.rows] };
  const root = normalizeTree({ type: 'branch', dir: 'column', sizes: [FULL / 2, FULL / 2], children: [rootOf(upper), rootOf(lower)] });
  return root ? { mode: 'fit', root } : lower;
}

/** `whole` after its shown part became `view` from `was`, apart from the front tabs. `moved` are the panels whose place the user changed. */
export function carryView(whole: Layout, view: Layout, moved: readonly string[], state: WorkspaceState, spec: WorkspaceSpec, was = view): Layout {
  const shown = new Set(layoutPanelOrder(view));
  const known = new Set(layoutPanelOrder(whole));
  const placed = new Set([...moved, ...[...shown].filter(id => !known.has(id))]);
  const old = layoutPanelOrder(was);
  const absent = absenceIn(whole, shown, state, spec);
  // Panels were only put away or opened, so the screen was read from `whole` (`screenWith`). Only a first height may be new.
  if (!placed.size && (old.length !== shown.size || old.some(id => !shown.has(id)))) return withFirstHeights(whole, view, absent);
  if (!absent.ids.size) return view;
  /** `next` with the sizes of `view`, when it looks like `view` on screen. */
  const settled = (next: Layout, from?: Layout): Layout | undefined => {
    const gone = absenceIn(next, shown, state, spec);
    return sameSplits(without(next, gone), view) ? fitLayout(next, view, from, gone, spec) : undefined;
  };
  if ([...shown].every(id => known.has(id))) {
    const same = settled(whole, was);
    if (same) return same;
  }
  const rest = removePanels(whole, placed).layout;
  if (rest) {
    const root = layoutPanelOrder(view).filter(id => placed.has(id)).reduce((node, id) => copyPlace(node, rootOf(view), id), rootOf(rest));
    // With no panel in common neither says where the other goes.
    const joined = layoutPanelOrder(rest).some(id => shown.has(id)) ? layoutFrom(root, rest) : stacked(rest, view);
    const next = settled(joined);
    if (next) return next;
  }
  // The screen became another arrangement altogether. Without a fit even beside their old neighbours, the absent panels open at their declared place.
  return settled(withPlacesOf(view, whole)) ?? view;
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

/** Carry the change of the screen from `before` to `after` into the whole, and nothing else. `moved` are the panels whose place the user changed. */
export function carryWhole(before: WorkspaceState, after: WorkspaceState, spec: WorkspaceSpec, moved: readonly string[] = []): WorkspaceState {
  if (!spec.awayIds) return after;
  const whole = wholeOf(before);
  if (whole.mode !== after.layout.mode) return withWhole(after, after.layout);
  const next = carryFronts(carryView(whole, after.layout, moved, after, spec, before.layout), whole, before.layout, after.layout, moved);
  return withWhole(withHeights(after, next, spec), next);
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
