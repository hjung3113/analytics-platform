import { describe, expect, it } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { emptyGlobal, packColumnarRows } from '@ap/contracts';
import {
  MCC_VISIT_MOTIONS_DICTIONARY, MCC_VISIT_MOTIONS_MAX_ROWS, MCC_LOT_VISITS_MAX_ROWS,
  MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_LINKS_MAX_ROWS, MCC_WAFER_VISITS_DICTIONARY, MCC_WAFER_VISITS_MAX_ROWS,
  splitMccChunks, type MccBarRow, type MccWaferLinkRow, type MccWaferLinkState,
} from '../../endpoints';
import {
  generateMccBars, generateMccLotVisits, generateMccVisitMotions, generateMccWaferLinks, generateMccWaferVisits,
  MCC_MEASURING_EQUIPMENT, mccMock, mccWaferSource,
} from '../index';
import { baseChunkVersion } from '../version';
import { completeOrdinaryLots, generateOrdinaryVisitMotions, ORDINARY_OBSERVED_THROUGH } from '../ordinaryStory';
import { compareBars, publishVisitMotions } from '../observations';
// eslint-disable-next-line ap/no-menu-mock-import -- This fixture follows the published visit into the comparison consumer.
import { buildCompareRow } from '../../compare/rows';
// eslint-disable-next-line ap/no-menu-mock-import -- Assert the comparison value of the visit that the mock published.
import { compareValueOfRow } from '../../compare/values';

const at = (text: string) => Date.parse(`${text}Z`);
const DAY = 24 * 3_600_000;
const ORDINARY = 'PHOTO0103';
const linksOf = (equipment: string, from: number, to: number) => generateMccWaferLinks(equipment, from, to, mccWaferSource);

