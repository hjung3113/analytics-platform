// The places of all panels of a workspace whose steps lack some of them (`awayIds`, #4493). `state.layout` is what is on screen;
// `state.wholeLayout` also holds the panels that are not: the step lacks them, or the user hid, floated or collapsed them.
// - A panel that leaves the screen changes nothing here, so it comes back as it was left.
// - A command that gives a panel a place runs here with the same target (`placeInWhole`), and the screen is this layout without the absent panels, at
//   the sizes the dock gave it on screen. A command that moves nothing on screen moves nothing here.
// - A command that moves a whole group moves the group as it is here: with its absent tabs, their order and its front tab. A command that names one
//   panel moves that panel. A tab placed after the last visible one goes right after it. A new outer track shares equally after a native drop.
// - Every other edit keeps the places. Its sizes, tab order and front tabs are carried in (`carryWhole`). What the screen did by itself (space lent, a
//   tab in front of an absent one) is no edit.
// - The screen is `whole` without the absent panels, except that the main result of a step may come to the front of its group there. For an absent front
//   tab the nearest visible one to its left in `whole` stands in, or else the nearest to its right (`without`). That is no choice of the user. A panel
//   nobody placed counts where the first command takes it in, so that command changes no front tab.
// - A panel on screen that `whole` does not hold is one nobody placed. It opens at its declared place at every visit, until the first command of the
//   user takes it in. It enters beside everything that its neighbour on screen stands for: the widest part of the whole that shows only that
//   neighbour there (`widestPart`), so it opens no split a person made. In Stack that part never goes past the row that holds the neighbour; in Fit
//   it may reach the whole width or height. A height mode the user returns to takes in its newer panels in the same way (`withPlacesOf`).
//   Where the neighbour's panels stand in several rows of a kept Stack arrangement, the panel opens beside the last of them, or the first when it
//   stood before them. Where another shown panel stands between them, it opens beside the smallest part that holds them all.
// - The whole keeps answers to preferences (`carryRaised`) and first measurements of unchanged waiting rows. A minimum-only raise or automatic
//   height stays on screen. A row has its limit here too.
import { itemAt, lastAt } from '../../itemAt';
import { activate, insert, insertDrop, removePanels, type Part, type Share, type Target } from '../../dock/engine/edit';
import { atLeast, divideSize, joinSizes, LIMIT, sameSize, sizeOf, type RowSize } from '../../dock/engine/rowLimit';
import { CAP, FULL, sumWeights } from '../../dock/engine/shares';
import { locate, locatePanel, nodeAt, panelOrder, readingOrder, type FreeBranch, type FreeGroup, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import { intentOf, layoutPanelOrder } from './layoutPanels';
import { lendsTo, lent, namesOf, takersOf, withNames, withoutNames, type Absence } from './lending';
import { mark } from './otherMode';
import { sameStructure } from './placement';
import { MAX_STORED_ROW_PX, NEW_ROW_HEIGHT, answerRow, drawnBefore, fitFromStack, keepRowPx, layoutRows, newlyAsked, predecessorOf, raiseRow, rowPreferred, samePanels, sharePanels, sharedDeclaration } from './rows';
import type { Ctx, WorkspaceSpec, WorkspaceState } from './types';

export const half: Share = { ofTarget: FULL / 2 };
type Ids = ReadonlySet<string>;

/**
 * Weights are integers, so the same shares at another scale differ by a rounding step or two of the coarser one. Below a tenth of `FULL` a step
 * no longer counts as rounding: with weights of 1 and 1 any resize would pass.
 */
function sameRatios(left: readonly number[], right: readonly number[], steps = 3): boolean {
  const [mine, theirs] = [sumWeights(left), sumWeights(right)];
  return left.every((size, index) => Math.abs(size / mine - itemAt(right, index) / theirs) < steps / Math.max(FULL / 10, Math.min(mine, theirs, FULL)));
}

export const wholeOf = (state: WorkspaceState): Layout => state.wholeLayout ?? state.layout;

function absenceIn(whole: Layout, shown: Ids, state: WorkspaceState, spec: WorkspaceSpec): Absence {
  const ids = new Set(layoutPanelOrder(whole).filter(id => !shown.has(id)));
  return { ids, namesOf: (id, parent) => lendsTo(state, spec, id, parent) };
}

/** `layout` without the absent panels, whose space goes to the panels that had it (`lending.ts`), and with a tab that stands in for an absent front one. */
export function without(layout: Layout, absent: Absence): Layout | null {
  if (!layoutPanelOrder(layout).some(id => absent.ids.has(id))) return layout;
  const full: Layout = layout.mode === 'fit' ? { mode: 'fit', root: lent(layout.root, absent) }
    : { mode: 'stack', rows: layout.rows.map(row => ({ ...row, node: lent(row.node, absent) as StackRow['node'] })) };
  return removePanels(full, absent.ids, undefined, { activeFallback: 'left' }).layout;
}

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
 * `state` with the front tabs its whole layout gives the screen. Only the main result of this step may stand in front instead. A group of only panels
 * nobody placed keeps its own: the whole says nothing about it, and `withPlacesOf` would give it its first tab.
 */
export function withOwnFronts(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  const { wholeLayout: whole } = state;
  if (!spec.awayIds || !whole) return state;
  const own = project(withPlacesOf(whole, state.layout), new Set(layoutPanelOrder(state.layout)), state, spec);
  const layout = own ? withFronts(state.layout, group => group.active === spec.primaryId || !group.panels.some(id => locatePanel(whole, id)) ? undefined
    : frontIn(own, group)) : state.layout;
  return layout === state.layout ? state : withWhole({ ...state, layout }, whole);
}

/**
 * `next` with the front tabs of `whole`, except where the command from `before` to `after` put another tab in front. It did not when the tab that was
 * in front only left the group: the one that stands in for it is no choice. A group that was moved arrives with its own front tab, whatever stood
 * in front of it on screen.
 */
function carryFronts(next: Layout, whole: Layout, before: Layout, after: Layout, { ids: moved, front: arrived }: Pick<Placement, 'ids' | 'front'>): Layout {
  return withFronts(next, group => {
    if (arrived !== undefined && group.panels.includes(arrived)) return arrived;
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
 * The sizes of `node` once its shown tracks weigh `weight`. What an absent track lends grows and shrinks with those that have it, each by its part, so
 * it is the same part of them as before. An absent track that lends to all keeps its ratio to the nearest shown one, so the panels of another step
 * scale together.
 */
function fitSizes(node: FreeBranch, tracks: readonly { index: number; weight: number }[], absent: Absence): number[] {
  const own = tracks.map(({ index }) => itemAt(node.sizes, index));
  const held = [...own];
  const loans = node.children.flatMap((_, index) => {
    if (tracks.some(track => track.index === index)) return [];
    const takers = takersOf(node, index, absent).map(taker => tracks.findIndex(track => track.index === taker));
    const size = itemAt(node.sizes, index);
    const all = sumWeights(takers.map(at => itemAt(own, at)));
    const parts = takers.map(at => ({ at, part: size * itemAt(own, at) / all }));
    for (const { at, part } of parts) held[at] = itemAt(held, at) + part;
    const nearest = tracks.reduce((best, track, at) => Math.abs(track.index - index) < Math.abs(itemAt(tracks, best).index - index) ? at : best, 0);
    return [{ index, parts: parts.length ? parts : [{ at: nearest, part: size }] }];
  });
  const wanted = tracks.map(({ weight }) => weight);
  if (sameRatios(held, wanted)) return node.sizes;
  const scales = held.map((size, at) => itemAt(wanted, at) / sumWeights(wanted) * sumWeights(held) / size);
  const sizes = [...node.sizes];
  tracks.forEach(({ index }, at) => { sizes[index] = itemAt(own, at) * itemAt(scales, at); });
  for (const { index, parts } of loans) sizes[index] = sumWeights(parts.map(({ at, part }) => part * itemAt(scales, at)));
  // Tracks that are a small part of `node` need finer weights to hold the shares they have on screen. Beside a track that was next to nothing the scale
  // has no bound, but all weights together are at most `CAP`.
  const factor = Math.min((CAP - sizes.length) / sumWeights(sizes), Math.max(1, FULL / sumWeights(held)));
  return sizes.map(size => Math.max(1, Math.round(size * factor)));
}

/** The whole layout and the screen before an event. */
type Held = { whole: Layout; screen: Layout };
export const heldBy = (state: WorkspaceState): Held => ({ whole: wholeOf(state), screen: state.layout });

/**
 * `whole` with the sizes and tab order of `view`, which has the same splits and groups. A row as tall as in `was` keeps its own height. A row that
 * was in the whole before the event (`held`), and whose rows on screen are all as they were, keeps its limit too.
 */
function fitLayout(whole: Layout, view: Layout, was: Layout | undefined, absent: Absence, spec: WorkspaceSpec, held?: Held, resized?: number): Layout {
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
    const first = from;
    const own = viewRows.slice(from, from + (split?.children.length ?? 1));
    from += own.length;
    const parts = split?.sizes ?? [1];
    const old = row.px === undefined ? undefined : divideSize(row, parts);
    // The first height a row gets is its own, also when it was measured. As the rows of a column on screen it gets none.
    // A row that took in a panel nobody placed is as high as its parts on screen are together.
    const gained = held && split && panelOrder(row.node).some(id => !layoutRows(held.whole).some(({ node }) => locate(node, id)));
    const unchanged = own.map(({ node, px }, at) => first + at !== resized && !gained && ((split || old) && wasRows.some(other => other.px === px && samePanels(other.node, node))
      || (old !== undefined && (px === itemAt(old, at).px || px === keepRowPx(itemAt(old, at).px ?? 0, node, spec)))));
    const kept = !unchanged.includes(false);
    // A row just made beside rows with a height has none yet. It counts as a new row, so the others keep theirs.
    const sizes = own.every(({ px }) => px === undefined) ? undefined : own.map((given, at): RowSize => {
      const mine = unchanged[at] ? old?.[at] : undefined;
      // Only an unknown area leaves a row without a height here, so the default height waits for its limit.
      // The same height on screen can have lost its limit to a drag, or be drawn lower than it was here.
      return mine && mine.px !== given.px ? mine : sizeOf(given.px === undefined ? answerRow(given, NEW_ROW_HEIGHT, { spec, viewport: null }) : given);
    });
    const heights = kept ? undefined : sizes?.map(({ px = 0 }) => px);
    const node = fitNode(row.node, split ? { ...split, sizes: heights ?? parts, children: own.map(({ node: child }) => child) } : itemAt(own, 0).node, absent) as StackRow['node'];
    // The rows of a column have one limit here: what they are drawn at together. While nothing about them changes it is not worked out again, or a
    // minimum would raise it at every command, and a limit that waits would hold all earlier ones.
    const untouched = held && own.every(shown => layoutRows(held.screen).some(other => samePanels(other.node, shown.node) && sameSize(other, shown)))
      ? layoutRows(held.whole).find(other => sameStructure(other.node, row.node)) : undefined;
    const same = kept && (!sizes || !old || (!split && sameSize(itemAt(sizes, 0), itemAt(old, 0))));
    const joined = same ? sizeOf(row) : sizes && (!kept || old) ? joinDrawn(own, sizes, spec) : {};
    const size = untouched && joined.px === untouched.px ? sizeOf(untouched) : joined;
    return node === row.node && sameSize(size, row) ? row : { node, ...size };
  });
  return rows.every((row, index) => row === whole.rows[index]) ? whole : { mode: 'stack', rows };
}

/**
 * The size of the row that `rows` with `sizes` are parts of. Its limit is what they are drawn at together on screen, also where one has a smaller share of
 * the row than it has there; a row that stands for it alone has the same.
 */
function joinDrawn(rows: readonly StackRow[], sizes: readonly RowSize[], spec: WorkspaceSpec): RowSize {
  if (sizes.length === 1) return itemAt(sizes, 0);
  const minimums = rows.map(({ node }) => keepRowPx(0, node, spec));
  const joined = joinSizes(rows, minimums);
  const px = Math.min(MAX_STORED_ROW_PX, joinSizes(sizes, minimums).px ?? 0);
  return typeof joined[LIMIT] === 'number' && joined[LIMIT] >= px ? { px } : { ...joined, px };
}

/**
 * `layout` as a stage left it, with the limits of `screen`: a row that stays there as high as it is does not change how it is drawn, and one that
 * becomes higher is not drawn lower, also when a panel came into it or left it.
 */
export const keepLimits = (layout: Layout, screen: Layout, ctx: Ctx): Layout => limitedAs(layout, screen, ctx, (row, size, raised) => row.px === size.px ? size : raised);

/** `layout` with the rows that are higher than in `before` drawn no lower than there. A number given now that is the same as before keeps its own limit. */
export const notLowered = (layout: Layout, before: Layout, ctx: Ctx): Layout => limitedAs(layout, before, ctx, (row, size, raised) => row.px === size.px ? row : raised);

function limitedAs(layout: Layout, screen: Layout, ctx: Ctx, limited: (row: StackRow, size: RowSize, raised: RowSize) => RowSize): Layout {
  if (layout.mode !== 'stack' || screen.mode !== 'stack' || layout === screen) return layout;
  const rows = layout.rows.map((row): StackRow => {
    const size = sizeOf(predecessorOf(row, layout.rows, screen.rows) ?? {});
    if (size.px === undefined || row.px === undefined || row.px < size.px) return row;
    const kept = limited(row, size, atLeast(row, drawnBefore(size, row, layout.rows, ctx)));
    return sameSize(kept, row) ? row : { node: row.node, ...sizeOf(kept) };
  });
  return rows.every((row, index) => row === layout.rows[index]) ? layout : { mode: 'stack', rows };
}
const sizeIn = (layout: Layout | null, node: FreeNode): RowSize =>
  sizeOf((layout?.mode === 'stack' && layout.rows.find(row => samePanels(row.node, node))) || {});

/** `whole` with the height a row has in `view` where it has none of its own. A row that stands in `view` as the rows of its column gets none. */
function withFirstHeights(whole: Layout, view: Layout, absent: Absence): Layout {
  if (whole.mode !== 'stack') return whole;
  const rows = whole.rows.map((row): StackRow => {
    const part = row.px === undefined ? shownPart(row.node, absent) : null;
    const size = part ? sizeIn(view, part) : {};
    return size.px === undefined ? row : { ...row, ...size };
  });
  return rows.every((row, index) => row === whole.rows[index]) ? whole : { mode: 'stack', rows };
}

/**
 * `state`, whose rows were just sized from `before`, with the answers to new preferences in the whole layout as well, also where a minimum had made the row
 * on screen tall enough already. A waiting row that gets its first measurement carries it to the same row of the whole. The row of the whole
 * is the one that holds panels of the raised row. A raised row of panels nobody placed has none there. When the row of the whole stands on screen as
 * the rows of a column, the others of that column keep their heights.
 */
export function carryRaised(before: WorkspaceState, state: WorkspaceState, ctx: Ctx, waiting: boolean | ((row: StackRow) => boolean) = false): WorkspaceState {
  const { spec } = ctx;
  const { layout, wholeLayout: whole } = state;
  if (!spec.awayIds || whole?.mode !== 'stack' || layout.mode !== 'stack' || before.layout.mode !== 'stack') return state;
  const { rows: earlier } = before.layout;
  const raised = layout.rows.flatMap((row, index): StackRow[] => {
    const old = itemAt(earlier, index);
    const shared = sharedDeclaration(row.node, spec.sharedRows)?.id;
    const sharedHeight = shared === undefined ? undefined : before.sharedRows?.[shared]?.height;
    const preferred = newlyAsked(before, row.node, spec);
    // A returning panel can already have answered its preference. Carry the answer before any temporary row minimum.
    const unsizedWhole = whole.rows.some(other => other.px === undefined && sharePanels(other.node, row.node));
    const exactUnsizedWhole = unsizedWhole && whole.rows.some(other => other.px === undefined && samePanels(other.node, row.node));
    const prior = unsizedWhole
      ? (old.px === undefined ? sharedHeight : old.px > keepRowPx(0, row.node, spec) ? old.px : undefined)
      : undefined;
    const answer = preferred !== undefined ? Math.max(prior ?? 0, preferred)
      : exactUnsizedWhole && row.px !== undefined && rowPreferred(row.node, spec) !== undefined
        ? (sharedHeight ?? rowPreferred(row.node, spec))
        : undefined;
    const asked = answer === undefined ? undefined : Math.min(answer, MAX_STORED_ROW_PX);
    return asked === undefined || (row.px ?? 0) < asked || newlyAsked(state, row.node, spec) !== undefined
      ? [] : [row.px === asked ? row : raiseRow(old, asked, earlier, ctx)];
  });
  const settled = waiting && ctx.viewport !== null ? layout.rows.filter((row, at) => {
    const old = earlier[at];
    const shared = sharedDeclaration(row.node, spec.sharedRows);
    return row.px !== undefined && old !== undefined && old.px === undefined && samePanels(row.node, old.node)
      && (typeof waiting !== 'function' || waiting(old)) && rowPreferred(row.node, spec) === undefined && (!shared || before.sharedRows?.[shared.id]?.height === undefined);
  }) : [];
  if (!raised.length && !settled.length) return state;
  const absent = absenceIn(whole, new Set(layoutPanelOrder(layout)), state, spec);
  /** The size of a row of the whole that has `size` and shows `part`. */
  const raisedSize = (part: FreeNode, size: RowSize): RowSize => {
    const answer = raised.find(({ node }) => panelOrder(node).some(id => locate(part, id)));
    if (answer?.px === undefined || answer.px <= (size.px ?? 0)) return size;
    return sizeOf(answer);
  };
  const rows = whole.rows.map((row): StackRow => {
    const measured = row.px === undefined && settled.find(({ node }) => samePanels(node, row.node));
    if (measured) return { node: row.node, ...sizeOf(measured) };
    const part = shownPart(row.node, absent);
    if (!part) return row;
    if (part.type === 'branch' && part.dir === 'column') {
      const old = divideSize(row, part.sizes);
      if (part.children.every((node, at) => raisedSize(node, itemAt(old, at)) === itemAt(old, at))) return row;
      const own = part.children.map((node, at): StackRow => ({ node: node as StackRow['node'], ...raisedSize(node, itemAt(old, at)) }));
      const fitted = itemAt(layoutRows(fitLayout({ mode: 'stack', rows: [row] }, { mode: 'stack', rows: own }, undefined, absent, spec)), 0);
      // The others keep the height they have here. The limit is what all of them are drawn at on screen.
      return { node: fitted.node, ...joinDrawn(own.map(share => layout.rows.find(({ node }) => sharePanels(node, share.node)) ?? share), own, spec) };
    }
    const size = raisedSize(part, row);
    return size === row ? row : { node: row.node, ...size };
  });
  return rows.every((row, index) => row === whole.rows[index]) ? state : { ...state, wholeLayout: { mode: 'stack', rows } };
}

/**
 * `state`, whose whole layout still has the heights from before the command, with the answers its rows gave on screen: a panel that a command opened
 * takes its row from the whole, and a preference declared while it had no row is answered there.
 */
export function carryOpened(before: WorkspaceState, state: WorkspaceState, ctx: Ctx): WorkspaceState {
  const { layout, wholeLayout: whole } = state;
  if (whole?.mode !== 'stack' || layout.mode !== 'stack') return state;
  const given = project(whole, new Set(layoutPanelOrder(layout)), state, ctx.spec);
  const rows = layout.rows.map(({ node }): StackRow => ({ node, ...sizeIn(given, node) }));
  const next = carryRaised({ ...before, layout: { mode: 'stack', rows } }, state, ctx);
  return next === state ? state : withWhole(next, wholeOf(next));
}

/**
 * A command that gives `ids` a place, as the person named it on screen. `front` is the tab in front of them when they are a group of the whole that moves
 * as one. `native` is a drop, after which the dock shares the split out equally.
 */
export type Placement = { ids: string[]; front?: string; target: Target; tabIndex?: number; native?: boolean };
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

/** `whole` after the command that gave panels a place on the screen `before`, and the panel that place is beside or with. */
function placeInWhole(whole: Layout, before: Layout, { ids, native, target, tabIndex }: Placement): { layout: Layout; beside?: string } {
  const moved = new Set(ids);
  const [rest, screen] = [whole, before].map(layout => removePanels(layout, moved).layout) as [Layout | null, Layout | null];
  if (!rest || !screen) return { layout: whole };
  const group: FreeGroup = { type: 'group', panels: ids, active: itemAt(ids, 0) };
  const number = 'rowAt' in target ? target.rowAt : 'below' in target ? target.below : 0;
  // A row past the last one on screen is the last, also when the panel leaves its row as several.
  const place = placeIn(rest, screen, { target: number >= layoutRows(before).length ? { rowAt: Infinity } : target, tabIndex });
  if (rest.mode === 'fit' || !('root' in place.target) || place.target.root === 'top' || place.target.root === 'bottom') {
    return { layout: insertAtPlace(whole, rest, group, place, native), ...('panelId' in place.target ? { beside: place.target.panelId } : {}) };
  }
  // In Stack the dock takes a side edge for that of the first row, so the rows above the first one on screen stay out of it.
  const first = rest.rows.findIndex(({ node }) => locate(node, itemAt(layoutPanelOrder(screen), 0)));
  const placed = insertAtPlace(whole, { mode: 'stack', rows: rest.rows.slice(first) }, group, place, native);
  return { layout: placed.mode === 'stack' ? { mode: 'stack', rows: [...rest.rows.slice(0, first), ...placed.rows] } : whole };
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
  /** Whether the tracks from the first to the last that hold the panels are not all of its tracks. When they are all, the part is the split itself. */
  const narrows = (part: FreeNode): part is FreeBranch => part.type === 'branch' && showsOthers(part)
    && !(holds(itemAt(part.children, 0)) && holds(lastAt(part.children)));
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
function withPlaceOf(rest: Layout, seen: Layout, id: string, separateRow: boolean): Layout {
  const unit: FreeGroup = { type: 'group', panels: [id], active: id };
  if (separateRow && rest.mode === 'stack' && seen.mode === 'stack') {
    const row = seen.rows.findIndex(({ node }) => samePanels(node, unit));
    if (row >= 0) {
      // A declared below panel arrived as its own row. Its neighbour may be only part of a row of the whole.
      const above = seen.rows[row - 1];
      const at = above ? locatePanel(rest, itemAt(panelOrder(above.node), 0))?.row ?? -1 : -1;
      return insert(rest, unit, { rowAt: at + 1 }, half).layout;
    }
  }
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
export function withPlacesOf(into: Layout, from: Layout, separateRow?: string): Layout {
  const there = new Set(layoutPanelOrder(into));
  const missing = layoutPanelOrder(from).filter(id => !there.has(id));
  return missing.reduce((rest, id, at) => {
    const seen = removePanels(from, new Set(missing.slice(at + 1))).layout;
    return seen ? withPlaceOf(rest, seen, id, id === separateRow) : rest;
  }, into);
}

type RowEdit = { resized?: number; hidingBelow?: string };

/** `whole` after its shown part became `view` from `was`, apart from the front tabs and the places a command gave. */
export function carryView(whole: Layout, view: Layout, state: WorkspaceState, spec: WorkspaceSpec, was = view, held: Held = { whole, screen: was }, edit: RowEdit = {}): Layout {
  const shown = new Set(layoutPanelOrder(view));
  const known = new Set(layoutPanelOrder(whole));
  const old = layoutPanelOrder(was);
  const absent = absenceIn(whole, shown, state, spec);
  const unplaced = [...shown].some(id => !known.has(id));
  // Panels were only put away or opened, so the screen was read from `whole` (`screenWith`). Only a first height may be new.
  if (!unplaced && (old.length !== shown.size || old.some(id => !shown.has(id)))) return withFirstHeights(whole, view, absent);
  // When the screen became another arrangement altogether, the absent panels open where they stand in the old one, or else at their declared place.
  const fitting = (each: Layout) => sameSplits(project(each, shown, state, spec), view) ? each : undefined;
  const next = fitting(unplaced ? withPlacesOf(whole, view, edit.hidingBelow) : whole) ?? fitting(withPlacesOf(view, whole));
  return next ? fitLayout(next, view, was, absenceIn(next, shown, state, spec), spec, held, edit.resized) : view;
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
 * gives the screen another arrangement than the dock did, `settle` gives the new rows there their first height. `held` is what stood
 * before the event, for one that changed the whole itself: only a row that is still the one of then can keep its limit.
 */
export function carryWhole(before: WorkspaceState, after: WorkspaceState, spec: WorkspaceSpec,
  placement?: Placement, settle = (state: WorkspaceState) => state, held = heldBy(before), edit?: RowEdit,
): WorkspaceState {
  if (!spec.awayIds) return after;
  const whole = wholeOf(before);
  if (whole.mode !== after.layout.mode) return withWhole(after, after.layout);
  const given = sameSplits(before.layout, after.layout, { ignoreTabOrder: false }) ? undefined : placement;
  const shown = new Set(layoutPanelOrder(after.layout));
  const placed = given && placeInWhole(whole, before.layout, given);
  // The command marked the panels on screen. The absent tabs of a group moved too, so all are marked here.
  let state = given && placed ? withNames(withoutNames(mark(after, given.ids, given.target), whole, given.ids), spec, placed.layout,
    { ...given, target: placed.beside }) : after;
  let next: Layout;
  // Without absent panels the screen is the whole.
  if (placed && layoutPanelOrder(whole).some(id => !shown.has(id))) {
    next = placed.layout;
    const gone = absenceIn(next, shown, state, spec);
    const seen = without(next, gone);
    if (sameSplits(seen, after.layout)) {
      // Only unchanged whole rows can use the old screen as evidence. A row that lost a track
      // must be fitted to the new screen, even when one of its visible parts kept its height.
      const was = before.layout.mode === 'stack' && next.mode === 'stack' ? {
        ...before.layout,
        rows: before.layout.rows.filter(({ node }) => layoutRows(whole).some(old =>
          sharePanels(old.node, node) && layoutRows(next).some(row => samePanels(row.node, old.node)))),
      } : undefined;
      next = fitLayout(next, after.layout, was, gone, spec, held);
    }
    else if (seen) {
      const layout = keepFronts(seen, after.layout);
      state = settle({ ...state, layout });
      if (state.layout !== layout) next = fitLayout(next, state.layout, layout, gone, spec, held);
    }
  } else next = carryView(whole, after.layout, state, spec, before.layout, held, edit);
  const fronted = carryFronts(next, whole, before.layout, state.layout, given ?? { ids: [] });
  return withWhole(withHeights(state, fronted, spec), fronted);
}

/** `state` with the height `whole` gives a row that has none on screen yet: beside an absent panel, a height for one row of a column is one for all. */
function withHeights(state: WorkspaceState, whole: Layout, spec: WorkspaceSpec): WorkspaceState {
  const { layout } = state;
  if (layout.mode !== 'stack' || layout === whole || layout.rows.every(({ px }) => px !== undefined)) return state;
  const given = project(whole, new Set(layoutPanelOrder(layout)), state, spec);
  const rows = layout.rows.map((row): StackRow => {
    const size = row.px === undefined ? sizeIn(given, row.node) : row;
    return size === row || size.px === undefined ? row : { ...row, ...size };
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
  const theirs = without(layout, { ids: unplaced, namesOf: (id, parent) => namesOf(state, spec, id, parent) });
  if (!mine || !theirs) return mine === theirs;
  if (!sameSplits(mine, theirs)) return false;
  const nodes = nodesOf(theirs);
  if (!nodesOf(mine).every((node, index) => sameShares(node, itemAt(nodes, index)))) return false;
  if (mine.mode === 'fit' || theirs.mode === 'fit') return true;
  // One pixel is the rounding of a row shared out over the column it was.
  return mine.rows.every(({ px }, index) => px === undefined || px <= (itemAt(theirs.rows, index).px ?? Infinity) + 1);
}
