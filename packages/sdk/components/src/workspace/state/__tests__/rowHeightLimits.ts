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
import { matchesPlacement, sameStructure } from '../placement';
import { carryWhole, project, wholeOf } from '../wholeLayout';
import { declaredIds, FIT_HEIGHT, heightsPreset, MEMBERS, minimumOf, preferenceOf, specOf, type Area, type Declared, type PanelId, type Session } from './rowHeightSession';

/** What limits the drawing while `visible` px can be seen. A number that waits for the area follows it. */
type Limit = (visible: number) => number;
type Size = { px?: number; limit?: Limit };
type Row = Size & { node: FreeNode; panels: string[] };
/** `undo` is the record of a hide without steps, `left` holds the rows whose panels left with a record of their place. */
export type History = { screen: Row[]; whole?: Row[]; undo?: { rows: Row[]; hidden: string[] }; left: ReadonlyMap<string, Size> };
/** What the person did, or nothing for a declaration: the row and height of a drag, and the panels that were given a place. */
export type Gesture = { command?: string; id?: string; dragged?: { row: number; px: number }; moved: string[]; asGroup: boolean };

const rowsOf = (layout: Layout | undefined): Row[] => layout?.mode === 'stack' ? layout.rows.map(({ node, px }) => ({ node, px, panels: panelOrder(node) })) : [];
const meet = (left: { panels: string[] }, right: { panels: string[] }) => left.panels.some(id => right.panels.includes(id));
const same = (left: { panels: string[] }, right: { panels: string[] }) => left.panels.length === right.panels.length && left.panels.every(id => right.panels.includes(id));
const heightAt = ({ px = 0, limit }: Size, visible: number) => limit ? Math.min(px, limit(visible)) : px;
const pendingLimits = new WeakSet<Limit>();
const pending = (limit: Limit): Limit => {
  pendingLimits.add(limit);
  return limit;
};
const mapLimit = (limit: Limit | undefined, change: (height: number) => number): Limit | undefined => {
  if (!limit) return undefined;
  const mapped = (visible: number) => change(limit(visible));
  return pendingLimits.has(limit) ? pending(mapped) : mapped;
};
/** The same height with the same limit, for any area that comes. */
const sameSize = (left: Size, right: Size) => left.px === right.px && [0, 137, 301, 402, 604, 907, 1_000_000].every(visible => heightAt(left, visible) === heightAt(right, visible));
export const drawnAt = (row: Size, minimum: number, visible: number) => Math.max(minimum, heightAt(row, visible));

/** «from the visible height at that moment», or at the first observation; «its limit is at least the height the row was drawn at before». */
const given = (px: number, area: Area, least = 0): Size => area === null ? { px, limit: pending(visible => Math.max(least, visible)) } : limited(px, Math.max(least, area));
/** «The visible height if `px` is higher, else none.» */
const limited = (px: number, height: number): Size => px > height ? { px, limit: () => height } : { px };
/** «A raise never lowers what is drawn.» */
const floored = ({ px, limit }: Size, least: number): Size => ({ px, limit: mapLimit(limit, height => Math.max(least, height)) });
/** The rows that `row` shows as with only `shown`. «Divided: both shared out by the same weights.» */
function shownRows(row: Row, shown: ReadonlySet<string>, state: WorkspaceState, d: Declared): Row[] {
  const fit = { mode: 'fit' as const, root: row.node };
  const part = d.steps ? project(fit, shown, state, specOf(d)) : removePanels(fit, new Set(row.panels.filter(id => !shown.has(id)))).layout;
  if (part?.mode !== 'fit') return [];
  const { root } = part;
  if (root.type === 'group' || root.dir === 'row') return [{ ...row, node: root, panels: panelOrder(root) }];
  const { px, limit } = row;
  const heights = px === undefined ? [] : allot(px, root.sizes);
  return root.children.map((node, at) => ({ node, panels: panelOrder(node), px: heights[at], limit: mapLimit(limit, height => allot(height, root.sizes)[at] ?? 0) }));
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

const tracksOf = (node: FreeNode) => (node.type === 'branch' && node.dir === 'row' ? node.children : [node]).map(panelOrder);
const declaredTrack = (panels: string[], d: Declared) => panels.some(id => isMember(id) && d.shown[id as PanelId]);

export function isSharedRow(node: FreeNode, d: Declared): boolean {
  return tracksOf(node).every(track => declaredTrack(track, d));
}

export function sharedTracksStayed(before: FreeNode, after: FreeNode, was: Declared, d: Declared): boolean {
  const [old, next] = [tracksOf(before), tracksOf(after)];
  const survived = (origin: string[][], target: string[][], declaration: Declared) => origin
    .filter(track => declaredTrack(track, declaration)).every(track => {
      const [match, ...others] = target.filter(other => meet({ panels: track }, { panels: other }));
      return match !== undefined && !others.length && origin.every(other => other === track || !meet({ panels: other }, { panels: match }));
    });
  return survived(old, next, was) && survived(next, old, d);
}

/** An existing shared row has a fresh answer when its own tracks change and it has no other standing row sharing its memory. */
export function rememberedAnswer(s: Session, after: Session, panels: readonly string[], was: Declared, d: Declared): number | undefined {
  const height = s.state.sharedRows?.details?.height;
  const current = rowsOf(after.state.layout);
  const row = current.find(other => same(other, { panels: [...panels] }));
  if (height === undefined || !row || !isSharedRow(row.node, d)) return undefined;
  const old = rowsOf(s.state.layout).filter(other => meet(row, other));
  if (!old.length || old.some(other => sharedTracksStayed(other.node, row.node, was, d))) return undefined;
  const stands = old.some(other => tracksOf(other.node).some(track => declaredTrack(track, was) && track.some(id => panels.includes(id))));
  const sibling = current.some(other => other !== row && isSharedRow(other.node, d));
  return stands && sibling ? undefined : height;
}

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
  const together = (visible: number) => parts.reduce((sum, part) => sum + drawnAt(part, minimumOf(d, part.panels), visible), 0);
  if (parts.some(part => part.limit && pendingLimits.has(part.limit))) return { ...row, limit: pending(together) };
  const isLimited = (visible: number) => parts.some(part => heightAt(part, visible) < (part.px ?? 0));
  return { ...row, limit: visible => Math.max(isLimited(visible) ? 0 : row.px ?? 0, together(visible)) };
}

