import type { TimelineChunk, TimelineColumns } from '@ap/components';
import { wallClockEpochMs } from '@ap/contracts';
import type { MccSummary } from './summary';
import type { MccChunkPart } from './timelineLayers';

export const BAR_LIST_LIMIT = 5_000;
export const BAR_SCATTER_LIMIT = 8_000;

export type RangeBarRef = {
  readonly chunk: TimelineChunk;
  readonly chunkKey: string;
  readonly index: number;
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly kind: number;
};

export type RangeBarsResult = {
  readonly range: readonly [number, number];
  /** Total bars belonging to `[from, to)` across ready chunks (`started + carriedIn`), each bar once. */
  readonly total: number;
  readonly started: number;
  /** Bars that started before `from` and end after it. */
  readonly carriedIn: number;
  /** First `listLimit` bars by start time. */
  readonly listBars: readonly RangeBarRef[];
  /** True when `total > listLimit`. */
  readonly listTruncated: boolean;
  /** Present when the chosen bar belongs to `[from, to)` but sits past `listLimit`. */
  readonly extraSelected: RangeBarRef | null;
  /** Unique chunk keys referenced by `listBars` and `extraSelected`. */
  readonly listChunkKeys: readonly string[];
  /** Total plottable scatter points (`from <= start < to && end < domainEnd`). */
  readonly scatterTotal: number;
  /** Scatter points when `scatterTotal <= scatterLimit`; empty when over limit or `collectScatter` is false. */
  readonly scatterBars: readonly RangeBarRef[];
  /** True when `scatterTotal > scatterLimit`. */
  readonly scatterOverLimit: boolean;
  /** Bars starting in `[from, to)` whose end reaches or passes `domainEnd`. */
  readonly cutAtDomainEnd: number;
  /** Summary chunk counts overlapping `[from, to)`. */
  readonly overlappingChunks: number;
  readonly readyChunks: number;
  readonly readingChunks: number;
  readonly failedChunks: number;
  /** True when any overlapping chunk is still reading or failed. */
  readonly partial: boolean;
  /** True when any source gap overlaps `[from, to)`. */
  readonly hasGap: boolean;
};

export type SelectRangeBarsOptions = {
  readonly listLimit?: number;
  readonly scatterLimit?: number;
  readonly domainEnd: number;
  readonly selectedBarId?: string | null;
  readonly selectedLocation?: { readonly chunk: TimelineChunk; readonly index: number } | null;
  readonly collectList?: boolean;
  readonly collectScatter?: boolean;
};

type ReadyEntry = {
  readonly chunk: TimelineChunk;
  readonly columns: TimelineColumns;
};

function hasStartChunk(ordered: readonly ReadyEntry[], start: number): boolean {
  let lo = 0;
  let hi = ordered.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const entry = ordered[mid];
    if (!entry) break;
    const { chunk } = entry;
    if (start < chunk.from) hi = mid - 1;
    else if (start >= chunk.to) lo = mid + 1;
    else return true;
  }
  return false;
}

/**
 * Selects the bars belonging to half-open `[from, to)` for both the bar list and the scatter panel.
 * Matches `sumTimelineRange` ownership (`started` + `carriedIn`), stops collecting at each panel's limit
 * while counting all matching bars, and reports overlapping chunk read/fail/gap status.
 */
