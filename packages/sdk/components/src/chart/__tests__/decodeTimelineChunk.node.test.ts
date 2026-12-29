import { describe, expect, it, vi } from 'vitest';
import { packColumnarRows, type ColumnarRows } from '@ap/contracts';
import {
  decodeTimelineChunk,
  type TimelineChunkDecodeSpec,
} from '../decodeTimelineChunk';
import { sumTimelineRange, type TimelineColumns, type TimelineRowBasis } from '../timelineCalc';
import type { TimelineChunk } from '../timelineTypes';

type Row = {
  type: unknown;
  id: unknown;
  start: unknown;
  end: unknown;
  mod: unknown;
  act: unknown;
};

const KIND_FIELDS = ['mod', 'act'] as const;
const DICT = ['type', 'mod', 'act'] as const;

function pack(rows: readonly Row[]): ColumnarRows {
  const packed = packColumnarRows(rows, { dictionary: DICT });
  if (!packed) throw new Error('test pack failed');
  return packed;
}

function makeSpec(over: Partial<TimelineChunkDecodeSpec> = {}): TimelineChunkDecodeSpec {
  return {
    key: 'c0',
    from: 1000,
    to: 2000,
    kindFields: KIND_FIELDS,
    kindOf: ([mod, act]) => {
      if (mod === 'PM1' && act === 'Run') return 0;
      if (mod === 'PM2' && act === 'Purge') return 1;
      return undefined;
    },
    ...over,
  };
}

