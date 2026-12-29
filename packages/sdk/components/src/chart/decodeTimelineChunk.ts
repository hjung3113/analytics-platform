import type { ColumnarDictionaryColumn, ColumnarRows } from '@ap/contracts';
import type { TimelineColumns } from './timelineCalc';
import type { TimelineChunk } from './timelineTypes';

/**
 * Pure decoder turning one columnar chunk answer (`ColumnarRows`) into `TimelineChunk`,
 * `TimelineColumns`, and window-clipped `gap`/`unknown` intervals (#4934).
 */

export type TimelineChunkDecodeSpec = {
  /** Stable chunk identifier. */
  readonly key: string;
  /** Inclusive start of this chunk's half-open time window (whole epoch ms). */
  readonly from: number;
  /** Exclusive end of this chunk's half-open time window (whole epoch ms). */
  readonly to: number;
  /** Dictionary column names whose resolved values together identify a bar's kind. */
  readonly kindFields: readonly string[];
  /** Maps one distinct combination of `kindFields` values to a kind number in `0..65535`. */
  readonly kindOf: (values: readonly unknown[]) => number | undefined;
};

/** One accepted `gap` or `unknown` row clipped to the chunk window. `from` can equal `to`: a row ending exactly at the window's `from` has no length. */
export type TimelineChunkGap = {
  readonly state: 'gap' | 'unknown';
  readonly from: number;
  readonly to: number;
  readonly values: readonly unknown[];
};

export type DecodedTimelineChunk = {
  readonly chunk: TimelineChunk;
  readonly columns: TimelineColumns;
  readonly gaps: readonly TimelineChunkGap[];
};

const MAX_KIND = 65535;
const TYPE_INVALID = 0;
const TYPE_BAR = 1;
const TYPE_GAP = 2;
const TYPE_UNKNOWN = 3;

const EMPTY_F64 = new Float64Array(0);
const EMPTY_U16 = new Uint16Array(0);
const EMPTY_BAR_ID = (): string => '';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPlainColumn(columns: Record<string, unknown>, name: string, count: number): readonly unknown[] {
  if (!Object.hasOwn(columns, name)) {
    throw new Error(`decodeTimelineChunk: missing column '${name}'`);
  }
  const col = columns[name];
  if (!Array.isArray(col)) {
    throw new Error(`decodeTimelineChunk: column '${name}' must be an array`);
  }
  if (col.length !== count) {
    throw new Error(`decodeTimelineChunk: column '${name}' length does not match count`);
  }
  return col;
}

function readDictColumn(
  columns: Record<string, unknown>,
  name: string,
  count: number,
): ColumnarDictionaryColumn<unknown> {
  if (!Object.hasOwn(columns, name)) {
    throw new Error(`decodeTimelineChunk: missing column '${name}'`);
  }
  const col = columns[name];
  if (!isPlainRecord(col) || !Object.hasOwn(col, 'values') || !Object.hasOwn(col, 'at')) {
    throw new Error(`decodeTimelineChunk: column '${name}' must be a dictionary column`);
  }
  const { values, at } = col;
  if (!Array.isArray(values) || !Array.isArray(at)) {
    throw new Error(`decodeTimelineChunk: column '${name}' must be a dictionary column`);
  }
  if (at.length !== count) {
    throw new Error(`decodeTimelineChunk: column '${name}' length does not match count`);
  }
  return { values, at: at as number[] };
}

/** Module-scope closure factory so `barId` retains only the id array, never the whole columnar answer. */
function makeBarId(ids: readonly string[]): (index: number) => string {
  return (index: number): string => ids[index] ?? '';
}

function isValidKindNumber(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_KIND;
}

type KindTrieNode = {
  next?: Map<number, KindTrieNode>;
  kind?: number;
};

