// How high each row is drawn, worked out from the events alone: it never reads a limit from the state. Every row has one source, so one height is right.
// The quoted sentences are those of the model of #3660. A row is
//   carried: it is the row, or a record of the row, that it was before («kept, moved, neighbour leaves, tab changes, step and back, hide and show: unchanged»);
//   given now: «Whoever gives a row a number the person did not drag also sets its limit, from the visible height at that moment»;
//   divided or joined: «both shared out by the same weights», «the limit is the sum of the drawn parts»;
//   dragged: «A number the person dragged has no limit».
import { allot, roundProduct, sumWeights } from '../../../dock/engine/shares';
import { removePanels } from '../../../dock/engine/edit';
import { normalizeTree } from '../../../dock/engine/normalize';
import { isColumn, panelOrder, type FreeNode, type Layout } from '../../../dock/engine/tree';
import type { WorkspaceState } from '../types';
import { matchesPlacement, sameStructure } from '../placement';
import { presetOf, presetRoot } from '../preset';
import { fitRows } from '../rows';
import { carryWhole, project, wholeOf } from '../wholeLayout';
import { declaredIds, isAutomatic, MEMBERS, minimumOf, preferenceOf, specOf, type Area, type Declared, type PanelId, type Session } from './rowHeightSession';

/** What limits the drawing while `visible` px can be seen. A number that waits for the area follows it. */
type Limit = (visible: number) => number;
type Size = { px?: number; limit?: Limit };
type Row = Size & { node: FreeNode; panels: string[] };
/** `undo` is the record of a hide without steps, `left` holds the rows whose panels left with a record of their place. */
export type History = { screen: Row[]; whole?: Row[]; undo?: { rows: Row[]; hidden: string[] }; left: ReadonlyMap<string, Size>; entering?: readonly number[] };
/** What the person did, or nothing for a declaration: the row and height of a drag, and the panels that were given a place. */
export type Gesture = { command?: string; id?: string; dragged?: { row: number; px: number }; moved: string[]; asGroup: boolean };

const rowsOf = (layout: Layout | undefined): Row[] => layout?.mode === 'stack' ? layout.rows.map(({ node, px }) => ({ node, px, panels: panelOrder(node) })) : [];
const meet = (left: { panels: string[] }, right: { panels: string[] }) => left.panels.some(id => right.panels.includes(id));
const same = (left: { panels: string[] }, right: { panels: string[] }) => left.panels.length === right.panels.length && left.panels.every(id => right.panels.includes(id));
const heightAt = ({ px = 0, limit }: Size, visible: number) => limit ? Math.min(px, limit(visible)) : px;
/** The same height with the same limit, for any area that comes. */
const sameSize = (left: Size, right: Size) => left.px === right.px && [0, 137, 301, 402, 604, 907, 1_000_000].every(visible => heightAt(left, visible) === heightAt(right, visible));
export const drawnAt = (row: Size, minimum: number, visible: number) => Math.max(minimum, heightAt(row, visible));

/** «from the visible height at that moment», or at the first observation; «its limit is at least the height the row was drawn at before». */
const given = (px: number, area: Area, least = 0): Size => area === null ? { px, limit: visible => Math.max(least, visible) } : limited(px, Math.max(least, area));
/** «The visible height if `px` is higher, else none.» */
const limited = (px: number, height: number): Size => px > height ? { px, limit: () => height } : { px };
/** «A raise never lowers what is drawn.» */
const floored = ({ px, limit }: Size, least: number): Size => limit ? { px, limit: visible => Math.max(least, limit(visible)) } : { px };
/** The rows that `row` shows as with only `shown`. «Divided: both shared out by the same weights.» */
function shownRows(row: Row, shown: ReadonlySet<string>, state: WorkspaceState, d: Declared): Row[] {
  const fit = { mode: 'fit' as const, root: row.node };
  const part = d.steps ? project(fit, shown, state, specOf(d)) : removePanels(fit, new Set(row.panels.filter(id => !shown.has(id)))).layout;
  if (part?.mode !== 'fit') return [];
  const { root } = part;
  if (root.type === 'group' || root.dir === 'row') return [{ ...row, node: root, panels: panelOrder(root) }];
  const { px, limit } = row;
  const heights = px === undefined ? [] : allot(px, root.sizes);
  return root.children.map((node, at) => ({ node, panels: panelOrder(node), px: heights[at], ...(limit ? { limit: (visible: number) => allot(limit(visible), root.sizes)[at] ?? 0 } : {}) }));
}
export const sharesOf = (layout: Layout | undefined, shown: string[], state: WorkspaceState, d: Declared) => rowsOf(layout).flatMap(row => shownRows(row, new Set(shown), state, d));
const settle = <T extends Size>(row: T, area: number): T => {
  const { px, limit, ...rest } = row;
  return px === undefined || !limit ? row : { ...rest, ...limited(px, limit(area)) } as T;
};

