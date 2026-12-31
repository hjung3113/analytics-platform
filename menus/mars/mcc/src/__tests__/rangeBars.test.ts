import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  sumTimelineRange,
  type DecodedTimelineChunk,
  type TimelineChunk,
  type TimelineColumns,
  type TimelineRowBasis,
} from '@ap/components';
import { formatDateTime, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import type { MccSummary } from '../summary';
import type { MccChunkPart } from '../timelineLayers';
import { BAR_LIST_LIMIT, BAR_SCATTER_LIMIT, resolveExtraSelectedBar, selectRangeBars } from '../rangeBars';

const BASE = Date.UTC(2026, 8, 25, 0, 0, 0);
const CHUNK_MS = 30 * 60_000;

type SynthBar = {
  id: string;
  start: number;
  end: number;
  kind: number;
};

function makeDecodedChunk(
  key: string,
  from: number,
  to: number,
  bars: readonly SynthBar[],
): DecodedTimelineChunk {
  const touching = bars
    .filter(b => b.start < to && b.end >= from)
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let carried = 0;
  for (const b of touching) {
    if (b.start < from) carried++;
    else break;
  }
  const start = Float64Array.from(touching, b => b.start);
  const end = Float64Array.from(touching, b => b.end);
  const kind = Uint16Array.from(touching, b => b.kind);
  const ids = touching.map(b => b.id);
  const chunk: TimelineChunk = {
    key,
    from,
    to,
    start,
    end,
    carried,
    barId: i => ids[i] ?? '',
  };
  const columns: TimelineColumns = { kind };
  return { chunk, columns, gaps: [] };
}

function makeSummaryAndParts(
  chunkCount: number,
  bars: readonly SynthBar[],
  states: readonly ('ready' | 'reading' | 'failed')[] = [],
): {
  summary: MccSummary;
  parts: Map<string, MccChunkPart>;
  chunks: TimelineChunk[];
  columnsByKey: Map<string, TimelineColumns>;
  domain: [number, number];
} {
  const domain: [number, number] = [BASE, BASE + chunkCount * CHUNK_MS];
  const summaryChunks: MccSummary['chunks'][number][] = [];
  const parts = new Map<string, MccChunkPart>();
  const chunks: TimelineChunk[] = [];
  const columnsByKey = new Map<string, TimelineColumns>();
  const okResponse: ApiResponse<ColumnarRows> = {
    outcome: 'ok',
    data: { count: 0, columns: {} },
    assessments: [],
    trust: null,
    correlationId: 'test',
  };
  const errResponse: ApiResponse<ColumnarRows> = {
    outcome: 'error',
    data: null,
    message: 'failed',
    assessments: [],
    trust: null,
    correlationId: 'test',
  };

  for (let c = 0; c < chunkCount; c++) {
    const from = BASE + c * CHUNK_MS;
    const to = from + CHUNK_MS;
    const key = `c${c}`;
    summaryChunks.push({
      key,
      params: { from: formatDateTime(new Date(from)), to: formatDateTime(new Date(to)), version: 'v1' },
    });
    const state = states[c] ?? 'ready';
    if (state === 'ready') {
      const decoded = makeDecodedChunk(key, from, to, bars);
      parts.set(key, { status: 'ready', data: decoded, response: okResponse });
      chunks.push(decoded.chunk);
      columnsByKey.set(key, decoded.columns);
    } else if (state === 'reading') {
      parts.set(key, { status: 'reading' });
    } else {
      parts.set(key, { status: 'failed', response: errResponse });
    }
  }

  const summary: MccSummary = {
    revision: 'rev-1',
    chunks: summaryChunks,
    modules: [{ id: 'pm1', name: 'PM1', type: 'PM' }],
    kinds: [{ moduleId: 'pm1', motion: 'Process' }],
    kindOf: () => 0,
  };
  return { summary, parts, chunks, columnsByKey, domain };
}

describe('selectRangeBars', () => {
  it('matches sumTimelineRange started and carriedIn counts for any generated chunks, carried bars and range', () => {
    const basis: TimelineRowBasis = { by: 'kind', rowOf: Uint32Array.of(0), rowCount: 1 };
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.array(
          fc.record({
            startOffset: fc.integer({ min: -10 * 60_000, max: 5 * CHUNK_MS }),
            duration: fc.integer({ min: 0, max: 2 * CHUNK_MS }),
          }),
          { minLength: 0, maxLength: 80 },
        ),
        fc.array(fc.constantFrom<'ready' | 'reading' | 'failed'>('ready', 'ready', 'reading', 'failed'), {
          minLength: 5,
          maxLength: 5,
        }),
        fc.integer({ min: 0, max: 5 * CHUNK_MS }),
        fc.integer({ min: 0, max: 5 * CHUNK_MS }),
        (chunkCount, rawBars, rawStates, r1, r2) => {
          const maxSpan = chunkCount * CHUNK_MS;
          const from = BASE + Math.min(r1 % (maxSpan + 1), r2 % (maxSpan + 1));
          const to = BASE + Math.max(r1 % (maxSpan + 1), r2 % (maxSpan + 1));
          const bars: SynthBar[] = rawBars.map((b, i) => ({
            id: `b${i}`,
            start: BASE + b.startOffset,
            end: BASE + b.startOffset + b.duration,
            kind: 0,
          }));
          const states = rawStates.slice(0, chunkCount);
          const { summary, parts, chunks, columnsByKey, domain } = makeSummaryAndParts(chunkCount, bars, states);
          const sums = sumTimelineRange(chunks, columnsByKey, basis, [from, to]);
          const expectedStarted = sums.started[0] ?? 0;
          const expectedCarried = sums.carriedIn[0] ?? 0;

          const result = selectRangeBars(summary, parts, [from, to], { domainEnd: domain[1] });
          expect(result.started).toBe(expectedStarted);
          expect(result.carriedIn).toBe(expectedCarried);
          expect(result.total).toBe(expectedStarted + expectedCarried);
          expect(result.scatterTotal + result.carriedIn + result.cutAtDomainEnd).toBe(result.total);
          // Every collected bar is unique and sorted by start time
          const ids = result.listBars.map(b => b.id);
          expect(new Set(ids).size).toBe(ids.length);
          for (let i = 1; i < result.listBars.length; i++) {
            expect(result.listBars[i]!.start).toBeGreaterThanOrEqual(result.listBars[i - 1]!.start);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('caps list at BAR_LIST_LIMIT, resolves extraSelected in O(1) when beyond cap, and clears scatterBars past BAR_SCATTER_LIMIT', () => {
    const count = BAR_SCATTER_LIMIT + 50;
    const bars: SynthBar[] = Array.from({ length: count }, (_, i) => ({
      id: `bar-${i}`,
      start: BASE + i * 100,
      end: BASE + i * 100 + 50,
      kind: 0,
    }));
    const { summary, parts, chunks, domain } = makeSummaryAndParts(1, bars);

    const beyondIdx = BAR_LIST_LIMIT + 10;
    const beyondId = `bar-${beyondIdx}`;
    const result = selectRangeBars(summary, parts, domain, {
      domainEnd: domain[1],
    });
    const extraSelected = resolveExtraSelectedBar(result, parts, { id: beyondId, chunk: chunks[0]!, index: beyondIdx });
    const insideExtra = resolveExtraSelectedBar(result, parts, { id: 'bar-10', chunk: chunks[0]!, index: 10 });

    expect(result.total).toBe(count);
    expect(result.listBars).toHaveLength(BAR_LIST_LIMIT);
    expect(result.listTruncated).toBe(true);
    expect(extraSelected?.id).toBe(beyondId);
    expect(insideExtra).toBeNull();
    expect(result.scatterTotal).toBe(count);
    expect(result.scatterOverLimit).toBe(true);
    expect(result.scatterBars).toHaveLength(0);
  });

  it('excludes bars started before range and bars ending past domain end from scatter while keeping bars ending at domain end', () => {
    const domainEnd = BASE + CHUNK_MS;
    const range: [number, number] = [BASE + 5 * 60_000, domainEnd];
    const bars: SynthBar[] = [
      { id: 'before-and-ending-at-from', start: BASE, end: range[0], kind: 0 }, // excluded from both
      { id: 'carried-in', start: BASE + 1_000, end: range[0] + 10_000, kind: 0 }, // list only, carriedIn
      { id: 'normal', start: range[0] + 5_000, end: range[0] + 15_000, kind: 0 }, // both
      { id: 'ending-at-end', start: domainEnd - 5_000, end: domainEnd, kind: 0 }, // both (complete at boundary)
      { id: 'cut-past-end', start: domainEnd - 4_000, end: domainEnd + 1_000, kind: 0 }, // list only, cutAtDomainEnd
    ];
    const { summary, parts } = makeSummaryAndParts(1, bars);
    const result = selectRangeBars(summary, parts, range, { domainEnd });

    expect(result.total).toBe(4);
    expect(result.listBars.map(b => b.id)).toEqual(['carried-in', 'normal', 'ending-at-end', 'cut-past-end']);
    expect(result.carriedIn).toBe(1);
    expect(result.cutAtDomainEnd).toBe(1);
    expect(result.scatterTotal).toBe(2);
    expect(result.scatterBars.map(b => b.id)).toEqual(['normal', 'ending-at-end']);
  });

  it('applies the same domain-end boundary rule to carried bars whose start chunk is not ready', () => {
    const domainEnd = BASE + 2 * CHUNK_MS;
    const bars: SynthBar[] = [
      { id: 'carried-at-end', start: BASE + CHUNK_MS - 5_000, end: domainEnd, kind: 0 },
      { id: 'carried-past-end', start: BASE + CHUNK_MS - 4_000, end: domainEnd + 1_000, kind: 0 },
    ];
    const { summary, parts } = makeSummaryAndParts(2, bars, ['failed', 'ready']);
    const result = selectRangeBars(summary, parts, [BASE, domainEnd], { domainEnd });

    expect(result.total).toBe(2);
    expect(result.cutAtDomainEnd).toBe(1);
    expect(result.scatterTotal).toBe(1);
    expect(result.scatterBars.map(b => b.id)).toEqual(['carried-at-end']);
  });

  it('reports the reading, failed and gap states of the chunks the range touches, and of no other', () => {
    const { summary, parts, domain } = makeSummaryAndParts(3, [], ['ready', 'reading', 'failed']);
    const ready = parts.get('c0')!;
    if (ready.status !== 'ready') throw new Error('fixture');
    parts.set('c0', { ...ready, data: { ...ready.data, gaps: [{ from: BASE + 1_000, to: BASE + 2_000, state: 'gap', values: [] }] } });
    const at = (range: readonly [number, number]) => {
      const { readyChunks, readingChunks, failedChunks, partial, hasGap } = selectRangeBars(summary, parts, range, { domainEnd: domain[1] });
      return { readyChunks, readingChunks, failedChunks, partial, hasGap };
    };
    expect(at(domain)).toEqual({ readyChunks: 1, readingChunks: 1, failedChunks: 1, partial: true, hasGap: true });
    expect(at([BASE, BASE + CHUNK_MS])).toEqual({ readyChunks: 1, readingChunks: 0, failedChunks: 0, partial: false, hasGap: true });
    expect(at([BASE + 2_000, BASE + CHUNK_MS])).toEqual({ readyChunks: 1, readingChunks: 0, failedChunks: 0, partial: false, hasGap: false });
  });

  it('resolves extraSelected only for an in-range bar past listLimit without rescanning', () => {
    const bars: SynthBar[] = Array.from({ length: 12 }, (_, i) => ({
      id: `bar-${i}`,
      start: BASE + i * 1_000,
      end: BASE + i * 1_000 + 500,
      kind: 0,
    }));
    const { summary, parts, chunks, domain } = makeSummaryAndParts(1, bars);
    const range: [number, number] = [BASE, BASE + 10_000];
    const result = selectRangeBars(summary, parts, range, { domainEnd: domain[1], listLimit: 5 });

    // Inside listLimit -> null
    expect(resolveExtraSelectedBar(result, parts, { id: 'bar-2', chunk: chunks[0]!, index: 2 })).toBeNull();
    // Past listLimit and inside range -> single ref
    expect(resolveExtraSelectedBar(result, parts, { id: 'bar-8', chunk: chunks[0]!, index: 8 })?.id).toBe('bar-8');
    // Past listLimit and outside range -> null
    expect(resolveExtraSelectedBar(result, parts, { id: 'bar-11', chunk: chunks[0]!, index: 11 })).toBeNull();
  });
});