/** Reads and validates all kind dictionary indices for one row; shared by bars and gaps. */
function readKindIndices(
  kindAts: readonly (readonly number[])[],
  kindRadices: readonly number[],
  row: number,
  out: number[],
): void {
  for (let f = 0; f < kindAts.length; f++) {
    const atCol = kindAts[f];
    const radix = kindRadices[f] ?? 0;
    const idx = atCol ? atCol[row] : undefined;
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= radix) {
      throw new Error(`decodeTimelineChunk: row ${row}: invalid dictionary index`);
    }
    out[f] = idx;
  }
}

/** Resolves validated kind dictionary indices into field values; shared by bars and gaps. */
function resolveKindValues(
  kindValues: readonly (readonly unknown[])[],
  indices: readonly number[],
): unknown[] {
  const values: unknown[] = new Array(kindValues.length);
  for (let f = 0; f < kindValues.length; f++) {
    const valCol = kindValues[f];
    const idx = indices[f];
    values[f] = valCol !== undefined && idx !== undefined ? valCol[idx] : undefined;
  }
  return values;
}

/**
 * Decodes one columnar chunk answer into typed timeline arrays and window-clipped gaps.
 * Throws an `Error` naming the violated rule and row index (without echoing data values) on any malformed input.
 */
export function decodeTimelineChunk(
  rows: ColumnarRows,
  spec: TimelineChunkDecodeSpec,
): DecodedTimelineChunk {
  const { key, from, to, kindFields, kindOf } = spec;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || !(from < to)) {
    throw new Error('decodeTimelineChunk: chunk window must be whole numbers with from < to');
  }
  if (!isPlainRecord(rows) || typeof rows.count !== 'number' || !Number.isSafeInteger(rows.count) || rows.count < 0) {
    throw new Error('decodeTimelineChunk: invalid columnar count');
  }
  if (!isPlainRecord(rows.columns)) {
    throw new Error('decodeTimelineChunk: invalid columnar columns');
  }

  const count = rows.count;
  const columns = rows.columns;

  if (count === 0) {
    if (Object.keys(columns).length !== 0) {
      throw new Error('decodeTimelineChunk: empty columnar answer must have no columns');
    }
    return {
      chunk: { key, from, to, start: EMPTY_F64, end: EMPTY_F64, carried: 0, barId: EMPTY_BAR_ID },
      columns: { kind: EMPTY_U16 },
      gaps: [],
    };
  }

  const typeCol = readDictColumn(columns, 'type', count);
  const idCol = readPlainColumn(columns, 'id', count);
  const startCol = readPlainColumn(columns, 'start', count);
  const endCol = readPlainColumn(columns, 'end', count);

  const kLen = kindFields.length;
  const kindValues: (readonly unknown[])[] = new Array(kLen);
  const kindAts: (readonly number[])[] = new Array(kLen);
  const kindRadices: number[] = new Array(kLen);

  for (let f = 0; f < kLen; f++) {
    const field = kindFields[f];
    if (field === undefined) continue;
    const col = readDictColumn(columns, field, count);
    kindValues[f] = col.values;
    kindAts[f] = col.at;
    kindRadices[f] = col.values.length;
  }

  const typeValues = typeCol.values;
  const typeAt = typeCol.at;
  const typeValLen = typeValues.length;
  const typeCodes = new Uint8Array(typeValLen);
  for (let i = 0; i < typeValLen; i++) {
    const v = typeValues[i];
    if (v === 'bar') typeCodes[i] = TYPE_BAR;
    else if (v === 'gap') typeCodes[i] = TYPE_GAP;
    else if (v === 'unknown') typeCodes[i] = TYPE_UNKNOWN;
    else typeCodes[i] = TYPE_INVALID;
  }

  const startBuf = new Float64Array(count);
  const endBuf = new Float64Array(count);
  const kindBuf = new Uint16Array(count);
  const barIds: string[] = [];
  const seenIds = new Set<string>();
  const gaps: TimelineChunkGap[] = [];

  const kindRoot: KindTrieNode = {};
  const kindIdxBuf: number[] = new Array(kLen);

  let barCount = 0;
  let carried = 0;
  let prevStart = -Infinity;

  for (let i = 0; i < count; i++) {
    const tIdx = typeAt[i];
    if (typeof tIdx !== 'number' || !Number.isInteger(tIdx) || tIdx < 0 || tIdx >= typeValLen) {
      throw new Error(`decodeTimelineChunk: row ${i}: invalid dictionary index`);
    }
    const tCode = typeCodes[tIdx] ?? TYPE_INVALID;
    if (tCode === TYPE_INVALID) {
      throw new Error(`decodeTimelineChunk: row ${i}: unknown row type`);
    }

    const s = startCol[i];
    const e = endCol[i];
    if (typeof s !== 'number' || !Number.isSafeInteger(s) || typeof e !== 'number' || !Number.isSafeInteger(e)) {
      throw new Error(`decodeTimelineChunk: row ${i}: time must be a whole number`);
    }
    if (e < s) {
      throw new Error(`decodeTimelineChunk: row ${i}: end is before start`);
    }
    if (s < prevStart) {
      throw new Error(`decodeTimelineChunk: row ${i}: starts must be in non-decreasing order`);
    }
    prevStart = s;

    // Allowed: start < to and end >= from (a carried row may end exactly at from).
    if (s >= to || e < from) {
      throw new Error(`decodeTimelineChunk: row ${i}: row does not touch chunk window`);
    }

    readKindIndices(kindAts, kindRadices, i, kindIdxBuf);

    if (tCode === TYPE_BAR) {
      const id = idCol[i];
      if (typeof id !== 'string' || id.length === 0 || (id.charCodeAt(0) <= 32 && id.trim().length === 0)) {
        throw new Error(`decodeTimelineChunk: row ${i}: bar id is missing`);
      }
      if (seenIds.has(id)) {
        throw new Error(`decodeTimelineChunk: row ${i}: duplicate bar id`);
      }
      seenIds.add(id);

      let node = kindRoot;
      for (let f = 0; f < kLen; f++) {
        const idx = kindIdxBuf[f] ?? 0;
        let children = node.next;
        if (!children) {
          children = new Map();
          node.next = children;
        }
        let child = children.get(idx);
        if (!child) {
          child = {};
          children.set(idx, child);
        }
        node = child;
      }

      let kindNum = node.kind;
      if (kindNum === undefined) {
        const resolved = kindOf(resolveKindValues(kindValues, kindIdxBuf));
        if (!isValidKindNumber(resolved)) {
          throw new Error(`decodeTimelineChunk: row ${i}: invalid kind`);
        }
        node.kind = resolved;
        kindNum = resolved;
      }

      if (s < from) carried++;
      startBuf[barCount] = s;
      endBuf[barCount] = e;
      kindBuf[barCount] = kindNum;
      barIds.push(id);
      barCount++;
    } else {
      // Every accepted gap or unknown row gives exactly one gap, clipped to the window. One ending exactly at
      // from has no length (from === to): a caller that checks a row's values sees it, and leaves it out itself.
      const gapFrom = s < from ? from : s;
      const gapTo = e > to ? to : e;
      gaps.push({
        state: tCode === TYPE_GAP ? 'gap' : 'unknown',
        from: gapFrom,
        to: gapTo,
        values: resolveKindValues(kindValues, kindIdxBuf),
      });
    }
  }

  const start = barCount === count ? startBuf : startBuf.slice(0, barCount);
  const end = barCount === count ? endBuf : endBuf.slice(0, barCount);
  const kind = barCount === count ? kindBuf : kindBuf.slice(0, barCount);

  return {
    chunk: {
      key,
      from,
      to,
      start,
      end,
      carried,
      barId: makeBarId(barIds),
    },
    columns: { kind },
    gaps,
  };
}
