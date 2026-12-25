// How high a row may be drawn, worked out from the history of who gave it its number and at which visible height. `rowHeights.laws` compares this with
// what the engine draws. It never reads a limit from the state: that would only repeat what the engine did.
//
// A history follows panels, not rows, so where a row takes a panel in or loses one it cannot always tell a number that came along from a new one that is
// the same. It then knows the row by several numbers, and the drawing has to agree with one of them. What it knows too much hides a fault, so the laws
// count how often that happens and fail above a bound.
import type { WorkspaceState } from '../types';
import { minimumOf, preferenceOf, rowsIn, type Area, type Declared, type Row, type Session } from './rowHeightSession';

/** `null` for a dragged number. While the area is unknown: `least`, or `share` of the area above `fixed`. */
type Limit = number | null | { fixed: number; share: number; least: number };
/**
 * One way a row can have got its number. `loose` px were lost to rounding where the row was divided. `under` is the number the whole layout holds while
 * a minimum makes the row higher on screen. `upTo` stands for the exception of parts that share one limit: drawn anywhere up to it.
 */
type Known = { px: number; limit: Limit; loose: number; under?: true; upTo?: number };
type Places = ReadonlyMap<string, Known[]>;
/** `whole`: the stored heights of the whole layout. `away`: what each panel that is not on screen had. `undo`: what each had when the undo record of a hide was made. `opened`: the area of the last opening. */
export type History = { rows: (Row & { known: Known[] })[]; away: Places; undo?: Places; whole: Row[]; opened: Area };
/** What a command named: the row it dragged, or the panels it took out of their row, as the group they are when `asGroup`. */
export type Gesture = { dragged?: number; moved: string[]; asGroup: boolean };

const rowsOf = (s: Session): Row[] => rowsIn(s.state.layout);
const holds = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every(id => right.includes(id));
const exact = (k: Known) => k.upTo === undefined;
const distinct = (known: Known[]) => [...new Map(known.map(k => [JSON.stringify([k.px, k.limit, k.under, k.upTo]), k])).values()];
const upTo = (px: number, height: number): Known => ({ px, limit: 0, loose: 1, upTo: height });

/** A number given while `area` could be seen, to a row that was drawn at `least` until then. */
const given = (px: number, area: Area, least = 0): Known => ({ px, limit: area === null ? { fixed: 0, share: 1, least } : Math.max(area, least), loose: 0 });
const limitAt = (limit: Limit, area: number) => limit === null ? Infinity : typeof limit === 'number' ? limit : Math.max(limit.least, limit.fixed + limit.share * area);
/** The height `k` was certainly drawn at. */
const drawnAt = ({ px, limit }: Known, minimum: number) => Math.max(minimum, Math.min(px, limit === null ? px : typeof limit === 'number' ? limit : limit.least));
/** The same for a row that gets a higher number now: a minimum counts only where the row already had it. */
const drawnBefore = (k: Known, minimum: number) => drawnAt(k, k.px < minimum ? 0 : minimum);
const noLowerThan = (k: Known, least: number): Known =>
  ({ ...k, limit: k.limit === null ? null : typeof k.limit === 'number' ? Math.max(k.limit, least) : { ...k.limit, least: Math.max(k.limit.least, least) } });
const seenAt = (known: Known[], area: number): Known[] => known.map(k => ({ ...k, limit: k.limit === null ? null : limitAt(k.limit, area) }));
/** What a part `px` high of a row has of its number and its limit. */
function partOf({ limit, px: total, loose, upTo: range }: Known, px: number): Known {
  const w = px / total;
  return { px, loose: loose + 1, ...(range === undefined ? {} : { upTo: range * w + 1 }),
    limit: limit === null ? null : typeof limit === 'number' ? limit * w : { fixed: limit.fixed * w, share: limit.share * w, least: limit.least * w } };
}

