import { itemAt } from '../../itemAt';
import { TIMELINE_NO_ROW, type TimelinePlacement, type TimelineRows } from '../timelineTypes';
import type { EmptyTime } from './timelineTimes';

type Rows = TimelineRows['rows'];
/** What the heading row of a group stands for. */
export type GroupHeading = { groupId: string; label: string; /** The rows of the group, also while they are open. */ rows: Rows; folded: boolean };
/** A row of the picture: one of the given rows, or a heading. */
export type ShownRow = Rows[number] & { heading?: GroupHeading };
type GroupRun = { id: string; label: string; from: number; to: number };
/** The rows of the picture and how they are numbered against the given ones. */
export type RowFold = {
  rows: readonly ShownRow[]; /** The numbers of the headings among them. */ headings: readonly number[];
  /** The number in the picture of each given row: its own, or that of the heading it is folded into. */ shownOf: Uint32Array;
  /** The number a row of the picture was given with; `TIMELINE_NO_ROW` for a heading. */ givenOf: Uint32Array;
  /** Kept by placement, so that a chunk that arrives later leaves the others and their row indexes alone. */ placed: WeakMap<TimelinePlacement, TimelinePlacement>;
};

/** The groups as they lie in the rows, or `null` when a row names an unknown group, the rows of a group are parted, or a heading id `group:<id>` clashes with a row id. */
export function groupRuns(rows: Rows, groups: NonNullable<TimelineRows['groups']>): GroupRun[] | null {
  const labels = new Map(groups.map(({ id, label }) => [id, label])), met = new Set<string>(), runs: GroupRun[] = [];
  for (const [at, { group: id }] of rows.entries()) {
    if (id === undefined) continue;
    const last = runs.at(-1); if (last?.id === id && last.to === at) { last.to++; continue; }
    const label = labels.get(id); if (label === undefined || met.has(id)) return null;
    met.add(id); runs.push({ id, label, from: at, to: at + 1 });
  }
  const rowIds = new Set(rows.map(({ id }) => id));
  if (runs.some(({ id }) => rowIds.has(`group:${id}`))) return null;
  return runs;
}

/** Puts a heading over each group and leaves out the rows of the folded ones. */
export function foldRows(rows: Rows, runs: readonly GroupRun[], folded: ReadonlySet<string>): RowFold {
  const shown: ShownRow[] = [], given: number[] = [], headings: number[] = [], shownOf = new Uint32Array(rows.length); let next = 0;
  const open = (to: number) => { for (; next < to; next++) { shownOf[next] = shown.length; shown.push(itemAt(rows, next)); given.push(next); } };
  for (const { id, label, from, to } of runs) {
    open(from);
    const heading: GroupHeading = { groupId: id, label, rows: rows.slice(from, to).filter(row => !row.spacer), folded: folded.has(id) };
    if (heading.folded) { shownOf.fill(shown.length, from, to); next = to; }
    headings.push(shown.length); shown.push({ id: `group:${id}`, label, group: id, heading }); given.push(TIMELINE_NO_ROW);
    open(to);
  }
  open(rows.length);
  return { rows: shown, headings, shownOf, givenOf: Uint32Array.from(given), placed: new WeakMap() };
}

/** The same bars on the rows of the picture. A bar on several rows of a folded group is on its heading once. */
function foldPlacement({ rows, shownOf }: RowFold, placement: TimelinePlacement): TimelinePlacement {
  const shownRow = (row: number) => shownOf[row] ?? TIMELINE_NO_ROW;
  if (!('bar' in placement)) return { row: placement.row.map(shownRow) };
  const bar = new Uint32Array(placement.bar.length), row = new Uint32Array(bar.length), lastOn = new Uint32Array(rows.length).fill(TIMELINE_NO_ROW); let count = 0;
  for (let i = 0; i < bar.length; i++) {
    const of = itemAt(placement.bar, i), on = shownRow(itemAt(placement.row, i));
    // The pairs come in bar order, so one bar's places on a heading follow each other.
    if (rows[on]?.heading) { if (lastOn[on] === of) continue; lastOn[on] = of; }
    bar[count] = of; row[count++] = on;
  }
  return { bar: bar.slice(0, count), row: row.slice(0, count) };
}
export function foldPlacements(fold: RowFold, placements: TimelineRows['placements']): TimelineRows['placements'] {
  return new Map([...placements].map(([key, placement]) => {
    let placed = fold.placed.get(placement); if (!placed) fold.placed.set(placement, placed = foldPlacement(fold, placement));
    return [key, placed];
  }));
}

type Span = { from: number; to: number };
/** In order, those that touch as one. */
function joined(spans: readonly Span[]): Span[] {
  const found: Span[] = [];
  for (const { from, to } of [...spans].sort((a, b) => a.from - b.from)) { const last = found.at(-1); if (last && from <= last.to) last.to = Math.max(last.to, to); else found.push({ from, to }); }
  return found;
}
function inBoth(a: readonly Span[], b: readonly Span[]): Span[] {
  const found: Span[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    const one = itemAt(a, i), other = itemAt(b, j), from = Math.max(one.from, other.from), to = Math.min(one.to, other.to);
    if (from < to) found.push({ from, to });
    if (one.to < other.to) i++; else j++;
  }
  return found;
}
/** The times without bars on the rows of the picture. A heading has no data only where none of its rows has, whichever gaps say so. */
export function foldEmptyTimes({ rows }: RowFold, times: readonly EmptyTime[]): EmptyTime[] {
  const ofAll = times.filter(({ kind, rowIds }) => kind === 'gap' && !rowIds), ofRow = new Map<string, Span[]>(), inSight = new Set(rows.map(({ id }) => id));
  for (const { from, to, rowIds } of times) for (const id of rowIds ?? []) { const spans = ofRow.get(id); if (spans) spans.push({ from, to }); else ofRow.set(id, [{ from, to }]); }
  const shown = times.flatMap((time): EmptyTime[] => {
    if (!time.rowIds) return [time];
    const rowIds = time.rowIds.filter(id => inSight.has(id)); return rowIds.length ? [{ ...time, rowIds }] : [];
  });
  for (const { id, heading } of rows) {
    // A row without gaps of its own leaves the heading those of every row, which are in here already.
    if (!heading?.rows.length || !heading.rows.every(row => ofRow.has(row.id))) continue;
    const shared = heading.rows.map(row => joined([...ofAll, ...ofRow.get(row.id) ?? []])).reduce(inBoth);
    shown.push(...shared.map(({ from, to }): EmptyTime => ({ kind: 'gap', from, to, rowIds: [id] })));
  }
  return shown;
}
