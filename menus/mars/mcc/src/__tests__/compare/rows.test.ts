import { describe, expect, it } from 'vitest';
import { alignCompareRows } from '../../compare/lanes';
import {
  buildCompareRow as buildRow,
  placeKey,
  readComparePlace,
  type CompareBarInput,
  type CompareNotKnownInterval,
  type ComparePlace,
  type CompareRow,
  type CompareWaferInput,
} from '../../compare/rows';
import { compareValueOfRow, sortCompareRows, summarizeCompare } from '../../compare/values';

const MODULE_TYPES: Record<string, string> = {
  LL1: 'LL',
  LL2: 'LL',
  VTM1: 'VTM',
  VTM2: 'VTM',
  PM3: 'PM',
  PM7: 'PM',
};

function bar(
  id: string,
  start: number,
  end: number,
  moduleId: string,
  motion: string,
  fromId: string | null = null,
  toId: string | null = null,
): CompareBarInput {
  return { id, start, end, moduleId, motion, fromId, toId };
}

type Fixture = CompareWaferInput & { readonly notKnown: readonly CompareNotKnownInterval[] };
const buildCompareRow = ({ notKnown, ...input }: Fixture) => buildRow(input, notKnown, MODULE_TYPES);
const buildCompareRows = (inputs: readonly Fixture[]) => inputs.map(buildCompareRow);
const barIdAtPlace = (row: CompareRow, place: ComparePlace) => {
  const result = readComparePlace(row, place);
  return result.kind === 'value' ? result.bar?.id ?? null : null;
};

function wafer(
  visitId: string,
  bars: readonly CompareBarInput[],
  opts: Partial<Omit<Fixture, 'visitId' | 'bars'>> = {},
): Fixture {
  return {
    visitId,
    lotId: opts.lotId === undefined ? 'LOT-A' : opts.lotId,
    enteredAt: opts.enteredAt === undefined ? (bars[0]?.start ?? null) : opts.enteredAt,
    enteredState: opts.enteredState ?? 'known',
    leftAt: opts.leftAt === undefined ? (bars[bars.length - 1]?.end ?? null) : opts.leftAt,
    leftState: opts.leftState ?? 'known',
    bars,
    notKnown: opts.notKnown ?? [],
    holes: opts.holes ?? [],
  };
}