describe('synthetic wafer story', () => {
  it.each(['mcc.bars', 'mcc.waferLinks'])('rejects the previously issued ordinary version at %s', id => {
    const endpoint = mccMock.find(entry => entry.spec.id === id)!;
    const params = { from: '2026-09-25T09:00:00', to: '2026-09-25T09:30:00', version: 'v1-eb9e5d60' };
    expect(() => endpoint.handle({ equipment: [{ equipmentId: ORDINARY }], context: emptyGlobal, params, actor: 'engineer' } as never))
      .toThrow('chunk_version_changed');
  });

  it.each([
    [1, '7e4cf9484f8b7bf2cd3bd3a740ac02e155947459342b9adf99fe345011206867'],
    [2, 'b804302d78a8b989706ce53b5a215ba1c867f7d6396d655a2726ec5f1cad1de0'],
  ])('preserves the measuring bar payload over %i days', (days, original) => {
    const from = at('2026-09-25T09:00:00');
    const chunks = splitMccChunks(from, from + days * DAY);
    const digest = createHash('sha256');
    for (const chunk of chunks) {
      digest.update(JSON.stringify(generateMccBars(MCC_MEASURING_EQUIPMENT, chunk.fromMs, chunk.toMs)));
    }
    expect(digest.digest('hex')).toBe(original);
  });

  it.each([ORDINARY, MCC_MEASURING_EQUIPMENT])('uses exact visit IDs on %s', equipment => {
    const from = at('2026-09-25T09:00:00');
    const visit = generateMccWaferVisits(equipment, from, from + 30 * 60_000, mccWaferSource).find(v => v.visitId.endsWith(':W0'))!;
    const lot = generateMccLotVisits(equipment, visit.visitId, mccWaferSource);
    expect(lot.some(v => v.visitId === visit.visitId)).toBe(true);
    expect(generateMccLotVisits(equipment, visit.visitId.replace(/W0$/, 'W00'), mccWaferSource)).toEqual([]);
  });

  it('omits a plausible missing pool visit without scanning the intervening span', () => {
    const from = at('2026-09-25T09:00:00');
    const visit = generateMccWaferVisits(MCC_MEASURING_EQUIPMENT, from, from + 60_000, mccWaferSource)[0]!;
    const cycleMs = mccWaferSource.lockCycleMs;
    const missingCycle = Math.floor((from - 100 * DAY) / cycleMs);
    const missing = `PHOTO0108:LL1:C${missingCycle}:W0`;
    let reads = 0;
    const read = (generate: typeof mccWaferSource.generateBars) => (equipment: string, start: number, end: number) => {
      if (++reads > 40) throw new Error('read crossed the space between visit IDs');
      return generate(equipment, start, end).filter(row =>
        row.fromId !== 'LL1' || Math.floor(row.start / cycleMs) !== missingCycle);
    };
    const source = {
      ...mccWaferSource,
      generateBars: read(mccWaferSource.generateBars),
      generateCompleteBars: read(mccWaferSource.generateCompleteBars),
    };
    const solo = generateMccVisitMotions(MCC_MEASURING_EQUIPMENT, [visit.visitId], mccWaferSource);
    expect(solo.some(row => row.type === 'bar')).toBe(true);
    expect(generateMccVisitMotions(MCC_MEASURING_EQUIPMENT, [visit.visitId, missing], source)).toEqual(solo);
  });

  it('resolves two distant pool visits locally and stops the shared scan at the cap', () => {
    const later = at('2026-09-25T09:00:00');
    const earlier = later - 100 * DAY;
    const equipment = MCC_MEASURING_EQUIPMENT;
    const ids = [earlier, later].map(from => generateMccWaferVisits(equipment, from, from + 60_000, mccWaferSource)[0]!.visitId);
    const observed: number[] = [];
    const source = {
      ...mccWaferSource,
      generateCompleteBars: (id: string, from: number, to: number) => {
        assert.ok(Math.min(Math.abs(from - earlier), Math.abs(from - later)) < DAY);
        observed.push(from);
        return mccWaferSource.generateCompleteBars(id, from, to);
      },
    };
    expect(() => generateMccVisitMotions(equipment, ids, source)).toThrow(/maxRows/);
    expect(observed.some(from => Math.abs(from - earlier) < DAY)).toBe(true);
    expect(observed.some(from => Math.abs(from - later) < DAY)).toBe(true);
  });

  it('counts authorized zero-bar bounds when finding shared rows', () => {
    const visit = (visitId: string, enteredAt: number, leftAt: number) => ({
      visitId, enteredAt, leftAt, enteredState: 'known' as const, leftState: 'known' as const, lotId: null, waferName: null,
    });
    const gap = { type: 'gap' as const, id: null, moduleId: 'PM1', start: 20, end: 30, motion: null, fromId: null, toId: null };
    const bar = { ...gap, type: 'bar' as const, id: 'bar', start: 110, end: 120, motion: 'Process' };
    const rows = publishVisitMotions([
      { row: visit('without-bars', 10, 50), lock: 'LL1', bars: [] },
      { row: visit('with-bars', 100, 130), lock: 'LL1', bars: [bar] },
    ], (from, to) => {
      expect([from, to]).toEqual([10, 130]);
      return [{ bar: gap, visitIds: null }];
    });
    expect(rows).toContainEqual({ ...gap, visitId: null });
    // Both bounds place the wafer at its own lock, so no hole is known for it.
    expect(rows.some(row => row.visitId === 'without-bars')).toBe(false);
  });

  it('reads only equipment gaps between two distant pool visits with no linked bars', () => {
    const equipment = MCC_MEASURING_EQUIPMENT;
    const first = at('2026-09-01T07:24:00');
    const days = 30;
    const ids = [first, first + days * DAY].map(start => {
      const visit = generateMccWaferVisits(equipment, start, start + 3 * 60_000, mccWaferSource).find(row =>
        row.enteredAt !== null && row.enteredAt >= start && row.leftAt !== null && row.leftAt < start + 12 * 60_000);
      assert.ok(visit);
      return visit.visitId;
    });
    let completeReads = 0;
    let visitReads = 0;
    let gapReads = 0;
    const source = {
      ...mccWaferSource,
      generateCompleteBars: (id: string, from: number, to: number) => {
        assert.ok(++completeReads <= 24, 'shared windows must not trace a story for an empty Module set');
        return mccWaferSource.generateCompleteBars(id, from, to);
      },
      generateBars: (...args: Parameters<typeof mccWaferSource.generateBars>) => {
        const modules = args[3];
        if (modules === undefined) {
          assert.ok(++visitReads <= 2, 'only the requested visits need a full bar read');
        } else {
          assert.equal(modules.size, 0);
          assert.ok(++gapReads <= days * 48 + 2, 'shared gaps must follow the 30-minute windows');
        }
        return mccWaferSource.generateBars(...args);
      },
    };
    const motions = generateMccVisitMotions(equipment, ids, source);
    expect(motions).toEqual(Array.from({ length: days + 1 }, (_, day) => ({
      visitId: null, type: 'gap', id: null, moduleId: null, motion: null, fromId: null, toId: null,
      start: first + day * DAY, end: first + day * DAY + 12 * 60_000,
    })));
  });

  it.each([['a-process', 'b-get'], ['b-process', 'a-get']])('joins an instantaneous transfer and the Motion that starts with it (%s, %s)', (process, get) => {
    const bar = (id: string, moduleId: string, motion: string, start: number, end: number, fromId: string | null = null, toId: string | null = null) =>
      ({ type: 'bar' as const, id, moduleId, motion, start, end, fromId, toId });
    const row = { visitId: 'v', enteredAt: 10, leftAt: null, enteredState: 'known' as const, leftState: 'unknown' as const, lotId: null, waferName: null };
    const bars = [
      bar('pumping', 'LL1', 'Pumping', 10, 20), bar(get, 'VTM1', 'Get', 30, 30, 'LL1', 'PM1'), bar(process, 'PM1', 'Process', 30, 40),
    ].sort(compareBars);
    expect(publishVisitMotions([{ row, lock: 'LL1', bars }], () => []).filter(motion => motion.type === 'unknown')).toEqual([]);
  });

  it.each([['a', 'b'], ['b', 'a']])('follows the moves recorded at one moment before it looks for a hole (%s, %s)', (one, two) => {
    const bar = (id: string, moduleId: string, motion: string, start: number, end: number, fromId: string | null = null, toId: string | null = null) =>
      ({ type: 'bar' as const, id, moduleId, motion, start, end, fromId, toId });
    const row = { visitId: 'v', enteredAt: 10, leftAt: null, enteredState: 'known' as const, leftState: 'unknown' as const, lotId: null, waferName: null };
    const holes = (...bars: ReturnType<typeof bar>[]) => publishVisitMotions([
      { row, lock: 'LL1', bars: [bar('pumping', 'LL1', 'Pumping', 10, 20), ...bars].sort(compareBars) },
    ], () => []).filter(motion => motion.type === 'unknown').map(({ start, end }) => [start, end]);
    // Back from a chamber nobody saw it enter.
    expect(holes(bar(one, 'VTM1', 'Get', 30, 30, 'PM1', 'LL1'), bar(two, 'LL1', 'Vent', 30, 40))).toEqual([[20, 30]]);
    // Back and out again at once.
    expect(holes(bar(one, 'VTM1', 'Get', 30, 30, 'PM1', 'LL1'), bar(two, 'VTM1', 'Get', 30, 30, 'LL1', 'PM2'), bar('z', 'PM2', 'Process', 40, 50)))
      .toEqual([[20, 30]]);
    // Out and back at once: the wafer is where it was.
    expect(holes(bar(one, 'VTM1', 'Get', 30, 30, 'LL1', 'PM1'), bar(two, 'VTM1', 'Get', 30, 30, 'PM1', 'LL1'), bar('z', 'LL1', 'Vent', 40, 50)))
      .toEqual([]);
    const published = publishVisitMotions([{ row, lock: 'LL1', bars: [
      bar('pumping', 'LL1', 'Pumping', 10, 20), bar(one, 'VTM1', 'Get', 30, 30, 'LL1', 'PM1'),
      bar(two, 'VTM1', 'Get', 30, 30, 'PM1', 'LL1'), bar('z', 'LL1', 'Vent', 40, 50),
    ].sort(compareBars) }], () => []);
    const compared = buildCompareRow({
      ...row, leftAt: 60, leftState: 'known',
      bars: published.flatMap(fact => fact.id !== null && fact.moduleId !== null && fact.motion !== null
        ? [{ ...fact, id: fact.id, moduleId: fact.moduleId, motion: fact.motion }] : []),
      holes: published.filter(fact => fact.type === 'unknown').map(fact => ({ from: fact.start, to: fact.end })),
    }, [], { LL1: 'LL', PM1: 'PM', VTM1: 'VTM' });
    const vent = { moduleType: 'LL', visit: 2, motion: 'Vent', occurrence: 1 };
    expect(compared.bars.find(fact => fact.id === 'z')?.place).toEqual(vent);
    expect(compareValueOfRow(compared, vent, 'same-place')).toEqual({ kind: 'value', ms: 10, count: 1 });
  });

  it('reads only the rows of the named Modules from the measuring source', () => {
    const from = at('2026-09-25T09:00:00'), to = from + 10 * 60_000, modules = new Set(['PM1']);
    const all = mccWaferSource.generateBars(MCC_MEASURING_EQUIPMENT, from, to);
    const eligible = all.filter(row => [row.moduleId, row.fromId, row.toId].includes('PM1') || (row.type === 'gap' && row.moduleId === null));
    expect(eligible.some(row => row.fromId === 'PM1')).toBe(true);
    expect(eligible.some(row => row.toId === 'PM1')).toBe(true);
    expect(eligible.length).toBeLessThan(all.length);
    expect(mccWaferSource.generateBars(MCC_MEASURING_EQUIPMENT, from, to, modules)).toEqual(eligible);
  });

  it('binds dense shared reads to the Modules named by linked bars', () => {
    const equipment = MCC_MEASURING_EQUIPMENT;
    const from = at('2026-09-25T09:00:00');
    const visit = generateMccWaferVisits(equipment, from, from + 60_000, mccWaferSource)[0]!;
    const sharedModules: ReadonlySet<string>[] = [];
    const source = {
      ...mccWaferSource,
      generateBars: (...args: Parameters<typeof mccWaferSource.generateBars>) => {
        if (args[3]) sharedModules.push(args[3]);
        return mccWaferSource.generateBars(...args);
      },
    };
    const rows = generateMccVisitMotions(equipment, [visit.visitId], source);
    const modules = new Set(rows.filter(row => row.type === 'bar')
      .flatMap(row => [row.moduleId, row.fromId, row.toId]).filter(id => id !== null));
    expect(modules.size).toBeGreaterThan(0);
    expect(sharedModules.length).toBeGreaterThan(0);
    for (const shared of sharedModules) expect(shared).toEqual(modules);
  });

  it.each([
    { label: 'leaving visible Pumping', omit: [1], holes: [[20, 40]] },
    { label: 'returning before visible Vent', omit: [5], holes: [[80, 100]] },
    { label: 'one missing transfer in the middle', omit: [3], holes: [[50, 70]] },
    { label: 'two consecutive missing transfers', omit: [3, 4, 5], holes: [[50, 100]] },
    { label: 'unknown entry', omit: [0, 1], unknownEntry: true, holes: [] },
    { label: 'unknown exit', omit: [5, 6], unknownExit: true, holes: [] },
    { label: 'complete route', omit: [], holes: [] },
  ])('finds exact location holes with $label', ({ omit, holes, unknownEntry, unknownExit }) => {
    const [lock, first, second] = ['LL1', 'PM1', 'PM2'] as const;
    const location = (moduleId: string, motion: string, start: number, end: number): MccBarRow => ({
      type: 'bar', id: `b${start}`, moduleId, motion, start, end, fromId: null, toId: null,
    });
    const move = (fromId: string, toId: string, start: number): MccBarRow => ({
      ...location('VTM1', 'Get', start, start + 5), fromId, toId,
    });
    const bars = [
      location(lock, 'Pumping', 10, 20), move(lock, first, 30), location(first, 'Process', 40, 50),
      move(first, second, 60), location(second, 'Process', 70, 80), move(second, lock, 90), location(lock, 'Vent', 100, 110),
    ].filter((_, index) => !omit.includes(index));
    const row = {
      visitId: 'v1', waferName: null, lotId: null,
      enteredAt: unknownEntry ? null : 1, enteredState: unknownEntry ? 'unknown' as const : 'known' as const,
      leftAt: unknownExit ? null : 120, leftState: unknownExit ? 'unknown' as const : 'known' as const,
    };
    const result = publishVisitMotions([{ row, lock, bars }], () => []);
    expect(result.filter(item => item.type === 'unknown').map(item => [item.start, item.end])).toEqual(holes);
  });

  it('stops shared-row reads as soon as the authorized cap is exceeded', () => {
    const bar: MccBarRow = { type: 'bar', id: 'linked', start: 1, end: 2, moduleId: 'PM1', motion: 'Process', fromId: null, toId: null };
    const visit = {
      row: { visitId: 'v1', enteredAt: 1, leftAt: 120 * DAY, enteredState: 'known' as const, leftState: 'known' as const, lotId: null, waferName: null },
      lock: 'PM1', bars: [bar],
    };
    let windows = 0;
    expect(() => publishVisitMotions([visit], function* () {
      assert.equal(++windows, 1);
      for (let i = 0; i < MCC_VISIT_MOTIONS_MAX_ROWS; i++) {
        yield { bar: { ...bar, id: `unlinked-${i}` }, visitIds: null };
      }
    })).toThrow(/maxRows/);
    expect(windows).toBe(1);
  });

  it('masks the entire shared Pumping link when one membership is unknown', () => {
    const from = at('2026-09-25T18:00:00');
    const bars = generateMccBars(ORDINARY, from, from + DAY);
    const bar = bars.find(row => row.motion === 'Pumping' && row.id?.endsWith(':663096:0'))!;
    expect(linksOf(ORDINARY, from, from + DAY).filter(row => row.barId === bar.id))
      .toEqual([{ barId: bar.id, state: 'unknown', visitId: null }]);
  });

  it.each([
    ['entry', 'PHOTO0103:LL1:S663087:W0'],
    ['between transfers', 'PHOTO0103:LL1:S663089:W0'],
    ['exit', 'PHOTO0103:LL1:S663088:W1'],
  ])('declares the exact %s hole from the observations of the visit', (kind, id) => {
    const visit = generateMccLotVisits(ORDINARY, id, mccWaferSource).find(v => v.visitId === id)!;
    const motions = generateMccVisitMotions(ORDINARY, [id], mccWaferSource);
    const bars = motions.filter(row => row.type === 'bar');
    let start: number | null, end: number | null;
    if (kind === 'entry') {
      start = visit.enteredAt;
      end = bars[0]!.start;
    } else if (kind === 'exit') {
      start = Math.max(...bars.map(bar => bar.end));
      end = visit.leftAt;
    } else {
      start = bars.find(bar => bar.moduleId === 'PM1' && bar.motion === 'Stabilize')!.end;
      end = bars.find(bar => bar.moduleId === 'PM2' && bar.motion === 'Process')!.start;
    }
    expect(motions).toContainEqual({
      type: 'unknown', visitId: id, start, end, id: null, moduleId: null, motion: null, fromId: null, toId: null,
    });
  });

  it('stops observations at the source boundary with the final lock wafer still inside', () => {
    const cutoff = ORDINARY_OBSERVED_THROUGH;
    const open = 'PHOTO0103:LL1:S663115:W24';
    const visits = generateMccWaferVisits(ORDINARY, cutoff - 1, cutoff, mccWaferSource);
    expect(visits.find(visit => visit.visitId === open)).toMatchObject({ leftAt: null, leftState: 'outside' });
    expect(generateMccWaferVisits(ORDINARY, cutoff, cutoff + DAY, mccWaferSource)).toEqual([]);
    expect(generateMccBars(ORDINARY, cutoff, cutoff + DAY)).toEqual([]);
  });

  it('lists only the wafers of a Lot that had entered by the end of observation', () => {
    const { from, to } = { from: ORDINARY_OBSERVED_THROUGH - 3_600_000, to: ORDINARY_OBSERVED_THROUGH };
    const seeds = generateMccWaferVisits('PHOTO0103', from, to, mccWaferSource);
    const lots = seeds.map(seed => generateMccLotVisits('PHOTO0103', seed.visitId, mccWaferSource));
    const entered = lots.flat().map(visit => visit.enteredAt).filter(at => at !== null);
    expect(entered.length).toBeGreaterThan(0);
    expect(Math.max(...entered)).toBeLessThan(ORDINARY_OBSERVED_THROUGH);
    expect(lots.some(lot => lot.length < 20 && lot[0]?.lotId !== null)).toBe(true);
  });

  it('uses only recorded visits in a period crossing the observation cutoff', () => {
    const cutoff = ORDINARY_OBSERVED_THROUGH;
    const read = (to: number) => generateMccWaferVisits(ORDINARY, cutoff - 60_000, to, mccWaferSource);
    const crossing = read(cutoff + 3_600_000);
    expect(crossing).toEqual(read(cutoff));
    expect(crossing.find(row => row.visitId === 'PHOTO0103:LL1:S663115:W24')).toMatchObject({ leftState: 'outside' });
    const scheduled = 'PHOTO0103:LL4:S663115:W24';
    expect(crossing.some(row => row.visitId === scheduled)).toBe(false);
    expect(generateMccLotVisits(ORDINARY, scheduled, mccWaferSource))
      .toEqual(generateMccLotVisits(ORDINARY, 'unknown', mccWaferSource));
    expect(generateMccVisitMotions(ORDINARY, [scheduled], mccWaferSource))
      .toEqual(generateMccVisitMotions(ORDINARY, ['unknown'], mccWaferSource));
    expect(generateOrdinaryVisitMotions(ORDINARY, [scheduled], () => {
      throw new Error('an unrecorded visit must not read telemetry');
    })).toEqual([]);
  });

  it('keeps the FIX2 example visits in the recorded PHOTO0103 day', () => {
    const from = at('2026-09-25T09:00:00');
    const visits = generateMccWaferVisits(ORDINARY, from, from + DAY, mccWaferSource);
    const names = [
      '663086:W4', '663087:W2', '663084:W11', '663084:W0', '663084:W2', '663115:W24',
      '663088:W5', '663087:W0', '663089:W0', '663088:W1', '663091:W2', '663115:W0', '663114:W20',
    ];
    expect(visits.map(row => row.visitId)).toEqual(expect.arrayContaining(names.map(name => `${ORDINARY}:LL1:S${name}`)));
  });

  it('tracks every wafer through complete ordinary Lots for 48 hours before masking', () => {
    const until = ORDINARY_OBSERVED_THROUGH;
    const lastEnd = new Map<string, number>();
    let lots = 0;
    for (const lot of completeOrdinaryLots(ORDINARY, until - 2 * DAY, until)) {
      lots++;
      assert.ok(lot.slotStart >= (lastEnd.get(lot.lock) ?? -Infinity));
      lastEnd.set(lot.lock, lot.slotEnd);
      assert.equal(lot.visits.length, 25);
      const lock = new Set<number>();
      const admitted = new Set<number>();
      const occupancy = new Map<string, number>();
      let lockBusyUntil = -Infinity;
      const moves = lot.bars.flatMap(bar => bar.fromId === null && bar.motion !== 'Vent'
        ? [{ at: bar.start, end: false, bar }]
        : [{ at: bar.start, end: false, bar }, { at: bar.end, end: true, bar }])
        .sort((a, b) => a.at - b.at || Number(b.end) - Number(a.end));
      for (const { at, end, bar } of moves) {
        const wafer = bar.waferIndex;
        if (bar.fromId === null) {
          if (bar.moduleId !== lot.lock) {
            assert.equal(occupancy.get(bar.moduleId), wafer >= 0 ? wafer : undefined);
            continue;
          }
          const count = bar.waferCount!;
          assert.ok(count === 1 || count === 2);
          if (bar.motion === 'Pumping') {
            assert.equal(lock.size, 0);
            for (let i = wafer; i < wafer + count; i++) {
              assert.equal(admitted.has(i), false);
              assert.equal(lot.visits[i]!.enteredAt, at);
              admitted.add(i);
              lock.add(i);
            }
          } else if (end) {
            for (let i = wafer; i < wafer + count; i++) {
              if (lot.visits[i]!.leftAt === null) continue;
              assert.equal(lot.visits[i]!.leftAt, at);
              assert.equal(lock.delete(i), true);
            }
          } else {
            assert.equal(lock.size, count);
            for (let i = wafer; i < wafer + count; i++) assert.ok(lock.has(i));
          }
          lockBusyUntil = bar.end;
          continue;
        }
        if (end) {
          assert.equal(occupancy.get(bar.moduleId), wafer);
          occupancy.delete(bar.moduleId);
          if (bar.toId === lot.lock) {
            assert.ok(at >= lockBusyUntil);
            assert.ok(lock.size < 2);
            assert.equal(lock.has(wafer), false);
            lock.add(wafer);
          } else {
            assert.equal(occupancy.has(bar.toId!), false);
            occupancy.set(bar.toId!, wafer);
          }
        } else {
          if (bar.fromId === lot.lock) {
            assert.ok(at >= lockBusyUntil);
            assert.equal(lock.delete(wafer), true);
          } else {
            assert.equal(occupancy.get(bar.fromId), wafer);
            occupancy.delete(bar.fromId);
          }
          assert.equal(occupancy.has(bar.moduleId), false);
          occupancy.set(bar.moduleId, wafer);
        }
      }
      assert.equal(occupancy.size, 0);
      assert.equal(admitted.size, 25);
      assert.equal(lock.size, lot.visits.filter(visit => visit.leftAt === null).length);
    }
    assert.equal(lots, 4 * 64);
  });

  it('gives a Lot short one- or two-wafer lock cycles and varies the second-stay Purge', () => {
    const from = at('2026-09-25T09:00:00');
    const durations: number[] = [];
    const standardPurges = new Set<number>();
    let slowLots = 0;
    let ordinaryLots = 0;
    for (const lot of completeOrdinaryLots(ORDINARY, from, from + DAY)) {
      const pumps = lot.bars.filter(bar => bar.motion === 'Pumping');
      const vents = lot.bars.filter(bar => bar.motion === 'Vent');
      expect(pumps).toHaveLength(13);
      expect(vents).toHaveLength(13);
      for (const visit of lot.visits) {
        if (visit.leftAt !== null) durations.push(visit.leftAt - visit.enteredAt);
      }
      const purges = lot.bars.filter(bar => bar.motion === 'Purge' && bar.waferIndex >= 0);
      const slow = purges.filter(bar => bar.end - bar.start >= 6_000);
      if (slow.length) slowLots++;
      else ordinaryLots++;
      for (const bar of purges) {
        const duration = bar.end - bar.start;
        if (duration >= 6_000) {
          expect(duration).toBeLessThanOrEqual(8_000);
          expect(bar.id.split(':').slice(-2)).toEqual(['1', '0']);
        } else {
          expect(duration).toBeGreaterThanOrEqual(2_000);
          expect(duration).toBeLessThanOrEqual(4_000);
          standardPurges.add(duration);
        }
      }
    }
    expect(standardPurges.size).toBeGreaterThan(10);
    expect(slowLots).toBeGreaterThan(10);
    expect(ordinaryLots).toBeGreaterThan(slowLots);
    durations.sort((a, b) => a - b);
    const quantiles = [0, 0.1, 0.5, 0.9, 0.99, 1].map(q => durations[Math.floor(q * (durations.length - 1))]);
    expect(durations.filter(ms => 90_000 <= ms && ms <= 200_000).length / durations.length, `visit lengths in ms: ${quantiles.join(', ')}`).toBeGreaterThan(0.85);
    expect(durations.filter(ms => ms > 200_000).length / durations.length).toBeGreaterThan(0.01);
  });

  it.each([ORDINARY, MCC_MEASURING_EQUIPMENT])('keeps whole-visit facts across both period edges on %s', equipment => {
    const from = at('2026-09-25T09:00:00');
    const to = from + 30 * 60_000;
    const visits = generateMccWaferVisits(equipment, from, to, mccWaferSource);
    const visit = visits.find(v => v.enteredAt !== null && v.leftAt !== null && v.leftAt - v.enteredAt > 60_000)!;
    const start = visit.enteredAt! + 30_000;
    const end = visit.leftAt! - 30_000;
    expect(generateMccWaferVisits(equipment, start, end, mccWaferSource).find(v => v.visitId === visit.visitId)).toEqual(visit);
    const bars = new Map(generateMccBars(equipment, visit.enteredAt!, visit.leftAt!).map(row => [row.id, row]));
    const expected = linksOf(equipment, visit.enteredAt!, visit.leftAt!)
      .filter(link => link.visitId === visit.visitId)
      .map(link => ({ ...bars.get(link.barId)!, visitId: visit.visitId }))
      .sort((a, b) => a.start - b.start || (a.id! < b.id! ? -1 : 1));
    expect(expected.some(bar => bar.start < start)).toBe(true);
    expect(expected.some(bar => bar.end > end)).toBe(true);
    expect(generateMccVisitMotions(equipment, [visit.visitId], mccWaferSource).filter(row => row.type === 'bar')).toEqual(expected);
  });
  const group = (rows: readonly MccWaferLinkRow[]) => {
    const byBar = new Map<string, MccWaferLinkRow[]>();
    for (const row of rows) byBar.set(row.barId, [...(byBar.get(row.barId) ?? []), row]);
    return byBar;
  };
  const byBarThenVisit = (a: MccWaferLinkRow, b: MccWaferLinkRow) => (a.barId < b.barId ? -1 : a.barId > b.barId ? 1 : (a.visitId ?? '') < (b.visitId ?? '') ? -1 : (a.visitId ?? '') > (b.visitId ?? '') ? 1 : 0);

  it.each([ORDINARY, MCC_MEASURING_EQUIPMENT])('reads a chunk of links alone with the links it has inside a longer period (%s)', equipment => {
    const from = at('2026-09-25T00:00:00'), to = at('2026-09-25T04:00:00');
    const inside = group(linksOf(equipment, from, to));
    for (const chunk of splitMccChunks(from, to)) {
      const bars = generateMccBars(equipment, chunk.fromMs, chunk.toMs).filter(row => row.type === 'bar').map(row => row.id!);
      const expected = bars.flatMap(id => inside.get(id) ?? []).sort(byBarThenVisit);
      expect(linksOf(equipment, chunk.fromMs, chunk.toMs)).toEqual(expected);
    }
  }, 30_000);

  it.each([ORDINARY, MCC_MEASURING_EQUIPMENT])('gives every bar of every chunk a link and every linked visit a row in the period list, within the declared limits (%s)', equipment => {
    const from = at('2026-09-24T09:00:00'), to = at('2026-09-26T09:00:00');
    const visits = generateMccWaferVisits(equipment, from, to, mccWaferSource);
    expect(visits.length).toBeGreaterThan(0);
    expect(visits.length).toBeLessThanOrEqual(MCC_WAFER_VISITS_MAX_ROWS);
    expect(packColumnarRows(visits, { dictionary: MCC_WAFER_VISITS_DICTIONARY })).not.toBeNull();
    const visitIds = new Set(visits.map(row => row.visitId));
    expect(visitIds.size).toBe(visits.length);

    const seen = new Set<MccWaferLinkState>();
    for (const chunk of splitMccChunks(from, to)) {
      const barIds = new Set(generateMccBars(equipment, chunk.fromMs, chunk.toMs).filter(row => row.type === 'bar').map(row => row.id!));
      const rows = linksOf(equipment, chunk.fromMs, chunk.toMs);
      expect(rows.length).toBeLessThanOrEqual(MCC_WAFER_LINKS_MAX_ROWS);
      expect(packColumnarRows(rows, { dictionary: MCC_WAFER_LINKS_DICTIONARY })).not.toBeNull();
      const linkedBars = new Set<string>();
      for (const row of rows) {
        expect(barIds.has(row.barId)).toBe(true);
        linkedBars.add(row.barId);
        seen.add(row.state);
        if (row.state === 'wafer') expect(visitIds.has(row.visitId!)).toBe(true);
        else expect(row.visitId).toBeNull();
      }
      expect(linkedBars.size).toBe(barIds.size);
    }
    expect(seen.has('wafer')).toBe(true);
    expect(seen.has('unknown')).toBe(true);
    if (equipment !== MCC_MEASURING_EQUIPMENT) expect(seen.has('none')).toBe(true);
  }, 60_000);

  it('has every required case in an ordinary day, and keeps one wafer in one place at a time', () => {
    const from = at('2026-09-25T09:00:00');
    const visits = generateMccWaferVisits(ORDINARY, from, from + DAY, mccWaferSource);
    const links = group(linksOf(ORDINARY, from, from + DAY));
    const bars = new Map<string, MccBarRow>();
    for (const chunk of splitMccChunks(from, from + DAY)) {
      for (const row of generateMccBars(ORDINARY, chunk.fromMs, chunk.toMs)) if (row.type === 'bar') bars.set(row.id!, row);
    }
    expect([...links.values()].some(rows => rows.filter(row => row.state === 'wafer').length >= 2)).toBe(true);
    expect([...links.values()].flat().some(row => row.state === 'none')).toBe(true);
    expect([...links.values()].flat().some(row => row.state === 'unknown')).toBe(true);
    expect(new Set(visits.map(row => row.enteredState))).toEqual(new Set(['known', 'unknown']));
    expect(new Set(visits.map(row => row.leftState))).toEqual(new Set(['known', 'outside', 'unknown']));
    expect(visits.some(row => row.waferName === null && row.lotId !== null)).toBe(true);
    expect(visits.some(row => row.lotId === null && row.waferName !== null)).toBe(true);
    const named = new Map<string, string[]>();
    for (const row of visits) {
      if (row.waferName !== null && row.lotId !== null) named.set(`${row.lotId}|${row.waferName}`, [...(named.get(`${row.lotId}|${row.waferName}`) ?? []), row.visitId]);
    }
    const comebacks = [...named.values()].filter(ids => ids.length >= 2);
    expect(comebacks.length).toBeGreaterThan(0);
    expect(new Set(comebacks.flat()).size).toBe(comebacks.flat().length);

    // One wafer in one place at a time: the bars of a visit never overlap in time.
    const barsOfVisit = new Map<string, MccBarRow[]>();
    for (const [barId, rows] of links) {
      for (const row of rows) {
        if (row.state === 'wafer') barsOfVisit.set(row.visitId!, [...(barsOfVisit.get(row.visitId!) ?? []), bars.get(barId)!]);
      }
    }
    const visitIds = new Set(visits.map(row => row.visitId));
    expect(barsOfVisit.size).toBeGreaterThan(0);
    for (const [visitId, rows] of barsOfVisit) {
      expect(visitIds.has(visitId)).toBe(true);
      const sorted = [...rows].sort((a, b) => a.start - b.start || a.end - b.end);
      for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.start, `${sorted[i]!.id} overlaps ${sorted[i - 1]!.id}`).toBeGreaterThanOrEqual(sorted[i - 1]!.end);
    }
  });

  it('answers a stale version with chunk_version_changed as the bars do', () => {
    const endpoint = mccMock.find(entry => entry.spec.id === 'mcc.waferLinks');
    if (!endpoint) throw new Error('missing mcc.waferLinks mock');
    const params = { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1-stale' };
    expect(() => endpoint.handle({ equipment: [{ equipmentId: ORDINARY } as never], context: emptyGlobal, params, actor: 'engineer' } as never))
      .toThrow('chunk_version_changed');
    const fresh = endpoint.handle({
      equipment: [{ equipmentId: ORDINARY } as never], context: emptyGlobal,
      params: { ...params, version: baseChunkVersion(ORDINARY, params.from, params.to) }, actor: 'engineer',
    } as never);
    expect(fresh.length).toBeGreaterThan(0);
  });

  it.each([ORDINARY, MCC_MEASURING_EQUIPMENT])('keeps every visit row identical in a chunk and a longer period (%s)', equipment => {
    const from = at('2026-09-25T00:00:00'), to = at('2026-09-25T04:00:00');
    const longVisits = generateMccWaferVisits(equipment, from, to, mccWaferSource);
    const byId = new Map(longVisits.map(v => [v.visitId, v]));
    for (const chunk of splitMccChunks(from, to)) {
      const chunkVisits = generateMccWaferVisits(equipment, chunk.fromMs, chunk.toMs, mccWaferSource);
      for (const v of chunkVisits) {
        const inLong = byId.get(v.visitId);
        expect(inLong).toBeDefined();
        expect(v.waferName).toBe(inLong?.waferName);
        expect(v.lotId).toBe(inLong?.lotId);
        expect(v).toEqual(inLong);
      }
    }
  });

  it('serves mcc.lotVisits across the period edge, separates comeback passes, and isolates lotless visits', () => {
    const from = at('2026-09-25T09:00:00');
    const shortTo = from + 30 * 60_000;
    const visits = generateMccWaferVisits(ORDINARY, from, shortTo, mccWaferSource);
    // Find a visit that entered before the period or left after the period and has a lotId
    const crossing = visits.find(v => v.lotId !== null && (v.enteredState === 'outside' || v.leftState === 'outside' || (v.enteredAt !== null && v.enteredAt < from) || (v.leftAt !== null && v.leftAt > shortTo)));
    expect(crossing).toBeDefined();
    const lotRows = generateMccLotVisits(ORDINARY, crossing!.visitId, mccWaferSource);
    expect(lotRows.length).toBeGreaterThanOrEqual(20);
    expect(lotRows.length).toBeLessThanOrEqual(MCC_LOT_VISITS_MAX_ROWS);
    expect(lotRows.some(r => r.visitId === crossing!.visitId)).toBe(true);
    // No 'outside' state on ordinary completed visits in lotVisits; known times stay exact outside the period.
    const lotHasKnownOutside = lotRows.some(r => (r.enteredState === 'known' && r.enteredAt! < from) || (r.leftState === 'known' && r.leftAt! > shortTo));
    expect(lotHasKnownOutside).toBe(true);
    expect(lotRows.every(r => r.lotId === crossing!.lotId)).toBe(true);
    // Packs cleanly into columnar shape
    expect(packColumnarRows(lotRows, { dictionary: MCC_WAFER_VISITS_DICTIONARY })).not.toBeNull();

    // Comeback Lot: find two passes with the same lotId over 24 h
    const dayVisits = generateMccWaferVisits(ORDINARY, from, from + DAY, mccWaferSource);
    const byLot = new Map<string, typeof dayVisits>();
    for (const v of dayVisits) {
      if (v.lotId !== null) byLot.set(v.lotId, [...(byLot.get(v.lotId) ?? []), v]);
    }
    const comebackEntry = [...byLot.values()].find(group => group.length > 25);
    expect(comebackEntry).toBeDefined();
    const firstPass = generateMccLotVisits(ORDINARY, comebackEntry![0]!.visitId, mccWaferSource);
    const laterVisit = comebackEntry!.find(v => !firstPass.some(p => p.visitId === v.visitId));
    expect(laterVisit).toBeDefined();
    const secondPass = generateMccLotVisits(ORDINARY, laterVisit!.visitId, mccWaferSource);
    expect(secondPass.some(p => firstPass.some(f => f.visitId === p.visitId))).toBe(false);

    // Visit without a known Lot answers itself only
    const lotless = dayVisits.find(v => v.lotId === null);
    expect(lotless).toBeDefined();
    expect(generateMccLotVisits(ORDINARY, lotless!.visitId, mccWaferSource)).toHaveLength(1);
    expect(generateMccLotVisits(ORDINARY, lotless!.visitId, mccWaferSource)[0]?.visitId).toBe(lotless!.visitId);
  });

  it('serves mcc.visitMotions with shared visitId-null not-known rows, declared holes, and silent omission of missing/cross-equipment visits', () => {
    const from = at('2026-09-25T09:00:00');
    const shortTo = from + 30 * 60_000;
    const visits = generateMccWaferVisits(ORDINARY, from, shortTo, mccWaferSource);
    const crossing = visits.find(v => v.lotId !== null && (v.enteredState === 'outside' || v.leftState === 'outside' || (v.enteredAt !== null && v.enteredAt < from) || (v.leftAt !== null && v.leftAt > shortTo)));
    expect(crossing).toBeDefined();
    const lot = generateMccLotVisits(ORDINARY, crossing!.visitId, mccWaferSource);
    const ids = lot.slice(0, 5).map(v => v.visitId);
    const rows = generateMccVisitMotions(ORDINARY, ids, mccWaferSource);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(MCC_VISIT_MOTIONS_MAX_ROWS);
    // At least one bar starts before `from` or ends after `shortTo` (not cut by period)
    expect(rows.some(r => r.type === 'bar' && (r.start < from || r.end > shortTo))).toBe(true);
    // Multi-visit Pumping bar names ONLY the asked visits (not the rest of the 25-wafer Lot)
    const pumpingVisits = new Set(rows.filter(r => r.type === 'bar' && r.motion === 'Pumping').map(r => r.visitId));
    expect(pumpingVisits).toEqual(new Set(ids));
    // Packs cleanly into columnar shape
    expect(packColumnarRows(rows, { dictionary: MCC_VISIT_MOTIONS_DICTIONARY })).not.toBeNull();

    // Shared gap and unlinked rows appear ONCE with visitId: null, covering the asked span and named Modules (not repeated per visit)
    const dayVisits = generateMccWaferVisits(ORDINARY, from, from + DAY, mccWaferSource);
    const duringPlantGap = dayVisits.filter(v => {
      const gapStart = at('2026-09-26T07:24:00');
      const gapEnd = at('2026-09-26T07:36:00');
      return v.enteredAt !== null && v.leftAt !== null && v.enteredAt < gapEnd && v.leftAt > gapStart;
    });
    expect(duringPlantGap.length).toBeGreaterThanOrEqual(2);
    const gapMotions = generateMccVisitMotions(ORDINARY, duringPlantGap.slice(0, 3).map(v => v.visitId), mccWaferSource);
    const plantGaps = gapMotions.filter(r => r.type === 'gap' && r.moduleId === null);
    expect(plantGaps).toHaveLength(1);
    expect(plantGaps[0]?.visitId).toBeNull();

    // Unlinked rows appear ONCE with visitId: null, keeping Motion and route, and touching the asked span and named Modules
    const lotMotions = generateMccVisitMotions(ORDINARY, lot.map(v => v.visitId), mccWaferSource);
    const unlinkedRows = lotMotions.filter(r => r.type === 'unlinked');
    expect(unlinkedRows.length).toBeGreaterThan(0);
    expect(unlinkedRows.every(r => r.visitId === null && r.motion !== null && r.moduleId !== null)).toBe(true);
    expect(new Set(unlinkedRows.map(r => r.id)).size).toBe(unlinkedRows.length);
    const namedModules = new Set<string>();
    for (const r of lotMotions) {
      if (r.type !== 'bar') continue;
      if (r.moduleId) namedModules.add(r.moduleId);
      if (r.fromId) namedModules.add(r.fromId);
      if (r.toId) namedModules.add(r.toId);
    }
    for (const r of unlinkedRows) {
      expect(namedModules.has(r.moduleId!) || (r.fromId !== null && namedModules.has(r.fromId)) || (r.toId !== null && namedModules.has(r.toId))).toBe(true);
    }

    // Measuring equipment PHOTO0108 also serves mcc.lotVisits and mcc.visitMotions with visitId: null for not-known rows
    const measVisit = generateMccWaferVisits(MCC_MEASURING_EQUIPMENT, from, shortTo, mccWaferSource).find(v => v.lotId !== null);
    expect(measVisit).toBeDefined();
    const measLot = generateMccLotVisits(MCC_MEASURING_EQUIPMENT, measVisit!.visitId, mccWaferSource);
    expect(measLot.length).toBeGreaterThan(0);
    const measMotions = generateMccVisitMotions(MCC_MEASURING_EQUIPMENT, [measVisit!.visitId], mccWaferSource);
    expect(measMotions.length).toBeGreaterThan(0);
    for (const r of measMotions) {
      if (r.type === 'unlinked' || r.type === 'gap') expect(r.visitId).toBeNull();
    }

    // Missing visit and visit of another equipment both return empty arrays (no visit_not_found throw)
    const lotEndpoint = mccMock.find(e => e.spec.id === 'mcc.lotVisits')!;
    const motionsEndpoint = mccMock.find(e => e.spec.id === 'mcc.visitMotions')!;
    const otherVisit = generateMccWaferVisits('PHOTO0105', from, shortTo, mccWaferSource)[0]!;
    for (const badId of ['SECRET_NO_SUCH_VISIT', otherVisit.visitId]) {
      expect(lotEndpoint.handle({ equipment: [{ equipmentId: ORDINARY } as never], context: emptyGlobal, params: { visitId: badId }, actor: 'engineer' } as never)).toEqual([]);
      expect(motionsEndpoint.handle({ equipment: [{ equipmentId: ORDINARY } as never], context: emptyGlobal, params: { visitIds: [badId] }, actor: 'engineer' } as never)).toEqual([]);
    }
    // Partial visitMotions: leaves out missing/other-equipment visits without error and returns the valid one's rows
    const partialRows = generateMccVisitMotions(ORDINARY, [ids[0]!, 'SECRET_NO_SUCH_VISIT', otherVisit.visitId], mccWaferSource);
    const soloRows = generateMccVisitMotions(ORDINARY, [ids[0]!], mccWaferSource);
    expect(partialRows).toEqual(soloRows);
  });

  it('gives all required ordinary-equipment cases on PHOTO0103 at the default 24h period (routes, still-inside, unknown entry/exit/lot, holes, unlinked Motions & transfers)', () => {
    const from = at('2026-09-25T09:00:00');
    const to = from + DAY;
    const visits = generateMccWaferVisits(ORDINARY, from, to, mccWaferSource);
    const links = generateMccWaferLinks(ORDINARY, from, to, mccWaferSource);
    const bars = new Map<string, MccBarRow>();
    for (const chunk of splitMccChunks(from, to)) {
      for (const row of generateMccBars(ORDINARY, chunk.fromMs, chunk.toMs)) if (row.type === 'bar') bars.set(row.id!, row);
    }

    // Entry unknown, exit unknown, Lot unknown
    expect(visits.some(v => v.enteredState === 'unknown')).toBe(true);
    expect(visits.some(v => v.leftState === 'unknown')).toBe(true);
    expect(visits.some(v => v.lotId === null)).toBe(true);

    // Wafer still inside at the end of the data (leftState === 'outside', leftAt === null even in mcc.lotVisits)
    const outsideInPeriod = visits.filter(v => v.leftState === 'outside');
    expect(outsideInPeriod.length).toBeGreaterThan(0);
    const stillInside = visits.find(v => {
      const lot = generateMccLotVisits(ORDINARY, v.visitId, mccWaferSource);
      return lot.some(r => r.visitId === v.visitId && r.leftState === 'outside' && r.leftAt === null);
    });
    expect(stillInside).toBeDefined();

    // Unlinked chamber Motions AND unlinked transfers (Get with fromId/toId)
    const unlinkedBars = links.filter(l => l.state === 'unknown').map(l => bars.get(l.barId)!).filter(Boolean);
    expect(unlinkedBars.some(b => b.fromId === null && b.toId === null)).toBe(true);
    expect(unlinkedBars.some(b => b.fromId !== null && b.toId !== null)).toBe(true);

    // Declared holes (type: 'unknown', moduleId: null, visitId !== null) in mcc.visitMotions
    let foundHole = false;
    let foundDifferingLot = false;
    const checkedLots = new Set<string>();
    for (const v of visits) {
      if (v.lotId === null || checkedLots.has(v.lotId)) continue;
      checkedLots.add(v.lotId);
      const lot = generateMccLotVisits(ORDINARY, v.visitId, mccWaferSource);
      const motions = generateMccVisitMotions(ORDINARY, lot.map(r => r.visitId), mccWaferSource);
      if (motions.some(r => r.type === 'unknown' && r.visitId !== null && r.moduleId === null)) {
        foundHole = true;
      }
      const routeCounts = new Set<number>();
      for (const lv of lot) {
        const transferCount = motions.filter(r => r.type === 'bar' && r.visitId === lv.visitId && r.fromId !== null && r.toId !== null).length;
        routeCounts.add(transferCount);
      }
      if (routeCounts.size >= 2) foundDifferingLot = true;
      if (foundHole && foundDifferingLot) break;
    }
    expect(foundHole).toBe(true);
    expect(foundDifferingLot).toBe(true);
  });

  it('obeys physical rules over 48 hours on ordinary equipment (single-wafer chamber, single-move robot, connected routes, Lot structure, 1-3% unknown)', () => {
    const to = ORDINARY_OBSERVED_THROUGH;
    const from = to - 2 * DAY;
    const bars = generateMccBars(ORDINARY, from, to);
    const links = generateMccWaferLinks(ORDINARY, from, to, mccWaferSource);
    const barById = new Map<string, MccBarRow>();
    const gaps: MccBarRow[] = [];
    for (const row of bars) {
      if (row.type === 'bar') barById.set(row.id!, row);
      else gaps.push(row);
    }

    // 1. Unknown link share is ~1 to 3%
    const barLinks = new Map<string, MccWaferLinkRow[]>();
    for (const l of links) barLinks.set(l.barId, [...(barLinks.get(l.barId) ?? []), l]);
    const unknownCount = [...barLinks.values()].filter(rows => rows[0]?.state === 'unknown').length;
    const unknownRate = unknownCount / barLinks.size;
    expect(unknownRate).toBeGreaterThanOrEqual(0.008);
    expect(unknownRate).toBeLessThanOrEqual(0.035);

    // 2. Chamber holds at most one wafer at a time; transfer leaves only a full place and enters only an empty chamber
    const transfers: { bar: MccBarRow; visitId: string }[] = [];
    const byVisit = new Map<string, MccBarRow[]>();
    for (const [barId, rows] of barLinks) {
      const bar = barById.get(barId)!;
      for (const r of rows) {
        if (r.state !== 'wafer') continue;
        byVisit.set(r.visitId!, [...(byVisit.get(r.visitId!) ?? []), bar]);
        if (bar.fromId !== null && bar.toId !== null) transfers.push({ bar, visitId: r.visitId! });
      }
    }
    transfers.sort((a, b) => a.bar.start - b.bar.start || (a.bar.id! < b.bar.id! ? -1 : 1));
    const chamberOccupancy = new Map<string, string>();
    const touchesGap = (start: number, end: number) => gaps.some(g => g.start < end && g.end > start);
    let stay1 = 0, stay2 = 0, stay3 = 0, extraPurge = 0, slowPurge = 0;

    const visits48 = generateMccWaferVisits(ORDINARY, from, to, mccWaferSource);
    const visitById = new Map(visits48.map(v => [v.visitId, v]));
    const unlinkedTransfers = [...barLinks.entries()]
      .filter(([, rows]) => rows[0]?.state === 'unknown')
      .map(([barId]) => barById.get(barId)!)
      .filter(b => b.fromId !== null && b.toId !== null);
    const touchesUnlinkedTransfer = (start: number, end: number, robotId?: string) =>
      unlinkedTransfers.some(t => (robotId === undefined || t.moduleId === robotId) && t.start < end && t.end > start);

    for (const [visitId, vBars] of byVisit) {
      const sorted = [...vBars].sort((a, b) => a.start - b.start);
      const visit = visitById.get(visitId);
      const spanStart = visit?.enteredAt ?? sorted[0]!.start;
      const spanEnd = visit?.leftAt ?? Math.max(sorted[sorted.length - 1]!.end, spanStart + 45 * 60_000);
      const robotId = `VTM${visitId.split(':')[1]!.slice(2)}`;
      // Only check full interior visits that do not touch a gap, an unlinked transfer on their lane, or the 48h edges
      if (spanStart <= from + 60 * 60_000 || spanEnd >= to - 60 * 60_000) continue;
      if (touchesGap(spanStart - 60_000, spanEnd + 60_000)) continue;
      if (touchesUnlinkedTransfer(spanStart, spanEnd, robotId)) continue;

      const vTransfers = sorted.filter(b => b.fromId !== null && b.toId !== null);
      expect(vTransfers.length, `visit ${visitId} transfers`).toBeGreaterThanOrEqual(2);
      expect(vTransfers[0]!.fromId?.startsWith('LL')).toBe(true);
      expect(vTransfers[vTransfers.length - 1]!.toId?.startsWith('LL')).toBe(true);
      for (let i = 1; i < vTransfers.length; i++) {
        expect(vTransfers[i]!.fromId, `visit ${visitId} connected route`).toBe(vTransfers[i - 1]!.toId);
      }
      const chamberStays = vTransfers.length - 1;
      if (chamberStays === 1) stay1 += 1;
      else if (chamberStays === 2) stay2 += 1;
      else if (chamberStays === 3) stay3 += 1;

      const purges = sorted.filter(b => b.motion === 'Purge');
      if (purges.length > chamberStays) extraPurge += 1;
      if (purges.some(b => b.end - b.start >= 6_000)) slowPurge += 1;
    }
    expect(stay2).toBeGreaterThan(stay1);
    expect(stay1).toBeGreaterThan(0);
    expect(stay3).toBeGreaterThan(0);
    expect(extraPurge).toBeGreaterThan(0);
    expect(slowPurge).toBeGreaterThan(0);

    // Check chamber occupancy on interior non-gap transfers (middle 24h)
    const midFrom = from + 12 * 3_600_000;
    const midTo = from + 36 * 3_600_000;
    for (const { bar, visitId } of transfers) {
      if (bar.start < midFrom || bar.end > midTo) continue;
      if (touchesGap(bar.start - 36 * 60_000, bar.end + 36 * 60_000) || touchesUnlinkedTransfer(bar.start - 36 * 60_000, bar.end + 36 * 60_000)) {
        chamberOccupancy.clear();
        continue;
      }
      if (bar.fromId!.startsWith('PM')) {
        const prev = chamberOccupancy.get(bar.fromId!);
        if (prev !== undefined) expect(prev).toBe(visitId);
        chamberOccupancy.delete(bar.fromId!);
      }
      if (bar.toId!.startsWith('PM')) {
        expect(chamberOccupancy.has(bar.toId!), `${bar.toId} already occupied at ${bar.start}`).toBe(false);
        chamberOccupancy.set(bar.toId!, visitId);
      }
    }
  }, 60_000);
});