const placesThatPanelsLeft = ({ memory, panels }: WorkspaceState): { panels: string[]; px: number | undefined }[] =>
  [...(memory?.departures ?? []), ...Object.entries(panels ?? {}).flatMap(([panelId, { slot }]) => slot ? [{ panelId, slot }] : [])]
    .map(({ panelId, slot }) => ({ panels: [panelId], px: slot.share && 'px' in slot.share ? slot.share.px : undefined }));
/** Everything that is remembered of a panel, on screen or not. */
export const placesIn = ({ rows, away }: History): Places => new Map([...away, ...rows.flatMap(row => row.panels.map(id => [id, row.known] as const))]);

/** After an opening, a preset or a reset, and when Stack begins: every number is given now, on screen or not. */
export function anewAt(s: Session, area: Area): History {
  const whole = rowsIn(s.state.wholeLayout);
  const raised = (row: Row) => whole.flatMap(({ panels, px }): Known[] =>
    px !== undefined && px !== row.px && row.panels.some(id => panels.includes(id)) ? [{ ...given(px, area), under: true }] : []);
  return {
    opened: area, whole, rows: rowsOf(s).map(row => ({ ...row, known: row.px === undefined ? [] : [given(row.px, area), ...raised(row)] })),
    away: new Map([...whole, ...rowsIn(s.state.otherMode?.layout), ...placesThatPanelsLeft(s.state)]
      .flatMap(({ panels, px }) => px === undefined ? [] : panels.map(id => [id, [given(px, area)]] as const))),
  };
}

/** After an observation of `area`, which ends every wait. A row that waited for its proportion gets its number now. */
export function observedAt(history: History, s: Session, area: Area): History {
  if (area === null) return history;
  const seen = (places: Places): Places => new Map([...places].map(([id, known]) => [id, seenAt(known, area)]));
  return {
    opened: history.opened ?? area, whole: rowsIn(s.state.wholeLayout), away: seen(history.away), ...(history.undo ? { undo: seen(history.undo) } : {}),
    rows: rowsOf(s).map((row, at) => {
      const old = history.rows[at];
      return { ...row, known: row.px === undefined ? [] : old?.px === row.px ? seenAt(old.known, area) : [given(row.px, area)] };
    }),
  };
}