describe('compare core — named examples for rules 1-10', () => {
  it('Rule 1: unknown entry falls back to first Motion and overlap leaves the elapsed positions intact', () => {
    const row = buildCompareRow(
      wafer(
        'V1',
        [
          bar('b1', 1000, 1040, 'PM3', 'Process'),
          bar('b2', 1020, 1060, 'PM3', 'Purge'),
          bar('b3', 1100, 1130, 'PM3', 'Dechuck'),
        ],
        { enteredAt: null, enteredState: 'unknown', leftAt: null, leftState: 'unknown' },
      ),
    );

    expect(row.originMs).toBe(1000);
    expect(row.elapsedMs).toBe(130);
    expect(row.originIsEntry).toBe(false);
    expect(row.bars.map(b => [b.id, b.elapsedStartMs, b.elapsedEndMs])).toEqual([
      ['b1', 0, 40],
      ['b2', 20, 60],
      ['b3', 100, 130],
    ]);
  });

  it('Rule 2: moving PM3 to PM7 is a second PM visit; transfer overlapping last chamber Motion does not split a stay; transfer is a visit of its robot type', () => {
    const row = buildCompareRow(
      wafer('V1', [
        bar('t1', 0, 10, 'VTM1', 'Transfer', 'LL1', 'PM3'),
        bar('p1', 10, 50, 'PM3', 'Process'),
        bar('p2', 45, 70, 'PM3', 'Purge'),
        // Transfer starts at 65, overlapping Purge [45, 70] and a tail motion [66, 72] in PM3
        bar('t2', 65, 75, 'VTM1', 'Transfer', 'PM3', 'PM7'),
        bar('p3', 66, 72, 'PM3', 'PostPurge'),
        bar('p4', 75, 110, 'PM7', 'Process'),
        bar('t3', 110, 120, 'VTM2', 'Transfer', 'PM7', 'LL1'),
      ]),
    );

    expect(row.whole).toBe(true);
    expect(row.bars.map(b => [b.id, b.place])).toEqual([
      ['t1', { moduleType: 'VTM', visit: 1, motion: 'Transfer', occurrence: 1 }],
      ['p1', { moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 }],
      ['p2', { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 }],
      ['t2', { moduleType: 'VTM', visit: 2, motion: 'Transfer', occurrence: 1 }],
      ['p3', { moduleType: 'PM', visit: 1, motion: 'PostPurge', occurrence: 1 }],
      ['p4', { moduleType: 'PM', visit: 2, motion: 'Process', occurrence: 1 }],
      ['t3', { moduleType: 'VTM', visit: 3, motion: 'Transfer', occurrence: 1 }],
    ]);
  });

  it('Rule 3: an extra repeat of a Motion raises only the occurrence inside its visit; later visits keep their numbers', () => {
    const base = buildCompareRow(
      wafer('W1', [
        bar('t1', 0, 10, 'VTM1', 'Transfer', 'LL1', 'PM3'),
        bar('p1', 10, 20, 'PM3', 'Purge'),
        bar('t2', 20, 30, 'VTM1', 'Transfer', 'PM3', 'PM7'),
        bar('p2', 30, 45, 'PM7', 'Purge'),
      ]),
    );
    const withExtra = buildCompareRow(
      wafer('W2', [
        bar('t1', 0, 10, 'VTM1', 'Transfer', 'LL1', 'PM3'),
        bar('p1a', 10, 15, 'PM3', 'Purge'),
        bar('p1b', 16, 20, 'PM3', 'Purge'),
        bar('t2', 20, 30, 'VTM1', 'Transfer', 'PM3', 'PM7'),
        bar('p2', 30, 45, 'PM7', 'Purge'),
      ]),
    );

    const pm2Purge: ComparePlace = { moduleType: 'PM', visit: 2, motion: 'Purge', occurrence: 1 };
    const pm1Purge2: ComparePlace = { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 2 };

    expect(barIdAtPlace(base, pm2Purge)).toBe('p2');
    expect(barIdAtPlace(withExtra, pm2Purge)).toBe('p2');
    expect(barIdAtPlace(withExtra, pm1Purge2)).toBe('p1b');
    expect(compareValueOfRow(base, pm1Purge2, 'same-place')).toEqual({ kind: 'none' });
  });

  it('Rule 4: missing place is none when skipped, unknown when a not-known interval overlaps that stay or after a route break (no visit number guessed after break)', () => {
    const skipped = buildCompareRow(
      wafer('W-SKIP', [
        bar('t1', 0, 10, 'VTM1', 'Transfer', 'LL1', 'PM3'),
        bar('p1', 10, 50, 'PM3', 'Process'),
        bar('t2', 50, 60, 'VTM1', 'Transfer', 'PM3', 'LL1'),
      ]),
    );
    const hiddenInStay = buildCompareRow(
      wafer(
        'W-GAP',
        [
          bar('t1', 0, 10, 'VTM1', 'Transfer', 'LL1', 'PM3'),
          bar('p1', 10, 50, 'PM3', 'Process'),
          bar('t2', 50, 60, 'VTM1', 'Transfer', 'PM3', 'LL1'),
        ],
        { notKnown: [{ kind: 'gap', from: 25, to: 35, moduleId: 'PM3' }] },
      ),
    );
    const brokenRoute = buildCompareRow(
      wafer('W-BREAK', [
        bar('t1', 0, 10, 'VTM1', 'Transfer', 'LL1', 'PM3'),
        bar('p1', 10, 50, 'PM3', 'Process'),
        // Missing transfer from PM3 to PM7; next transfer leaves PM7
        bar('t2', 80, 90, 'VTM1', 'Transfer', 'PM7', 'LL1'),
        bar('l2', 90, 100, 'LL1', 'Vent'),
      ]),
    );

    const pm1Purge: ComparePlace = { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 };
    const pm2Process: ComparePlace = { moduleType: 'PM', visit: 2, motion: 'Process', occurrence: 1 };
    const ll2Vent: ComparePlace = { moduleType: 'LL', visit: 2, motion: 'Vent', occurrence: 1 };

    expect(compareValueOfRow(skipped, pm1Purge, 'same-place')).toEqual({ kind: 'none' });
    expect(compareValueOfRow(hiddenInStay, pm1Purge, 'same-place')).toEqual({ kind: 'unknown' });
    // After a break, no visit number is guessed
    expect(brokenRoute.whole).toBe(false);
    expect(brokenRoute.bars.find(b => b.id === 'p1')?.place).toEqual({
      moduleType: 'PM',
      visit: 1,
      motion: 'Process',
      occurrence: 1,
    });
    expect(brokenRoute.bars.find(b => b.id === 't2')?.place).toBeNull();
    expect(brokenRoute.bars.find(b => b.id === 'l2')?.place).toBeNull();
    // The last stay is still open when the route breaks.
    expect(compareValueOfRow(brokenRoute, pm1Purge, 'same-place')).toEqual({ kind: 'unknown' });
    // After the break, visit 2 cannot be ruled out -> unknown
    expect(compareValueOfRow(brokenRoute, pm2Process, 'same-place')).toEqual({ kind: 'unknown' });
    expect(compareValueOfRow(brokenRoute, ll2Vent, 'same-place')).toEqual({ kind: 'unknown' });
  });

  it('Rule 5: same-place vs all-occurrences uses union for overlaps, includes count, and returns unknown if not-known could hide an occurrence', () => {
    const clean = buildCompareRow(
      wafer('W1', [
        bar('t1', 0, 10, 'VTM1', 'Transfer', 'LL1', 'PM3'),
        bar('p1', 10, 30, 'PM3', 'Purge'),
        bar('p2', 20, 40, 'PM3', 'Purge'), // overlaps p1 by 10ms -> union is 30ms
        bar('t2', 40, 50, 'VTM1', 'Transfer', 'PM3', 'PM7'),
        bar('p3', 50, 65, 'PM7', 'Purge'), // +15ms -> total union 45ms, count 3
      ]),
    );
    const withGap = buildCompareRow(
      wafer(
        'W2',
        [
          bar('t1', 0, 10, 'VTM1', 'Transfer', 'LL1', 'PM3'),
          bar('p1', 10, 30, 'PM3', 'Purge'),
        ],
        { notKnown: [{ kind: 'gap', from: 15, to: 20, moduleId: null }] },
      ),
    );

    const place: ComparePlace = { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 };
    expect(compareValueOfRow(clean, place, 'same-place')).toEqual({
      kind: 'value',
      ms: 20,
      count: 1,
    });
    expect(compareValueOfRow(clean, place, 'all-occurrences')).toEqual({
      kind: 'value',
      ms: 45,
      count: 3,
    });
    expect(compareValueOfRow(withGap, place, 'all-occurrences')).toEqual({ kind: 'unknown' });
  });

  it('Rule 6: median per Lot, min/max across all shown rows with ties marking all and <2 or all-equal marking none', () => {
    const place: ComparePlace = { moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 };
    const rows = buildCompareRows([
      wafer('A1', [bar('a1', 0, 10, 'PM3', 'Process')], { lotId: 'LOT-A' }),
      wafer('A2', [bar('a2', 0, 10, 'PM3', 'Process')], { lotId: 'LOT-A' }),
      wafer('A3', [bar('a3', 0, 30, 'PM3', 'Process')], { lotId: 'LOT-A' }),
      wafer('B1', [bar('b1', 0, 20, 'PM3', 'Process')], { lotId: 'LOT-B' }),
      wafer('B2', [bar('b2', 0, 30, 'PM3', 'Process')], { lotId: 'LOT-B' }),
      wafer('B3', [bar('b3', 0, 50, 'PM3', 'Purge')], { lotId: 'LOT-B' }), // none for Process
    ]);

    const summary = summarizeCompare(rows, place, 'same-place');
    expect(summary.lotMedians).toEqual([
      { lotId: 'LOT-A', rowCount: 3, valueCount: 3, medianMs: 10 },
      { lotId: 'LOT-B', rowCount: 3, valueCount: 2, medianMs: 25 },
    ]);
    // Ties mark all
    expect(summary.minMs).toBe(10);
    expect(summary.minVisitIds).toEqual(['A1', 'A2']);
    expect(summary.maxMs).toBe(30);
    expect(summary.maxVisitIds).toEqual(['A3', 'B2']);

    // All equal marks none
    const equalRows = buildCompareRows([
      wafer('E1', [bar('e1', 0, 10, 'PM3', 'Process')]),
      wafer('E2', [bar('e2', 0, 10, 'PM3', 'Process')]),
    ]);
    const equalSummary = summarizeCompare(equalRows, place, 'same-place');
    expect(equalSummary.minMs).toBeNull();
    expect(equalSummary.maxMs).toBeNull();
    expect(equalSummary.minVisitIds).toEqual([]);
    expect(equalSummary.maxVisitIds).toEqual([]);

    // Fewer than 2 values marks none
    const oneValueRows = buildCompareRows([
      wafer('O1', [bar('o1', 0, 10, 'PM3', 'Process')]),
      wafer('O2', [bar('o2', 0, 10, 'PM3', 'Purge')]),
    ]);
    const oneSummary = summarizeCompare(oneValueRows, place, 'same-place');
    expect(oneSummary.lotMedians[0]).toMatchObject({ valueCount: 1, medianMs: 10 });
    expect(oneSummary.minMs).toBeNull();
    expect(oneSummary.maxMs).toBeNull();
  });

  it('Rule 7: start alignment creates shared lanes in order-preserving stable order, lane width = max bar, waiting left out, missing leaves lane empty', () => {
    const rows = buildCompareRows([
      wafer('W1', [
        bar('w1-a', 0, 10, 'PM3', 'Pump'),
        bar('w1-b', 50, 75, 'PM3', 'Process'), // 40ms wait left out
      ]),
      wafer('W2', [
        bar('w2-a', 0, 20, 'PM3', 'Pump'),
        bar('w2-x', 20, 30, 'PM3', 'Purge'),
        bar('w2-b', 30, 45, 'PM3', 'Process'),
      ]),
    ]);

    const aligned = alignCompareRows(rows);
    expect(aligned.lanes.map(l => [l.place.motion, l.startMs, l.widthMs])).toEqual([
      ['Pump', 0, 20],
      ['Purge', 21.1, 10],
      ['Process', 32.2, 25],
    ]);
    expect(aligned.totalWidthMs).toBe(57.2);

    const r1 = aligned.rows.find(r => r.visitId === 'W1')!;
    const r2 = aligned.rows.find(r => r.visitId === 'W2')!;
    // W1 lacks Purge, so lane 1 is empty; its Process starts at lane 2 (32.2)
    expect(r1.bars.map(b => [b.barId, b.laneIndex, b.startMs, b.endMs])).toEqual([
      ['w1-a', 0, 0, 10],
      ['w1-b', 2, 32.2, 57.2],
    ]);
    expect(r2.bars.map(b => [b.barId, b.laneIndex, b.startMs, b.endMs])).toEqual([
      ['w2-a', 0, 0, 20],
      ['w2-x', 1, 21.1, 31.1],
      ['w2-b', 2, 32.2, 47.2],
    ]);
  });

  it('Rule 8: order of rows by entry, route, total time, and chosen value (without a value last), stable with ties by entry then id', () => {
    const place: ComparePlace = { moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 };
    const rows = buildCompareRows([
      wafer('W-B', [bar('b1', 100, 130, 'PM3', 'Process')], { enteredAt: 100 }),
      wafer('W-A', [bar('a1', 100, 130, 'PM3', 'Process')], { enteredAt: 100 }), // ties W-B on entry & total & value
      wafer('W-SHORT', [bar('s1', 50, 70, 'LL1', 'Vent')], { enteredAt: 50 }), // no Process
      wafer('W-LONG', [bar('l1', 200, 260, 'PM7', 'Process')], { enteredAt: 200 }),
    ]);

    expect(sortCompareRows(rows, 'entry').map(r => r.input.visitId)).toEqual(['W-SHORT', 'W-A', 'W-B', 'W-LONG']);
    expect(sortCompareRows(rows, 'route').map(r => r.input.visitId)).toEqual(['W-SHORT', 'W-A', 'W-B', 'W-LONG']);
    expect(sortCompareRows(rows, 'total').map(r => r.input.visitId)).toEqual(['W-LONG', 'W-A', 'W-B', 'W-SHORT']);

    const summary = summarizeCompare(rows, place, 'same-place');
    expect(sortCompareRows(rows, 'value', summary).map(r => r.input.visitId)).toEqual(['W-LONG', 'W-A', 'W-B', 'W-SHORT']);

    const mixedRoutes = buildCompareRows([
      wafer('early-pm', [bar('p', 0, 3, 'PM3', 'Process')]),
      wafer('late-ll', [bar('l', 10, 13, 'LL1', 'Pumping')]),
    ]);
    expect(sortCompareRows(mixedRoutes, 'entry').map(r => r.input.visitId)).toEqual(['early-pm', 'late-ll']);
    expect(sortCompareRows(mixedRoutes, 'route').map(r => r.input.visitId)).toEqual(['late-ll', 'early-pm']);
  });

  it('Rule 10: the row and exact bar id determine the current place, including shared bars', () => {
    const rows = buildCompareRows([
      wafer('A1', [bar('shared', 10, 20, 'PM3', 'Process')], { enteredAt: 0 }),
      wafer('A2', [bar('other', 0, 10, 'PM3', 'Purge')]),
      wafer('B1', [bar('shared', 10, 20, 'PM3', 'Process')], { enteredAt: 5, lotId: 'LOT-B' }),
    ]);
    const chosen = { visitId: 'A1', barId: 'shared' };
    const row = rows.find(r => r.input.visitId === chosen.visitId)!;
    const place = row.bars.find(b => b.id === chosen.barId)!.place!;
    expect(barIdAtPlace(row, place)).toBe('shared');
    expect(barIdAtPlace(rows[1]!, place)).toBeNull();
    expect(barIdAtPlace(rows[2]!, place)).toBe('shared');
    expect([row.bars[0]?.elapsedStartMs, rows[2]?.bars[0]?.elapsedStartMs]).toEqual([10, 5]);
    expect(placeKey(place)).toBe('PM\u00001\u0000Process\u00001');
    const refreshed = buildCompareRow(wafer('A1', [bar('new', 0, 5, 'PM3', 'Process'), ...row.input.bars]));
    expect(refreshed.bars.find(b => b.id === chosen.barId)?.place?.occurrence).toBe(2);
  });

  it('notKnown outside a wafer stay does not mark that stay unknown', () => {
    const notKnown: CompareNotKnownInterval[] = [
      { kind: 'gap', from: 0, to: 10, moduleId: 'PM3' }, // before PM3 stay [10, 50]
      { kind: 'gap', from: 20, to: 30, moduleId: 'PM7' }, // different module
    ];
    const row = buildCompareRow(
      wafer(
        'W1',
        [
          bar('t1', 0, 10, 'VTM1', 'Transfer', 'LL1', 'PM3'),
          bar('p1', 10, 50, 'PM3', 'Process'),
          bar('t2', 50, 60, 'VTM1', 'Transfer', 'PM3', 'LL1'),
        ],
        { notKnown },
      ),
    );
    const pm1Purge: ComparePlace = { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 };
    expect(compareValueOfRow(row, pm1Purge, 'same-place')).toEqual({ kind: 'none' });
  });

  it('carries equipment gaps and facts after a broken route into the same hatch and value evidence', () => {
    const input = wafer('uncertain-route', [
      bar('purge', 0, 10, 'PM3', 'Purge'),
      bar('process', 30, 40, 'PM7', 'Process'),
    ], { leftAt: 50 });
    const purge = { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 };
    const unlinked = { kind: 'unlinked', from: 25, to: 35, moduleId: 'LL2', motion: 'Purge', fromId: null, toId: null } as const;
    const beforeBreak = { ...unlinked, to: 30 };
    const before = buildCompareRow({ ...input, notKnown: [beforeBreak] });
    expect(before.gaps).toEqual([]);
    expect(compareValueOfRow(before, purge, 'all-occurrences')).toEqual({ kind: 'value', ms: 10, count: 1 });
    const after = buildCompareRow({ ...input, notKnown: [unlinked] });
    expect(after.gaps).toEqual([{ from: 30, to: 35 }]);
    expect(compareValueOfRow(after, purge, 'all-occurrences')).toEqual({ kind: 'unknown' });
    const equipment = buildCompareRow({ ...input, notKnown: [
      { kind: 'gap', from: 25, to: 30, moduleId: null }, unlinked,
    ] });
    expect(equipment.gaps).toEqual([{ from: 25, to: 35 }]);
    expect(compareValueOfRow(equipment, purge, 'all-occurrences')).toEqual({ kind: 'unknown' });
  });

  it('Rule 4 & 5 edge cases: chamber module jump without transfer breaks the route; all-occurrences uses linked bars when no not-known row can hide the Motion', () => {
    const broken = buildCompareRow(
      wafer('W-JUMP', [
        bar('p1', 0, 20, 'PM3', 'Process'),
        bar('p2', 30, 50, 'PM7', 'Process'), // no transfer from PM3 to PM7
      ]),
    );
    expect(broken.whole).toBe(false);
    expect(broken.bars[0]?.place).toEqual({ moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 });
    expect(broken.bars[1]?.place).toBeNull();
    expect(
      compareValueOfRow(broken, { moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 }, 'all-occurrences'),
    ).toEqual({ kind: 'value', ms: 40, count: 2 });

    const clean = buildCompareRow(wafer('W-CLEAN', [bar('p1', 0, 20, 'PM3', 'Process')]));
    expect(
      compareValueOfRow(clean, { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 }, 'all-occurrences'),
    ).toEqual({ kind: 'none' });
  });

  it('Rule 7 edge cases: disagreeing rows align deterministically; zero-length bars retain distinct lane identities', () => {
    const rows = buildCompareRows([
      wafer('W1', [
        bar('a1', 0, 10, 'PM3', 'A'),
        bar('b1', 10, 20, 'PM3', 'B'),
      ]),
      wafer('W2', [
        bar('b2', 0, 10, 'PM3', 'B'),
        bar('a2', 10, 20, 'PM3', 'A'),
      ]),
    ]);
    const aligned = alignCompareRows(rows);
    expect(aligned.lanes.map(l => l.place.motion)).toEqual(['A', 'B']);
    expect(aligned.totalWidthMs).toBeCloseTo(20.4);

    const zeroRows = buildCompareRows([
      wafer('Z1', [
        bar('z1', 0, 0, 'PM3', 'Tick1'),
        bar('z2', 0, 0, 'PM3', 'Tick2'),
      ]),
    ]);
    const alignedZero = alignCompareRows(zeroRows);
    expect(alignedZero.rows[0]?.bars.map(b => [b.barId, b.laneIndex])).toEqual([['z1', 0], ['z2', 1]]);
  });


});

