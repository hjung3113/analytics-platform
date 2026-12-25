// How high each row is drawn, worked out from the events alone: it never reads a limit from the state. Every row has one source, so one height is right.
// The quoted sentences are those of the model of #3660. A row is
//   carried: it is the row, or a record of the row, that it was before («kept, moved, neighbour leaves, tab changes, step and back, hide and show: unchanged»);
//   given now: «Whoever gives a row a number the person did not drag also sets its limit, from the visible height at that moment»;
//   divided or joined: «both shared out by the same weights», «the limit is the sum of the drawn parts»;
//   dragged: «A number the person dragged has no limit».
import { allot } from '../../../dock/engine/shares';
import { removePanels } from '../../../dock/engine/edit';
import { panelOrder, type FreeNode, type Layout } from '../../../dock/engine/tree';
import type { WorkspaceState } from '../types';
import { matchesPlacement } from '../placement';
import { carryWhole, project, wholeOf } from '../wholeLayout';
import { declaredIds, MEMBERS, minimumOf, specOf, type Area, type Declared, type Session } from './rowHeightSession';

/** What limits the drawing while `visible` px can be seen. A number that waits for the area follows it. */
type Limit = (visible: number) => number;
type Size = { px?: number; limit?: Limit };
type Row = Size & { node: FreeNode; panels: string[] };
/** `undo` is the record of a hide without steps, `left` holds the rows whose panels left with a record of their place. */
export type History = { screen: Row[]; whole?: Row[]; undo?: Row[]; left: ReadonlyMap<string, Size> };
/** `keepsPlaces`: a hide or show, which changes no height of the whole layout. */
export type Gesture = { dragged?: number; moved: string[]; asGroup: boolean; command: boolean; keepsPlaces?: boolean };

const rowsOf = (layout: Layout | undefined): Row[] => layout?.mode === 'stack' ? layout.rows.map(({ node, px }) => ({ node, px, panels: panelOrder(node) })) : [];
const meet = (left: { panels: string[] }, right: { panels: string[] }) => left.panels.some(id => right.panels.includes(id));
const same = (left: { panels: string[] }, right: { panels: string[] }) => left.panels.length === right.panels.length && left.panels.every(id => right.panels.includes(id));
const heightAt = ({ px = 0, limit }: Size, visible: number) => limit ? Math.min(px, limit(visible)) : px;
export const drawnAt = (row: Size, minimum: number, visible: number) => Math.max(minimum, heightAt(row, visible));

/** «from the visible height at that moment», or at the first observation; «its limit is at least the height the row was drawn at before». */
const given = (px: number, area: Area, least = 0): Size => ({ px, limit: area === null ? visible => Math.max(least, visible) : () => Math.max(least, area) });
/** «A raise never lowers what is drawn.» */
const floored = ({ px, limit }: Size, least: number): Size => limit ? { px, limit: visible => Math.max(least, limit(visible)) } : { px };
/** What the row was drawn at, with a minimum only when it already had it. */
const before = (row: Size, minimum: number, area: Area) => drawnAt(row, (row.px ?? 0) < minimum ? 0 : minimum, area ?? 0);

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
  const { limit } = row;
  if (!limit) return row;
  const height = limit(area);
  return { ...row, limit: () => height };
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
  return { screen: open(s.state.layout), ...(s.state.wholeLayout ? { whole: open(s.state.wholeLayout) } : {}), left };
}

/** A limit that waits is settled by the first valid observation, and a row that waited for its entry proportion is given one now. */
export function observedAt({ screen, whole, undo, left }: History, s: Session, area: Area): History {
  if (area === null) return { screen, whole, undo, left };
  const seen = (rows: Row[], layout: Layout | undefined): Row[] => rowsOf(layout).map((row, at) => {
    const old = rows[at];
    return row.px === undefined ? row : { ...row, ...(old?.px === row.px ? settle(old, area) : given(row.px, area)), node: row.node, panels: row.panels };
  });
  return {
    screen: seen(screen, s.state.layout), left: new Map([...left].map(([id, size]) => [id, settle(size, area)])),
    ...(s.state.wholeLayout ? { whole: seen(whole ?? screen, s.state.wholeLayout) } : {}), ...(undo ? { undo: undo.map(row => settle(row, area)) } : {}),
  };
}

/** The heights after one command or declaration that took `s0` to `s`. */
export function follow(history: History, s0: Session, s: Session, area: Area, d: Declared, was: Declared, { dragged, moved, asGroup, command, keepsPlaces }: Gesture): History {
  const { screen: old, undo, left } = history;
  /** «Several rows fitted back into one row of the whole layout: px as today; the limit is the sum of the drawn parts if one of them has a limit.» */
  const fitBack = (rows: Row[], on: Row[], at: Declared) => rows.map((row): Row => {
    const parts = on.filter(other => meet(other, row));
    const [only] = parts;
    if (row.px === undefined || !only) return row;
    if (parts.length === 1) return only.px === row.px ? { ...row, limit: only.limit } : row;
    const limited = (visible: number) => parts.some(part => heightAt(part, visible) < (part.px ?? 0));
    const together = (visible: number) => parts.reduce((sum, part) => sum + drawnAt(part, minimumOf(at, part.panels), visible), 0);
    return { ...row, limit: visible => Math.max(limited(visible) ? 0 : row.px ?? 0, together(visible)) };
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
  const sizeOf = (row: Row, at: number): Size => {
    const { px, panels } = row;
    if (px === undefined) return {};
    // «A number the person dragged has no limit.»
    if (at === dragged) return { px };
    const minimum = minimumOf(d, panels);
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
    const records = [...parts, ...divided(d.steps ? oldWhole : command ? undo ?? [] : [])].filter(other => meet(other, row));
    const back = records.find(other => other.px === px);
    const floor = alone?.px !== undefined && alone.px < px ? before(alone, minimum, area) : 0;
    if (back && !remembered) return floored({ px, limit: back.limit }, floor);
    // «Step and back: unchanged», without steps: the record of the place a panel left.
    const [id = ''] = panels;
    if (panels.length === 1 && !wasShown.has(id) && standing.get(id) === px) return { px, limit: left.get(id)?.limit };
    // An answer: a preference, the remembered height, a minimum or 360, «at least the height the row was drawn at before».
    const lower = [...(alone ? [alone] : []), ...records.filter(other => other.panels.every(id => panels.includes(id)) && (!alone || (stepped && other.px !== alone.px)))].filter(other => (other.px ?? Infinity) < px);
    return given(px, area, Math.max(0, ...lower.map(other => before(other, minimum, area))));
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
  // «The undo record of a hide ends» with an answer, and starts with the rows before the first hide.
  return { screen, left: away, ...(whole ? { whole: command && !keepsPlaces ? fitBack(whole, screen, d) : whole } : {}), ...(s.state.hiddenLayout ? { undo: undo ?? old } : {}) };
}