/** The heights that are recorded for the places panels left when they had a row of their own, as long as `on` still has that place. */
function recordsOf({ memory, panels }: WorkspaceState, on?: Layout | null): Map<string, number> {
  const hidden = Object.entries(panels ?? {}).flatMap(([panelId, { slot }]) => slot && isMember(panelId) ? [{ panelId, slot }] : []);
  return new Map([...memory?.departures ?? [], ...hidden].flatMap((record) => {
    const { panelId, slot: { share } } = record;
    return share && 'px' in share && share.px !== undefined && (!on || matchesPlacement(on, record)) ? [[panelId, share.px] as const] : [];
  }));
}
const isMember = (id: string) => (MEMBERS as readonly string[]).includes(id);

/** «Opening, reopening, scope change: every stored number is an answer again», also a stored record. */
export function anewAt(s: Session, area: Area, left: History['left'] = new Map([...recordsOf(s.state)].map(([id, px]) => [id, given(px, area)]))): History {
  const open = (layout: Layout | undefined) => rowsOf(layout).map((row): Row => ({ ...row, ...(row.px === undefined ? {} : given(row.px, area)) }));
  const { layout, wholeLayout, hiddenLayout } = s.state;
  return { screen: open(layout), left, ...(wholeLayout ? { whole: open(wholeLayout) } : {}), ...(hiddenLayout ? { undo: { rows: open(hiddenLayout.base), hidden: hiddenLayout.hidden } } : {}) };
}

/** «Several rows fitted back into one row of the whole layout: px as today; the limit is the sum of the drawn parts if one of them has a limit.» */
function joined(row: Row, parts: Row[], d: Declared): Row {
  const [only] = parts;
  if (row.px === undefined || !only) return row;
  if (parts.length === 1) return only.px === row.px ? { ...row, limit: only.limit } : row;
  const isLimited = (visible: number) => parts.some(part => heightAt(part, visible) < (part.px ?? 0));
  const together = (visible: number) => parts.reduce((sum, part) => sum + drawnAt(part, minimumOf(d, part.panels), visible), 0);
  return { ...row, limit: visible => Math.max(isLimited(visible) ? 0 : row.px ?? 0, together(visible)) };
}

/** Independent entry weights for a waiting Stack layout: explicit Fit weights or the stored preset's weights. */
export function expectedWaitingPx(s: Session, d: Declared, entering?: readonly number[]): (number | undefined)[] {
  const { layout } = s.state;
  if (layout.mode !== 'stack' || isAutomatic(s, d)) return rowsOf(layout).map(({ px }) => px);
  const spec = specOf(d);
  let weights = entering?.length === layout.rows.length ? entering : undefined;
  if (!weights) {
    const shown = layout.rows.flatMap(({ node }) => panelOrder(node));
    const root = presetRoot(presetOf(spec, s.state.preset), shown, spec.primaryId);
    const presetRows = fitRows(root);
    const placed = new Set(panelOrder(root));
    if (isColumn(root) && presetRows.length === layout.rows.length
      && layout.rows.every((row, index) => {
        const target = presetRows[index];
        const projected = target ? normalizeTree(row.node, placed) : null;
        return target !== undefined && projected !== null && sameStructure(projected, target.node, { ignoreTabOrder: true });
      })) {
      weights = root.sizes;
    }
  }
  const extent = Math.max(860, layout.rows.length * 360);
  const total = weights ? sumWeights(weights) : 0;
  return layout.rows.map((row, index) => {
    if (row.px !== undefined) return row.px;
    const panels = panelOrder(row.node);
    const apart = (row.node.type === 'branch' ? row.node.children : [row.node]).every(child => child.type === 'group' && child.panels.length === 1);
    const shared = apart && panels.every(isMember) ? s.state.sharedRows?.details?.height : undefined;
    const asked = preferenceOf(d, panels);
    const share = weights && weights[index] !== undefined ? roundProduct(extent, weights[index], total) : 360;
    return Math.max(minimumOf(d, panels), shared ?? asked ?? share);
  });
}

