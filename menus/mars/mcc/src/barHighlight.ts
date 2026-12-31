import type { TimelineChunk, TimelinePaint } from '@ap/components';
import type { MccWaferVisitRow } from './endpoints';
import type { HighlightColor } from './highlightList';
import { MCC_LINK_STATE, type MccWaferLinks, type MccWaferVisits } from './waferLinks';

export type HighlightTarget = { field: 'wafer' | 'Lot' | 'Module' | 'Motion'; value: string; name: string };
export const highlightUsesWaferData = (field: HighlightTarget['field']) => field === 'wafer' || field === 'Lot';
export const waferTargetId = ({ waferName, lotId, visitId }: MccWaferVisitRow) =>
  lotId === null ? visitId : JSON.stringify([waferName, lotId]);

export function linkedVisits(links: MccWaferLinks, index: number, answer: MccWaferVisits | null) {
  if (!answer || links.state[index] !== MCC_LINK_STATE.wafer) return [];
  return Array.from(links.visitOf.subarray(links.visitOffset[index], links.visitOffset[index + 1]),
    visit => answer.visits[visit]).filter(visit => visit !== undefined);
}

export function highlightChunks(chunks: readonly TimelineChunk[], base: TimelinePaint, label: string,
  match: (chunk: TimelineChunk, index: number) => boolean) {
  const colorOf = new Map(base.colorOf);
  const bars = new Map<string, { start: number; chunks: string[] }>();
  for (const chunk of chunks) {
    const original = base.colorOf.get(chunk.key);
    if (!original) continue;
    let colors: Uint8Array | undefined;
    for (let i = 0; i < chunk.start.length; i++) {
      if (!match(chunk, i)) continue;
      colors ??= original.slice();
      colors[i] = base.palette.length;
      const id = chunk.barId(i), bar = bars.get(id);
      if (bar) bar.chunks.push(chunk.key);
      else bars.set(id, { start: chunk.start[i] ?? chunk.from, chunks: [chunk.key] });
    }
    if (colors) colorOf.set(chunk.key, colors);
  }
  return {
    /** The matching bars in time order, each once, with the chunks that hold a part of it. */
    bars: Array.from(bars, ([id, bar]) => ({ id, ...bar })).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)),
    paint: { colorOf, palette: [...base.palette, { label, colorToken: 'chart-remainder', colorVariable: '--mcc-highlight-1', emphasis: true }] } satisfies TimelinePaint,
  };
}

export type HighlightMatchedBar = { id: string; start: number; chunks: string[] };

export type HighlightChunkMatch = {
  /** Bar indices in this chunk that match; the first `uniqueCount` are the first-seen occurrence of their bar id. */
  readonly indices: Uint32Array;
  readonly uniqueCount: number;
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

export function matchHighlightChunks(
  chunks: readonly TimelineChunk[],
  match: (chunk: TimelineChunk, index: number) => boolean,
): HighlightMatch {
  const byChunk = new Map<string, HighlightChunkMatch>();
  const bars = new Map<string, { start: number; chunks: string[] }>();
  for (const chunk of chunks) {
    const primary: number[] = [];
    const duplicate: number[] = [];
    for (let i = 0; i < chunk.start.length; i++) {
      if (!match(chunk, i)) continue;
      const id = chunk.barId(i);
      const bar = bars.get(id);
      if (bar) {
        bar.chunks.push(chunk.key);
        duplicate.push(i);
      } else {
        bars.set(id, { start: chunk.start[i] ?? chunk.from, chunks: [chunk.key] });
        primary.push(i);
      }
    }
    if (primary.length || duplicate.length) {
      const indices = new Uint32Array(primary.length + duplicate.length);
      indices.set(primary, 0);
      indices.set(duplicate, primary.length);
      byChunk.set(chunk.key, { indices, uniqueCount: primary.length });
    }
  }
  return {
    byChunk,
    bars: Array.from(bars, ([id, bar]) => ({ id, ...bar }))
      .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)),
  };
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
      colorVariable: `--mcc-highlight-${line.color}`,
      emphasis: true,
    });
  }

  const covered = new Uint32Array(active.length);
  const coveredByIdx = new Int32Array(active.length).fill(-1);
  const colorOf = new Map<string, Uint8Array>();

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
        const { indices, uniqueCount } = chunk;
        for (let j = 0; j < indices.length; j++) {
          const i = indices[j];
          if (i === undefined || i >= colors.length) continue;
          const prev = painted[i] ?? 0;
          if (prev === 0) {
            painted[i] = mark;
            colors[i] = colorIdx;
          } else if (j < uniqueCount) {
            covered[activeIdx] = (covered[activeIdx] ?? 0) + 1;
            const upperIdx = prev - 1;
            const existing = coveredByIdx[activeIdx] ?? -1;
            if (existing === -1) coveredByIdx[activeIdx] = upperIdx;
            else if (existing !== upperIdx) coveredByIdx[activeIdx] = -2;
          }
        }
      }
    }
    colorOf.set(chunkKey, colors);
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
