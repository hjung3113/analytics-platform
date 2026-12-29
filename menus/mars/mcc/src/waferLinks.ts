/** Pure MCC wafer reads: the visit list, one chunk of wafer links, and the Module stays of one visit (#4934). */
import type { ColumnarRows } from '@ap/contracts';
import type { TimelineChunk } from '@ap/components';
import {
  MCC_WAFER_LINKS_DICTIONARY,
  MCC_WAFER_VISITS_DICTIONARY,
  type MccBarRow,
  type MccWaferVisitRow,
  type MccWaferVisitState,
} from './endpoints';

type Dictionary = { readonly values: readonly unknown[]; readonly at: readonly number[] };
type Column = readonly unknown[] | Dictionary;

const VISIT_STATES: Record<string, MccWaferVisitState> = { known: 'known', outside: 'outside', unknown: 'unknown' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Validates `{ count, columns }` shape and exact column set for a columnar answer without echoing values. */
function requireColumnarAnswer(
  rows: unknown,
  dictionary: readonly string[],
  expectedColumns: readonly string[],
  reader: string,
): { readonly count: number; readonly columns: Record<string, Column> } {
  if (!isRecord(rows)) throw new Error(`${reader}: invalid columnar answer`);
  const topKeys = Object.keys(rows);
  if (topKeys.length !== 2 || !Object.hasOwn(rows, 'count') || !Object.hasOwn(rows, 'columns')) {
    throw new Error(`${reader}: invalid columnar answer`);
  }
  const { count, columns } = rows;
  if (!isWholeNumber(count) || count < 0 || !isRecord(columns)) {
    throw new Error(`${reader}: invalid columnar answer`);
  }
  const present = Object.keys(columns);
  if (count === 0) {
    if (present.length !== 0) throw new Error(`${reader}: invalid columnar answer`);
    return { count: 0, columns: {} };
  }
  const missing = expectedColumns.find(name => !Object.hasOwn(columns, name));
  if (missing !== undefined || present.length !== expectedColumns.length) {
    throw new Error(`${reader}: column set does not match the contract`);
  }
  const dictSet = new Set(dictionary);
  for (const key of expectedColumns) {
    const col = columns[key];
    if (!dictSet.has(key)) {
      if (!Array.isArray(col) || col.length !== count) {
        throw new Error(`${reader}: invalid columnar answer`);
      }
      continue;
    }
    if (!isRecord(col)) throw new Error(`${reader}: invalid columnar answer`);
    const dictKeys = Object.keys(col);
    if (dictKeys.length !== 2 || !Object.hasOwn(col, 'values') || !Object.hasOwn(col, 'at')) {
      throw new Error(`${reader}: invalid columnar answer`);
    }
    const { values, at } = col;
    if (!Array.isArray(values) || !Array.isArray(at) || at.length !== count) {
      throw new Error(`${reader}: invalid columnar answer`);
    }
    for (let i = 0; i < count; i++) {
      const idx = at[i];
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= values.length) {
        throw new Error(`${reader}: invalid columnar answer`);
      }
    }
  }
  return { count, columns: columns as Record<string, Column> };
}

function readSide(state: unknown, time: unknown, reader: string, row: number, side: 'entered' | 'left'): { state: MccWaferVisitState; at: number | null } {
  const resolved = typeof state === 'string' && Object.hasOwn(VISIT_STATES, state) ? VISIT_STATES[state] : undefined;
  if (resolved === undefined) {
    throw new Error(`${reader}: row ${row}: ${side} state is not one of known, outside, unknown`);
  }
  if (resolved === 'known') {
    if (!isWholeNumber(time)) throw new Error(`${reader}: row ${row}: ${side} is known without a whole-number time`);
    return { state: 'known', at: time };
  }
  if (time !== null) throw new Error(`${reader}: row ${row}: ${side} time is present but the ${side} state is not known`);
  return { state: resolved, at: null };
}