describe('comparison certainty and alignment corrections', () => {
  const process = { moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 };
  const purge = { ...process, motion: 'Purge' };

  it.each(['outside', 'unknown'] as const)('a %s exit cannot rule out another visit', leftState => {
    const row = buildCompareRow(wafer('open', [bar('p', 10, 20, 'PM3', 'Process')], { leftState, leftAt: null }));
    expect(compareValueOfRow(row, { ...process, visit: 2 }, 'same-place')).toEqual({ kind: 'unknown' });
  });

  it('losing the first transfer and declaring its hole hides Pumping and the return Get number', () => {
    const row = buildCompareRow(wafer('late', [
      bar('process', 10, 30, 'PM3', 'Process'),
      bar('get', 30, 40, 'VTM1', 'Get', 'PM3', 'LL1'),
    ], { enteredAt: 0, holes: [{ from: 0, to: 10 }] }));
    expect(row.bars.find(b => b.id === 'get')?.place).toBeNull();
    expect(compareValueOfRow(row, { ...process, moduleType: 'LL', motion: 'Pumping' }, 'same-place')).toEqual({ kind: 'unknown' });
  });

  it('a PM gap keeps the earlier Purge number and stops later occurrence and visit counts', () => {
    const row = buildCompareRow(wafer('gap', [
      bar('first', 10, 20, 'PM3', 'Purge'),
      bar('later', 30, 40, 'PM3', 'Purge'),
      bar('move', 40, 50, 'VTM1', 'Get', 'PM3', 'PM7'),
      bar('next', 50, 60, 'PM7', 'Purge'),
    ], { notKnown: [{ kind: 'gap', from: 20, to: 30, moduleId: 'PM3' }] }));
    expect(barIdAtPlace(row, purge)).toBe('first');
    expect(row.bars.slice(1).map(b => b.place)).toEqual([null, null, null]);
  });

  it('an unlinked Purge hides only Purge, beginning with the next Purge count', () => {
    const row = buildCompareRow(wafer('unlinked', [
      bar('first', 10, 20, 'PM3', 'Purge'),
      bar('process', 25, 30, 'PM3', 'Process'),
      bar('later', 30, 40, 'PM3', 'Purge'),
    ], { notKnown: [{ kind: 'unlinked', from: 20, to: 25, moduleId: 'PM3', motion: 'Purge', fromId: null, toId: null }] }));
    expect(barIdAtPlace(row, purge)).toBe('first');
    expect(barIdAtPlace(row, { ...purge, occurrence: 2 })).toBeNull();
    expect(barIdAtPlace(row, process)).toBe('process');
    expect(compareValueOfRow(row, purge, 'all-occurrences')).toEqual({ kind: 'unknown' });
    expect(compareValueOfRow(row, process, 'all-occurrences')).toMatchObject({ kind: 'value', ms: 5, count: 1 });
    const beforeFirst = buildCompareRow(wafer('first-hidden', [
      bar('seen', 20, 30, 'PM3', 'Purge'),
    ], { enteredAt: 0, notKnown: [
      { kind: 'unlinked', from: 10, to: 20, moduleId: 'PM3', motion: 'Purge', fromId: null, toId: null },
    ] }));
    expect(compareValueOfRow(beforeFirst, purge, 'same-place')).toEqual({ kind: 'unknown' });
  });

  it.each([
    bar('edge', 5, 6, 'VTM1', 'Idle'),
    bar('edge', 10, 11, 'LL1', 'Pumping'),
    bar('edge', 10, 12, 'VTM1', 'Put', 'LL1', 'PM3'),
  ])('keeps later places with a transfer-edge $motion', edge => {
    const row = buildCompareRow(wafer('edge', [
      bar('get', 0, 10, 'VTM1', 'Get', 'LL1', 'PM3'),
      edge,
      bar('process', 12, 20, 'PM3', 'Process'),
      bar('return', 20, 30, 'VTM1', 'Get', 'PM3', 'LL1'),
    ]));
    expect(barIdAtPlace(row, process)).toBe('process');
    expect(row.bars.find(b => b.id === 'edge')?.place?.visit).toBe(1);
    expect(row.bars.find(b => b.id === 'return')?.place?.visit).toBe(2);
  });

  it('known entry supplies zero, including waiting and negative elapsed starts', () => {
    const row = buildCompareRow(wafer('wait', [
      bar('early', 980, 990, 'PM3', 'Purge'),
      bar('process', 2020, 2150, 'PM3', 'Process'),
    ], { enteredAt: 1000, leftAt: 2200 }));
    expect(row.originMs).toBe(1000);
    expect(row.bars.map(b => b.elapsedStartMs)).toEqual([-20, 1020]);
    expect(row.elapsedMs).toBe(1200);
  });

  it('total order puts unknown entry and outside or unknown exit last', () => {
    const input = (visitId: string, opts: Partial<CompareWaferInput> = {}) =>
      buildCompareRow(wafer(visitId, [bar('p', 0, 900, 'PM3', 'Process')], opts));
    const rows = [
      input('no-entry', { enteredState: 'unknown', enteredAt: null }),
      input('outside', { leftState: 'outside', leftAt: null }),
      input('unknown', { leftState: 'unknown', leftAt: null }),
      buildCompareRow(wafer('closed', [bar('p', 50, 51, 'PM3', 'Process')])),
    ];
    expect(sortCompareRows(rows, 'total').map(r => r.input.visitId)).toEqual(['closed', 'no-entry', 'outside', 'unknown']);
  });

  it('chooses the least-disruptive next lane and leaves D after B', () => {
    const orders = ['D', 'ABD', 'BA'];
    const rows = buildCompareRows(orders.map((order, r) => wafer(String(r),
      [...order].map((motion, i) => bar(motion, r * 100 + i * 10, r * 100 + i * 10 + 10, 'PM3', motion)),
    )));
    const alignment = alignCompareRows(rows);
    expect(alignment.lanes.map(l => l.place.motion)).toEqual(['A', 'B', 'D']);
    expect(alignment.outOfOrderVisitIds).toEqual(['2']);
  });

  it('aligns by majority after entry-order ties and ignores reversed overlapping bars', () => {
    const orders = ['BAC', 'ABC', 'ABC', 'BA'];
    const rows = buildCompareRows(orders.map((order, r) => wafer(String(r),
      [...order].map((motion, i) => bar(motion, r * 100 + i * 10,
        r * 100 + i * 10 + (r === 3 ? 15 : 10), 'PM3', motion)),
    )));
    const result = alignCompareRows(rows);
    expect(result.lanes.map(lane => lane.place.motion)).toEqual(['A', 'B', 'C']);
    expect(result.outOfOrderVisitIds).toEqual(['0']);
    expect(alignCompareRows([...rows].reverse())).toEqual(result);
  });

  it('caps total alignment gaps at eight percent of the displayed width', () => {
    const row = buildCompareRow(wafer('long', Array.from({ length: 40 }, (_, i) =>
      bar(String(i), i * 100, i * 100 + 10, 'PM3', 'Process'),
    )));
    const aligned = alignCompareRows([row]);
    expect((aligned.totalWidthMs - 400) / aligned.totalWidthMs).toBeCloseTo(0.08);
  });

  it('reentering the same Module makes a new stay and carried duplicate transfers count once', () => {
    const get = bar('get', 0, 10, 'VTM1', 'Get', 'LL1', 'PM3');
    const put = bar('put', 30, 40, 'VTM1', 'Put', 'PM3', 'LL1');
    const second = bar('get-again', 50, 60, 'VTM1', 'Get', 'LL1', 'PM3');
    const row = buildCompareRow(wafer('return', [put, second, get, get], { enteredAt: 0, leftAt: 100 }));
    expect(row.bars.map(b => b.id)).toEqual(['get', 'put', 'get-again']);
    expect(row.stays.filter(s => s.moduleType === 'PM').map(s => [s.moduleId, s.visit, s.from, s.to, s.complete]))
      .toEqual([['PM3', 1, 10, 30, true], ['PM3', 2, 60, 100, true]]);
    const sameStart = buildCompareRow(wafer('simultaneous', [
      bar('a-destination', 0, 4, 'PM3', 'Process'),
      bar('z-transfer', 0, 0, 'VTM1', 'Get', 'LL1', 'PM3'),
    ]));
    expect(sameStart.bars.map(b => b.id)).toEqual(['z-transfer', 'a-destination']);
    expect(barIdAtPlace(sameStart, process)).toBe('a-destination');
  });

  it('keeps the places and values that agree across two simultaneous routes', () => {
    const row = buildCompareRow(wafer('two-loops', [
      bar('pump', 0, 10, 'LL1', 'Pumping'),
      bar('a-out', 20, 20, 'VTM1', 'Get', 'LL1', 'PM3'),
      bar('a-return', 20, 20, 'VTM1', 'Get', 'PM3', 'LL1'),
      bar('a-purge', 20, 24, 'PM3', 'Purge'),
      bar('b-out', 20, 20, 'VTM1', 'Get', 'LL1', 'PM7'),
      bar('b-return', 20, 20, 'VTM1', 'Get', 'PM7', 'LL1'),
      bar('b-purge', 20, 26, 'PM7', 'Purge'),
      bar('vent', 30, 40, 'LL1', 'Vent'),
    ]));
    const vent = { moduleType: 'LL', visit: 3, motion: 'Vent', occurrence: 1 };
    const purge = { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 };
    expect(barIdAtPlace(row, vent)).toBe('vent');
    expect(compareValueOfRow(row, vent, 'same-place')).toEqual({ kind: 'value', ms: 10, count: 1 });
    expect(compareValueOfRow(row, purge, 'same-place')).toEqual({ kind: 'unknown' });
    expect(compareValueOfRow(row, { ...purge, visit: 2 }, 'same-place')).toEqual({ kind: 'unknown' });
    expect(compareValueOfRow(row, purge, 'all-occurrences')).toEqual({ kind: 'value', ms: 6, count: 2 });
    const firstGet = { moduleType: 'VTM', visit: 1, motion: 'Get', occurrence: 1 };
    expect(compareValueOfRow(row, firstGet, 'same-place')).toEqual({ kind: 'value', ms: 0, count: 1 });
    expect(row.bars.filter(bar => bar.motion === 'Get' || bar.motion === 'Purge').every(bar => bar.place === null)).toBe(true);
    expect(compareValueOfRow(row, { ...purge, visit: 3 }, 'same-place')).toEqual({ kind: 'none' });
  });

  it('only ordered unlinked departures and returns can break a chamber stay', () => {
    const input = wafer('pair', [
      bar('first', 0, 10, 'PM3', 'Process'),
      bar('later', 60, 70, 'PM3', 'Process'),
      bar('get', 70, 80, 'VTM1', 'Get', 'PM3', 'LL1'),
    ]);
    const out = { kind: 'unlinked', from: 10, to: 20, moduleId: 'VTM1', motion: 'Get', fromId: 'PM3', toId: 'LL1' } as const;
    const back = { ...out, from: 35, to: 45, fromId: 'LL1', toId: 'PM3' };
    for (const notKnown of [[out], [back], [out, { ...back, from: 2, to: 8 }],
      [{ ...out, fromId: 'PM7' }, { ...back, toId: 'PM7' }]]) {
      const row = buildCompareRow({ ...input, notKnown });
      expect(barIdAtPlace(row, { ...process, occurrence: 2 })).toBe('later');
    }
    const broken = buildCompareRow({ ...input, notKnown: [back, out] });
    expect(broken.bars.map(b => b.place?.occurrence ?? null)).toEqual([1, null, null]);
    expect(compareValueOfRow(broken, process, 'all-occurrences')).toEqual({ kind: 'value', ms: 20, count: 2 });
  });

  it('an unknown same-route transfer part hides the next robot occurrence', () => {
    const row = buildCompareRow(wafer('get-put', [
      bar('pumping', 0, 5, 'LL1', 'Pumping'),
      bar('linked-get', 15, 20, 'VTM1', 'Get', 'LL1', 'PM3'),
      bar('process', 20, 30, 'PM3', 'Process'),
    ], { notKnown: [{ kind: 'unlinked', from: 5, to: 15, moduleId: 'VTM1', motion: 'Get', fromId: 'LL1', toId: 'PM3' }] }));
    expect(row.bars.find(b => b.id === 'linked-get')?.place).toBeNull();
    expect(barIdAtPlace(row, process)).toBe('process');
  });

  it('a disconnected or overlapping transfer leaves the last chamber stay open', () => {
    const get = bar('get', 0, 10, 'VTM1', 'Get', 'LL1', 'PM3');
    for (const bad of [
      bar('disconnected', 20, 30, 'VTM1', 'Put', 'PM7', 'LL1'),
      bar('overlapping', 5, 15, 'VTM1', 'Put', 'PM3', 'LL1'),
    ]) {
      const row = buildCompareRow(wafer(bad.id, [get, bad], { enteredAt: 0, leftAt: 40 }));
      expect(row.stays.find(s => s.moduleId === 'PM3')?.complete).toBeFalsy();
      expect(row.bars[1]?.place).toBeNull();
      expect(compareValueOfRow(row, process, 'same-place')).toEqual({ kind: 'unknown' });
    }
  });

  it('distinguishes empty, unlinked-only and open-ended rows without inventing a stay', () => {
    const input = wafer('empty', [], { enteredAt: 0, leftAt: 30 });
    const empty = buildCompareRow(input);
    expect(empty.stays).toEqual([]);
    expect(compareValueOfRow(empty, process, 'same-place')).toEqual({ kind: 'none' });
    const onlyUnlinked = buildCompareRow({ ...input, notKnown: [
      { kind: 'unlinked', from: 10, to: 20, moduleId: 'PM3', motion: 'Process', fromId: null, toId: null },
    ] });
    expect(compareValueOfRow(onlyUnlinked, process, 'same-place')).toEqual({ kind: 'unknown' });
    expect(compareValueOfRow(onlyUnlinked, process, 'all-occurrences')).toEqual({ kind: 'unknown' });
    const open = buildCompareRow(wafer('carried', [
      bar('get', 0, 10, 'VTM1', 'Get', 'LL1', 'PM3'),
    ], { enteredState: 'outside', enteredAt: null, leftState: 'outside', leftAt: null }));
    expect(open.totalMs).toBeNull();
    expect(compareValueOfRow(open, process, 'same-place')).toEqual({ kind: 'unknown' });
  });

  it('an unlinked terminal move can hide its place even when exit time is known', () => {
    const row = buildCompareRow(wafer('terminal', [
      bar('process', 0, 10, 'PM3', 'Process'),
    ], { leftAt: 20, notKnown: [
      { kind: 'unlinked', from: 10, to: 20, moduleId: 'VTM1', motion: 'Get', fromId: 'PM3', toId: 'LL1' },
    ] }));
    expect(barIdAtPlace(row, process)).toBe('process');
    expect(compareValueOfRow(row, { ...process, moduleType: 'VTM', motion: 'Get' }, 'same-place'))
      .toEqual({ kind: 'unknown' });
  });
});
