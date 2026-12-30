import { useMemo } from 'react';
import {
  paintTimelineBars, placeTimelineBars, type DecodedTimelineChunk, type TimelineChunk, type TimelineData, type TimelinePaint, type TimelineRows,
} from '@ap/components';
import { readQueryRecovery, wallClockEpochMs, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import { formatText, type ProtectedChunkPart } from '@ap/kernel';
import { MCC_MODULE_BASES, type MccScreenBasis } from './basis';
import { MCC_MESSAGES } from './messages';
import { mccRowBasis } from './rowBases';
import type { MccSummary } from './summary';

export type MccChunkPart = ProtectedChunkPart<DecodedTimelineChunk, ColumnarRows>;
type Parts = ReadonlyMap<string, MccChunkPart>;
type Placement = ReturnType<typeof placeTimelineBars>['placement'];
type Gap = { id: string; from: number; to: number; rowIds?: readonly string[]; module?: string };
type ChunkAnswer = { from: number; to: number; key: string; response: ApiResponse<ColumnarRows> };
const MOTION_SERIES = [
  { motions: ['Process'], colorToken: 'chart-series-1' },
  { motions: ['Get', 'Put'], colorToken: 'chart-series-2' },
  { motions: ['Stabilize'], colorToken: 'chart-series-5' },
  { motions: ['Purge'], colorToken: 'chart-series-4' },
  { motions: ['Pumping', 'Vent'], colorToken: 'chart-series-3' },
] as const;

export function motionPalette(summary: MccSummary, lang: 'ko' | 'en') {
  const motions = new Set(summary.kinds.flatMap(kind => kind ? [kind.motion] : []));
  const palette: TimelinePaint['palette'][number][] = [];
  const index = new Map<string, number>();
  const available: (typeof MOTION_SERIES)[number]['colorToken'][] = [];
  for (const series of MOTION_SERIES) {
    const present = series.motions.filter(motion => motions.has(motion));
    if (!present.length) {
      available.push(series.colorToken);
      continue;
    }
    for (const motion of present) {
      index.set(motion, palette.length);
      motions.delete(motion);
      const soft = motion === 'Vent' || (motion === 'Put' && present.length > 1);
      palette.push({ label: motion, colorToken: series.colorToken, emphasis: false, ...(soft && { soft }) });
    }
  }
  const overflow: string[] = [];
  for (const motion of [...motions].sort()) {
    const token = available.shift();
    if (token) {
      index.set(motion, palette.length);
      palette.push({ label: motion, colorToken: token, emphasis: false });
    } else overflow.push(motion);
  }
  if (overflow.length) {
    for (const motion of overflow) index.set(motion, palette.length);
    palette.push({
      label: formatText(MCC_MESSAGES.otherMotions, lang, { motions: overflow.join(', ') }),
      colorToken: 'chart-remainder', emphasis: false,
    });
  }
  return { palette, colors: Uint8Array.from(summary.kinds, kind => kind ? index.get(kind.motion) ?? 0 : 0) };
}

function basisInfo(summary: MccSummary) {
  const bases = {
    'module-motion': mccRowBasis('module-motion', summary),
    'type-motion': mccRowBasis('type-motion', summary),
    module: mccRowBasis('module', summary),
  };
  const rowIds = new Map<string, Set<string>>();
  const add = (moduleId: string, rowId: string) => {
    let ids = rowIds.get(moduleId);
    if (!ids) rowIds.set(moduleId, ids = new Set());
    ids.add(rowId);
  };
  for (const basis of MCC_MODULE_BASES) {
    const result = bases[basis];
    summary.kinds.forEach((kind, index) => {
      const row = result.rows[result.basis.rowOf[index] ?? -1];
      if (kind && row) add(kind.moduleId, row.id);
    });
    if (basis === 'module') {
      for (const module of summary.modules) add(module.id, JSON.stringify([basis, module.id]));
    }
  }
  return {
    bases, rowIds: new Map(Array.from(rowIds, ([id, rows]) => [id, [...rows]])),
    modules: new Map(summary.modules.map(module => [module.id, module.name])),
  };
}

function readParts(parts: Parts | undefined, summary: MccSummary, info: ReturnType<typeof basisInfo>) {
  const ready = new Map<string, DecodedTimelineChunk>();
  const failures: ChunkAnswer[] = [];
  const quality: ChunkAnswer[] = [];
  const missing = new Map<string, Gap[]>();
  for (const { key, params } of summary.chunks) {
    const part = parts?.get(key);
    if (part?.status === 'failed') {
      const from = wallClockEpochMs(params.from), to = wallClockEpochMs(params.to);
      if (from !== null && to !== null) failures.push({ from, to, key, response: part.response });
    }
    if (part?.status !== 'ready') continue;
    const { chunk } = part.data;
    ready.set(key, part.data);
    quality.push({ from: chunk.from, to: chunk.to, key, response: part.response });
    for (const gap of part.data.gaps) {
      const id = typeof gap.values[0] === 'string' ? gap.values[0] : null;
      const identity = JSON.stringify([gap.state, id]);
      let intervals = missing.get(identity);
      if (!intervals) missing.set(identity, intervals = []);
      const previous = intervals.at(-1);
      // The summary and decoded rows are ordered by time. Pieces arrive here clipped to their own window.
      if (previous && gap.from <= previous.to) previous.to = Math.max(previous.to, gap.to);
      else intervals.push({
        id: JSON.stringify([identity, gap.from]), from: gap.from, to: gap.to,
        ...(id !== null && { rowIds: info.rowIds.get(id) ?? [], module: info.modules.get(id) }),
      });
    }
  }
  const gaps = Array.from(missing.values()).flat().sort((a, b) => a.from - b.from || a.to - b.to);
  return { ready, failures, quality, gaps };
}

export function describeFailures(failures: readonly ChunkAnswer[]) {
  const byRecovery = new Map<string, [ChunkAnswer, ...ChunkAnswer[]]>();
  for (const window of failures) {
    const { response } = window;
    const recovery = readQueryRecovery(response.recovery);
    const id = JSON.stringify([response.outcome, response.message, recovery]);
    const windows = byRecovery.get(id);
    if (windows) windows.push(window);
    else byRecovery.set(id, [window]);
  }
  return Array.from(byRecovery, ([id, windows]) => ({ id, windows }));
}

function qualityKey({ trust, assessments }: Pick<ApiResponse<unknown>, 'trust' | 'assessments'>) {
  const basis = trust && [trust.source, trust.provisional, trust.coverage, trust.metricVersion, trust.updatedAt, trust.dataThrough,
    trust.sourceLogicVersions && [...trust.sourceLogicVersions].sort()];
  const evidence = assessments.map(({ kind, state, reason, statusSource, observedAt, explainsEmpty, detail }) =>
    [kind, state, reason, statusSource, observedAt, explainsEmpty, detail]).sort();
  return JSON.stringify([basis, evidence]);
}

/** Chunk quality is indexed by its time when it differs from the summary's quality. */
export function differingQuality(summary: Pick<ApiResponse<unknown>, 'trust' | 'assessments'>, chunks: readonly ChunkAnswer[]) {
  const baseline = qualityKey(summary);
  return chunks.filter(chunk => qualityKey(chunk.response) !== baseline);
}

function usePlacedRows(basis: ReturnType<typeof mccRowBasis>, ready: ReadonlyMap<string, DecodedTimelineChunk> | undefined) {
  // Preserve unchanged placement objects as chunks arrive so both pictures can reuse their work.
  const place = useMemo(() => {
    const cache = new WeakMap<TimelineChunk, Placement>();
    return (part: DecodedTimelineChunk) => {
      let placement = cache.get(part.chunk);
      if (!placement) {
        placement = placeTimelineBars(part.columns, basis.basis).placement;
        cache.set(part.chunk, placement);
      }
      return placement;
    };
  }, [basis]);
  return useMemo<TimelineRows>(() => ({
    rows: basis.rows,
    placements: new Map(Array.from(ready ?? [], ([key, part]) => [key, place(part)])),
  }), [basis, ready, place]);
}

type WaferLayer = {
  rows: TimelineRows;
  failures: readonly { from: number; to: number }[];
  words: (id: string, chunk: TimelineChunk, index: number) => string | undefined;
};

export function useTimelineLayers(parts: Parts | undefined, summary: MccSummary, domain: TimelineData['domain'],
  revision: string, basisId: MccScreenBasis, lang: 'ko' | 'en', wafer?: WaferLayer) {
  const info = useMemo(() => basisInfo(summary), [summary]);
  const { ready, failures, quality, gaps } = useMemo(() => readParts(parts, summary, info), [parts, summary, info]);
  const waferFailed = basisId === 'wafer' ? wafer?.failures : undefined;
  const data = useMemo<TimelineData>(() => ({
    revision, domain, chunks: Array.from(ready.values(), part => part.chunk),
    failed: [...failures.map(({ from, to }) => ({ from, to })), ...(waferFailed ?? [])], gaps,
  }), [revision, domain, ready, failures, gaps, waferFailed]);
  const overview = usePlacedRows(info.bases.module, ready);
  const moduleBasis = basisId === 'wafer' ? 'module' : basisId;
  const selectedRows = usePlacedRows(info.bases[moduleBasis], moduleBasis === 'module' ? undefined : ready);
  const rows = basisId === 'wafer' && wafer ? wafer.rows : moduleBasis === 'module' ? overview : selectedRows;
  const palette = useMemo(() => motionPalette(summary, lang), [summary, lang]);
  const colorCache = useMemo(() => {
    const cache = new WeakMap<TimelineChunk, Uint8Array>();
    return (part: DecodedTimelineChunk) => {
      const found = cache.get(part.chunk);
      if (found) return found;
      const colors = paintTimelineBars(part.columns, palette.colors);
      cache.set(part.chunk, colors);
      return colors;
    };
  }, [palette]);
  const paint = useMemo<TimelinePaint>(() => ({
    palette: palette.palette,
    colorOf: new Map(Array.from(ready, ([key, part]) => [key, colorCache(part)])),
  }), [palette, ready, colorCache]);

  function describeBar(id: string, { chunk, index }: { chunk: TimelineChunk; index: number }) {
    const kindIndex = ready.get(chunk.key)?.columns.kind[index];
    const kind = kindIndex === undefined ? null : summary.kinds[kindIndex];
    if (!kind) return;
    const module = info.modules.get(kind.moduleId) ?? kind.moduleId;
    const text = formatText(MCC_MESSAGES.bar, lang, { module, motion: kind.motion });
    const words = [text];
    if (kind.route) {
      const from = info.modules.get(kind.route.fromId) ?? kind.route.fromId;
      const to = info.modules.get(kind.route.toId) ?? kind.route.toId;
      words.push(formatText(MCC_MESSAGES.route, lang, { from, to }));
    }
    const extra = wafer?.words(id, chunk, index);
    if (extra) words.push(extra);
    return words.join(' · ');
  }
  return { data, failures, quality, gaps, timeline: { data, rows, paint, overview, describeBar, describeBarAsName: true } };
}