export type MccWaferVisits = {
  /** Visits in answer order. */
  readonly visits: readonly MccWaferVisitRow[];
  /** Position of a visit in `visits` by `visitId`. */
  readonly indexOf: ReadonlyMap<string, number>;
};

/**
 * Reads one `mcc.waferVisits` answer into visits by `visitId`.
 * Refuses the whole answer on a duplicate visit, a state without its time, a time without a known state, a reversed visit or a malformed shape;
 * the message names the rule and the row, never a value.
 */
export function readMccWaferVisits(rows: ColumnarRows): MccWaferVisits {
  const { count, columns } = requireColumnarAnswer(
    rows,
    MCC_WAFER_VISITS_DICTIONARY,
    ['visitId', 'waferName', 'lotId', 'enteredAt', 'enteredState', 'leftAt', 'leftState'],
    'readMccWaferVisits',
  );
  if (count === 0) return { visits: [], indexOf: new Map() };
  const visitId = columns.visitId as readonly unknown[];
  const waferName = columns.waferName as readonly unknown[];
  const enteredAt = columns.enteredAt as readonly unknown[];
  const leftAt = columns.leftAt as readonly unknown[];
  const lotId = columns.lotId as Dictionary;
  const enteredState = columns.enteredState as Dictionary;
  const leftState = columns.leftState as Dictionary;

  const visits: MccWaferVisitRow[] = [];
  const indexOf = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const id = visitId[i];
    if (!isNonBlank(id)) throw new Error(`readMccWaferVisits: row ${i}: visit id is missing`);
    const name = waferName[i];
    if (name !== null && !isNonBlank(name)) throw new Error(`readMccWaferVisits: row ${i}: wafer name must be text or null`);
    const lot = lotId.values[lotId.at[i] ?? -1];
    if (lot !== null && !isNonBlank(lot)) throw new Error(`readMccWaferVisits: row ${i}: lot must be text or null`);
    const entry = readSide(enteredState.values[enteredState.at[i] ?? -1], enteredAt[i], 'readMccWaferVisits', i, 'entered');
    const exit = readSide(leftState.values[leftState.at[i] ?? -1], leftAt[i], 'readMccWaferVisits', i, 'left');
    if (entry.at !== null && exit.at !== null && exit.at < entry.at) throw new Error(`readMccWaferVisits: row ${i}: exit is before entry`);
    if (indexOf.has(id)) throw new Error(`readMccWaferVisits: row ${i}: duplicate visit`);
    indexOf.set(id, visits.length);
    visits.push({
      visitId: id,
      waferName: name,
      lotId: lot,
      enteredAt: entry.at,
      enteredState: entry.state,
      leftAt: exit.at,
      leftState: exit.state,
    });
  }
  return { visits, indexOf };
}

/** Codes of `MccWaferLinkState` in `MccWaferLinks.state`. */
export const MCC_LINK_STATE = { none: 0, unknown: 1, wafer: 2 } as const;
const LINK_STATES: Record<string, number> = { none: MCC_LINK_STATE.none, unknown: MCC_LINK_STATE.unknown, wafer: MCC_LINK_STATE.wafer };
const UNSET = 255;

/** The bars of one decoded `mcc.bars` chunk, by their ids. */
export type MccLinkBars = Pick<TimelineChunk, 'barId' | 'start'>;

export type MccWaferLinks = {
  readonly barCount: number;
  /** A `MCC_LINK_STATE` code per bar of the chunk, in the chunk's bar order. */
  readonly state: Uint8Array;
  /** The visits of bar `i` are `visitOf[visitOffset[i] .. visitOffset[i + 1])`. */
  readonly visitOffset: Uint32Array;
  /** Index into `MccWaferVisits.visits` of each linked visit. */
  readonly visitOf: Int32Array;
};

/** `missing_visit`: a `visitId` of the chunk is not in the visit list, so the list and the links come from different reads and the screen offers a refresh. */
export type MccWaferLinksResult = { readonly kind: 'links'; readonly links: MccWaferLinks } | { readonly kind: 'missing_visit' };