/** After a declaration or any other command. `was` is the declaration until then. */
export function follow(history: History, after: Session, area: Area, d: Declared, was: Declared, { dragged, moved, asGroup }: Gesture = { moved: [], asGroup: false }): History {
  const places = placesIn(history);
  const rows = rowsOf(after);
  const movedAsRow = history.rows.some(row => holds(row.panels, moved));
  const heirsOf = (old: Row) => rows.filter(row => row.panels.some(id => !moved.includes(id) && old.panels.includes(id)));

  const knownOf = (panels: string[], px: number, at: number): Known[] => {
    if (at === dragged && history.rows[at] && history.rows[at].px !== px) return [{ px, limit: null, loose: 0 }];
    // A row of its own for the moved panels is a new one, unless they were a row before or bring the height of theirs along as a group.
    const created = holds(panels, moved);
    if (created && !movedAsRow && !asGroup) return [given(px, area)];

    const stayed = panels.filter(id => !moved.includes(id));
    const residents = stayed.length ? stayed : panels;
    const own = history.rows.filter(old => old.panels.some(id => residents.includes(id)));
    const divided = own.filter(old => heirsOf(old).length > 1);
    const minimum = minimumOf(was, panels);

    // Parts that are together as high as the row was got their numbers from it, unless the members of a shared row have the same number.
    const [row] = own;
    if (row && own.length === 1 && divided.length && after.state.sharedRows?.details?.height !== px && heirsOf(row).reduce((sum, part) => sum + (part.px ?? 0), 0) === row.px) {
      const parts = row.known.filter(k => k.px === row.px && k.px > px && !k.under).map(k => partOf(k, px));
      if (parts.length) return parts;
    }
    // A part that a minimum or a preference raises in the same step is drawn no lower than its share was.
    const share = row && own.length === 1 && divided.length ? (row.px ?? 0) - heirsOf(row).reduce((sum, part) => sum + (part.panels === panels ? 0 : part.px ?? 0), 0) : 0;
    const raisedPart = row && share > 0 && share < px ? row.known.filter(k => k.px === row.px && !k.under).map(k => given(px, area, drawnAt(partOf(k, share), 0))) : [];

    const now = residents.flatMap(id => places.get(id) ?? []);
    // Showing a hidden panel can bring back the row as the undo record holds it, or a part of that row.
    const undone = residents.flatMap(id => history.undo?.get(id) ?? []);
    const held = distinct([...now, ...(now.some(k => k.px === px) ? [] : undone.filter(k => k.px === px))]);
    // A group that is dragged out of its row can bring the whole height of the row along.
    const entire = created && asGroup ? held : held.filter(k => !divided.some(old => old.known.includes(k)));
    const kept = entire.filter(k => k.px === px && exact(k)).map(({ under: _hidden, ...k }): Known => k);
    const lower = held.filter(k => k.px < px && exact(k));
    // A row that gets a higher number is drawn no lower than before, with the minimum of then or, when both came in one declaration, of now.
    const raised = lower.length ? [minimum, minimumOf(d, panels)].flatMap(least => lower.map(k => ({ ...given(px, area, drawnBefore(k, least)), loose: k.loose }))) : [given(px, area)];
    // A row under the shared limit stays under it, also as the share of its height that the whole layout holds.
    const ranges = held.flatMap(k => k.upTo === undefined ? [] : k.px === px ? [upTo(px, k.upTo)] : k.px > px ? [partOf(k, px)] : k.under ? [] : [upTo(px, Math.max(k.upTo, area ?? px))]);
    // It got its number while the parts of a row that came apart stood on screen, each with its share of what that row was drawn at.
    if (d.steps && divided.length) ranges.push(upTo(px, Math.max(area ?? px, ...divided.flatMap(old => old.known.map(k => k.upTo ?? drawnAt(k, minimum))))));
    const hidden = entire.filter(k => k.under && k.px !== px);
    if (d.steps && px === minimumOf(d, panels)) hidden.push(...lower.map(k => ({ ...k, under: true as const })));
    // A row that a minimum made higher hides a lower preference: only the whole layout gets that number, when it is first asked.
    const asked = d.steps ? preferenceOf(d, panels) : undefined;
    if (asked !== undefined && asked < px && !hidden.some(k => k.px === asked)) {
      hidden.push({ ...given(asked, area, Math.max(0, ...lower.map(k => drawnAt(k, 0)))), under: true });
    }

    if (kept.length) {
      // A row from elsewhere that comes where a lower one stood is drawn no lower than that one.
      const stood = own.flatMap(old => old.known.filter(k => k.px < px && exact(k))).flatMap(k => kept.map(one => noLowerThan(one, drawnBefore(k, minimum))));
      const sameRow = !created && own.length === 1 && !divided.length && own[0]?.px === px;
      return [...kept, ...stood, ...(sameRow ? [] : [given(px, area), ...raised]), ...raisedPart, ...hidden, ...(d.steps ? ranges : ranges.filter(k => held.includes(k)))];
    }
    // With steps the row can stand for all of a row of the whole layout and then, when another part returns, for its own part.
    const parts = (d.steps ? held : [...divided.flatMap(old => old.known), ...undone]).filter(k => k.px > px && exact(k)).map(k => partOf(k, px));
    // A part that comes back into a lower row is drawn no lower than that row was.
    if (d.steps) parts.push(...parts.flatMap(part => lower.map(k => noLowerThan(part, drawnBefore(k, minimum)))));
    // The same holds for a part that is raised as it comes back: its share is what the whole layout held for it.
    const back = history.whole.find(row => row.panels.some(id => panels.includes(id)))?.px;
    if (back !== undefined && back < px) raisedPart.push(...held.filter(k => k.px > back && exact(k)).map(k => given(px, area, drawnAt(partOf(k, back), 0))));
    // The whole layout holds the rows of panels that a step lacks since the opening, with the limits of then.
    if (d.steps && panels.some(id => !history.rows.some(old => old.panels.includes(id)))) parts.push(given(px, history.opened));
    const onlyRaised = !created && own.length === 1 && !divided.length && (own[0]?.px ?? Infinity) <= px;
    return [...raised, ...raisedPart, ...(onlyRaised ? [] : [given(px, area)]), ...parts, ...hidden, ...ranges];
  };

  const whole = rowsIn(after.state.wholeLayout);
  const next = rows.map((row, at) => {
    if (row.px === undefined) return { ...row, known: [] };
    const known = knownOf(row.panels, row.px, at);
    // The whole layout can hold the row with less, as a part of the row it was put into there. The part shares the limit of that row.
    const less = whole.find(({ panels }) => holds(panels, row.panels))?.px;
    if (less !== undefined && less < row.px && !known.some(k => k.px === less)) known.push({ ...upTo(less, Math.max(area ?? less, less)), under: true });
    return { ...row, known: distinct(known) };
  });
  const away = new Map(places);
  // The panels that the step lacks from a row on screen share in what happens to it.
  if (d.steps) for (const { panels } of whole) {
    const shown = next.find(row => row.panels.some(id => panels.includes(id)));
    if (shown) for (const id of panels) if (!next.some(row => row.panels.includes(id))) away.set(id, shown.known);
  }
  return { rows: next, away, whole, opened: history.opened, ...(after.state.hiddenLayout ? { undo: history.undo ?? places } : {}) };
}

