import { roundProduct, sumWeights } from '../../dock/engine/shares';
import { isColumn, isStackRowNode, panelOrder, type FreeNode, type Layout, type StackRow } from '../../dock/engine/tree';
import { roundDockInput } from '../../dock/schema';
import type { Ctx, RowHeightOrigin, SharedRow, WorkspaceSpec, WorkspaceState } from './types';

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

export function layoutRows(layout: Layout): StackRow[] {
  return layout.mode === 'stack' ? layout.rows : fitRows(layout.root);
}

export function rowMemberIds(node: FreeNode): string[] {
  const children = node.type === 'branch' && node.dir === 'row' ? node.children : [node];
  return children.every((child) => child.type === 'group' && child.panels.length === 1) ? panelOrder(node) : [];
}

export function sharedDeclaration(node: FreeNode, declarations: readonly SharedRow[] = []): SharedRow | undefined {
  const ids = rowMemberIds(node);
  return ids.length ? declarations.find(({ panels }) => ids.every((id) => panels.includes(id))) : undefined;
}

export function clampRow(px: number, node: FreeNode, ctx: Ctx): number {
  return keepRowPx(Math.min(px, ctx.viewport?.visible ?? Infinity), node, ctx.spec);
}

export function keepRowPx(px: number, node: FreeNode, spec: WorkspaceSpec): number {
  return Math.max(rowMinimum(node, spec), Math.min(px, MAX_STORED_ROW_PX));
}

function rowMinimum(node: FreeNode, spec: WorkspaceSpec): number {
  return Math.min(MAX_STORED_ROW_PX, Math.max(ROW_MIN_HEIGHT, roundDockInput(spec.rowMinimum?.(node) ?? ROW_MIN_HEIGHT)));
}

function rowPreferred(node: FreeNode, spec: WorkspaceSpec): number | undefined {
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
  const members = rowMemberIds(companion.node);
  const shared = spec.sharedRows?.find(({ panels }) => members.length > 0 && members.every((id) => {
    if (panels.includes(id)) return true;
    const split = spec.panelSplits?.[id];
    return split && 'before' in split && panels.includes(split.before);
  }));
  if (shared) return state.sharedRows?.[shared.id]?.height === undefined;
  const [id, ...others] = rowMemberIds(companion.node);
  return id !== undefined && others.length === 0 && (spec.below?.includes(id) ?? false);
}

export function layoutWithRowPx(state: WorkspaceState, ctx: Ctx): Layout {
  const { spec, viewport } = ctx;
  const { layout } = state;
  if (layout.mode !== 'stack' || viewport === null) return layout;
  const [first, companion] = layout.rows;
  if (!first || !automaticRows(state, spec)) return allocateStackRows(state, ctx).layout;
  const entire = clampRow(viewport.oneRow, first.node, ctx);
  if (!companion) return { mode: 'stack', rows: [{ ...first, px: entire }] };
  const top = Math.ceil((entire - DOCK_GAP) / 2);
  const bottom = entire - DOCK_GAP - top;
  const fits = top >= rowMinimum(first.node, spec) && bottom >= rowMinimum(companion.node, spec);
  return { mode: 'stack', rows: [
    { ...first, px: fits ? top : entire },
    { ...companion, px: fits ? bottom : clampRow(rowPreferred(companion.node, spec) ?? NEW_ROW_HEIGHT, companion.node, ctx) },
  ] };
}

type StackLayout = Extract<Layout, { mode: 'stack' }>;

/** Opening height limits travel with retained rows and stay outside the preference. */
export type RowCaps = { visible: number; capped: ReadonlySet<number> };
export type RowMove = { panels: readonly string[]; created?: string };

export function openingRowCaps(layout: Layout, visible: number): RowCaps | null {
  if (layout.mode !== 'stack') return null;
  const capped = new Set<number>();
  for (const [index, row] of layout.rows.entries()) {
    if (row.px !== undefined && row.px > visible) capped.add(index);
  }
  return capped.size ? { visible, capped } : null;
}

export function carryRowCaps(caps: RowCaps | null, before: Layout, after: Layout, spec: WorkspaceSpec,
  { resized, move }: { resized?: number; move?: RowMove } = {},
): RowCaps | null {
  if (!caps || before.mode !== 'stack' || after.mode !== 'stack') return null;
  if (before === after && resized === undefined) return caps;
  const donors = assignRows(before, after, spec, { created: move?.created, moved: move?.panels, retainHeights: true });
  const capped = new Set<number>();
  for (const [next, old] of donors.entries()) {
    if (next !== resized && old !== undefined && caps.capped.has(old)) capped.add(next);
  }
  return capped.size ? { visible: caps.visible, capped } : null;
}