/**
 * Rows that enter Stack or come back to it are answers of that moment, as at an opening (12-08-height-mode-switch). A row of the whole layout that enters
 * for the first time has the height of its parts on screen together.
 */
export function enteredAt(s0: Session, s: Session, area: Area, d: Declared, left: History['left']): History {
  const entered = anewAt(s, area, left);
  const kept = rowsOf(s0.state.otherMode?.layout);
  const entering = area === null && s0.state.layout.mode === 'fit' && isColumn(s0.state.layout.root)
    && s.state.layout.mode === 'stack' && s0.state.layout.root.sizes.length === s.state.layout.rows.length
    ? s0.state.layout.root.sizes : undefined;
  const whole = entered.whole?.map(row => {
    const parts = entered.screen.filter(other => meet(other, row));
    return parts.length < 2 || kept.some(other => same(other, row) && other.px === row.px) ? row : joined(row, parts, d);
  });
  return { ...entered, ...(whole ? { whole } : {}), ...(entering ? { entering } : {}) };
}

/** A limit that waits is settled by the first valid observation, and a row that waited for its entry proportion is given its independent share now. */
export function observedAt({ screen, whole, undo, left, entering }: History, before: Session, s: Session, d: Declared, area: Area): History {
  if (area === null) return { screen, whole, undo, left, entering };
  const expected = expectedWaitingPx(before, d, entering);
  const seen = (rows: Row[], layout: Layout | undefined, useExpected: boolean): Row[] => rowsOf(layout).map((row, at) => {
    const old = rows[at];
    const px = useExpected && old?.px === undefined && row.px !== undefined ? expected[at] : row.px;
    return px === undefined ? row : { ...row, ...(old?.px === px ? settle(old, area) : given(px, area)), node: row.node, panels: row.panels };
  });
  return {
    screen: seen(screen, s.state.layout, true), left: new Map([...left].map(([id, size]) => [id, settle(size, area)])),
    ...(s.state.wholeLayout ? { whole: seen(whole ?? screen, s.state.wholeLayout, false) } : {}), ...(undo ? { undo: { ...undo, rows: undo.rows.map(row => settle(row, area)) } } : {}),
  };
}

/** Everything of a layout but its heights and the tabs in front. */
const arrangementOf = (layout: Layout) => JSON.stringify(layout, (key, value: unknown) => key === 'active' || key === 'px' ? undefined : value);

/**
 * The record of the rows before the first hide, without steps (12-08-toolbar-and-panel-removal). It ends when a size, a preset or the mode is chosen, when
 * the arrangement changes in another way than by a hide or a show, and when a row it holds lower answers a preference.
 */
function undoAfter({ screen, undo }: History, s0: Session, s: Session, d: Declared, { command, id = '', dragged }: Gesture): History['undo'] {
  if (d.steps) return undefined;
  const [was, now] = [s0, s].map(each => rowsOrGroups(each.state.layout));
  if (command === 'hide' && was?.includes(id) && !now?.includes(id)) return { rows: undo?.rows ?? screen, hidden: [...undo?.hidden ?? [], id] };
  if (!undo) return undefined;
  if (command === 'show' && undo.hidden.includes(id)) return undo.hidden.length > 1 ? { ...undo, hidden: undo.hidden.filter(other => other !== id) } : undefined;
  const answered = rowsOf(s.state.layout).some(row => {
    const asked = askedAnew(s0, d, row.panels);
    return asked !== undefined && [...screen, ...undo.rows].some(other => meet(other, row) && (other.px ?? 0) < asked);
  });
  const ended = command === 'mode' || dragged !== undefined || answered || arrangementOf(s0.state.layout) !== arrangementOf(s.state.layout) || undo.hidden.some(other => !declaredIds(d).includes(other));
  return ended ? undefined : undo;
}
const rowsOrGroups = (layout: Layout): string[] => layout.mode === 'stack' ? layout.rows.flatMap(({ node }) => panelOrder(node)) : panelOrder(layout.root);