/**
 * The exception of the model for workspaces with steps: rows that show the parts of one row of the whole layout share its one limit. When a part leaves
 * or returns, the others can be drawn higher than when they got their number, but no higher than all of them were together. `before` and `places` are
 * the session and the places until then.
 */
export function shareOneLimit(history: History, before: Session, places: Places, after: Session, area: Area, d: Declared): History {
  // A part that was deleted still counts in the limit it had a share in.
  const whole = [...rowsIn(before.state.wholeLayout), ...rowsIn(after.state.wholeLayout)];
  const drawnTogether = (panels: string[]): number[] => {
    const parts = new Map(panels.flatMap(id => { const known = places.get(id); return known?.length ? [[known, minimumOf(d, [id])] as const] : []; }));
    const heights = [...parts].map(([known, minimum]) => Math.max(minimum, ...known.map(k => k.upTo ?? Math.min(k.px, limitAt(k.limit, area ?? Infinity)))));
    return parts.size < 2 ? [] : [heights.reduce((sum, height) => sum + height, 0)];
  };
  return { ...history, rows: history.rows.map(row => {
    const sums = row.px === undefined ? [] : whole.filter(({ panels }) => row.panels.some(id => panels.includes(id))).flatMap(({ panels }) => drawnTogether(panels));
    return row.px !== undefined && sums.length ? { ...row, known: [...row.known.filter(exact), upTo(row.px, Math.max(...sums))] } : row;
  }) };
}

/** The heights a row can be drawn at while `area` can be seen, each with the px that rounding may take, and the one it has to stay within by the exception. */
export function expectedHeights({ px, known }: History['rows'][number], minimum: number, area: number): { heights: { height: number; loose: number }[]; within: number } {
  const heights = new Map<number, number>();
  for (const k of known) {
    if (k.under || !exact(k)) continue;
    const height = Math.max(minimum, Math.min(px ?? 0, limitAt(k.limit, area)));
    heights.set(height, Math.max(k.loose, heights.get(height) ?? 0));
  }
  return { heights: [...heights].map(([height, loose]) => ({ height, loose })), within: Math.max(-1, ...known.flatMap(k => k.under ? [] : k.upTo ?? [])) };
}