const idsIn = (node: FreeNode): string[] => node.type === 'group' ? node.panels : node.children.flatMap(idsIn);
const singletons = (node: FreeNode): boolean => (node.type === 'branch' && node.dir === 'row' ? node.children : [node])
  .every(child => child.type === 'group' && child.panels.length === 1);

/** The fixture's preset share, computed from the declared groups and weights. */
export function expectedWaitingPx(s: Session, d: Declared): (number | undefined)[] {
  const { layout, sharedRows } = s.state;
  if (layout.mode !== 'stack') return [];
  const [first, companion] = layout.rows;
  const members = companion && idsIn(companion.node);
  const automatic = first && first.px === undefined && preferenceOf(d, idsIn(first.node)) === undefined
    && (!companion || (layout.rows.length === 2 && companion.px === undefined && singletons(companion.node)
      && (members?.every(id => isMember(id) && declaredIds(d).includes(id)) && sharedRows?.details?.height === undefined
        || members?.length === 1 && members[0] === 'low' && d.shown.low)));
  if (automatic) return layout.rows.map(({ px }) => px);
  const shown = new Set(layout.rows.flatMap(({ node }) => idsIn(node)));
  const groups = heightsPreset.rows.map(row => row.map(tabs => tabs.filter(id => shown.has(id))).filter(tabs => tabs.length > 0));
  const preset = groups.filter(row => row.length > 0);
  const placed = new Set(preset.flat(2));
  const matches = layout.rows.length === preset.length && layout.rows.every(({ node }, index) => {
    // In the fixture the only preset split inside a row is the horizontal row of singleton groups.
    const children = node.type === 'branch' && node.dir === 'row' ? node.children : [node];
    const present = children.filter(child => idsIn(child).some(id => placed.has(id)));
    const target = preset[index] ?? [];
    return present.length === target.length && present.every((child, at) => child.type === 'group'
      && same({ panels: child.panels.filter(id => placed.has(id)) }, { panels: target[at] ?? [] }));
  });
  const key = s.state.preset === 'base' || s.state.preset === 'wide' ? s.state.preset : d.revision % 2 ? 'wide' : 'base';
  const weights = heightsPreset.weights[key];
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const extent = Math.max(d.fitHeight ?? FIT_HEIGHT, layout.rows.length * 360);
  return layout.rows.map((row, index) => {
    if (row.px !== undefined) return row.px;
    const panels = idsIn(row.node);
    const shared = singletons(row.node) && panels.every(id => isMember(id) && declaredIds(d).includes(id)) ? sharedRows?.details?.height : undefined;
    const asked = preferenceOf(d, panels);
    const share = matches && preset.length > 1 ? Math.round(extent * (weights[index] ?? 0) / total) : 360;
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
  const whole = entered.whole?.map(row => {
    const parts = entered.screen.filter(other => meet(other, row));
    return parts.length < 2 || kept.some(other => same(other, row) && other.px === row.px) ? row : joined(row, parts, d);
  });
  return { ...entered, ...(whole ? { whole } : {}) };
}

/** The observed height of the same screen row, if one exists. */
export function observedHeight(expected: ReturnType<typeof expectedWaitingPx>, before: Session, row: { panels: string[] }): number | undefined {
  return expected[rowsOf(before.state.layout).findIndex(other => same(other, row))];
}

export function settleHistory({ screen, whole, undo, left }: History, area: number): History {
  return {
    screen: screen.map(row => settle(row, area)), left: new Map([...left].map(([id, size]) => [id, settle(size, area)])),
    ...(whole ? { whole: whole.map(row => settle(row, area)) } : {}),
    ...(undo ? { undo: { ...undo, rows: undo.rows.map(row => settle(row, area)) } } : {}),
  };
}

/** A limit that waits is settled by the first valid observation, as is a row that waited for its entry proportion. */
export function observedAt(history: History, before: Session, s: Session, d: Declared, area: Area): History {
  if (area === null) return history;
  const beforeRows = rowsOf(before.state.layout);
  const expected = expectedWaitingPx(before, d).map((px, index) => beforeRows[index]?.px === undefined ? px : undefined);
  const seen = (rows: Row[], layout: Layout | undefined): Row[] => rowsOf(layout).map(row => {
    const old = rows.find(other => same(other, row));
    const px = old?.px ?? observedHeight(expected, before, row);
    return { ...row, ...(px === undefined ? {} : old?.px === px ? { limit: old.limit } : given(px, area)), px };
  });
  return settleHistory({
    ...history, screen: seen(history.screen, s.state.layout),
    whole: s.state.wholeLayout ? seen(history.whole ?? history.screen, s.state.wholeLayout) : undefined,
  }, area);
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
    const kept = history.whole?.find(other => sameStructure(other.node, row.node) && other.px === row.px);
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
    const own = oldWhole.find(other => same({ panels: other.panels.filter(id => !moved.includes(id)) }, row)
      || same(other, row));
    return own?.px === undefined ? [] : shownRows({ ...row, px: own.px, limit: own.limit }, shown, s.state, d);
  });
  const sizeOf = (row: Row, at: number): Size => {
    const { px, panels } = row;
    // «A number the person dragged has no limit.»
    if (at === dragged?.row) return { px: Math.max(dragged.px, minimumOf(d, panels)) };
    // «New row of an edit: an answer.» A group moves with its row.
    if (same(row, { panels: moved }) && !asGroup) return px === undefined ? {} : given(px, area);
    // A panel that moved to a group or a side of another row takes the height of that row.
    const own = same(row, { panels: moved }) ? moved : panels.filter(id => !moved.includes(id));
    // When a step reopens a placed row, an unplaced neighbour cannot make the row inherit that neighbour's former limit.
    const returning = stepped && d.steps && !command ? oldWhole.find(other => other.px !== undefined
      && other.panels.some(id => own.includes(id) && !wasShown.has(id))) : undefined;
    const projected = returning ? shownRows(returning, shown, s.state, d) : [];
    const returnedRow = projected.find(other => other.panels.every(id => panels.includes(id)));
    const near = old.filter(other => meet(other, { panels: own })
      && (!returning || other.panels.some(id => own.includes(id) && held.has(id)) || !next.some(nextRow => nextRow !== row && meet(nextRow, other))));
    const [first] = near;
    const alone = near.length === 1 && first && next.filter(other => meet(other, first)).length === 1 ? first : undefined;
    if (returnedRow?.px !== undefined) {
      const asked = askedAnew(s0, d, panels);
      const height = Math.max(returnedRow.px, minimumOf(d, panels), asked ?? 0);
      // A minimum-only raise already on the screen keeps its limit when an unplaced sibling gets its own row.
      const kept = alone ?? (near.length === 1 && height > returnedRow.px && asked === undefined ? first : undefined);
      if (kept?.px === height && divided(near).length < 2) return { px: height, limit: kept.limit };
      const floor = alone?.px !== undefined && alone.px < height ? before(alone) : 0;
      if (height === returnedRow.px) return floored(returnedRow, floor);
      const previouslyDrawn = alone?.px === returnedRow.px ? before(alone) : before(returnedRow, alone ?? row);
      return given(height, area, Math.max(floor, previouslyDrawn));
    }
    if (px === undefined) return {};
    // With steps, a panel nobody placed opens at its declared place again when the row it was in goes on without it.
    if (s.state.wholeLayout && !alone && near.length > 0 && !panels.some(id => held.has(id))) return given(px, area);
    const parts = (near.length > 1 || (stepped && d.steps) ? [] : divided(near)).filter(other => meet(other, row));
    const part = alone ? undefined : parts.find(other => other.px === px);
    // «Kept, moved, neighbour leaves, tab changes: unchanged», or a part of the divided row.
    const kept = part ?? (near.length === 1 && near[0]?.px === px && (own === moved || divided(near).length < 2) ? near[0] : undefined);
    // «A shared row whose own members changed takes its remembered height» (#3647): an answer, also when a part has the same number.
    const remembered = !command && !d.steps && rememberedAnswer(s0, s, panels, was, d) !== undefined;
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
    // Ordinary new row without a predecessor: remembered shared height, else declared preference, else 360.
    if (near.length === 0 && records.length === 0 && recorded === undefined) {
      const restoredIds = new Set((s0.state.memory?.departures ?? []).map(({ panelId }) => panelId).filter(id => !wasShown.has(id) && shown.has(id)));
      const reserved = !d.steps && !command && panels.every(isMember)
        && next.some(other => other !== row && other.panels.some(id => restoredIds.has(id)) && other.panels.some(isMember));
      const shared = !reserved && singletons(row.node) && panels.every(id => isMember(id) && declaredIds(d).includes(id))
        ? s0.state.sharedRows?.details?.height : undefined;
      const asked = reserved ? undefined : preferenceOf(d, panels);
      return given(Math.max(minimumOf(d, panels), shared ?? asked ?? 360, askedAnew(s0, d, panels) ?? 0), area);
    }
    // An answer: a preference, the remembered height, a minimum or 360, «at least the height the row was drawn at before».
    const lower = [...(alone ? [alone] : []), ...records.filter(other => other.panels.every(id => panels.includes(id)) && (!alone || (stepped && other.px !== alone.px)))].filter(other => (other.px ?? Infinity) < px);
    // The row a record gave back is the one that is raised.
    const returned = recorded !== undefined && recorded < px ? heightAt({ px: recorded, limit: left.get(id)?.limit }, area ?? 0) : 0;
    // A moved panel can lend a height to a waiting destination before the destination's minimum raises it.
    const lent = area === null && alone && alone.px === undefined && meet(row, { panels: moved })
      && old.some(other => other.px !== undefined && meet(other, { panels: moved }));
    const waitingFloor = lent ? before(alone) : 0;
    return given(px, area, Math.max(returned, waitingFloor, ...lower.map(other => before(other, alone))));
  };
  const screen = next.map((row, at): Row => ({ ...row, ...sizeOf(row, at) }));

  /** «An answer is one write in every holder»; a row the event did not touch keeps its limit. */
  const heldRow = (row: Row): Row => {
    const { px } = row;
    if (px === undefined) return row;
    const own = oldWhole.filter(other => meet(other, row));
    const parts = screen.filter(other => meet(other, row));
    const predecessor = !command && own.find(other => same(other, row));
    const [part] = parts;
    if (predecessor && part && parts.length === 1) {
      const asked = askedAnew(s0, d, part.panels);
      if (asked !== undefined && asked > (predecessor.px ?? 0)) {
        const projected = shownRows(predecessor, shown, s.state, d);
        const [fromWhole] = projected;
        if (part.px === asked || (predecessor.px === undefined && part.px === row.px && fromWhole && projected.length === 1 && same(fromWhole, part))) {
          return { ...row, px: part.px, limit: part.limit };
        }
        const unchangedStep = wasShown.size === visible.length && visible.every(id => wasShown.has(id));
        const overlapped = old.filter(other => meet(other, part));
        const [previous] = overlapped;
        const standing = overlapped.length === 1 && previous && !screen.some(next => next !== part && meet(previous, next)) ? previous : part;
        const earlier = standing !== part && (unchangedStep || standing.px === fromWhole?.px) ? standing : fromWhole;
        const least = earlier?.px !== undefined && earlier.px < asked ? before(earlier, standing) : 0;
        return { ...row, ...given(asked, area, least) };
      }
    }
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