describe('decodeTimelineChunk', () => {
  it('accepts count: 0 with empty columns as a valid empty chunk', () => {
    const kindOf = vi.fn(() => 0);
    const decoded = decodeTimelineChunk({ count: 0, columns: {} }, makeSpec({ kindOf }));
    expect(decoded.chunk.key).toBe('c0');
    expect(decoded.chunk.from).toBe(1000);
    expect(decoded.chunk.to).toBe(2000);
    expect(decoded.chunk.start.length).toBe(0);
    expect(decoded.chunk.end.length).toBe(0);
    expect(decoded.chunk.carried).toBe(0);
    expect(decoded.columns.kind.length).toBe(0);
    expect(decoded.gaps).toEqual([]);
    expect(kindOf).not.toHaveBeenCalled();
  });

  it('decodes bars into typed arrays, counts leading carried bars, and clips gap/unknown rows to window', () => {
    const rows = pack([
      { type: 'gap', id: null, start: 500, end: 1200, mod: 'PM1', act: null },
      { type: 'bar', id: 'b-carried', start: 800, end: 1100, mod: 'PM1', act: 'Run' },
      { type: 'bar', id: 'b-zero', start: 1000, end: 1000, mod: 'PM2', act: 'Purge' },
      { type: 'unknown', id: null, start: 1500, end: 2500, mod: null, act: null },
      { type: 'bar', id: 'b-in', start: 1600, end: 2200, mod: 'PM1', act: 'Run' },
    ]);
    const decoded = decodeTimelineChunk(rows, makeSpec());
    expect(decoded.chunk.carried).toBe(1);
    expect(Array.from(decoded.chunk.start)).toEqual([800, 1000, 1600]);
    expect(Array.from(decoded.chunk.end)).toEqual([1100, 1000, 2200]);
    expect(Array.from(decoded.columns.kind)).toEqual([0, 1, 0]);
    expect(decoded.chunk.barId(0)).toBe('b-carried');
    expect(decoded.chunk.barId(1)).toBe('b-zero');
    expect(decoded.chunk.barId(2)).toBe('b-in');
    expect(decoded.gaps).toEqual([
      { state: 'gap', from: 1000, to: 1200, values: ['PM1', null] },
      { state: 'unknown', from: 1500, to: 2000, values: [null, null] },
    ]);
  });

  it('calls kindOf once per distinct combination of dictionary indices, and never for gaps', () => {
    const kindOf = vi.fn(([mod, act]: readonly unknown[]) => {
      if (mod === 'PM1' && act === 'Run') return 0;
      if (mod === 'PM2' && act === 'Purge') return 1;
      return undefined;
    });
    const rows = pack([
      { type: 'bar', id: 'b1', start: 1000, end: 1100, mod: 'PM1', act: 'Run' },
      { type: 'bar', id: 'b2', start: 1100, end: 1200, mod: 'PM1', act: 'Run' },
      { type: 'gap', id: null, start: 1150, end: 1250, mod: 'PM9', act: 'NoKind' },
      { type: 'bar', id: 'b3', start: 1200, end: 1300, mod: 'PM2', act: 'Purge' },
      { type: 'bar', id: 'b4', start: 1300, end: 1400, mod: 'PM1', act: 'Run' },
      { type: 'bar', id: 'b5', start: 1400, end: 1500, mod: 'PM2', act: 'Purge' },
    ]);
    const decoded = decodeTimelineChunk(rows, makeSpec({ kindOf }));
    expect(Array.from(decoded.columns.kind)).toEqual([0, 0, 1, 0, 1]);
    expect(kindOf).toHaveBeenCalledTimes(2);
  });

  it('decodes with empty kindFields through the same path, calling kindOf([]) once for all bars', () => {
    const kindOf = vi.fn(() => 7);
    const rows = packColumnarRows(
      [
        { type: 'bar', id: 'b1', start: 1000, end: 1100 },
        { type: 'gap', id: null, start: 1100, end: 1200 },
        { type: 'bar', id: 'b2', start: 1200, end: 1300 },
      ],
      { dictionary: ['type'] },
    )!;
    const decoded = decodeTimelineChunk(rows, makeSpec({ kindFields: [], kindOf }));
    expect(Array.from(decoded.columns.kind)).toEqual([7, 7]);
    expect(decoded.gaps).toEqual([{ state: 'gap', from: 1100, to: 1200, values: [] }]);
    expect(kindOf).toHaveBeenCalledTimes(1);
    expect(kindOf).toHaveBeenCalledWith([]);
  });

  it('counts a carried bar spanning three chunks once in sumTimelineRange in any arrival order, and clips a spanning gap', () => {
    // Chunk 0: [1000, 2000), Chunk 1: [2000, 3000), Chunk 2: [3000, 4000)
    // Carried bar 'long-1' runs [1500, 3500) -> present in all 3 chunks.
    // Spanning gap runs [1200, 3800) -> clipped to [1200,2000), [2000,3000), [3000,3800).
    const c0 = decodeTimelineChunk(
      pack([
        { type: 'gap', id: null, start: 1200, end: 3800, mod: 'PM1', act: null },
        { type: 'bar', id: 'long-1', start: 1500, end: 3500, mod: 'PM1', act: 'Run' },
      ]),
      makeSpec({ key: 'c0', from: 1000, to: 2000 }),
    );
    const c1 = decodeTimelineChunk(
      pack([
        { type: 'gap', id: null, start: 1200, end: 3800, mod: 'PM1', act: null },
        { type: 'bar', id: 'long-1', start: 1500, end: 3500, mod: 'PM1', act: 'Run' },
      ]),
      makeSpec({ key: 'c1', from: 2000, to: 3000 }),
    );
    const c2 = decodeTimelineChunk(
      pack([
        { type: 'gap', id: null, start: 1200, end: 3800, mod: 'PM1', act: null },
        { type: 'bar', id: 'long-1', start: 1500, end: 3500, mod: 'PM1', act: 'Run' },
      ]),
      makeSpec({ key: 'c2', from: 3000, to: 4000 }),
    );

    expect(c0.chunk.carried).toBe(0);
    expect(c1.chunk.carried).toBe(1);
    expect(c2.chunk.carried).toBe(1);
    expect([c0.gaps[0], c1.gaps[0], c2.gaps[0]]).toEqual([
      { state: 'gap', from: 1200, to: 2000, values: ['PM1', null] },
      { state: 'gap', from: 2000, to: 3000, values: ['PM1', null] },
      { state: 'gap', from: 3000, to: 3800, values: ['PM1', null] },
    ]);

    const basis: TimelineRowBasis = { by: 'kind', rowOf: Uint32Array.from([0, 1]), rowCount: 2 };
    const decoded = [c0, c1, c2];
    const perms = [
      [0, 1, 2], [0, 2, 1], [1, 0, 2],
      [1, 2, 0], [2, 0, 1], [2, 1, 0],
    ];
    for (const perm of perms) {
      const chunks: TimelineChunk[] = [];
      const cols = new Map<string, TimelineColumns>();
      for (const idx of perm) {
        const d = decoded[idx]!;
        chunks.push(d.chunk);
        cols.set(d.chunk.key, d.columns);
      }
      const sums = sumTimelineRange(chunks, cols, basis, [1000, 4000]);
      expect(Array.from(sums.started)).toEqual([1, 0]);
      expect(Array.from(sums.carriedIn)).toEqual([0, 0]);
      expect(Array.from(sums.ms)).toEqual([2000, 0]);
    }
  });

  it('keeps a carried bar ending exactly at from and gives a gap without length for a carried gap/unknown ending at from', () => {
    const rows = pack([
      { type: 'gap', id: null, start: 600, end: 1000, mod: 'PM1', act: null },
      { type: 'unknown', id: null, start: 700, end: 1000, mod: null, act: null },
      { type: 'bar', id: 'b-end-at-from', start: 800, end: 1000, mod: 'PM1', act: 'Run' },
      { type: 'gap', id: null, start: 1000, end: 1000, mod: 'PM1', act: null },
      { type: 'bar', id: 'b-inside', start: 1200, end: 1500, mod: 'PM2', act: 'Purge' },
    ]);
    const decoded = decodeTimelineChunk(rows, makeSpec());
    expect(decoded.chunk.carried).toBe(1);
    expect(Array.from(decoded.chunk.start)).toEqual([800, 1200]);
    expect(Array.from(decoded.chunk.end)).toEqual([1000, 1500]);
    expect(Array.from(decoded.columns.kind)).toEqual([0, 1]);
    expect(decoded.chunk.barId(0)).toBe('b-end-at-from');
    expect(decoded.chunk.barId(1)).toBe('b-inside');
    // Every accepted gap/unknown row gives exactly one gap clipped to the window: one ending exactly at from comes back with from === to.
    expect(decoded.gaps).toEqual([
      { state: 'gap', from: 1000, to: 1000, values: ['PM1', null] },
      { state: 'unknown', from: 1000, to: 1000, values: [null, null] },
      { state: 'gap', from: 1000, to: 1000, values: ['PM1', null] },
    ]);
  });

  describe('refusals (names rule and row number, never echoes data values)', () => {
    it.each<{
      label: string;
      rows: unknown;
      spec?: Partial<TimelineChunkDecodeSpec>;
      rulePattern: RegExp;
      rowNumber?: number;
      secret?: string;
    }>([
      {
        label: 'count: 0 with columns present (per isValidColumnarRows)',
        rows: {
          count: 0,
          columns: {
            type: { values: [], at: [] },
            id: [],
            start: [],
            end: [],
            mod: { values: [], at: [] },
            act: { values: [], at: [] },
          },
        },
        rulePattern: /empty|columns/i,
      },
      {
        label: 'invalid dictionary index on a gap row',
        rows: {
          count: 1,
          columns: {
            type: { values: ['gap'], at: [0] },
            id: [null],
            start: [1000],
            end: [1100],
            mod: { values: ['PM1'], at: [9] },
            act: { values: [null], at: [0] },
          },
        },
        rulePattern: /dictionary index/i,
        rowNumber: 0,
      },
      {
        label: 'missing fixed column',
        rows: {
          count: 1,
          columns: {
            type: { values: ['bar'], at: [0] },
            id: ['b1'],
            start: [1000],
            // end missing
            mod: { values: ['PM1'], at: [0] },
            act: { values: ['Run'], at: [0] },
          },
        },
        rulePattern: /column/i,
      },
      {
        label: 'missing kindField column',
        rows: {
          count: 1,
          columns: {
            type: { values: ['bar'], at: [0] },
            id: ['b1'],
            start: [1000],
            end: [1100],
            mod: { values: ['PM1'], at: [0] },
            // act missing
          },
        },
        rulePattern: /column/i,
      },
      {
        label: 'wrong shape for dictionary column (plain array)',
        rows: {
          count: 1,
          columns: {
            type: ['bar'],
            id: ['b1'],
            start: [1000],
            end: [1100],
            mod: { values: ['PM1'], at: [0] },
            act: { values: ['Run'], at: [0] },
          },
        },
        rulePattern: /column|dictionary/i,
      },
      {
        label: 'wrong shape for plain column (dictionary)',
        rows: {
          count: 1,
          columns: {
            type: { values: ['bar'], at: [0] },
            id: { values: ['b1'], at: [0] },
            start: [1000],
            end: [1100],
            mod: { values: ['PM1'], at: [0] },
            act: { values: ['Run'], at: [0] },
          },
        },
        rulePattern: /column|array/i,
      },
      {
        label: 'column length mismatch',
        rows: {
          count: 2,
          columns: {
            type: { values: ['bar'], at: [0, 0] },
            id: ['b1'],
            start: [1000, 1100],
            end: [1100, 1200],
            mod: { values: ['PM1'], at: [0, 0] },
            act: { values: ['Run'], at: [0, 0] },
          },
        },
        rulePattern: /length|column/i,
      },
      {
        label: 'unknown row type',
        rows: pack([
          { type: 'bar', id: 'b1', start: 1000, end: 1100, mod: 'PM1', act: 'Run' },
          { type: 'SECRET_TYPE', id: 'b2', start: 1100, end: 1200, mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /type/i,
        rowNumber: 1,
        secret: 'SECRET_TYPE',
      },
      {
        label: 'bar with null id',
        rows: pack([
          { type: 'bar', id: 'b1', start: 1000, end: 1100, mod: 'PM1', act: 'Run' },
          { type: 'bar', id: null, start: 1100, end: 1200, mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /id/i,
        rowNumber: 1,
      },
      {
        label: 'bar with empty id',
        rows: pack([
          { type: 'bar', id: '   ', start: 1000, end: 1100, mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /id/i,
        rowNumber: 0,
      },
      {
        label: 'duplicate bar id',
        rows: pack([
          { type: 'bar', id: 'SECRET_DUP_99', start: 1000, end: 1100, mod: 'PM1', act: 'Run' },
          { type: 'bar', id: 'SECRET_DUP_99', start: 1100, end: 1200, mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /duplicate.*id/i,
        rowNumber: 1,
        secret: 'SECRET_DUP_99',
      },
      {
        label: 'fractional start time',
        rows: pack([
          { type: 'bar', id: 'b1', start: 1000.5, end: 1100, mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /whole/i,
        rowNumber: 0,
        secret: '1000.5',
      },
      {
        label: 'non-number end time',
        rows: pack([
          { type: 'bar', id: 'b1', start: 1000, end: 'SECRET_TIME', mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /whole/i,
        rowNumber: 0,
        secret: 'SECRET_TIME',
      },
      {
        label: 'end before start',
        rows: pack([
          { type: 'bar', id: 'b1', start: 1500, end: 1400, mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /end.*start/i,
        rowNumber: 0,
        secret: '1500',
      },
      {
        label: 'starts not non-decreasing',
        rows: pack([
          { type: 'bar', id: 'b1', start: 1200, end: 1300, mod: 'PM1', act: 'Run' },
          { type: 'bar', id: 'b2', start: 1100, end: 1250, mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /order|non-decreasing/i,
        rowNumber: 1,
        secret: '1100',
      },
      {
        label: 'row starting at or after window to',
        rows: pack([
          { type: 'bar', id: 'b1', start: 2000, end: 2100, mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /window/i,
        rowNumber: 0,
        secret: '2000',
      },
      {
        label: 'row ending 1 ms before window from',
        rows: pack([
          { type: 'bar', id: 'b1', start: 800, end: 999, mod: 'PM1', act: 'Run' },
        ]),
        rulePattern: /window/i,
        rowNumber: 0,
        secret: '800',
      },
      {
        label: 'gap ending 1 ms before window from',
        rows: pack([
          { type: 'gap', id: null, start: 800, end: 999, mod: 'PM1', act: null },
        ]),
        rulePattern: /window/i,
        rowNumber: 0,
        secret: '999',
      },
      {
        label: 'kindOf returns undefined',
        rows: pack([
          { type: 'bar', id: 'b1', start: 1000, end: 1100, mod: 'SECRET_MOD', act: 'Run' },
        ]),
        rulePattern: /kind/i,
        rowNumber: 0,
        secret: 'SECRET_MOD',
      },
      {
        label: 'kindOf returns out-of-range integer (> 65535)',
        rows: pack([
          { type: 'bar', id: 'b1', start: 1000, end: 1100, mod: 'PM1', act: 'Run' },
        ]),
        spec: { kindOf: () => 65536 },
        rulePattern: /kind/i,
        rowNumber: 0,
        secret: '65536',
      },
      {
        label: 'kindOf returns negative or fractional number',
        rows: pack([
          { type: 'bar', id: 'b1', start: 1000, end: 1100, mod: 'PM1', act: 'Run' },
        ]),
        spec: { kindOf: () => 1.5 },
        rulePattern: /kind/i,
        rowNumber: 0,
        secret: '1.5',
      },
    ])('refuses $label', ({ rows, spec, rulePattern, rowNumber, secret }) => {
      let caught: unknown;
      try {
        decodeTimelineChunk(rows as ColumnarRows, makeSpec(spec));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toMatch(rulePattern);
      if (rowNumber !== undefined) {
        expect(message).toContain(`row ${rowNumber}`);
      }
      if (secret !== undefined) {
        expect(message).not.toContain(secret);
      }
    });
  });
});
