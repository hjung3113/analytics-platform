import type { TimelineChunk, TimelinePaint } from '@ap/components';
import type { MccWaferVisitRow } from './endpoints';
import { highlightColorHex, type HighlightColor } from './highlightColors';
import { MCC_LINK_STATE, type MccWaferLinks, type MccWaferVisits } from './waferLinks';

export type HighlightTarget = { field: 'wafer' | 'Lot' | 'Module' | 'Motion'; value: string; name: string };
export const highlightUsesWaferData = (field: HighlightTarget['field']) => field === 'wafer' || field === 'Lot';
export const waferTargetId = ({ waferName, lotId, visitId }: MccWaferVisitRow) =>
  lotId === null ? visitId : JSON.stringify([waferName, lotId]);

const visitIndexes = new WeakMap<MccWaferVisits, ReadonlyMap<string, readonly number[]>>();
const NO_VISITS: readonly number[] = [];
/** Positions in the answer of the visits a wafer or Lot target stands for. Indexed once per answer, which can hold tens of thousands. */
export function visitsOfTarget(answer: MccWaferVisits, { field, value }: Pick<HighlightTarget, 'field' | 'value'>): readonly number[] {
  let index = visitIndexes.get(answer);
  if (!index) {
    const built = new Map<string, number[]>();
    const put = (key: string, at: number) => { const found = built.get(key); if (found) found.push(at); else built.set(key, [at]); };
    answer.visits.forEach((visit, at) => {
      put(`wafer\0${waferTargetId(visit)}`, at);
      if (visit.lotId !== null) put(`Lot\0${visit.lotId}`, at);
    });
    visitIndexes.set(answer, index = built);
  }
  return index.get(`${field}\0${value}`) ?? NO_VISITS;
}

export function linkedVisits(links: MccWaferLinks, index: number, answer: MccWaferVisits | null) {
  if (!answer || links.state[index] !== MCC_LINK_STATE.wafer) return [];
  return Array.from(links.visitOf.subarray(links.visitOffset[index], links.visitOffset[index + 1]),
    visit => answer.visits[visit]).filter(visit => visit !== undefined);
}

export type HighlightMatchedBar = { id: string; start: number; chunks: string[] };

export type HighlightChunkMatch = {
  /** Bar indices in this chunk that match. */
  readonly indices: Uint32Array;
  /** Bar ids for boundary bars in this chunk (indices that may also appear in a neighbouring chunk). */
  readonly boundaryIds?: ReadonlyMap<number, string>;
};

export type HighlightMatch = {
  readonly byChunk: ReadonlyMap<string, HighlightChunkMatch>;
  /** The matching bars in time order, each once, with the chunks that hold a part of it. */
  readonly bars: readonly HighlightMatchedBar[];
};

export type PaintHighlightLine = {
  readonly id: string;
  readonly label: string;
  readonly color: HighlightColor;
  readonly off: boolean;
  readonly match: HighlightMatch;
};

export type HighlightLineSummary = {
  readonly id: string;
  readonly count: number;
  readonly covered: number;
  readonly coveredBy: string | undefined;
};

export type PaintedHighlights = {
  readonly paint: TimelinePaint;
  readonly lines: readonly HighlightLineSummary[];
};

export type HighlightChunkRawMatch = {
  readonly indices: Uint32Array;
  readonly ids: readonly string[];
  readonly starts: Float64Array;
  readonly boundary: Uint8Array;
};

export function scanHighlightChunk(
  chunk: TimelineChunk,
  match: (chunk: TimelineChunk, index: number) => boolean,
): HighlightChunkRawMatch {
  const indices: number[] = [];
  const ids: string[] = [];
  const starts: number[] = [];
  const boundary: number[] = [];
  for (let i = 0; i < chunk.start.length; i++) {
    if (!match(chunk, i)) continue;
    indices.push(i);
    ids.push(chunk.barId(i));
    starts.push(chunk.start[i] ?? chunk.from);
    boundary.push(i < chunk.carried || (chunk.end[i] ?? chunk.from) >= chunk.to ? 1 : 0);
  }
  return {
    indices: Uint32Array.from(indices),
    ids,
    starts: Float64Array.from(starts),
    boundary: Uint8Array.from(boundary),
  };
}

const compareBarOrder = (aStart: number, aId: string, bStart: number, bId: string) =>
  aStart - bStart || (aId < bId ? -1 : aId > bId ? 1 : 0);

export function matchHighlightChunks(
  chunks: readonly TimelineChunk[],
  match: (chunk: TimelineChunk, index: number) => boolean,
  getCachedChunk?: (chunk: TimelineChunk) => HighlightChunkRawMatch | undefined,
  setCachedChunk?: (chunk: TimelineChunk, value: HighlightChunkRawMatch) => void,
): HighlightMatch {
  const byChunk = new Map<string, HighlightChunkMatch>();
  const bars: HighlightMatchedBar[] = [];
  const seenBoundary = new Map<string, HighlightMatchedBar>();
  let sorted = true;
  let prevStart = -Infinity;
  let prevId = '';

  for (const chunk of chunks) {
    let raw = getCachedChunk?.(chunk);
    if (!raw) {
      raw = scanHighlightChunk(chunk, match);
      setCachedChunk?.(chunk, raw);
    }
    const count = raw.indices.length;
    if (!count) continue;

    let boundaryIds: Map<number, string> | undefined;

    for (let j = 0; j < count; j++) {
      const i = raw.indices[j];
      const id = raw.ids[j];
      const start = raw.starts[j];
      if (i === undefined || id === undefined || start === undefined) continue;
      const isBoundary = raw.boundary[j] === 1;

      if (isBoundary) {
        boundaryIds ??= new Map();
        boundaryIds.set(i, id);
        const existing = seenBoundary.get(id);
        if (existing) {
          existing.chunks.push(chunk.key);
          continue;
        }
        const entry: HighlightMatchedBar = { id, start, chunks: [chunk.key] };
        seenBoundary.set(id, entry);
        bars.push(entry);
      } else {
        bars.push({ id, start, chunks: [chunk.key] });
      }

      if (sorted) {
        if (compareBarOrder(start, id, prevStart, prevId) < 0) sorted = false;
        prevStart = start;
        prevId = id;
      }
    }

    byChunk.set(chunk.key, boundaryIds ? { indices: raw.indices, boundaryIds } : { indices: raw.indices });
  }

  if (!sorted) {
    bars.sort((a, b) => compareBarOrder(a.start, a.id, b.start, b.id));
  }

  return { byChunk, bars };
}