/** The height a row of these panels is asked for by a preference that no row has answered yet. */
export function askedAnew(s0: Session, d: Declared, panels: readonly string[]): number | undefined {
  const isNew = panels.some(id => declaredIds(d).includes(id) && (d.prefs[id as PanelId] ?? 0) > (s0.state.preferredSeen?.[id] ?? 0));
  return isNew ? preferenceOf(d, panels) : undefined;
}

/** The heights after one command or declaration that took `s0` to `s`. */
export function follow(history: History, s0: Session, s: Session, area: Area, d: Declared, was: Declared, gesture: Gesture): History {
  const { dragged, moved, asGroup, command } = gesture;
  const { screen: old, undo, left } = history;
  const fitBack = (rows: Row[], on: Row[], at: Declared) => rows.map((row): Row => {
    const parts = on.filter(other => meet(other, row));
    // While no row on screen changes, the row they are parts of keeps its limit too.
    const kept = history.whole?.find(other => same(other, row) && other.px === row.px);
    if (kept && parts.every(part => old.some(other => same(other, part) && sameSize(other, part)))) return { ...row, limit: kept.limit };
    return joined(row, parts, at);
  });
  // Law 2, with steps: «the parts of one row of the whole share its one limit». A command takes the panels nobody placed into the whole layout, where they stand.
  const taken = history.whole && command ? rowsOf(wholeOf(carryWhole(s0.state, s0.state, specOf(was)))).map((row): Row =>
    ({ ...row, limit: history.whole?.find(other => meet(other, row) && other.px === row.px)?.limit })) : undefined;
  const oldWhole = taken ? fitBack(taken, old, was) : history.whole ?? old;
  const next = rowsOf(s.state.layout);
  const shown = new Set(next.flatMap(({ panels }) => panels));
  const wasShown = new Set(old.flatMap(({ panels }) => panels));
  const held = new Set(rowsOf(s.state.wholeLayout ?? s.state.layout).flatMap(({ panels }) => panels));
  const stayed = new Set([...shown].filter(id => !moved.includes(id)));
  const divided = (rows: Row[]) => rows.flatMap(row => shownRows(row, stayed, s.state, d));

  // The rows of a step come from the whole layout when it shows other panels of that than the screen did.
  const visible = [...held].filter(id => shown.has(id));
  const remaining = [...wasShown].filter(id => held.has(id) || !oldWhole.some(({ panels }) => panels.includes(id)));
  const stepped = visible.length !== remaining.length || visible.some(id => !wasShown.has(id));
  const standing = recordsOf(s0.state, removePanels(s0.state.layout, new Set([...wasShown].filter(id => !shown.has(id)))).layout);
  /** What the person saw for `row`, which was the row `on` screen, under the minimums of then. A panel that was not on screen added none. */
  const before = (row: Row, on = row) => {
    const seen = on.panels.filter(id => wasShown.has(id));
    return drawnAt(row, seen.length ? minimumOf(was, seen) : 0, area ?? 0);
  };
  // A row of the whole layout that the command only arranged anew shares out the same height and limit by its new weights.
  const rearranged = rowsOf(command ? s.state.wholeLayout : undefined).flatMap(row => {
    const own = oldWhole.find(other => same(other, row) && other.px === row.px);
    return own ? shownRows({ ...row, limit: own.limit }, shown, s.state, d) : [];
  });
  const sizeOf = (row: Row, at: number): Size => {
    const { px, panels } = row;
    if (px === undefined) return {};
    // «A number the person dragged has no limit.»
    if (at === dragged?.row) return { px: Math.max(dragged.px, minimumOf(d, panels)) };
    // «New row of an edit: an answer.» A group moves with its row.
    if (same(row, { panels: moved }) && !asGroup) return given(px, area);
    // A panel that moved to a group or a side of another row takes the height of that row.
    const own = same(row, { panels: moved }) ? moved : panels.filter(id => !moved.includes(id));
    const near = old.filter(other => meet(other, { panels: own }));
    const [first] = near;
    const alone = near.length === 1 && first && next.filter(other => meet(other, first)).length === 1 ? first : undefined;
    // With steps, a panel nobody placed opens at its declared place again when the row it was in goes on without it.
    if (s.state.wholeLayout && !alone && near.length > 0 && !panels.some(id => held.has(id))) return given(px, area);
    const parts = (near.length > 1 || (stepped && d.steps) ? [] : divided(near)).filter(other => meet(other, row));
    const part = alone ? undefined : parts.find(other => other.px === px);
    // «Kept, moved, neighbour leaves, tab changes: unchanged», or a part of the divided row.
    const kept = part ?? (near.length === 1 && near[0]?.px === px && (own === moved || divided(near).length < 2) ? near[0] : undefined);
    // «A shared row whose own members changed takes its remembered height» (#3647): an answer, also when a part has the same number.
    const remembered = !d.steps && s.state.sharedRows?.details?.height === px && [...wasShown].some(id => !declaredIds(d).includes(id)) && panels.every(isMember);
    if (kept && (alone || !remembered)) return { px, limit: kept.limit };
    // «Step and back, hide and show: unchanged»: the row of the whole layout or of the undo record.
    const records = [...parts, ...divided(d.steps ? oldWhole : command ? undo?.rows ?? [] : []), ...rearranged].filter(other => meet(other, row));
    const back = records.find(other => other.px === px);
    const floor = alone?.px !== undefined && alone.px < px ? before(alone) : 0;
    if (back && !remembered) return floored({ px, limit: back.limit }, floor);
    // «Step and back: unchanged», without steps: the record of the place a panel left.
    const [id = ''] = panels;
    const recorded = panels.length === 1 && !wasShown.has(id) ? standing.get(id) : undefined;
    if (recorded === px) return { px, limit: left.get(id)?.limit };
    // An answer: a preference, the remembered height, a minimum or 360, «at least the height the row was drawn at before».
    const lower = [...(alone ? [alone] : []), ...records.filter(other => other.panels.every(id => panels.includes(id)) && (!alone || (stepped && other.px !== alone.px)))].filter(other => (other.px ?? Infinity) < px);
    // The row a record gave back is the one that is raised.
    const returned = recorded !== undefined && recorded < px ? heightAt({ px: recorded, limit: left.get(id)?.limit }, area ?? 0) : 0;
    return given(px, area, Math.max(returned, ...lower.map(other => before(other, alone))));
  };
  const screen = next.map((row, at): Row => ({ ...row, ...sizeOf(row, at) }));

  /** «An answer is one write in every holder»; a row the event did not touch keeps its limit. */
  const heldRow = (row: Row): Row => {
    const { px } = row;
    if (px === undefined) return row;
    const own = oldWhole.filter(other => meet(other, row));
    const parts = screen.filter(other => meet(other, row));
    const carried = own.find(other => other.px === px && parts.every(part => meet(part, other)));
    if (carried) return { ...row, limit: carried.limit };
    if (parts.length > 1 || parts[0]?.px === px) return fitBack([row], screen, d)[0] ?? row;
    const share = own.flatMap(other => shownRows(other, new Set([...held].filter(id => !moved.includes(id))), s.state, d)).find(other => meet(other, row) && other.px === px);
    return { ...row, ...(share ? { limit: share.limit } : parts[0] ? sizeOf({ ...parts[0], px }, -1) : given(px, area)) };
  };
  const whole = s.state.wholeLayout ? rowsOf(s.state.wholeLayout).map(heldRow) : undefined;
  // A panel that leaves takes the row it had along in its record.
  const away = new Map([...recordsOf(s.state)].flatMap(([id, px]) => {
    const row = old.find(({ panels }) => panels.includes(id) && !panels.some(other => shown.has(other)));
    const size = row?.px === px ? row : left.get(id);
    return size ? [[id, size] as const] : [];
  }));
  // A hide or show changes no height of the whole layout.
  const keepsPlaces = !command || command === 'hide' || command === 'show';
  const record = undoAfter(history, s0, s, d, gesture);
  return { screen, left: away, ...(whole ? { whole: keepsPlaces ? whole : fitBack(whole, screen, d) } : {}), ...(record ? { undo: record } : {}) };
}