export function selectRangeBars(
  summary: Pick<MccSummary, 'chunks'>,
  parts: ReadonlyMap<string, MccChunkPart> | undefined,
  range: readonly [number, number],
  options: SelectRangeBarsOptions,
): RangeBarsResult {
  const [from, to] = range;
  const listLimit = options.listLimit ?? BAR_LIST_LIMIT;
  const scatterLimit = options.scatterLimit ?? BAR_SCATTER_LIMIT;
  const domainEnd = options.domainEnd;
  const selectedBarId = options.selectedBarId ?? null;
  const selectedLocation = options.selectedLocation ?? null;
  const collectList = options.collectList ?? true;
  const collectScatter = options.collectScatter ?? true;

  let overlappingChunks = 0;
  let readyChunks = 0;
  let readingChunks = 0;
  let failedChunks = 0;
  const readyEntries: ReadyEntry[] = [];

  let hasGap = false;
  for (const { key, params } of summary.chunks) {
    const part = parts?.get(key);
    const chunkFrom = wallClockEpochMs(params.from);
    const chunkTo = wallClockEpochMs(params.to);
    const overlaps = from < to && chunkFrom !== null && chunkTo !== null && chunkFrom < to && chunkTo > from;
    if (overlaps) {
      overlappingChunks++;
      if (!part || part.status === 'waiting' || part.status === 'reading') readingChunks++;
      else if (part.status === 'failed') failedChunks++;
      else readyChunks++;
    }
    if (part?.status === 'ready') {
      readyEntries.push({ chunk: part.data.chunk, columns: part.data.columns });
      if (overlaps && !hasGap && part.data.gaps.some(gap => gap.from < to && gap.to > from)) {
        hasGap = true;
      }
    }
  }

  const partial = readingChunks > 0 || failedChunks > 0;

  if (!(from < to) || readyEntries.length === 0) {
    return {
      range: [from, to],
      total: 0,
      started: 0,
      carriedIn: 0,
      listBars: [],
      listTruncated: false,
      extraSelected: null,
      listChunkKeys: [],
      scatterTotal: 0,
      scatterBars: [],
      scatterOverLimit: false,
      cutAtDomainEnd: 0,
      overlappingChunks,
      readyChunks,
      readingChunks,
      failedChunks,
      partial,
      hasGap,
    };
  }

  readyEntries.sort((a, b) => a.chunk.from - b.chunk.from || a.chunk.to - b.chunk.to);

  // Pass 1: owned carried bars (same ownership rule as sumTimelineRange).
  const seenCarried = new Set<string>();
  const ownedCarried: RangeBarRef[] = [];
  for (let c = 0; c < readyEntries.length; c++) {
    const entry = readyEntries[c];
    if (!entry) continue;
    const { chunk, columns } = entry;
    if (chunk.carried <= 0) continue;
    const carriedEnd = Math.min(chunk.carried, chunk.start.length, chunk.end.length, columns.kind.length);
    for (let i = 0; i < carriedEnd; i++) {
      const s = chunk.start[i];
      if (s === undefined || s >= to) break;
      if (hasStartChunk(readyEntries, s)) continue;
      const id = chunk.barId(i);
      if (seenCarried.has(id)) continue;
      seenCarried.add(id);
      const e = chunk.end[i] ?? s;
      if (s < from && !(e > from)) continue;
      ownedCarried.push({
        chunk,
        chunkKey: chunk.key,
        index: i,
        id,
        start: s,
        end: e,
        kind: columns.kind[i] ?? 0,
      });
    }
  }
  if (ownedCarried.length > 1) {
    ownedCarried.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  let total = 0;
  let started = 0;
  let carriedIn = 0;
  let cutAtDomainEnd = 0;
  let scatterTotal = 0;
  let scatterOverLimit = false;
  let selectedInList = false;
  let extraSelected: RangeBarRef | null = null;
  const listBars: RangeBarRef[] = [];
  const scatterBars: RangeBarRef[] = [];
  const listChunkKeySet = new Set<string>();

  const recordList = (ref: RangeBarRef) => {
    listBars.push(ref);
    listChunkKeySet.add(ref.chunkKey);
    if (selectedBarId !== null && ref.id === selectedBarId) selectedInList = true;
  };

  const visitRef = (ref: RangeBarRef) => {
    total++;
    const isCarriedIn = ref.start < from;
    if (isCarriedIn) {
      carriedIn++;
    } else {
      started++;
      if (ref.end >= domainEnd) {
        cutAtDomainEnd++;
      } else {
        scatterTotal++;
        if (collectScatter && !scatterOverLimit) {
          if (scatterTotal > scatterLimit) {
            scatterOverLimit = true;
            scatterBars.length = 0;
          } else {
            scatterBars.push(ref);
          }
        }
      }
    }
    if (collectList) {
      if (listBars.length < listLimit) {
        recordList(ref);
      } else if (selectedBarId !== null && !selectedInList && extraSelected === null && ref.id === selectedBarId) {
        extraSelected = ref;
        listChunkKeySet.add(ref.chunkKey);
      }
    }
  };

  const visitOwn = (chunk: TimelineChunk, columns: TimelineColumns, index: number, s: number, e: number) => {
    total++;
    const needList = collectList && listBars.length < listLimit;
    let needExtra = false;
    if (collectList && !needList && selectedBarId !== null && !selectedInList && extraSelected === null) {
      needExtra = selectedLocation !== null
        ? selectedLocation.chunk === chunk && selectedLocation.index === index
        : chunk.barId(index) === selectedBarId;
    }

    let needScatter = false;
    const isCarriedIn = s < from;
    if (isCarriedIn) {
      carriedIn++;
    } else {
      started++;
      if (e >= domainEnd) {
        cutAtDomainEnd++;
      } else {
        scatterTotal++;
        if (collectScatter && !scatterOverLimit) {
          if (scatterTotal > scatterLimit) {
            scatterOverLimit = true;
            scatterBars.length = 0;
          } else {
            needScatter = true;
          }
        }
      }
    }

    if (!needList && !needExtra && !needScatter) return;

    const ref: RangeBarRef = {
      chunk,
      chunkKey: chunk.key,
      index,
      id: chunk.barId(index),
      start: s,
      end: e,
      kind: columns.kind[index] ?? 0,
    };
    if (needList) recordList(ref);
    else if (needExtra) {
      extraSelected = ref;
      listChunkKeySet.add(ref.chunkKey);
    }
    if (needScatter) scatterBars.push(ref);
  };

  // Pass 2: stream own bars in chunk order, 2-way merging with sorted ownedCarried.
  let carriedIdx = 0;
  for (let c = 0; c < readyEntries.length; c++) {
    const entry = readyEntries[c];
    if (!entry) continue;
    const { chunk, columns } = entry;
    if (chunk.from >= to) break;
    const len = Math.min(chunk.start.length, chunk.end.length, columns.kind.length);
    const ownStart = chunk.carried > 0 ? Math.min(chunk.carried, len) : 0;
    for (let i = ownStart; i < len; i++) {
      const s = chunk.start[i];
      if (s === undefined || s >= to) break;
      const e = chunk.end[i] ?? s;
      if (s < from && !(e > from)) continue;
      while (carriedIdx < ownedCarried.length) {
        const carried = ownedCarried[carriedIdx];
        if (!carried || carried.start > s) break;
        visitRef(carried);
        carriedIdx++;
      }
      visitOwn(chunk, columns, i, s, e);
    }
  }
  while (carriedIdx < ownedCarried.length) {
    const carried = ownedCarried[carriedIdx];
    if (carried) visitRef(carried);
    carriedIdx++;
  }

  return {
    range: [from, to],
    total,
    started,
    carriedIn,
    listBars,
    listTruncated: total > listLimit,
    extraSelected,
    listChunkKeys: [...listChunkKeySet],
    scatterTotal,
    scatterBars,
    scatterOverLimit: scatterTotal > scatterLimit,
    cutAtDomainEnd,
    overlappingChunks,
    readyChunks,
    readingChunks,
    failedChunks,
    partial,
    hasGap,
  };
}