export function paintHighlights(
  base: TimelinePaint,
  lines: readonly PaintHighlightLine[],
  grey: boolean,
  greyLabel = '',
): PaintedHighlights {
  const active: PaintHighlightLine[] = [];
  for (const line of lines) if (!line.off) active.push(line);

  const baseCount = grey ? 1 : base.palette.length;
  const palette: TimelinePaint['palette'][number][] = grey
    ? [{ label: greyLabel, colorToken: 'chart-remainder', emphasis: false }]
    : [...base.palette];
  for (let k = active.length - 1; k >= 0; k--) {
    const line = active[k];
    if (!line) continue;
    palette.push({
      label: line.label,
      colorToken: 'chart-remainder',
      colorHex: highlightColorHex(line.color),
      emphasis: true,
    });
  }

  const covered = new Uint32Array(active.length);
  const coveredByIdx = new Int32Array(active.length).fill(-1);
  const boundaryCovered: (Map<string, number> | undefined)[] = Array.from({ length: active.length });
  const colorOf = new Map<string, Uint8Array>();

  const recordCoverer = (activeIdx: number, upperIdx: number) => {
    const existing = coveredByIdx[activeIdx] ?? -1;
    if (existing === -1) coveredByIdx[activeIdx] = upperIdx;
    else if (existing !== upperIdx) coveredByIdx[activeIdx] = -2;
  };

  for (const [chunkKey, original] of base.colorOf) {
    const matching: { activeIdx: number; chunk: HighlightChunkMatch }[] = [];
    for (let k = 0; k < active.length; k++) {
      const chunk = active[k]?.match.byChunk.get(chunkKey);
      if (chunk) matching.push({ activeIdx: k, chunk });
    }
    if (!matching.length) {
      colorOf.set(chunkKey, grey ? new Uint8Array(original.length) : original);
      continue;
    }
    const colors = grey ? new Uint8Array(original.length) : original.slice();
    const sole = matching.length === 1 ? matching[0] : undefined;
    if (sole) {
      const colorIdx = baseCount + active.length - 1 - sole.activeIdx;
      const { indices } = sole.chunk;
      for (let j = 0; j < indices.length; j++) {
        const i = indices[j];
        if (i !== undefined && i < colors.length) colors[i] = colorIdx;
      }
    } else {
      const painted = new Uint8Array(original.length);
      for (const { activeIdx, chunk } of matching) {
        const mark = activeIdx + 1;
        const colorIdx = baseCount + active.length - 1 - activeIdx;
        const { indices, boundaryIds } = chunk;
        for (let j = 0; j < indices.length; j++) {
          const i = indices[j];
          if (i === undefined || i >= colors.length) continue;
          const prev = painted[i] ?? 0;
          if (prev === 0) {
            painted[i] = mark;
            colors[i] = colorIdx;
          } else {
            const upperIdx = prev - 1;
            const boundaryId = boundaryIds?.get(i);
            if (boundaryId === undefined) {
              covered[activeIdx] = (covered[activeIdx] ?? 0) + 1;
              recordCoverer(activeIdx, upperIdx);
            } else {
              let seen = boundaryCovered[activeIdx];
              if (!seen) {
                seen = new Map();
                boundaryCovered[activeIdx] = seen;
              }
              const prevUpper = seen.get(boundaryId);
              if (prevUpper === undefined) seen.set(boundaryId, upperIdx);
              else if (prevUpper !== upperIdx) seen.set(boundaryId, -2);
            }
          }
        }
      }
    }
    colorOf.set(chunkKey, colors);
  }

  for (let k = 0; k < active.length; k++) {
    const seen = boundaryCovered[k];
    if (!seen) continue;
    covered[k] = (covered[k] ?? 0) + seen.size;
    for (const upperIdx of seen.values()) {
      if (upperIdx === -2) coveredByIdx[k] = -2;
      else recordCoverer(k, upperIdx);
    }
  }

  let activeCursor = 0;
  const summaries: HighlightLineSummary[] = lines.map(line => {
    const count = line.match.bars.length;
    if (line.off) return { id: line.id, count, covered: 0, coveredBy: undefined };
    const k = activeCursor++;
    const by = coveredByIdx[k] ?? -1;
    return {
      id: line.id,
      count,
      covered: covered[k] ?? 0,
      coveredBy: by >= 0 ? active[by]?.id : undefined,
    };
  });

  return { paint: { palette, colorOf }, lines: summaries };
}
