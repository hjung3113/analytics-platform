/** Pure MCC wafer reads: the visit list, one chunk of wafer links, and one visit-motions batch (#4934, #4922). */
import { isValidColumnarRows, type ColumnarRows } from '@ap/contracts';
import type { TimelineChunk } from '@ap/components';
import {
  MCC_VISIT_MOTIONS_DICTIONARY,
  MCC_WAFER_LINKS_DICTIONARY,
  MCC_WAFER_VISITS_DICTIONARY,
  mccVisitIdsProblem,
  type MccVisitMotionRowType,
  type MccWaferVisitRow,
  type MccWaferVisitState,
} from './endpoints';
import type { MccSummary } from './summary';

type Dictionary = { readonly values: readonly unknown[]; readonly at: readonly number[] };
type Column = readonly unknown[] | Dictionary;

const VISIT_STATES: Record<string, MccWaferVisitState> = { known: 'known', outside: 'outside', unknown: 'unknown' };

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNullableId(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return compareCodeUnits(a, b);
}

/** Validates `{ count, columns }` via `@ap/contracts` `isValidColumnarRows` and exact column set without echoing values. */
function requireColumnarAnswer(
  rows: unknown,
  dictionary: readonly string[],
  expectedColumns: readonly string[],
  reader: string,
): { readonly count: number; readonly columns: Record<string, Column> } {
  if (!isValidColumnarRows(rows, { dictionary })) {
    throw new Error(`${reader}: invalid columnar answer`);
  }
  const { count, columns } = rows;
  if (count === 0) return { count: 0, columns: {} };
  const present = Object.keys(columns);
  const missing = expectedColumns.find(name => !Object.hasOwn(columns, name));
  if (missing !== undefined || present.length !== expectedColumns.length) {
    throw new Error(`${reader}: column set does not match the contract`);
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

/** When `visits` is omitted or null, structural checks still run and a valid chunk returns `{ kind: 'unjoined' }` without joining visit IDs. */
export type MccWaferLinksCheckResult = MccWaferLinksResult | { readonly kind: 'unjoined' };

/**
 * Reads one `mcc.waferLinks` chunk for the decoded bars of the same chunk.
 * Throws when the chunk is malformed: a bar that is not in the chunk, a bar without a row, two states or the same pair on one bar, a visit on a row that carries none.
 * When `visits` is omitted or null, checks structure only and returns `{ kind: 'unjoined' }` if valid.
 * Keeps one byte and two offsets a bar: a day of the measuring equipment holds no object a bar.
 */
export function decodeMccWaferLinks(rows: ColumnarRows, bars: MccLinkBars, visits: MccWaferVisits): MccWaferLinksResult;
export function decodeMccWaferLinks(rows: ColumnarRows, bars: MccLinkBars, visits?: MccWaferVisits | null): MccWaferLinksCheckResult;
export function decodeMccWaferLinks(rows: ColumnarRows, bars: MccLinkBars, visits?: MccWaferVisits | null): MccWaferLinksCheckResult {
  const barCount = bars.start.length;
  const { count, columns } = requireColumnarAnswer(rows, MCC_WAFER_LINKS_DICTIONARY, ['barId', 'state', 'visitId'], 'decodeMccWaferLinks');
  const barIndex = new Map<string, number>();
  for (let i = 0; i < barCount; i++) barIndex.set(bars.barId(i), i);
  const state = new Uint8Array(barCount).fill(UNSET);
  const visitOffset = visits ? new Uint32Array(barCount + 1) : null;
  // Per link row: the bar's position and the index of any resolved visit.
  const rowBar = visits ? new Int32Array(count) : null;
  const rowVisitIndex = visits ? new Int32Array(count).fill(-1) : null;
  let missingVisit = false;

  if (count > 0) {
    const barId = columns.barId as readonly unknown[];
    const states = columns.state as Dictionary;
    const visitIds = columns.visitId as Dictionary;
    let previousId: string | null = null;
    let previousVisit: string | null = null;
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
      const previous = state[bar];
      if (previous !== UNSET && previous !== code) throw new Error(`decodeMccWaferLinks: row ${i}: one bar has two states`);
      const rowVisitId = typeof visit === 'string' ? visit : null;
      if (previousId !== null) {
        const order = compareNullableId(id, previousId) || compareNullableId(rowVisitId, previousVisit);
        if (order === 0) throw new Error(`decodeMccWaferLinks: row ${i}: the same bar and visit appear twice`);
        if (order < 0) throw new Error(`decodeMccWaferLinks: row ${i}: rows are out of order`);
      }
      previousId = id;
      previousVisit = rowVisitId;
      state[bar] = code;
      if (visits && rowBar && rowVisitIndex && visitOffset) {
        rowBar[i] = bar;
        if (rowVisitId !== null) {
          const index = visits.indexOf.get(rowVisitId);
          if (index === undefined) missingVisit = true;
          else {
            rowVisitIndex[i] = index;
            visitOffset[bar + 1] += 1;
          }
        }
      }
    }
  }

  // Left out only after every row was judged: a chunk without rows for its bars was not read, so it is neither none nor unknown.
  for (let i = 0; i < barCount; i++) {
    if (state[i] === UNSET) throw new Error(`decodeMccWaferLinks: bar ${i} of the chunk has no link row`);
  }

  if (!visits || !visitOffset || !rowBar || !rowVisitIndex) return { kind: 'unjoined' };
  if (missingVisit) return { kind: 'missing_visit' };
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

/** Codes of `MccVisitMotionRowType` in `MccVisitMotions.type`. */
export const MCC_VISIT_MOTION_TYPE = { bar: 0, unlinked: 1, gap: 2, unknown: 3 } as const;
const VISIT_MOTION_TYPES: Record<MccVisitMotionRowType, number> = {
  bar: MCC_VISIT_MOTION_TYPE.bar,
  unlinked: MCC_VISIT_MOTION_TYPE.unlinked,
  gap: MCC_VISIT_MOTION_TYPE.gap,
  unknown: MCC_VISIT_MOTION_TYPE.unknown,
};

export type MccVisitMotions = {
  /** Requested visit IDs in the order requested. */
  readonly visitIds: readonly string[];
  /** Index into `visitIds` by `visitId`. */
  readonly visitIndexOf: ReadonlyMap<string, number>;
  /** Requested visit IDs (in requested order) that received no `bar` row ("읽지 못함"). */
  readonly missing: readonly string[];
  /** Total decoded rows (bars + shared not-known rows + per-visit holes). */
  readonly rowCount: number;
  /** Per-visit CSR slices of bar rows (`type === bar`) in `start`, `id` order: `barRows[barOffset[v] .. barOffset[v + 1])`. */
  readonly barOffset: Uint32Array;
  /** Row indices into the typed columns for each visit's own bars. */
  readonly barRows: Uint32Array;
  /** Per-visit CSR slices of declared hole rows (`type === unknown`, `visitId !== null`, `moduleId === null`) in `start` order. */
  readonly holeOffset: Uint32Array;
  /** Row indices into the typed columns for each visit's declared holes. */
  readonly holeRows: Uint32Array;
  /** Row indices into the typed columns for shared (`visitId === null`) not-known rows (`unlinked`, `gap`, `unknown`) in `start`, `id` order. */
  readonly notKnownRows: Uint32Array;
  /** Typed columns of length `rowCount` (no object per bar or not-known row). */
  readonly type: Uint8Array;
  /** Index into `visitIds` (`0..visitIds.length - 1`) for `bar` and hole rows; `-1` for shared `visitId === null` rows. */
  readonly visitIndex: Int16Array;
  readonly start: Float64Array;
  readonly end: Float64Array;
  readonly id: readonly (string | null)[];
  readonly moduleDict: readonly string[];
  readonly moduleId: Int32Array;
  readonly motionDict: readonly string[];
  readonly motion: Int32Array;
  readonly fromId: Int32Array;
  readonly toId: Int32Array;
};

/** `missing_module`: a row names a Module absent from `mcc.summary`, so the screen shows "could not be read" with a refresh. */
export type MccVisitMotionsResult =
  | { readonly kind: 'motions'; readonly motions: MccVisitMotions }
  | { readonly kind: 'missing_module' };

/**
 * Decodes one `mcc.visitMotions` answer into typed columns with per-visit bar slices, per-visit hole slices,
 * shared (`visitId: null`) not-known rows, and `missing` for requested visits with no bar row.
 * Refuses malformed shape, invalid requested visits, unasked visits, out-of-order rows, duplicate or conflicting bar ids,
 * reversed times, invalid types, or invalid route/null fields without echoing values.
 * After structural checks pass, returns `{ kind: 'missing_module' }` if any non-null Module ID is absent from `summary.modules`.
 */
export function decodeMccVisitMotions(
  rows: ColumnarRows,
  requestedVisitIds: readonly string[],
  summary: Pick<MccSummary, 'modules'>,
): MccVisitMotionsResult {
  const reqProblem = mccVisitIdsProblem(requestedVisitIds);
  if (reqProblem !== null) throw new Error(`decodeMccVisitMotions: ${reqProblem}`);

  const visitIds = [...requestedVisitIds];
  const visitIndexOf = new Map<string, number>();
  for (let i = 0; i < visitIds.length; i++) {
    const vid = visitIds[i];
    if (vid !== undefined) visitIndexOf.set(vid, i);
  }

  const { count, columns } = requireColumnarAnswer(
    rows,
    MCC_VISIT_MOTIONS_DICTIONARY,
    ['visitId', 'type', 'id', 'start', 'end', 'moduleId', 'motion', 'fromId', 'toId'],
    'decodeMccVisitMotions',
  );

  const visitCount = visitIds.length;
  const barOffset = new Uint32Array(visitCount + 1);
  const holeOffset = new Uint32Array(visitCount + 1);

  if (count === 0) {
    return {
      kind: 'motions',
      motions: {
        visitIds,
        visitIndexOf,
        missing: [...visitIds],
        rowCount: 0,
        barOffset,
        barRows: new Uint32Array(0),
        holeOffset,
        holeRows: new Uint32Array(0),
        notKnownRows: new Uint32Array(0),
        type: new Uint8Array(0),
        visitIndex: new Int16Array(0),
        start: new Float64Array(0),
        end: new Float64Array(0),
        id: [],
        moduleDict: [],
        moduleId: new Int32Array(0),
        motionDict: [],
        motion: new Int32Array(0),
        fromId: new Int32Array(0),
        toId: new Int32Array(0),
      },
    };
  }

  const visitCol = columns.visitId as Dictionary;
  const typeCol = columns.type as Dictionary;
  const idCol = columns.id as readonly unknown[];
  const startCol = columns.start as readonly unknown[];
  const endCol = columns.end as readonly unknown[];
  const moduleCol = columns.moduleId as Dictionary;
  const motionCol = columns.motion as Dictionary;
  const fromCol = columns.fromId as Dictionary;
  const toCol = columns.toId as Dictionary;

  const type = new Uint8Array(count);
  const visitIndex = new Int16Array(count);
  const start = new Float64Array(count);
  const end = new Float64Array(count);
  const id = new Array<string | null>(count);
  const moduleDict: string[] = [];
  const moduleToIdx = new Map<string, number>();
  const motionDict: string[] = [];
  const motionToIdx = new Map<string, number>();
  const moduleId = new Int32Array(count).fill(-1);
  const motion = new Int32Array(count).fill(-1);
  const fromId = new Int32Array(count).fill(-1);
  const toId = new Int32Array(count).fill(-1);

  const internModule = (value: string): number => {
    let idx = moduleToIdx.get(value);
    if (idx === undefined) {
      idx = moduleDict.length;
      moduleDict.push(value);
      moduleToIdx.set(value, idx);
    }
    return idx;
  };
  const internMotion = (value: string): number => {
    let idx = motionToIdx.get(value);
    if (idx === undefined) {
      idx = motionDict.length;
      motionDict.push(value);
      motionToIdx.set(value, idx);
    }
    return idx;
  };

  const firstBarRow = new Map<string, number>();
  const seenUnlinkedIds = new Set<string>();
  let sharedNotKnownCount = 0;
  let prevStart = -Infinity;
  let prevId: string | null = null;
  let prevVisitId: string | null = null;

  for (let i = 0; i < count; i++) {
    const rawType = typeCol.values[typeCol.at[i] ?? -1];
    const typeCode = typeof rawType === 'string' && Object.hasOwn(VISIT_MOTION_TYPES, rawType)
      ? VISIT_MOTION_TYPES[rawType as MccVisitMotionRowType]
      : undefined;
    if (typeCode === undefined) throw new Error(`decodeMccVisitMotions: row ${i}: invalid row type`);

    const rawVisit = visitCol.values[visitCol.at[i] ?? -1];
    let rowVisit: string | null = null;
    let vIdx = -1;
    if (typeCode === MCC_VISIT_MOTION_TYPE.bar) {
      if (!isNonBlank(rawVisit)) throw new Error(`decodeMccVisitMotions: row ${i}: bar row requires a non-blank visit id`);
      const resolved = visitIndexOf.get(rawVisit);
      if (resolved === undefined) throw new Error(`decodeMccVisitMotions: row ${i}: visit was not requested`);
      rowVisit = rawVisit;
      vIdx = resolved;
    } else if (typeCode === MCC_VISIT_MOTION_TYPE.unlinked || typeCode === MCC_VISIT_MOTION_TYPE.gap) {
      if (rawVisit !== null) throw new Error(`decodeMccVisitMotions: row ${i}: unlinked or gap row must have null visitId`);
    } else if (rawVisit !== null) {
      if (!isNonBlank(rawVisit)) throw new Error(`decodeMccVisitMotions: row ${i}: hole row visit id must be non-blank or null`);
      const resolved = visitIndexOf.get(rawVisit);
      if (resolved === undefined) throw new Error(`decodeMccVisitMotions: row ${i}: visit was not requested`);
      rowVisit = rawVisit;
      vIdx = resolved;
    }

    const rawStart = startCol[i];
    const rawEnd = endCol[i];
    if (!isWholeNumber(rawStart) || !isWholeNumber(rawEnd)) {
      throw new Error(`decodeMccVisitMotions: row ${i}: start and end must be whole-number wallclock ms`);
    }
    if (rawEnd < rawStart) {
      throw new Error(`decodeMccVisitMotions: row ${i}: end is before start`);
    }

    const rawId = idCol[i];
    const rawMod = moduleCol.values[moduleCol.at[i] ?? -1];
    const rawMotion = motionCol.values[motionCol.at[i] ?? -1];
    const rawFrom = fromCol.values[fromCol.at[i] ?? -1];
    const rawTo = toCol.values[toCol.at[i] ?? -1];

    let rowId: string | null = null;
    if (typeCode === MCC_VISIT_MOTION_TYPE.bar || typeCode === MCC_VISIT_MOTION_TYPE.unlinked) {
      if (!isNonBlank(rawId)) throw new Error(`decodeMccVisitMotions: row ${i}: bar or unlinked row requires a non-blank id`);
      if (!isNonBlank(rawMod)) throw new Error(`decodeMccVisitMotions: row ${i}: bar or unlinked row requires a moduleId`);
      if (!isNonBlank(rawMotion)) throw new Error(`decodeMccVisitMotions: row ${i}: bar or unlinked row requires a motion`);
      const hasFrom = rawFrom !== null;
      const hasTo = rawTo !== null;
      if (hasFrom !== hasTo) throw new Error(`decodeMccVisitMotions: row ${i}: incomplete route`);
      if (hasFrom && (!isNonBlank(rawFrom) || !isNonBlank(rawTo))) {
        throw new Error(`decodeMccVisitMotions: row ${i}: route module ids must be non-blank strings`);
      }
      if (typeCode === MCC_VISIT_MOTION_TYPE.bar) {
        if (seenUnlinkedIds.has(rawId)) {
          throw new Error(`decodeMccVisitMotions: row ${i}: bar id conflicts with unlinked row`);
        }
        const first = firstBarRow.get(rawId);
        if (first === undefined) {
          firstBarRow.set(rawId, i);
        } else if (
          startCol[first] !== rawStart || endCol[first] !== rawEnd ||
          moduleCol.values[moduleCol.at[first] ?? -1] !== rawMod ||
          motionCol.values[motionCol.at[first] ?? -1] !== rawMotion ||
          fromCol.values[fromCol.at[first] ?? -1] !== rawFrom ||
          toCol.values[toCol.at[first] ?? -1] !== rawTo
        ) {
          throw new Error(`decodeMccVisitMotions: row ${i}: conflicting facts for one bar id`);
        }
      } else {
        if (firstBarRow.has(rawId)) {
          throw new Error(`decodeMccVisitMotions: row ${i}: unlinked id conflicts with bar row`);
        }
        if (seenUnlinkedIds.has(rawId)) {
          throw new Error(`decodeMccVisitMotions: row ${i}: duplicate unlinked bar id`);
        }
        seenUnlinkedIds.add(rawId);
      }
      rowId = rawId;
      moduleId[i] = internModule(rawMod);
      motion[i] = internMotion(rawMotion);
      if (hasFrom) {
        fromId[i] = internModule(rawFrom as string);
        toId[i] = internModule(rawTo as string);
      }
    } else {
      if (rawId !== null) throw new Error(`decodeMccVisitMotions: row ${i}: gap or unknown row must have null id`);
      if (rawMotion !== null) throw new Error(`decodeMccVisitMotions: row ${i}: gap or unknown row must have null motion`);
      if (rawFrom !== null || rawTo !== null) throw new Error(`decodeMccVisitMotions: row ${i}: gap or unknown row must have null route`);
      if (vIdx >= 0 && rawMod !== null) {
        throw new Error(`decodeMccVisitMotions: row ${i}: visit-scoped unknown hole row must have null moduleId`);
      }
      if (rawMod !== null) {
        if (!isNonBlank(rawMod)) throw new Error(`decodeMccVisitMotions: row ${i}: gap or unknown moduleId must be non-blank or null`);
        moduleId[i] = internModule(rawMod);
      }
    }

    if (i > 0) {
      const cmp = rawStart - prevStart || compareNullableId(rowId, prevId) || compareNullableId(rowVisit, prevVisitId);
      if (cmp < 0) throw new Error(`decodeMccVisitMotions: row ${i}: rows are out of order`);
      if (cmp === 0 && typeCode === MCC_VISIT_MOTION_TYPE.bar) {
        throw new Error(`decodeMccVisitMotions: row ${i}: duplicate bar id and visit pair`);
      }
    }
    prevStart = rawStart;
    prevId = rowId;
    prevVisitId = rowVisit;

    type[i] = typeCode;
    visitIndex[i] = vIdx;
    start[i] = rawStart;
    end[i] = rawEnd;
    id[i] = rowId;

    if (typeCode === MCC_VISIT_MOTION_TYPE.bar) {
      barOffset[vIdx + 1] = (barOffset[vIdx + 1] ?? 0) + 1;
    } else if (vIdx >= 0) {
      holeOffset[vIdx + 1] = (holeOffset[vIdx + 1] ?? 0) + 1;
    } else {
      sharedNotKnownCount += 1;
    }
  }

  // Only after every row passes structural and ordering checks: verify all referenced Modules exist in summary.
  const knownModules = new Set(summary.modules.map(m => m.id));
  for (const modId of moduleDict) {
    if (!knownModules.has(modId)) return { kind: 'missing_module' };
  }

  const missing: string[] = [];
  for (let v = 0; v < visitCount; v++) {
    const vid = visitIds[v];
    if ((barOffset[v + 1] ?? 0) === 0 && vid !== undefined) missing.push(vid);
    barOffset[v + 1] = (barOffset[v + 1] ?? 0) + (barOffset[v] ?? 0);
    holeOffset[v + 1] = (holeOffset[v + 1] ?? 0) + (holeOffset[v] ?? 0);
  }
  const barRows = new Uint32Array(barOffset[visitCount] ?? 0);
  const holeRows = new Uint32Array(holeOffset[visitCount] ?? 0);
  const notKnownRows = new Uint32Array(sharedNotKnownCount);
  const barCursor = barOffset.slice(0, visitCount);
  const holeCursor = holeOffset.slice(0, visitCount);
  let sharedCursor = 0;

  for (let i = 0; i < count; i++) {
    const vIdx = visitIndex[i] ?? -1;
    if (type[i] === MCC_VISIT_MOTION_TYPE.bar) {
      const pos = barCursor[vIdx] ?? 0;
      barRows[pos] = i;
      barCursor[vIdx] = pos + 1;
    } else if (vIdx >= 0) {
      const pos = holeCursor[vIdx] ?? 0;
      holeRows[pos] = i;
      holeCursor[vIdx] = pos + 1;
    } else {
      notKnownRows[sharedCursor++] = i;
    }
  }

  return {
    kind: 'motions',
    motions: {
      visitIds,
      visitIndexOf,
      missing,
      rowCount: count,
      barOffset,
      barRows,
      holeOffset,
      holeRows,
      notKnownRows,
      type,
      visitIndex,
      start,
      end,
      id,
      moduleDict,
      moduleId,
      motionDict,
      motion,
      fromId,
      toId,
    },
  };
}
