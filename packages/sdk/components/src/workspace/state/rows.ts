import { asDrawn, heightAt, isWaiting, LIMIT, resolveLimit, sizeOf, type DrawnPx, type RowSize, type StoredPx } from '../../dock/engine/rowLimit';
import { roundProduct, sumWeights } from '../../dock/engine/shares';
import { normalizeTree } from '../../dock/engine/normalize';
import { isColumn, isStackRowNode, panelOrder, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import { roundDockInput } from '../../dock/schema';
import { removePanels, type Slot } from '../../dock/engine/edit';
import { layoutPanelOrder } from './layoutPanels';
import { sameStructure } from './placement';
import { presetOf, presetRoot } from './preset';
import type { Ctx, DrawnLayout, DrawnRow, RowHeightOrigin, RowPlacement, SharedRow, Viewport, WorkspaceSpec, WorkspaceState } from './types';

import { DOCK_GAP } from '../../dock/layoutGeometry';
import { NEW_ROW_HEIGHT, ROW_MIN_HEIGHT, validPreferred } from '../../dock/workspaceGeometry';

export { NEW_ROW_HEIGHT, ROW_MIN_HEIGHT };
// Well above normal viewport heights and below unusable scroll extents.
// The stored format must also read heights without the originating menu spec.
export const MAX_STORED_ROW_PX = 1_000_000;

export function fitRows(root: FreeNode): StackRow[] {
  const nodes = isColumn(root) ? root.children : [root];
  return nodes.flatMap((node) => isStackRowNode(node) ? [{ node }] : []);
}

/** Fit proportions can seed a stack only when every track has a destination row. */
export function enteringStackWeights(layout: Layout, source: FreeNode): number[] | undefined {
  if (layout.mode !== 'stack') return undefined;
  const weights = isColumn(source) ? source.sizes : undefined;
  return weights?.length === layout.rows.length ? weights : undefined;
}

/** Shares of the stored preset when `state.layout` still matches its row structure. */
export function presetEnteringWeights(state: WorkspaceState, spec: WorkspaceSpec): number[] | undefined {
  if (state.layout.mode !== 'stack') return undefined;
  const root = presetRoot(presetOf(spec, state.preset), layoutPanelOrder(state.layout), spec.primaryId);
  const presetRows = fitRows(root);
  if (state.layout.rows.length !== presetRows.length) return undefined;
  const placed = new Set(panelOrder(root));
  if (!state.layout.rows.every((row, index) => {
    const target = presetRows[index];
    const projected = target ? normalizeTree(row.node, placed) : null;
    return target !== undefined && projected !== null && sameStructure(projected, target.node, { ignoreTabOrder: true });
  })) return undefined;
  return enteringStackWeights(state.layout, root);
}

export function layoutRows(layout: Layout): StackRow[];
export function layoutRows(layout: DrawnLayout): DrawnRow[];
export function layoutRows(layout: Layout | DrawnLayout): (StackRow | DrawnRow)[] {
  return layout.mode === 'stack' ? layout.rows : fitRows(layout.root);
}

export function rowMemberIds(node: FreeNode, arrivingTabs?: ReadonlySet<string>): string[] {
  const children = node.type === 'branch' && node.dir === 'row' ? node.children : [node];
  if (!arrivingTabs?.size) return children.every(child => child.type === 'group' && child.panels.length === 1) ? panelOrder(node) : [];
  const groups = children.map(child => child.type === 'group' ? child.panels.filter(id => !arrivingTabs.has(id)) : []);
  return groups.every(ids => ids.length === 1) ? groups.flat() : [];
}

function sharedRowMembers(node: FreeNode, declaration: SharedRow, arrivingTabs?: ReadonlySet<string>): string[] {
  if (declaration.as === 'tabs') {
    if (node.type !== 'group') return [];
    return arrivingTabs?.size ? node.panels.filter(id => !arrivingTabs.has(id)) : node.panels;
  }
  return rowMemberIds(node, arrivingTabs);
}

export function sharedDeclaration(node: FreeNode, declarations: readonly SharedRow[] = []): SharedRow | undefined {
  return declarations.find(declaration => {
    const members = sharedRowMembers(node, declaration);
    return members.length > 0 && members.every(id => declaration.panels.includes(id));
  });
}

/** One member per track holding a declared panel or a panel split from it. */
function sharedTracks(node: FreeNode, declaration: SharedRow, placement: RowPlacement,
  opening?: { catalog: ReadonlySet<string>; recorded: ReadonlySet<string> },
) {
  const tracks = (node.type === 'branch' && node.dir === 'row' ? node.children : [node]).map(panelOrder);
  const panels = tracks.flat();
  // Both declared members and split hints draw from the same eligible panels.
  const ids = opening ? panels.filter(id => opening.catalog.has(id) || opening.recorded.has(id)) : panels;
  const held = new Set(ids.filter(id => declaration.panels.includes(id) || opening?.recorded.has(id)));
  // Each pass adds the panels split from those already found.
  for (let size = 0; size !== held.size;) {
    size = held.size;
    for (const id of ids) {
      const split = placement.panelSplits?.[id];
      if (split && 'before' in split && held.has(split.before)) held.add(id);
    }
  }
  const own = tracks.filter(track => track.some(id => held.has(id)));
  return { tracks, own, held, complete: own.length === tracks.length };
}

export function clampRow(px: StoredPx, node: FreeNode, ctx: Ctx): number {
  return keepRowPx(Math.min(px, ctx.viewport?.visible ?? Infinity), node, ctx.spec);
}

export function keepRowPx(px: StoredPx, node: FreeNode, spec: WorkspaceSpec): number {
  return Math.max(rowMinimum(node, spec), Math.min(px, MAX_STORED_ROW_PX));
}

/**
 * `row` with a height nobody dragged: a preference, a remembered or stored height, the height of a new row, a minimum, a share of the fit height. It keeps
 * the height as it was given and is drawn no higher than the area visible now, or than it was drawn before. An unknown area is waited for
 * (`resolveRowLimits`).
 */
export function answerRow(row: StackRow, px: StoredPx, { viewport }: Ctx, least = 0): StackRow {
  return row.px === px ? row : answered(row, px, viewport?.visible, least);
}

/** `row`, one of `rows`, with an answer that may raise it. A row that comes back from a record to the height it already has on screen keeps its limit. */
export function raiseRow(row: StackRow, px: StoredPx, rows: readonly StackRow[], ctx: Ctx): StackRow {
  if (row.px === undefined || px <= row.px) return answerRow(row, px, ctx);
  const screen = ctx.before?.layout;
  const [seen, ...others] = screen?.mode === 'stack' ? screen.rows.filter(({ node }) => sharePanels(node, row.node)) : [];
  if (seen?.px !== px || others.length || isDivided(seen.node, rows)) return answerRow(row, px, ctx, drawnBefore(row, row, rows, ctx));
  return { node: row.node, ...sizeOf(seen) };
}

/** Whether what is left of `node` in `rows` is a column, so that it stands there as the rows of that column. */
function isDivided(node: FreeNode, rows: readonly StackRow[]): boolean {
  const left = new Set(rows.flatMap(row => panelOrder(row.node)));
  const rest = removePanels({ mode: 'fit', root: node }, new Set(panelOrder(node).filter(id => !left.has(id)))).layout;
  return rest?.mode === 'fit' && isColumn(rest.root);
}

/**
 * The height the person saw for `row`, one of `rows`, when it had `size`. This is the floor of every raise, on screen and in the whole layout. A limit
 * that waits counts for as much as it is certain to be.
 */
export const drawnBefore = (size: RowSize, row: StackRow, rows: readonly StackRow[], ctx: Ctx): DrawnPx =>
  asDrawn(Math.max(minimumBefore(row, rows, ctx), heightAt(size, ctx.viewport?.visible ?? 0)));

/**
 * The minimum of what `row` was on the screen before: of its own row, or of the part of a row that it shows now. A panel that came since adds none, and
 * one that the command moved only where its row went with it.
 */
function minimumBefore(row: StackRow, rows: readonly StackRow[], { before }: Ctx): number {
  if (!before) return ROW_MIN_HEIGHT;
  const ids = panelOrder(row.node);
  const moved = new Set(before.moved?.ids);
  const cameAlong = before.moved?.withRow && ids.every(id => moved.has(id));
  const screen = cameAlong ? before.layout : removePanels(before.layout, moved).layout;
  if (screen?.mode !== 'stack') return ROW_MIN_HEIGHT;
  const own = predecessorOf(row, rows, screen.rows)?.node;
  const parts = own ? [own] : screen.rows.flatMap(({ node }) => {
    const gone = new Set(panelOrder(node).filter(id => !ids.includes(id)));
    const part = removePanels({ mode: 'fit', root: node }, gone).layout;
    return part?.mode === 'fit' ? [part.root] : [];
  });
  return Math.max(ROW_MIN_HEIGHT, ...parts.map(node => leastOf(node, before.rowMinimum)));
}

export const samePanels = (left: FreeNode, right: FreeNode): boolean => {
  const [mine, theirs] = [panelOrder(left), panelOrder(right)];
  return mine.length === theirs.length && mine.every(id => theirs.includes(id));
};
export const sharePanels = (left: FreeNode, right: FreeNode): boolean => panelOrder(left).some(id => panelOrder(right).includes(id));

/** The row of `before` that `row`, one of `rows`, goes on: with the same panels, or the only one it shares panels with when no other row does. */
export function predecessorOf(row: StackRow, rows: readonly StackRow[], before: readonly StackRow[]): StackRow | undefined {
  const [near, ...others] = before.filter(({ node }) => sharePanels(node, row.node));
  if (!near || others.length) return undefined;
  return samePanels(near.node, row.node) || rows.every(other => other === row || !sharePanels(other.node, near.node)) ? near : undefined;
}

function answered<T extends RowSize>({ [LIMIT]: _before, ...row }: T, px: StoredPx, visible: number | undefined, least: number): T {
  const limit = visible === undefined ? { least, of: 'area' as const } : Math.max(visible, least);
  return (typeof limit === 'number' && px <= limit ? { ...row, px } : { ...row, px, [LIMIT]: limit }) as T;
}

/** The height `row` is drawn at while `visible` px of it can be seen; a limit that waits follows them. */
export function drawnPx(row: StackRow, spec: WorkspaceSpec, visible: number): DrawnPx | undefined {
  return row.px === undefined ? undefined : asDrawn(Math.max(rowMinimum(row.node, spec), heightAt(row, visible)));
}

/** `rows` at the heights they are drawn at. */
export function drawnRows(rows: readonly StackRow[], spec: WorkspaceSpec, visible = Infinity): DrawnRow[] {
  return rows.map(row => {
    const px = drawnPx(row, spec, visible);
    return px === undefined ? { node: row.node } : { node: row.node, px };
  });
}

const rowMinimum = (node: FreeNode, spec: WorkspaceSpec): number => leastOf(node, spec.rowMinimum);
const leastOf = (node: FreeNode, minimum: WorkspaceSpec['rowMinimum']): number =>
  Math.min(MAX_STORED_ROW_PX, Math.max(ROW_MIN_HEIGHT, roundDockInput(minimum?.(node) ?? ROW_MIN_HEIGHT)));

export function rowPreferred(node: FreeNode, spec: WorkspaceSpec): StoredPx | undefined {
  const preferred = spec.rowPreferred?.(node);
  return validPreferred(preferred) ? roundDockInput(preferred) : undefined;
}

/** Automatic is derived from current layout and declarations (D1). A stored height is user or lineage state. */
export function automaticRows(state: WorkspaceState, spec: WorkspaceSpec): boolean {
  if (state.layout.mode !== 'stack') return false;
  const [first, companion, ...rest] = state.layout.rows;
  if (!first || rest.length || first.px !== undefined || rowPreferred(first.node, spec) !== undefined) return false;
  if (!companion) return true;
  if (companion.px !== undefined) return false;
  const shared = spec.sharedRows?.find(declaration => {
    const members = sharedRowMembers(companion.node, declaration);
    return members.length > 0 && members.every((id) => {
      if (declaration.panels.includes(id)) return true;
      const split = spec.panelSplits?.[id];
      return split && 'before' in split && declaration.panels.includes(split.before);
    });
  });
  if (shared) return state.sharedRows?.[shared.id]?.height === undefined;
  const [id, ...others] = rowMemberIds(companion.node);
  return id !== undefined && others.length === 0 && (spec.below?.includes(id) ?? false);
}

export function layoutWithRowPx(state: WorkspaceState, ctx: Ctx): Layout {
  const { spec, viewport } = ctx;
  const { layout } = state;
  if (layout.mode !== 'stack' || viewport === null) return layout;
  const [first, companion] = layout.rows;
  if (!first || !automaticRows(state, spec)) return allocateStackRows(state, ctx, { waiting: true }).layout;
  const entire = clampRow(viewport.oneRow, first.node, ctx);
  if (!companion) return { mode: 'stack', rows: [answerRow(first, entire, ctx)] };
  const top = Math.ceil((entire - DOCK_GAP) / 2);
  const bottom = entire - DOCK_GAP - top;
  const fits = top >= rowMinimum(first.node, spec) && bottom >= rowMinimum(companion.node, spec);
  return { mode: 'stack', rows: [
    answerRow(first, fits ? top : entire, ctx),
    answerRow(companion, fits ? bottom : clampRow(rowPreferred(companion.node, spec) ?? NEW_ROW_HEIGHT, companion.node, ctx), ctx),
  ] };
}

type StackLayout = Extract<Layout, { mode: 'stack' }>;

/** `state` with `update` applied to the size of every row it holds, on screen or not, and of every row a panel left. */
function mapRowSizes(state: WorkspaceState, update: <T extends RowSize>(row: T) => T): WorkspaceState {
  const layoutOf = <L extends Layout | undefined>(layout: L): L => {
    if (layout?.mode !== 'stack') return layout;
    const rows = layout.rows.map(row => update(row));
    return rows.every((row, index) => row === layout.rows[index]) ? layout : { ...layout, rows };
  };
  const slotOf = <S extends Slot | undefined>(slot: S): S => {
    if (!slot?.share || 'w' in slot.share) return slot;
    const share = update(slot.share);
    return share === slot.share ? slot : { ...slot, share };
  };
  const { panels, memory, wholeLayout, hiddenLayout, otherMode } = state;
  let next = state;
  const set = (part: Partial<WorkspaceState>) => { next = { ...next, ...part }; };
  const layout = layoutOf(state.layout);
  if (layout !== state.layout) set({ layout });
  const whole = layoutOf(wholeLayout);
  if (whole !== wholeLayout) set({ wholeLayout: whole });
  const base = layoutOf(hiddenLayout?.base);
  if (hiddenLayout && base && base !== hiddenLayout.base) set({ hiddenLayout: { ...hiddenLayout, base } });
  const kept = layoutOf(otherMode?.layout);
  if (otherMode && kept && kept !== otherMode.layout) set({ otherMode: { ...otherMode, layout: kept } });
  const intents = Object.entries(panels ?? {}).map(([id, intent]) => {
    const slot = slotOf(intent.slot);
    return [id, slot === intent.slot ? intent : { ...intent, slot }] as const;
  });
  if (intents.some(([id, intent]) => intent !== panels?.[id])) set({ panels: Object.fromEntries(intents) });
  const departures = memory?.departures?.map(record => {
    const slot = slotOf(record.slot);
    return slot === record.slot ? record : { ...record, slot };
  });
  if (departures?.some((record, index) => record !== memory?.departures?.[index])) set({ memory: { ...memory, departures } });
  return next;
}

const openRow = <T extends RowSize>(row: T, { viewport }: Ctx): T =>
  row.px === undefined || (viewport && row.px <= viewport.visible && row[LIMIT] === undefined) ? row : answered(row, row.px, viewport?.visible, 0);

/** Every height of an opened state is an answer again, given at this opening. */
export const limitOpenedRows = (state: WorkspaceState, ctx: Ctx): WorkspaceState => mapRowSizes(state, row => openRow(row, ctx));

/** `layout` as it is stored: without the limits, for a copy that is never drawn. */
export const storedRows = (layout: Layout): Layout =>
  layout.mode === 'stack' ? { ...layout, rows: layout.rows.map(({ [LIMIT]: _limit, ...row }) => row) } : layout;

/** A Stack layout that was kept while the workspace was in Fit comes back as at an opening. */
export const reopenRows = (layout: Layout, ctx: Ctx): Layout =>
  layout.mode === 'stack' ? { ...layout, rows: layout.rows.map(row => openRow(row, ctx)) } : layout;

/** The first area the workspace sees ends every wait. This is the only place that does, and it changes no height. */
export const resolveRowLimits = (state: WorkspaceState, { visible }: Viewport): WorkspaceState => mapRowSizes(state, row => resolveLimit(row, visible));

/** Whether `state` has something that waits for the area: a limit, or a row without a height that is not an automatic one. */
export function awaitsViewport(state: WorkspaceState, spec: WorkspaceSpec): boolean {
  if (state.layout.mode === 'stack' && state.layout.rows.some(({ px }) => px === undefined) && !automaticRows(state, spec)) return true;
  let waits = false;
  mapRowSizes(state, row => { waits ||= isWaiting(row); return row; });
  return waits;
}

/** The rows as drawn while `visible` px can be seen. */
export function layoutForDisplay(state: WorkspaceState, ctx: Ctx, visible: number): DrawnLayout {
  const layout = automaticRows(state, ctx.spec) ? layoutWithRowPx(state, ctx) : state.layout;
  return layout.mode === 'stack' ? { mode: 'stack', rows: drawnRows(layout.rows, ctx.spec, visible) } : layout;
}

/** Preserve the visible automatic geometry when a first-row preference ends it during an edit. */
export function carryAutomaticRows(state: WorkspaceState, next: Layout, ctx: Ctx): Layout {
  const { layout } = state;
  if (layout === next || layout.mode !== 'stack' || next.mode !== 'stack' || !ctx.viewport) return next;
  const first = layout.rows[0];
  const { rowPreferred: preferred } = ctx.spec;
  if (!first || !preferred || !validPreferred(preferred(first.node))) return next;
  const spec = { ...ctx.spec, rowPreferred: (node: FreeNode) => node === first.node ? undefined : preferred(node) };
  if (!automaticRows(state, spec)) return next;
  return carryRows(layoutWithRowPx(state, { ...ctx, spec }), next, ctx.spec);
}

const answeredHeight = ({ preferredSeen }: WorkspaceState, id: string): number | undefined =>
  preferredSeen && Object.hasOwn(preferredSeen, id) ? preferredSeen[id] : undefined;

/** Whether the panel declares a height that no row has answered yet: a first one, or a higher one than before. */
function asksAnew(state: WorkspaceState, spec: WorkspaceSpec, id: string): boolean {
  const declaration = spec.preferredHeights?.get(id);
  return validPreferred(declaration) && declaration > (answeredHeight(state, id) ?? 0);
}

/** The height that a preference no row has answered yet asks of the row, or `undefined`. */
export function newlyAsked(state: WorkspaceState, node: FreeNode, spec: WorkspaceSpec): number | undefined {
  const asked = rowPreferred(node, spec);
  const ids = panelOrder(node);
  return asked === undefined || !ids.some(id => asksAnew(state, spec, id)) || ids.some(id => spec.preserveStackRowHeight?.has(id))
    ? undefined : Math.min(asked, MAX_STORED_ROW_PX);
}

/** Whether `layout` has a row with panels of `node` that is lower than `px`, or has no height yet. */
const holdsLower = (layout: Layout, node: FreeNode, px: number): boolean => layout.mode === 'stack'
  && layout.rows.some(row => (row.px ?? 0) < px && panelOrder(row.node).some(id => panelOrder(node).includes(id)));

/**
 * Gives rows their heights and answers preferences. With `waiting`, unsized rows can still take their preset share;
 * new rows take a height immediately, even when they have no fit height.
 * An `entry` still being staged takes its heights afterwards, and a `stored` state read without an area is answered at its opening (`opened`).
 */
export function allocateStackRows(
  state: WorkspaceState,
  ctx: Ctx,
  { entering, origin = 'live', waiting = false, arrivingTabs, restoring }: {
    entering?: readonly number[];
    origin?: RowHeightOrigin;
    waiting?: boolean | ((row: StackRow) => boolean);
    arrivingTabs?: ReadonlySet<string>;
    restoring?: ReadonlyMap<StackRow, StoredPx>;
  } = {},
): WorkspaceState {
  const { layout } = state;
  if (layout.mode !== 'stack') return state;
  const { spec, viewport } = ctx;
  const fit = viewport?.fitBaseline ?? ctx.lastFit;
  const answers = viewport !== null || origin === 'live' || origin === 'opened';
  const automatic = automaticRows(state, spec);
  const waitsForShare = typeof waiting === 'function' ? waiting : () => waiting;
  const weights = entering ?? (!automatic && layout.rows.some(row => row.px === undefined && waitsForShare(row)) ? presetEnteringWeights(state, spec) : undefined);
  const extent = Math.max(fit ?? 0, layout.rows.length * NEW_ROW_HEIGHT);
  const allocations = weights && fit !== undefined ? weights.map(weight => roundProduct(extent, weight, sumWeights(weights))) : [];
  const unmeasured = viewport === null && fit === undefined;
  let next = state;
  let sharedRows = state.sharedRows;
  const answersOf = new Map<string, number>();
  const rows = layout.rows.map((row, index) => {
    const shared = sharedDeclaration(row.node, spec.sharedRows)?.id;
    // Initial sizing uses the shared declaration's layout, allowing the tabs
    // appended during this stage. Standing tracks are compared separately.
    const remembering = spec.sharedRows?.find(declaration =>
      sharedRowMembers(row.node, declaration, arrivingTabs).length > 0
      && sharedTracks(row.node, declaration, spec).complete
    )?.id;
    const sharedHeight = restoring?.get(row) ?? (remembering === undefined ? undefined : state.sharedRows?.[remembering]?.height);
    const asked = rowPreferred(row.node, spec);
    let height = row.px;
    if (height === undefined) {
      if ((origin === 'stored' || origin === 'opened') && sharedHeight !== undefined) height = sharedHeight;
      else if (!answers || automatic) return row;
      else {
        const waits = weights !== undefined && waitsForShare(row);
        height = sharedHeight ?? asked ?? (entering || waits ? allocations[index] : undefined) ?? (unmeasured && waits ? undefined : NEW_ROW_HEIGHT);
      }
      if (height === undefined) return row;
    }

    height = keepRowPx(height, row.node, spec);
    const raised = answers ? newlyAsked(state, row.node, spec) : undefined;
    if (raised !== undefined) {
      // The saved layout predates this answer, which a minimum can hide on screen.
      if (next.hiddenLayout && (raised > height || holdsLower(next.hiddenLayout.base, row.node, raised))) {
        const { hiddenLayout: _record, ...rest } = next;
        next = rest;
      }
      height = Math.max(height, raised);
      // The preference is answered once, so the memory holds the answer too, also when the row was already tall enough.
      // Of two rows that share it, the higher answer stays.
      const remembered = shared === undefined ? undefined : sharedRows?.[shared]?.height;
      if (shared !== undefined && remembered !== undefined) {
        const highest = Math.max(raised, answersOf.get(shared) ?? 0);
        answersOf.set(shared, highest);
        if (raised === height && remembered === sharedHeight ? highest !== remembered : raised > remembered) {
          sharedRows = { ...sharedRows, [shared]: { ...sharedRows?.[shared], height: highest } };
        }
      }
    }
    return raiseRow(row, height, layout.rows, ctx);
  });
  const rowsChanged = !rows.every((row, index) => row === layout.rows[index]);
  const nextLayout: Layout = rowsChanged ? { mode: 'stack', rows } : layout;
  const sized = nextLayout === layout && sharedRows === state.sharedRows
    ? next : { ...next, layout: nextLayout, ...(sharedRows ? { sharedRows } : {}) };
  return answers ? withDeclaredPreferencesSeen(sized, spec) : sized;
}

/**
 * Record the declarations that a row now answers, and the end of those withdrawn, while retaining entries for panels outside the catalog. A panel without
 * a sized row (including automatic or waiting rows without `px`) has its answer still to come, also while the undo record of its hide holds one: the
 * record can end before the panel returns.
 */
export function withDeclaredPreferencesSeen(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  const previous = state.preferredSeen;
  const seen = new Map(Object.entries(previous ?? {}));
  const held = new Set(
    state.layout.mode === 'stack'
      ? state.layout.rows.flatMap(({ node, px }) => px === undefined ? [] : panelOrder(node))
      : [],
  );
  for (const id of spec.panelIds) {
    const asked = spec.preferredHeights?.get(id);
    if (!validPreferred(asked)) seen.delete(id);
    else if (held.has(id)) seen.set(id, roundDockInput(asked));
  }
  if (seen.size === Object.keys(previous ?? {}).length && [...seen].every(([id, px]) => previous?.[id] === px)) return state;
  const { preferredSeen: _previous, ...base } = state;
  return seen.size ? { ...base, preferredSeen: Object.fromEntries(seen) } : base;
}

/** Restore the remembered height of each shared row whose own members changed. */
export function restoreSharedRowHeights(layout: Layout, state: WorkspaceState, ctx: Ctx,
  reserved: ReadonlySet<string>, restored: ReadonlySet<string>, whole: Layout | null, origin: RowHeightOrigin,
): { layout: Layout; heights: ReadonlyMap<StackRow, StoredPx> } {
  const { spec, before } = ctx;
  const previous = before?.rowPlacement ? before.layout : state.layout;
  const heights = new Map<StackRow, StoredPx>();
  if (layout.mode !== 'stack' || previous.mode !== 'stack' || !state.sharedRows) return { layout, heights };
  const previousPlacement = before?.rowPlacement ?? spec;
  const catalog = !before?.rowPlacement && (origin === 'stored' || origin === 'opened') ? new Set(spec.panelIds) : undefined;
  const memberships = (spec.sharedRows ?? []).map(declaration => {
    const saved = state.sharedRows?.[declaration.id];
    const prior = previousPlacement.sharedRows?.find(({ id }) => id === declaration.id);
    // Width memory identifies a track once sized as a shared member. A manual
    // placement can put an old member in a different row.
    const opening = catalog && { catalog, recorded: new Set(Object.keys(saved?.widths ?? {}).filter(id =>
      !catalog.has(id) && !state.memory?.marked?.includes(id))) };
    return {
      height: saved?.height,
      old: prior && saved?.height !== undefined ? previous.rows.map(({ node }) => sharedTracks(node, prior, previousPlacement, opening)) : [],
      current: layout.rows.map(({ node }) => sharedTracks(node, declaration, spec)),
    };
  });
  const overlaps = (left: string[], right: string[]) => left.some(id => right.includes(id));
  // A tab can change whether a track is declared without moving the track.
  const retained = (from: ReturnType<typeof sharedTracks>, to: ReturnType<typeof sharedTracks>) => from.own.every(track => {
    const [other, ...split] = to.tracks.filter(candidate => overlaps(track, candidate));
    return other !== undefined && !split.length && from.tracks.filter(candidate => overlaps(candidate, other)).length === 1;
  });
  const rows = layout.rows.map((row, index) => {
    if (row.px === undefined) return row;
    const membership = memberships.find(({ current }) => current[index]?.complete);
    const current = membership?.current[index];
    if (membership?.height === undefined || !current) return row;
    const { own } = current;
    const held = [...current.held];
    if (held.some(id => reserved.has(id)) || held.every(id => restored.has(id))) return row;
    // A placed step row is restored from the whole layout, including the height and limit of a drag.
    if (whole?.mode === 'stack' && whole.rows.some(other => other.px !== undefined && sharePanels(other.node, row.node))) return row;
    if (membership.old.some(old => retained(old, current) && retained(current, old))) return row;
    // The declaration has one saved height. With several standing rows, it cannot tell which row supplied that height.
    const ids = own.flat();
    const stands = membership.old.some(old => old.own.some(track => overlaps(track, ids)));
    const otherStands = membership.current.some((tracks, at) => at !== index && tracks.complete);
    if (stands && otherStands) return row;
    const unsized = { node: row.node };
    heights.set(unsized, membership.height);
    return unsized;
  });
  return { layout: heights.size ? { mode: 'stack', rows } : layout, heights };
}

export function applyRowMinimums(state: WorkspaceState, ctx: Ctx): WorkspaceState {
  if (state.layout.mode !== 'stack') return state;
  const before = state.layout.rows;
  const rows = before.map((row) => row.px === undefined ? row : raiseRow(row, keepRowPx(row.px, row.node, ctx.spec), before, ctx));
  return rows.every((row, index) => row === before[index]) ? state : { ...state, layout: { mode: 'stack', rows } };
}

/** Highest overlap wins after exact membership, so a new split cannot steal another row's height. */
function assignRows(before: StackLayout, after: StackLayout, spec: WorkspaceSpec, created: string | undefined): (number | undefined)[] {
  const residents = before.rows.map(({ node }) => new Set(panelOrder(node)));
  const members = after.rows.map(({ node }) => panelOrder(node));
  const taken = new Set<number>();
  const donors = after.rows.map((): number | undefined => undefined);
  const isCreated = (ids: string[]) => ids.length === 1 && ids[0] === created;
  const give = (next: number, old: number) => {
    taken.add(old);
    donors[next] = old;
  };
  const eligible = (old: number) => !taken.has(old) && before.rows[old]?.px !== undefined;

  for (const [index, ids] of members.entries()) {
    if (!ids.length || isCreated(ids)) continue;
    const exact = residents.findIndex((previous, old) => eligible(old) && previous.size === ids.length && ids.every(id => previous.has(id)));
    if (exact >= 0) give(index, exact);
  }
  // Stable sort keeps the original row order when score and destination tie.
  const candidates = after.rows.flatMap((row, index) => {
    const ids = members[index];
    // An exact predecessor owns the row even if it has no height to give.
    if (!ids || isCreated(ids) || donors[index] !== undefined || residents.some(previous => previous.size === ids.length && ids.every(id => previous.has(id)))) return [];
    const shared = sharedDeclaration(row.node, spec.sharedRows)?.id;
    return before.rows.flatMap((previous, old) => {
      const resident = residents[old];
      if (!resident || !eligible(old)) return [];
      const common = ids.reduce((sum, id) => sum + Number(resident.has(id)), 0);
      const sameShared = shared !== undefined && sharedDeclaration(previous.node, spec.sharedRows)?.id === shared;
      return common || sameShared ? [{ index, old, score: 2 * common + Number(sameShared) }] : [];
    });
  }).sort((left, right) => right.score - left.score || left.index - right.index);
  for (const { index, old } of candidates) {
    if (after.rows[index]?.px === undefined && donors[index] === undefined && !taken.has(old)) give(index, old);
  }
  return donors;
}

export function carryRows(before: Layout, after: Layout, spec: WorkspaceSpec, created?: string): Layout {
  if (before.mode !== 'stack' || after.mode !== 'stack' || before === after) return after;
  const donors = assignRows(before, after, spec, created);
  const rows = after.rows.map((row, index) => {
    const old = donors[index];
    const donor = old === undefined ? undefined : before.rows[old];
    return row.px !== undefined || donor?.px === undefined ? row : { ...row, ...sizeOf(donor) };
  });
  return rows.every((row, index) => row === after.rows[index]) ? after : { ...after, rows };
}

/** Size a newly split singleton before ordinary shared-row sizing can use its former row's memory. */
export function sizeSharedSplit(state: WorkspaceState, created: string | undefined, ctx: Ctx): WorkspaceState {
  const { layout, sharedRows } = state;
  if (created === undefined || layout.mode !== 'stack' || !sharedRows) return state;
  const index = layout.rows.findIndex(({ node, px }) => px === undefined
    && node.type === 'group' && node.panels.length === 1 && node.panels[0] === created);
  const row = layout.rows[index];
  if (!row) return state;
  const shared = sharedDeclaration(row.node, ctx.spec.sharedRows);
  if (!shared || sharedRows[shared.id]?.height === undefined) return state;
  const rows = [...layout.rows];
  rows[index] = answerRow(row, keepRowPx(rowPreferred(row.node, ctx.spec) ?? NEW_ROW_HEIGHT, row.node, ctx.spec), ctx);
  return { ...state, layout: { ...layout, rows } };
}

export function fitFromStack(rows: readonly { node: StackRow['node']; px?: number }[]): FreeNode {
  const [first] = rows;
  if (rows.length === 1 && first) return first.node;
  const sizes = rows.map(({ px }) => px ?? NEW_ROW_HEIGHT);
  const total = sumWeights(sizes);
  // Use a bounded sum for unusually tall rows while keeping every share positive.
  const weights = total > 1_000_000
    ? sizes.map((px) => Math.max(1, roundProduct(1_000_000, px, total))) : sizes;
  return { type: 'branch', dir: 'column', sizes: weights, children: rows.map(({ node }) => node) };
}