/**
 * Reads one `mcc.waferLinks` chunk for the decoded bars of the same chunk.
 * Throws when the chunk is malformed: a bar that is not in the chunk, a bar without a row, two states or the same pair on one bar, a visit on a row that carries none.
 * Keeps one byte and two offsets a bar: a day of the measuring equipment holds no object a bar.
 */
export function decodeMccWaferLinks(rows: ColumnarRows, bars: MccLinkBars, visits: MccWaferVisits): MccWaferLinksResult {
  const barCount = bars.start.length;
  const { count, columns } = requireColumnarAnswer(rows, MCC_WAFER_LINKS_DICTIONARY, ['barId', 'state', 'visitId'], 'decodeMccWaferLinks');
  const barIndex = new Map<string, number>();
  for (let i = 0; i < barCount; i++) barIndex.set(bars.barId(i), i);
  const state = new Uint8Array(barCount).fill(UNSET);
  const visitOffset = new Uint32Array(barCount + 1);
  // Per link row: the bar's position and the visit it names (null for none and unknown).
  const rowBar = new Int32Array(count);
  const rowVisit = new Array<string | null>(count).fill(null);

  if (count > 0) {
    const barId = columns.barId as readonly unknown[];
    const states = columns.state as Dictionary;
    const visitIds = columns.visitId as Dictionary;
    const pairs = new Set<string>();
    for (let i = 0; i < count; i++) {
      const id = barId[i];
      if (!isNonBlank(id)) throw new Error(`decodeMccWaferLinks: row ${i}: bar id is missing`);
      const bar = barIndex.get(id);
      if (bar === undefined) throw new Error(`decodeMccWaferLinks: row ${i}: bar is not in the chunk`);
      const stateValue = states.values[states.at[i] ?? -1];
      const code = typeof stateValue === 'string' && Object.hasOwn(LINK_STATES, stateValue) ? LINK_STATES[stateValue] : undefined;
      if (code === undefined) throw new Error(`decodeMccWaferLinks: row ${i}: state is not one of wafer, none, unknown`);
      const visit = visitIds.values[visitIds.at[i] ?? -1];
      if (code === MCC_LINK_STATE.wafer) {
        if (!isNonBlank(visit)) throw new Error(`decodeMccWaferLinks: row ${i}: a wafer row needs a visit`);
      } else if (visit !== null) {
        throw new Error(`decodeMccWaferLinks: row ${i}: only a wafer row carries a visit`);
      }
      const pair = `${bar}\u0000${visit ?? ''}`;
      if (pairs.has(pair)) throw new Error(`decodeMccWaferLinks: row ${i}: the same bar and visit appear twice`);
      pairs.add(pair);
      const previous = state[bar];
      if (previous !== UNSET && previous !== code) throw new Error(`decodeMccWaferLinks: row ${i}: one bar has two states`);
      state[bar] = code;
      rowBar[i] = bar;
      rowVisit[i] = code === MCC_LINK_STATE.wafer ? (visit as string) : null;
    }
  }

  // Left out only after every row was judged: a chunk without rows for its bars was not read, so it is neither none nor unknown.
  for (let i = 0; i < barCount; i++) {
    if (state[i] === UNSET) throw new Error(`decodeMccWaferLinks: bar ${i} of the chunk has no link row`);
  }

  const rowVisitIndex = new Int32Array(rows.count).fill(-1);
  for (let i = 0; i < rows.count; i++) {
    const id = rowVisit[i];
    if (id === null) continue;
    const index = visits.indexOf.get(id);
    if (index === undefined) return { kind: 'missing_visit' };
    rowVisitIndex[i] = index;
    visitOffset[(rowBar[i] ?? 0) + 1] += 1;
  }
  for (let i = 0; i < barCount; i++) visitOffset[i + 1] += visitOffset[i];
  const visitOf = new Int32Array(visitOffset[barCount] ?? 0);
  const cursor = visitOffset.slice(0, barCount);
  for (let i = 0; i < rows.count; i++) {
    const index = rowVisitIndex[i] ?? -1;
    if (index < 0) continue;
    const bar = rowBar[i] ?? 0;
    visitOf[cursor[bar] ?? 0] = index;
    cursor[bar] = (cursor[bar] ?? 0) + 1;
  }
  return { kind: 'links', links: { barCount, state, visitOffset, visitOf } };
}

