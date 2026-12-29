import { describe, expect, it } from 'vitest';
import {
  alignCompareRows,
  barIdAtPlace,
  buildCompareRow,
  buildCompareRows,
  chooseBar,
  compareValueOfRow,
  placeKey,
  removeFromCompare,
  sortCompareRows,
  summarizeCompare,
  type CompareBarInput,
  type CompareNotKnownInterval,
  type ComparePlace,
  type CompareWaferInput,
} from '../../compare';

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

function wafer(
  visitId: string,
  bars: readonly CompareBarInput[],
  opts: Partial<Omit<CompareWaferInput, 'visitId' | 'bars'>> = {},
): CompareWaferInput {
  return {
    visitId,
    lotId: opts.lotId ?? 'LOT-A',
    enteredAt: opts.enteredAt === undefined ? (bars[0]?.start ?? null) : opts.enteredAt,
    enteredState: opts.enteredState ?? 'known',
    leftAt: opts.leftAt === undefined ? (bars[bars.length - 1]?.end ?? null) : opts.leftAt,
    leftState: opts.leftState ?? 'known',
    bars,
    notKnown: opts.notKnown ?? [],
    moduleTypeOf: opts.moduleTypeOf ?? MODULE_TYPES,
  };
}

describe('compare core — named examples for rules 1-10', () => {
  it('Rule 1: elapsed time runs from first start to last end; overlapping Motions never add up; origin is first bar even when entry is unknown', () => {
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
    // Union of [1000,1040], [1020,1060] = 60, plus [1100,1130] = 30 -> 90 (not 40+40+30 = 110)
    expect(row.busyMs).toBe(90);
    expect(row.subLaneCount).toBe(2);
    expect(row.bars.map(b => [b.id, b.elapsedStartMs, b.elapsedEndMs, b.subLane])).toEqual([
      ['b1', 0, 40, 0],
      ['b2', 20, 60, 1],
      ['b3', 100, 130, 0],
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

    expect(row.hasRouteBreak).toBe(false);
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
        { notKnown: [{ from: 25, to: 35, moduleId: 'PM3' }] },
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
    expect(brokenRoute.hasRouteBreak).toBe(true);
    expect(brokenRoute.bars.find(b => b.id === 'p1')?.place).toEqual({
      moduleType: 'PM',
      visit: 1,
      motion: 'Process',
      occurrence: 1,
    });
    expect(brokenRoute.bars.find(b => b.id === 't2')?.place).toBeNull();
    expect(brokenRoute.bars.find(b => b.id === 'l2')?.place).toBeNull();
    // Before the break, PM visit 1 is known and has no notKnown, so missing Purge in PM visit 1 is none
    expect(compareValueOfRow(brokenRoute, pm1Purge, 'same-place')).toEqual({ kind: 'none' });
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
        { notKnown: [{ from: 15, to: 20, moduleId: null }] },
      ),
    );

    const place: ComparePlace = { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 };
    expect(compareValueOfRow(clean, place, 'same-place')).toEqual({
      kind: 'value',
      ms: 20,
      count: 1,
      barIds: ['p1'],
    });
    expect(compareValueOfRow(clean, place, 'all-occurrences')).toEqual({
      kind: 'value',
      ms: 45,
      count: 3,
      barIds: ['p1', 'p2', 'p3'],
    });
    expect(compareValueOfRow(withGap, place, 'all-occurrences')).toEqual({ kind: 'unknown' });
  });

  it('Rule 6: median per Lot and overall, min/max across all shown rows with ties marking all and <2 or all-equal marking none', () => {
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
    expect(summary.valueCount).toBe(5);
    expect(summary.medianMs).toBe(20);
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
    expect(oneSummary.valueCount).toBe(1);
    expect(oneSummary.medianMs).toBe(10);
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
      ['Purge', 20, 10],
      ['Process', 30, 25],
    ]);
    expect(aligned.totalWidthMs).toBe(55);

    const r1 = aligned.rows.find(r => r.visitId === 'W1')!;
    const r2 = aligned.rows.find(r => r.visitId === 'W2')!;
    // W1 lacks Purge, so lane 1 is empty; its Process starts at lane 2 (30)
    expect(r1.bars.map(b => [b.barId, b.laneIndex, b.startMs, b.endMs])).toEqual([
      ['w1-a', 0, 0, 10],
      ['w1-b', 2, 30, 55],
    ]);
    expect(r2.bars.map(b => [b.barId, b.laneIndex, b.startMs, b.endMs])).toEqual([
      ['w2-a', 0, 0, 20],
      ['w2-x', 1, 20, 30],
      ['w2-b', 2, 30, 45],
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

    expect(sortCompareRows(rows, 'entry').map(r => r.visitId)).toEqual(['W-SHORT', 'W-A', 'W-B', 'W-LONG']);
    expect(sortCompareRows(rows, 'route').map(r => r.visitId)).toEqual(['W-SHORT', 'W-A', 'W-B', 'W-LONG']);
    expect(sortCompareRows(rows, 'total').map(r => r.visitId)).toEqual(['W-LONG', 'W-A', 'W-B', 'W-SHORT']);

    const summary = summarizeCompare(rows, place, 'same-place');
    expect(sortCompareRows(rows, 'value', summary).map(r => r.visitId)).toEqual(['W-LONG', 'W-A', 'W-B', 'W-SHORT']);
  });

  it('Rule 9 & 10: removing a wafer or Lot keeps the chosen place, moves to the next row that has it, or keeps place with null owner when none has it; barIdAtPlace returns exact bar id', () => {
    const rows = buildCompareRows([
      wafer('A1', [bar('a1-p', 0, 10, 'PM3', 'Process')], { lotId: 'LOT-A' }),
      wafer('A2', [bar('a2-q', 0, 10, 'PM3', 'Purge')], { lotId: 'LOT-A' }),
      wafer('B1', [bar('b1-p', 0, 20, 'PM3', 'Process')], { lotId: 'LOT-B' }),
    ]);

    const sel = chooseBar(rows, 'A1', 'a1-p');
    expect(sel).toEqual({
      place: { moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 },
      visitId: 'A1',
      barId: 'a1-p',
    });

    // Rule 10: exact bar id for any place of any row
    expect(barIdAtPlace(rows[0]!, sel!.place)).toBe('a1-p');
    expect(barIdAtPlace(rows[1]!, sel!.place)).toBeNull();
    expect(barIdAtPlace(rows[2]!, sel!.place)).toBe('b1-p');

    // Removing A1 moves chosen bar to B1 (skipping A2 which lacks Process)
    const afterA1 = removeFromCompare(rows, sel, { visitIds: ['A1'] });
    expect(afterA1.rows.map(r => r.visitId)).toEqual(['A2', 'B1']);
    expect(afterA1.selection).toEqual({
      place: sel!.place,
      visitId: 'B1',
      barId: 'b1-p',
    });

    // Removing LOT-B leaves only A2 (which lacks Process): place stays chosen, visitId/barId are null
    const afterLotB = removeFromCompare(afterA1.rows, afterA1.selection, { lotId: 'LOT-B' });
    expect(afterLotB.rows.map(r => r.visitId)).toEqual(['A2']);
    expect(afterLotB.selection).toEqual({
      place: sel!.place,
      visitId: null,
      barId: null,
    });
    const summary = summarizeCompare(afterLotB.rows, afterLotB.selection!.place, 'same-place');
    expect(summary.values.get('A2')).toEqual({ kind: 'none' });
    expect(placeKey(sel!.place)).toBe('PM\u00001\u0000Process\u00001');
  });

  it('notKnown outside a wafer stay does not mark that stay unknown', () => {
    const notKnown: CompareNotKnownInterval[] = [
      { from: 0, to: 10, moduleId: 'PM3' }, // before PM3 stay [10, 50]
      { from: 20, to: 30, moduleId: 'PM7' }, // different module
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

  it('Rule 4 & 5 edge cases: chamber module jump without transfer breaks the route; all-occurrences returns unknown on route break and none when absent', () => {
    const broken = buildCompareRow(
      wafer('W-JUMP', [
        bar('p1', 0, 20, 'PM3', 'Process'),
        bar('p2', 30, 50, 'PM7', 'Process'), // no transfer from PM3 to PM7
      ]),
    );
    expect(broken.hasRouteBreak).toBe(true);
    expect(broken.bars[0]?.place).toEqual({ moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 });
    expect(broken.bars[1]?.place).toBeNull();
    expect(
      compareValueOfRow(broken, { moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 }, 'all-occurrences'),
    ).toEqual({ kind: 'unknown' });

    const clean = buildCompareRow(wafer('W-CLEAN', [bar('p1', 0, 20, 'PM3', 'Process')]));
    expect(
      compareValueOfRow(clean, { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 }, 'all-occurrences'),
    ).toEqual({ kind: 'none' });
  });

  it('Rule 7 edge cases: disagreeing rows align deterministically; zero-length bars in adjacent lanes do not cover each other', () => {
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
    expect(aligned.totalWidthMs).toBe(20);

    const zeroRows = buildCompareRows([
      wafer('Z1', [
        bar('z1', 0, 0, 'PM3', 'Tick1'),
        bar('z2', 0, 0, 'PM3', 'Tick2'),
      ]),
    ]);
    const alignedZero = alignCompareRows(zeroRows);
    expect(alignedZero.rows[0]?.subLaneCount).toBe(2);
    expect(alignedZero.rows[0]?.bars.map(b => b.subLane)).toEqual([0, 1]);
  });

  it('Rule 9 edge cases: removing an unrelated wafer keeps owner; removing the last owner wraps to the first row with the place', () => {
    const rows = buildCompareRows([
      wafer('W1', [bar('b1', 0, 10, 'PM3', 'Process')]),
      wafer('W2', [bar('b2', 0, 15, 'PM3', 'Purge')]),
      wafer('W3', [bar('b3', 0, 20, 'PM3', 'Process')]),
    ]);
    const sel = chooseBar(rows, 'W3', 'b3')!;
    const afterUnrelated = removeFromCompare(rows, sel, { visitIds: ['W2'] });
    expect(afterUnrelated.selection).toEqual(sel);

    const afterLast = removeFromCompare(afterUnrelated.rows, afterUnrelated.selection, { visitIds: ['W3'] });
    expect(afterLast.selection).toEqual({
      place: sel.place,
      visitId: 'W1',
      barId: 'b1',
    });
  });
});
