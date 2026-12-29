import { describe, expect, it } from 'vitest';
import { packColumnarRows } from '@ap/contracts';
import { MCC_BARS_DICTIONARY, type MccSummaryRow } from '../endpoints';
import { mccRowBasis } from '../rowBases';
import { decodeMccBars, readMccSummary } from '../summary';

const HALF_HOUR_PERIOD = { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00' } as const;
const ONE_HOUR_PERIOD = { from: '2026-09-25T00:00:00', to: '2026-09-25T01:00:00' } as const;
const THREE_CHUNK_PERIOD = { from: '2026-09-25T00:00:00', to: '2026-09-25T01:30:00' } as const;

function row(over: Partial<MccSummaryRow> = {}): MccSummaryRow {
  return {
    from: '2026-09-25T00:00:00',
    to: '2026-09-25T00:30:00',
    version: 'v1-a',
    moduleId: 'm-pm1',
    moduleName: 'PM1',
    moduleType: 'PM',
    motion: 'Process',
    fromId: null,
    toId: null,
    started: 2,
    busyMs: 5000,
    ...over,
  };
}

describe('readMccSummary & decodeMccBars', () => {
  it('builds chunks, modules, kinds, kindOf, and revision usable by mccRowBasis and decodeMccBars', () => {
    const rows: MccSummaryRow[] = [
      row({ from: '2026-09-25T00:30:00', to: '2026-09-25T01:00:00', version: 'v1-b', moduleId: null, moduleName: null, moduleType: null, motion: null, started: 0, busyMs: 0 }),
      row({ moduleId: 'm-vtm', moduleName: 'VTM', moduleType: 'VTM', motion: 'Get', fromId: 'm-ll1', toId: 'm-pm1', started: 1, busyMs: 1200 }),
      row({ moduleId: 'm-ll1', moduleName: 'LL1', moduleType: 'LL', motion: null, fromId: null, toId: null, started: 0, busyMs: 0 }),
      row({ moduleId: 'm-pm1', moduleName: 'PM1', moduleType: 'PM', motion: 'Process', started: 2, busyMs: 5000 }),
    ];

    const summary = readMccSummary(rows, { period: ONE_HOUR_PERIOD, previous: null });
    expect(summary.chunks).toEqual([
      { key: '2026-09-25T00:00:00/2026-09-25T00:30:00', params: { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1-a' } },
      { key: '2026-09-25T00:30:00/2026-09-25T01:00:00', params: { from: '2026-09-25T00:30:00', to: '2026-09-25T01:00:00', version: 'v1-b' } },
    ]);
    expect(summary.modules.map(m => m.id)).toEqual(['m-ll1', 'm-pm1', 'm-vtm']);
    expect(summary.kinds).toHaveLength(2);

    const basis = mccRowBasis('module-motion', { modules: summary.modules, kinds: summary.kinds, wafers: [] });
    expect(basis.rows).toHaveLength(2);

    const startMs = Date.UTC(2026, 8, 25, 0, 5, 0);
    const packed = packColumnarRows(
      [{ type: 'bar', id: 'b1', start: startMs, end: startMs + 1000, moduleId: 'm-pm1', motion: 'Process', fromId: null, toId: null }],
      { dictionary: MCC_BARS_DICTIONARY },
    )!;
    const decoded = decodeMccBars(packed, summary.chunks[0]!.params, summary);
    expect(decoded.chunk.key).toBe(summary.chunks[0]!.key);
    expect(decoded.chunk.from).toBe(Date.UTC(2026, 8, 25, 0, 0, 0));
    expect(decoded.chunk.to).toBe(Date.UTC(2026, 8, 25, 0, 30, 0));
    expect(decoded.columns.kind[0]).toBe(summary.kindOf(['m-pm1', 'Process', null, null]));
  });

  it('sorts modules by name with numeric comparison then by id, regardless of answer order', () => {
    const rows: MccSummaryRow[] = [
      row({ moduleId: 'm-pm10', moduleName: 'PM10', moduleType: 'PM', motion: 'Process' }),
      row({ moduleId: 'm-pm2-b', moduleName: 'PM2', moduleType: 'PM', motion: 'Process' }),
      row({ moduleId: 'm-pm1', moduleName: 'PM1', moduleType: 'PM', motion: 'Process' }),
      row({ moduleId: 'm-pm2-a', moduleName: 'PM2', moduleType: 'PM', motion: 'Process' }),
    ];

    const summary = readMccSummary(rows, { period: HALF_HOUR_PERIOD, previous: null });
    expect(summary.modules.map(m => m.name)).toEqual(['PM1', 'PM2', 'PM2', 'PM10']);
    expect(summary.modules.map(m => m.id)).toEqual(['m-pm1', 'm-pm2-a', 'm-pm2-b', 'm-pm10']);

    const basis = mccRowBasis('module', { modules: summary.modules, kinds: summary.kinds, wafers: [] });
    expect(basis.rows.map(r => r.id)).toEqual([
      JSON.stringify(['module', 'm-pm1']),
      JSON.stringify(['module', 'm-pm2-a']),
      JSON.stringify(['module', 'm-pm2-b']),
      JSON.stringify(['module', 'm-pm10']),
    ]);
  });

  it('keeps kind numbers and revision identical regardless of row arrival order, and changes revision when one version changes', () => {
    const base: MccSummaryRow[] = [
      row({ from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1-a', moduleId: 'm-pm1', motion: 'Process' }),
      row({ from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1-a', moduleId: 'm-pm2', moduleName: 'PM2', motion: 'Purge' }),
      row({ from: '2026-09-25T00:30:00', to: '2026-09-25T01:00:00', version: 'v1-b', moduleId: 'm-pm1', motion: 'Process' }),
    ];

    const a = readMccSummary(base, { period: ONE_HOUR_PERIOD, previous: null });
    const b = readMccSummary([...base].reverse(), { period: ONE_HOUR_PERIOD, previous: null });
    expect(b.kinds).toEqual(a.kinds);
    expect(b.kindOf(['m-pm1', 'Process', null, null])).toBe(a.kindOf(['m-pm1', 'Process', null, null]));
    expect(b.kindOf(['m-pm2', 'Purge', null, null])).toBe(a.kindOf(['m-pm2', 'Purge', null, null]));
    expect(b.revision).toBe(a.revision);

    // Changing only counts/busyMs does not change revision.
    const countsChanged = readMccSummary(
      base.map(r => ({ ...r, started: r.started + 10, busyMs: r.busyMs + 999 })),
      { period: ONE_HOUR_PERIOD, previous: a },
    );
    expect(countsChanged.revision).toBe(a.revision);

    // Changing one chunk's version changes revision.
    const versionChanged = readMccSummary(
      [
        base[0]!,
        base[1]!,
        { ...base[2]!, version: 'v2-b' },
      ],
      { period: ONE_HOUR_PERIOD, previous: a },
    );
    expect(versionChanged.revision).not.toBe(a.revision);
  });

  it('preserves kind numbers across refresh, leaves removed slots null, and appends new kinds in sort order', () => {
    const first = readMccSummary(
      [
        row({ moduleId: 'm-pm1', moduleName: 'PM1', motion: 'Process' }),
        row({ moduleId: 'm-pm2', moduleName: 'PM2', motion: 'Purge' }),
      ],
      { period: HALF_HOUR_PERIOD, previous: null },
    );
    expect(first.kindOf(['m-pm1', 'Process', null, null])).toBe(0);
    expect(first.kindOf(['m-pm2', 'Purge', null, null])).toBe(1);

    // Remove m-pm1/Process, keep m-pm2/Purge, add two new kinds sorting BEFORE existing ones.
    const second = readMccSummary(
      [
        row({ moduleId: 'm-pm2', moduleName: 'PM2', motion: 'Purge' }),
        row({ moduleId: 'm-a2', moduleName: 'A2', motion: 'Init' }),
        row({ moduleId: 'm-a1', moduleName: 'A1', motion: 'Boot' }),
      ],
      { period: HALF_HOUR_PERIOD, previous: first },
    );
    expect(second.kinds).toEqual([
      null,
      { moduleId: 'm-pm2', motion: 'Purge' },
      { moduleId: 'm-a1', motion: 'Boot' },
      { moduleId: 'm-a2', motion: 'Init' },
    ]);
    expect(second.kindOf(['m-pm1', 'Process', null, null])).toBeUndefined();
    expect(second.kindOf(['m-pm2', 'Purge', null, null])).toBe(1);
    expect(second.kindOf(['m-a1', 'Boot', null, null])).toBe(2);
    expect(second.kindOf(['m-a2', 'Init', null, null])).toBe(3);

    // A null slot survives a further refresh; a returning kind gets a new number at the end.
    const third = readMccSummary(
      [
        row({ moduleId: 'm-pm2', moduleName: 'PM2', motion: 'Purge' }),
        row({ moduleId: 'm-pm1', moduleName: 'PM1', motion: 'Process' }),
      ],
      { period: HALF_HOUR_PERIOD, previous: second },
    );
    expect(third.kinds).toEqual([
      null,
      { moduleId: 'm-pm2', motion: 'Purge' },
      null,
      null,
      { moduleId: 'm-pm1', motion: 'Process' },
    ]);
    expect(third.kindOf(['m-pm2', 'Purge', null, null])).toBe(1);
    expect(third.kindOf(['m-pm1', 'Process', null, null])).toBe(4);
    expect(third.kindOf(['m-a1', 'Boot', null, null])).toBeUndefined();
  });

  it('counts unused null kind slots toward the 65,536 limit across refreshes', () => {
    const initialRows: MccSummaryRow[] = [];
    for (let i = 0; i < 65_536; i++) {
      initialRows.push(row({ motion: `M${i}` }));
    }
    const first = readMccSummary(initialRows, { period: HALF_HOUR_PERIOD, previous: null });
    expect(first.kinds).toHaveLength(65_536);

    // Even when all previous kinds disappear (leaving 65,536 null slots), adding one new kind exceeds 65,536.
    expect(() =>
      readMccSummary([row({ motion: 'BRAND_NEW' })], { period: HALF_HOUR_PERIOD, previous: first }),
    ).toThrow(/65536|kind/i);
  });

  it('accepts clipped first and last windows and real empty-chunk markers', () => {
    const period = { from: '2026-09-25T00:15:00', to: '2026-09-25T01:10:00' };
    const rows: MccSummaryRow[] = [
      row({ from: '2026-09-25T00:15:00', to: '2026-09-25T00:30:00', version: 'v1-0' }),
      row({
        from: '2026-09-25T00:30:00',
        to: '2026-09-25T01:00:00',
        version: 'v1-1',
        moduleId: null,
        moduleName: null,
        moduleType: null,
        motion: null,
        fromId: null,
        toId: null,
        started: 0,
        busyMs: 0,
      }),
      row({ from: '2026-09-25T01:00:00', to: '2026-09-25T01:10:00', version: 'v1-2' }),
    ];

    const summary = readMccSummary(rows, { period, previous: null });
    expect(summary.chunks.map(c => c.key)).toEqual([
      '2026-09-25T00:15:00/2026-09-25T00:30:00',
      '2026-09-25T00:30:00/2026-09-25T01:00:00',
      '2026-09-25T01:00:00/2026-09-25T01:10:00',
    ]);
  });

  it('refuses a partial answer for a very long period without building the windows it lacks', () => {
    // About 140 million windows: listing them all runs out of memory.
    const period = { from: HALF_HOUR_PERIOD.from, to: '9999-01-01T00:00:00' };
    expect(() => readMccSummary([row()], { period, previous: null })).toThrow(/missing/);
  });

  it('fails decodeMccBars when a gap or unknown row names a module missing from the summary', () => {
    const summary = readMccSummary([row()], { period: HALF_HOUR_PERIOD, previous: null });
    const startMs = Date.UTC(2026, 8, 25, 0, 5, 0);

    for (const rowType of ['gap', 'unknown'] as const) {
      const bad = packColumnarRows(
        [{ type: rowType, id: null, start: startMs, end: startMs + 1000, moduleId: 'SECRET_GHOST_MOD', motion: null, fromId: null, toId: null }],
        { dictionary: MCC_BARS_DICTIONARY },
      )!;
      let caught: unknown;
      try {
        decodeMccBars(bad, summary.chunks[0]!.params, summary);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toMatch(/module/i);
      expect((caught as Error).message).not.toContain('SECRET_GHOST_MOD');
    }

    // Known module and null (all-module) gaps pass.
    const ok = packColumnarRows(
      [
        { type: 'gap', id: null, start: startMs, end: startMs + 1000, moduleId: 'm-pm1', motion: null, fromId: null, toId: null },
        { type: 'unknown', id: null, start: startMs + 2000, end: startMs + 3000, moduleId: null, motion: null, fromId: null, toId: null },
      ],
      { dictionary: MCC_BARS_DICTIONARY },
    )!;
    const decoded = decodeMccBars(ok, summary.chunks[0]!.params, summary);
    expect(decoded.gaps).toHaveLength(2);
  });

  it('accepts a kind row with zero started and busyMs and decodes a carried bar ending exactly at from', () => {
    const boundaryPeriod = { from: '2026-09-25T00:30:00', to: '2026-09-25T01:00:00' };
    const summary = readMccSummary(
      [
        row({
          from: boundaryPeriod.from,
          to: boundaryPeriod.to,
          moduleId: 'm-pm2',
          moduleName: 'PM2',
          moduleType: 'PM',
          motion: 'Purge',
          started: 0,
          busyMs: 0,
        }),
      ],
      { period: boundaryPeriod, previous: null },
    );

    const kindIdx = summary.kindOf(['m-pm2', 'Purge', null, null]);
    expect(kindIdx).toBe(0);

    const fromMs = Date.UTC(2026, 8, 25, 0, 30, 0);
    const packed = packColumnarRows(
      [{ type: 'bar', id: 'b-boundary', start: fromMs - 120_000, end: fromMs, moduleId: 'm-pm2', motion: 'Purge', fromId: null, toId: null }],
      { dictionary: MCC_BARS_DICTIONARY },
    )!;
    const decoded = decodeMccBars(packed, summary.chunks[0]!.params, summary);
    expect(decoded.chunk.carried).toBe(1);
    expect(decoded.chunk.barId(0)).toBe('b-boundary');
    expect(decoded.chunk.end[0]).toBe(fromMs);
    expect(decoded.columns.kind[0]).toBe(0);
  });

  it.each(['gap', 'unknown'] as const)('refuses a %s row ending exactly at the chunk from when it names an undeclared Module, and accepts a declared one with no gap', (rowType) => {
    // A query beginning at 00:30: a source can answer one row from 00:29:59 to 00:30:00, which the window clips away.
    const boundaryPeriod = { from: '2026-09-25T00:30:00', to: '2026-09-25T01:00:00' };
    const summary = readMccSummary(
      [
        row({
          from: boundaryPeriod.from,
          to: boundaryPeriod.to,
          moduleId: 'm-pm2',
          moduleName: 'PM2',
          moduleType: 'PM',
          motion: 'Purge',
          started: 0,
          busyMs: 0,
        }),
      ],
      { period: boundaryPeriod, previous: null },
    );
    const fromMs = Date.UTC(2026, 8, 25, 0, 30, 0);

    let caught: unknown;
    try {
      decodeMccBars(
        packColumnarRows(
          [{ type: rowType, id: null, start: fromMs - 1000, end: fromMs, moduleId: 'SECRET_GHOST_MOD', motion: null, fromId: null, toId: null }],
          { dictionary: MCC_BARS_DICTIONARY },
        )!,
        summary.chunks[0]!.params,
        summary,
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/unknown module/i);
    expect((caught as Error).message).not.toContain('SECRET_GHOST_MOD');

    const decoded = decodeMccBars(
      packColumnarRows(
        [{ type: rowType, id: null, start: fromMs - 1000, end: fromMs, moduleId: 'm-pm2', motion: null, fromId: null, toId: null }],
        { dictionary: MCC_BARS_DICTIONARY },
      )!,
      summary.chunks[0]!.params,
      summary,
    );
    expect(decoded.gaps).toEqual([]);
  });

  it.each<{ label: string; period?: { from: string; to: string }; rows: () => MccSummaryRow[]; pattern: RegExp; secret?: string }>([
    {
      label: 'one chunk with two versions',
      rows: () => [
        row({ version: 'SECRET_V1', motion: 'Process' }),
        row({ version: 'SECRET_V2', motion: 'Purge' }),
      ],
      pattern: /version/i,
      secret: 'SECRET_V2',
    },
    {
      label: 'overlapping chunks',
      period: ONE_HOUR_PERIOD,
      rows: () => [
        row({ from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1' }),
        row({ from: '2026-09-25T00:15:00', to: '2026-09-25T00:45:00', version: 'v2' }),
      ],
      pattern: /overlap/i,
      secret: '2026-09-25T00:15:00',
    },
    {
      label: 'omitted first window',
      period: THREE_CHUNK_PERIOD,
      rows: () => [
        row({ from: '2026-09-25T00:30:00', to: '2026-09-25T01:00:00', version: 'v1' }),
        row({ from: '2026-09-25T01:00:00', to: '2026-09-25T01:30:00', version: 'v2' }),
      ],
      pattern: /missing|partition|window/i,
    },
    {
      label: 'omitted middle window',
      period: THREE_CHUNK_PERIOD,
      rows: () => [
        row({ from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1' }),
        row({ from: '2026-09-25T01:00:00', to: '2026-09-25T01:30:00', version: 'v2' }),
      ],
      pattern: /missing|partition|window/i,
    },
    {
      label: 'omitted last window',
      period: THREE_CHUNK_PERIOD,
      rows: () => [
        row({ from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1' }),
        row({ from: '2026-09-25T00:30:00', to: '2026-09-25T01:00:00', version: 'v2' }),
      ],
      pattern: /missing|partition|window/i,
    },
    {
      label: 'zero rows for a requested period',
      period: HALF_HOUR_PERIOD,
      rows: () => [],
      pattern: /missing|empty|window/i,
    },
    {
      label: '60-minute window',
      period: ONE_HOUR_PERIOD,
      rows: () => [
        row({ from: '2026-09-25T00:00:00', to: '2026-09-25T01:00:00', version: 'v1' }),
      ],
      pattern: /maxMinutes|partition|window/i,
      secret: '2026-09-25T01:00:00',
    },
    {
      label: 'windows off the half-hour partition',
      period: HALF_HOUR_PERIOD,
      rows: () => [
        row({ from: '2026-09-25T00:00:00', to: '2026-09-25T00:15:00', version: 'v1' }),
        row({ from: '2026-09-25T00:15:00', to: '2026-09-25T00:30:00', version: 'v2' }),
      ],
      pattern: /partition|window/i,
      secret: '2026-09-25T00:15:00',
    },
    {
      label: 'empty-chunk marker with non-zero started',
      rows: () => [
        row({ moduleId: null, moduleName: null, moduleType: null, motion: null, fromId: null, toId: null, started: 1, busyMs: 0 }),
      ],
      pattern: /empty chunk.*zero|started|busyMs/i,
    },
    {
      label: 'empty-chunk marker with non-zero busyMs',
      rows: () => [
        row({ moduleId: null, moduleName: null, moduleType: null, motion: null, fromId: null, toId: null, started: 0, busyMs: 25 }),
      ],
      pattern: /empty chunk.*zero|started|busyMs/i,
    },
    {
      label: 'empty-chunk marker alongside another row in the same chunk',
      rows: () => [
        row({ moduleId: null, moduleName: null, moduleType: null, motion: null, fromId: null, toId: null, started: 0, busyMs: 0 }),
        row({ moduleId: 'm-pm1', moduleName: 'PM1', moduleType: 'PM', motion: 'Process' }),
      ],
      pattern: /only row/i,
    },
    {
      label: 'module-only row with non-zero counts',
      rows: () => [
        row({ moduleId: 'm-pm1', moduleName: 'PM1', moduleType: 'PM', motion: null, fromId: null, toId: null, started: 0, busyMs: 10 }),
      ],
      pattern: /module-only.*zero|started|busyMs/i,
    },
    {
      label: 'overlength chunk version',
      rows: () => [
        row({ version: `SECRET_${'x'.repeat(195)}` }),
      ],
      pattern: /version|200/i,
      secret: 'SECRET_',
    },
    {
      label: 'one module with two names',
      rows: () => [
        row({ moduleId: 'm-pm1', moduleName: 'PM1', motion: 'Process' }),
        row({ moduleId: 'm-pm1', moduleName: 'SECRET_PM_ALT', motion: 'Purge' }),
      ],
      pattern: /module.*name|type/i,
      secret: 'SECRET_PM_ALT',
    },
    {
      label: 'one module with two types',
      rows: () => [
        row({ moduleId: 'm-pm1', moduleType: 'PM', motion: 'Process' }),
        row({ moduleId: 'm-pm1', moduleType: 'SECRET_TYPE', motion: 'Purge' }),
      ],
      pattern: /module.*name|type/i,
      secret: 'SECRET_TYPE',
    },
    {
      label: 'one kind twice in a chunk',
      rows: () => [
        row({ motion: 'SECRET_DUP_MOTION' }),
        row({ motion: 'SECRET_DUP_MOTION' }),
      ],
      pattern: /duplicate kind/i,
      secret: 'SECRET_DUP_MOTION',
    },
    {
      label: 'route to an unknown module',
      rows: () => [
        row({ moduleId: 'm-vtm', moduleName: 'VTM', moduleType: 'VTM', motion: 'Get', fromId: 'm-vtm', toId: 'SECRET_GHOST' }),
      ],
      pattern: /unknown module/i,
      secret: 'SECRET_GHOST',
    },
    {
      label: 'more than 65,536 kinds',
      rows: () => {
        const many: MccSummaryRow[] = [];
        for (let i = 0; i < 65_537; i++) {
          many.push(row({ motion: `M${i}` }));
        }
        return many;
      },
      pattern: /65536|kind/i,
    },
  ])('refuses $label without echoing values', ({ period = HALF_HOUR_PERIOD, rows, pattern, secret }) => {
    let caught: unknown;
    try {
      readMccSummary(rows(), { period, previous: null });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toMatch(pattern);
    if (secret) {
      expect(message).not.toContain(secret);
    }
  });
});