export type MccStayBar = Pick<MccBarRow, 'id' | 'start' | 'end' | 'fromId' | 'toId'>;
export type MccStayGap = { readonly from: number; readonly to: number; readonly moduleId: string | null };

export type MccModuleStay = {
  /** `stay`: the source's transfers confirm the wafer was in `moduleId` from `from` to `to`; `unknown`: something between could hide a leave and a return. */
  readonly state: 'stay' | 'unknown';
  /** null when the arriving and the leaving transfer name different Modules. */
  readonly moduleId: string | null;
  /** End of the transfer that brought the wafer; null when the period cut it away. */
  readonly from: number | null;
  /** Start of the transfer that took the wafer; null when the period cut it away. */
  readonly to: number | null;
  /** `to - from` in ms, only for a confirmed stay between two received transfers. */
  readonly ms: number | null;
};

/**
 * Builds the Module stays of one visit from its transfer bars, in `start`, `id` order (a bar received in two chunks counts once).
 * A stay runs from the transfer whose `toId` is the Module to the next one whose `fromId` is it; coming back is a new stay.
 * Between transfers that do not meet nothing is built and the stretch is returned as unknown, as is a stay with a `gap` or `unknown` row of
 * its Module, or a transfer through it whose link is unknown, in between. A stay that misses one transfer at the period's start or end has no length.
 */
export function mccModuleStays(bars: readonly MccStayBar[], gaps: readonly MccStayGap[], unknownTransfers: readonly MccStayBar[]): MccModuleStay[] {
  const transfers: { id: string; start: number; end: number; fromId: string; toId: string }[] = [];
  const seen = new Set<string>();
  for (const bar of bars) {
    if (bar.id === null || bar.fromId === null || bar.toId === null || seen.has(bar.id)) continue;
    seen.add(bar.id);
    transfers.push({ id: bar.id, start: bar.start, end: bar.end, fromId: bar.fromId, toId: bar.toId });
  }
  if (transfers.length === 0) return [];
  transfers.sort((a, b) => a.start - b.start || compareCodeUnits(a.id, b.id));

  const between = (
    arriving: { id: string; start: number; end: number; fromId: string; toId: string },
    leaving: { id: string; start: number; end: number; fromId: string; toId: string },
  ): MccModuleStay => {
    if (arriving.toId !== leaving.fromId || leaving.start < arriving.end) {
      return { state: 'unknown', moduleId: null, from: arriving.end, to: leaving.start, ms: null };
    }
    const moduleId = arriving.toId;
    const hidden =
      gaps.some(gap => (gap.moduleId === null || gap.moduleId === moduleId) && gap.from < leaving.start && gap.to > arriving.end) ||
      unknownTransfers.some(bar => (bar.fromId === moduleId || bar.toId === moduleId) && bar.start < leaving.start && bar.end > arriving.end);
    return { state: hidden ? 'unknown' : 'stay', moduleId, from: arriving.end, to: leaving.start, ms: hidden ? null : leaving.start - arriving.end };
  };

  const first = transfers[0];
  const last = transfers[transfers.length - 1];
  if (!first || !last) return [];
  const stays: MccModuleStay[] = [{ state: 'stay', moduleId: first.fromId, from: null, to: first.start, ms: null }];
  for (let i = 1; i < transfers.length; i++) {
    const prev = transfers[i - 1];
    const curr = transfers[i];
    if (prev && curr) stays.push(between(prev, curr));
  }
  stays.push({ state: 'stay', moduleId: last.toId, from: last.end, to: null, ms: null });
  return stays;
}