export function layoutForDisplay(state: WorkspaceState, ctx: Ctx, caps: RowCaps | null): Layout {
  const layout = layoutWithRowPx(state, ctx);
  if (!caps || layout.mode !== 'stack') return layout;
  return { mode: 'stack', rows: layout.rows.map((row, index) =>
    caps.capped.has(index) && row.px !== undefined
      ? { ...row, px: Math.max(rowMinimum(row.node, ctx.spec), Math.min(row.px, caps.visible)) }
      : row) };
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

function reusePx(row: StackRow, px: number): StackRow {
  return row.px === px ? row : { ...row, px };
}

const answeredHeight = ({ preferredSeen }: WorkspaceState, id: string): number | undefined =>
  preferredSeen && Object.hasOwn(preferredSeen, id) ? preferredSeen[id] : undefined;

/** Whether the panel declares a height that no row has answered yet: a first one, or a higher one than before. */
function asksAnew(state: WorkspaceState, spec: WorkspaceSpec, id: string): boolean {
  const declaration = spec.preferredHeights?.get(id);
  return validPreferred(declaration) && declaration > (answeredHeight(state, id) ?? 0);
}

/** `spec` with only the preferences already answered in `state`, or `undefined` when no other is declared. */
export function withoutNewPreferences(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceSpec | undefined {
  const asking = spec.panelIds.filter(id => asksAnew(state, spec, id));
  if (!asking.length) return undefined;
  const preferredHeights = new Map(spec.preferredHeights);
  for (const id of asking) {
    const seen = answeredHeight(state, id);
    if (seen === undefined) preferredHeights.delete(id);
    else preferredHeights.set(id, seen);
  }
  return { ...spec, preferredHeights };
}

export function allocateStackRows(
  state: WorkspaceState,
  ctx: Ctx,
  { entering, origin = 'live' }: { entering?: readonly number[]; origin?: RowHeightOrigin } = {},
): WorkspaceState {
  const { layout } = state;
  if (layout.mode !== 'stack') return state;
  const { spec, viewport } = ctx;
  const automatic = automaticRows(state, spec);
  const extent = Math.max(viewport?.fitBaseline ?? 0, layout.rows.length * NEW_ROW_HEIGHT);
  const allocations = entering && viewport ? entering.map(weight => roundProduct(extent, weight, sumWeights(entering))) : [];
  let next = state;
  let sharedRows = state.sharedRows;
  const rows = layout.rows.map((row, index) => {
    const shared = sharedDeclaration(row.node, spec.sharedRows)?.id;
    const sharedHeight = shared === undefined ? undefined : state.sharedRows?.[shared]?.height;
    const asked = rowPreferred(row.node, spec);
    const ids = panelOrder(row.node);
    const newPreference = ids.some(id => asksAnew(state, spec, id));
    let height = row.px;
    if (height === undefined) {
      if (origin === 'stored' && sharedHeight !== undefined) height = sharedHeight;
      else if (!viewport || automatic) return row;
      else height = clampRow(sharedHeight ?? asked ?? allocations[index] ?? NEW_ROW_HEIGHT, row.node, ctx);
    }

    height = keepRowPx(height, row.node, spec);
    if (viewport && newPreference && asked !== undefined && !ids.some(id => spec.preserveStackRowHeight?.has(id))) {
      const raised = clampRow(asked, row.node, ctx);
      if (raised > height) {
        height = raised;
        // The saved layout predates this visible row height.
        if (next.hiddenLayout) {
          const { hiddenLayout: _record, ...rest } = next;
          next = rest;
        }
        if (shared !== undefined && sharedHeight !== undefined && raised !== sharedHeight) {
          sharedRows = { ...sharedRows, [shared]: { ...sharedRows?.[shared], height: raised } };
        }
      }
    }
    return reusePx(row, height);
  });
  const sized = rows.every((row, index) => row === layout.rows[index]) && sharedRows === state.sharedRows
    ? next : { ...next, layout: { ...layout, rows }, ...(sharedRows ? { sharedRows } : {}) };
  return viewport ? withDeclaredPreferencesSeen(sized, spec) : sized;
}

/** Record current declarations while retaining entries for panels outside the catalog. */
export function withDeclaredPreferencesSeen(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  const previous = state.preferredSeen;
  const seen = new Map(Object.entries(previous ?? {}));
  for (const id of spec.panelIds) {
    const asked = spec.preferredHeights?.get(id);
    if (validPreferred(asked)) seen.set(id, roundDockInput(asked));
    else seen.delete(id);
  }
  if (seen.size === Object.keys(previous ?? {}).length && [...seen].every(([id, px]) => previous?.[id] === px)) return state;
  const { preferredSeen: _previous, ...base } = state;
  return seen.size ? { ...base, preferredSeen: Object.fromEntries(seen) } : base;
}

/** A shared row can wait for allocation by dropping its px until the viewport is known. */
export function unsizeSharedRows(layout: Layout, state: WorkspaceState, spec: WorkspaceSpec, changed: (row: StackRow) => boolean): Layout {
  if (layout.mode !== 'stack') return layout;
  const rows = layout.rows.map((row) => {
    if (row.px === undefined || !changed(row)) return row;
    const shared = sharedDeclaration(row.node, spec.sharedRows);
    const remembered = shared && state.sharedRows?.[shared.id]?.height;
    if (remembered === undefined || row.px === keepRowPx(remembered, row.node, spec)) return row;
    return { node: row.node };
  });
  return rows.every((row, index) => row === layout.rows[index]) ? layout : { mode: 'stack', rows };
}

export function applyRowMinimums(state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  if (state.layout.mode !== 'stack') return state;
  const before = state.layout.rows;
  const rows = before.map((row) => row.px === undefined ? row : reusePx(row, keepRowPx(row.px, row.node, spec)));
  return rows.every((row, index) => row === before[index]) ? state : { ...state, layout: { mode: 'stack', rows } };
}

/** Highest overlap wins after exact membership, so a new split cannot steal another row's height. */
function assignRows(before: StackLayout, after: StackLayout, spec: WorkspaceSpec,
  { created, moved, retainHeights = false }: { created?: string; moved?: readonly string[]; retainHeights?: boolean },
): (number | undefined)[] {
  const oldMembers = before.rows.map(({ node }) => panelOrder(node));
  const residents = oldMembers.map(ids => new Set(ids));
  const members = after.rows.map(({ node }) => panelOrder(node));
  const taken = new Set<number>();
  const donors = after.rows.map((): number | undefined => undefined);
  const isCreated = (ids: string[]) => ids.length === 1 && ids[0] === created;
  const give = (next: number, old: number) => {
    taken.add(old);
    donors[next] = old;
  };
  const eligible = (next: number, old: number) => {
    const px = before.rows[old]?.px;
    const row = after.rows[next];
    return !taken.has(old) && px !== undefined
      && (!retainHeights || (row !== undefined && keepRowPx(px, row.node, spec) === row.px));
  };

  const matchExact = (from: ReadonlySet<string>[], to: string[][]) => {
    for (const [index, ids] of to.entries()) {
      const original = members[index];
      if (donors[index] !== undefined || !ids.length || !original || isCreated(original)) continue;
      const exact = from.findIndex((previous, old) => eligible(index, old)
        && previous.size === ids.length && ids.every(id => previous.has(id)));
      if (exact >= 0) give(index, exact);
    }
  };
  if (moved?.length) {
    // A destination that kept its px owns the cap even when an incoming group had the same px.
    const moving = new Set(moved);
    const stay = (ids: string[]) => ids.filter(id => !moving.has(id));
    matchExact(oldMembers.map(ids => new Set(stay(ids))), members.map(stay));
  }
  matchExact(residents, members);
  // Stable sort keeps the original row order when score and destination tie.
  const candidates = after.rows.flatMap((row, index) => {
    const ids = members[index];
    // An exact predecessor owns the row even if it has no height to give.
    if (!ids || isCreated(ids) || donors[index] !== undefined || residents.some(previous => previous.size === ids.length && ids.every(id => previous.has(id)))) return [];
    const shared = sharedDeclaration(row.node, spec.sharedRows)?.id;
    return before.rows.flatMap((previous, old) => {
      const resident = residents[old];
      if (!resident || !eligible(index, old)) return [];
      const common = ids.reduce((sum, id) => sum + Number(resident.has(id)), 0);
      const sameShared = shared !== undefined && sharedDeclaration(previous.node, spec.sharedRows)?.id === shared;
      return common || sameShared ? [{ index, old, score: 2 * common + Number(sameShared) }] : [];
    });
  }).sort((left, right) => right.score - left.score || left.index - right.index);
  for (const { index, old } of candidates) {
    if ((retainHeights || after.rows[index]?.px === undefined) && donors[index] === undefined && !taken.has(old)) give(index, old);
  }
  return donors;
}

export function carryRows(before: Layout, after: Layout, spec: WorkspaceSpec, created?: string): Layout {
  if (before.mode !== 'stack' || after.mode !== 'stack' || before === after) return after;
  const donors = assignRows(before, after, spec, { created });
  const rows = after.rows.map((row, index) => {
    const old = donors[index];
    const px = row.px ?? (old === undefined ? undefined : before.rows[old]?.px);
    return px === undefined ? row : reusePx(row, keepRowPx(px, row.node, spec));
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
  rows[index] = reusePx(row, clampRow(rowPreferred(row.node, ctx.spec) ?? NEW_ROW_HEIGHT, row.node, ctx));
  return { ...state, layout: { ...layout, rows } };
}

export function fitFromStack(rows: StackRow[]): FreeNode {
  const [first] = rows;
  if (rows.length === 1 && first) return first.node;
  const sizes = rows.map(({ px }) => px ?? NEW_ROW_HEIGHT);
  const total = sumWeights(sizes);
  // Use a bounded sum for unusually tall rows while keeping every share positive.
  const weights = total > 1_000_000
    ? sizes.map((px) => Math.max(1, roundProduct(1_000_000, px, total))) : sizes;
  return { type: 'branch', dir: 'column', sizes: weights, children: rows.map(({ node }) => node) };
}
