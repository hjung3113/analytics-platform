import { describe, expect, it } from 'vitest';
// eslint-disable-next-line ap/no-menu-mock-import -- This test compares the synthetic response with the consumer under renamed bar IDs.
import { publishVisitMotions } from '../../mock/observations';
import { alignCompareRows } from '../../compare/lanes';
import {
  buildCompareRow as buildRow,
  placeKey,
  readComparePlace,
  type CompareBarInput,
  type CompareNotKnownInterval,
  type CompareWaferInput,
} from '../../compare/rows';
import { compareValueOfRow, sortCompareRows, summarizeCompare } from '../../compare/values';

/** Deterministic xorshift32 PRNG for reproducible property tests. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function shuffle<T>(rng: () => number, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

const MODULE_TYPES: Record<string, string> = {
  LL1: 'LL',
  LL2: 'LL',
  VTM1: 'VTM',
  VTM2: 'VTM',
  PM1: 'PM',
  PM2: 'PM',
  PM3: 'PM',
};

type Fixture = CompareWaferInput & { readonly notKnown: readonly CompareNotKnownInterval[] };
const buildCompareRow = ({ notKnown, ...input }: Fixture) => buildRow(input, notKnown, MODULE_TYPES);
const buildCompareRows = (inputs: readonly Fixture[]) => inputs.map(buildCompareRow);

const CHAMBER_MOTIONS = ['Process', 'Purge', 'Chuck', 'Dechuck', 'Clean'] as const;
const LOCK_MOTIONS = ['Pumping', 'Vent'] as const;

function generateValidWafer(
  rng: () => number,
  visitId: string,
  lotId: string,
  baseStart: number,
  opts: { allowOverlap?: boolean; extraRepeats?: boolean; stepCount?: number } = {},
): Fixture {
  const allowOverlap = opts.allowOverlap ?? true;
  const stepCount = opts.stepCount ?? randInt(rng, 2, 5);
  const lock = rng() < 0.5 ? 'LL1' : 'LL2';
  const chambers = ['PM1', 'PM2', 'PM3'];
  const routeModules: string[] = [lock];
  for (let i = 0; i < stepCount - 1; i++) {
    const prev = routeModules[routeModules.length - 1]!;
    const candidates = chambers.filter(c => c !== prev);
    routeModules.push(candidates[randInt(rng, 0, candidates.length - 1)]!);
  }
  routeModules.push(lock);

  const bars: CompareBarInput[] = [];
  let cursor = baseStart;
  let seq = 0;

  for (let s = 0; s < routeModules.length; s++) {
    const mod = routeModules[s]!;
    const motions = mod.startsWith('LL') ? LOCK_MOTIONS : CHAMBER_MOTIONS;
    const count = randInt(rng, 1, opts.extraRepeats ? 4 : 2);
    let stayEnd = cursor;
    for (let m = 0; m < count; m++) {
      const motion = motions[randInt(rng, 0, motions.length - 1)]!;
      const dur = randInt(rng, 5, 40);
      const overlap = allowOverlap && m > 0 && rng() < 0.4 ? randInt(rng, 1, Math.min(10, Math.max(1, stayEnd - cursor))) : 0;
      const start = Math.max(cursor, stayEnd - overlap) + (overlap === 0 ? randInt(rng, 0, 10) : 0);
      const end = start + dur;
      bars.push({ id: `${visitId}-b${++seq}`, start, end, moduleId: mod, motion, fromId: null, toId: null });
      stayEnd = Math.max(stayEnd, end);
    }
    if (s + 1 < routeModules.length) {
      const nextMod = routeModules[s + 1]!;
      const robot = rng() < 0.5 ? 'VTM1' : 'VTM2';
      // Occasionally overlap the transfer with the last chamber motion
      const overlapTransfer = allowOverlap && rng() < 0.3 && stayEnd > cursor + 2 ? randInt(rng, 1, Math.min(5, stayEnd - cursor - 1)) : 0;
      const tStart = stayEnd - overlapTransfer + (overlapTransfer === 0 ? randInt(rng, 0, 5) : 0);
      const tEnd = tStart + randInt(rng, 5, 15);
      bars.push({
        id: `${visitId}-t${++seq}`,
        start: tStart,
        end: tEnd,
        moduleId: robot,
        motion: 'Transfer',
        fromId: mod,
        toId: nextMod,
      });
      cursor = tEnd;
    }
  }

  const minStart = bars.reduce((acc, b) => Math.min(acc, b.start), Infinity);
  const maxEnd = bars.reduce((acc, b) => Math.max(acc, b.end), -Infinity);
  return {
    visitId,
    lotId,
    enteredAt: minStart,
    enteredState: 'known',
    leftAt: maxEnd,
    leftState: 'known',
    bars,
    notKnown: [],
    holes: [],
  };
}

describe('compare core — property tests (seeded)', () => {
  it('Property 1: an overlapping occurrence adds to count without adding covered time', () => {
    const rng = makeRng(101);
    for (let trial = 0; trial < 80; trial++) {
      const input = generateValidWafer(rng, `V${trial}`, 'L1', randInt(rng, 0, 10_000), { allowOverlap: true });
      const row = buildCompareRow(input);
      const target = row.bars[randInt(rng, 0, row.bars.length - 1)]!;
      const before = compareValueOfRow(row, target.place!, 'all-occurrences');
      const covered = { ...target, id: `${target.id}-inner` };
      const augmented = buildCompareRow({ ...input, bars: [...input.bars, covered] });
      expect(augmented.elapsedMs).toBe(row.elapsedMs);
      expect(before.kind).toBe('value');
      if (before.kind === 'value') {
        expect(before.ms).toBeLessThanOrEqual(row.elapsedMs);
        expect(before.ms).toBeLessThanOrEqual(row.bars.filter(b => b.motion === target.motion)
          .reduce((sum, b) => sum + b.durationMs, 0));
        expect(compareValueOfRow(augmented, target.place!, 'all-occurrences')).toEqual({ ...before, count: before.count + 1 });
      }
    }
  });

  it('Property 2: an extra repeat of a Motion shifts no later visit', () => {
    const rng = makeRng(202);
    for (let trial = 0; trial < 60; trial++) {
      const input = generateValidWafer(rng, `V${trial}`, 'L1', 1000, { allowOverlap: false, stepCount: 4 });
      const base = buildCompareRow(input);
      const pm1Bars = base.bars.filter(b => b.place?.moduleType === 'PM' && b.place.visit === 1);
      const laterBars = base.bars.filter(b => b.place !== null && b.place.moduleType === 'PM' && b.place.visit >= 2);
      if (pm1Bars.length === 0 || laterBars.length === 0) continue;

      const target = pm1Bars[0]!;
      const extra: CompareBarInput = {
        id: `${target.id}-repeat`,
        start: target.start,
        end: target.end,
        moduleId: target.moduleId,
        motion: target.motion,
        fromId: null,
        toId: null,
      };
      const mutated = buildCompareRow({ ...input, bars: [...input.bars, extra] });

      for (const later of laterBars) {
        const after = mutated.bars.find(b => b.id === later.id);
        expect(after?.place).toEqual(later.place);
      }
    }
  });

  it('Property 3: order of input chunks (and duplicated carried bars) changes nothing', () => {
    const rng = makeRng(303);
    for (let trial = 0; trial < 60; trial++) {
      const input = generateValidWafer(rng, `V${trial}`, 'L1', 5000);
      const notKnown: CompareNotKnownInterval[] = [
        { kind: 'gap', from: 5010, to: 5040, moduleId: 'PM1' },
        { kind: 'gap', from: 5030, to: 5060, moduleId: 'PM1' },
        { kind: 'gap', from: 5100, to: 5120, moduleId: null },
      ];
      const canonical = buildCompareRow({ ...input, notKnown });

      // Split into random chunks, duplicate some boundary bars, shuffle chunks and notKnown
      const duplicated = [...input.bars, ...input.bars.filter(() => rng() < 0.35)];
      const shuffledBars = shuffle(rng, duplicated);
      const shuffledNotKnown = shuffle(rng, [...notKnown, ...notKnown.slice(0, 1)]);
      const fromShuffled = buildCompareRow({ ...input, bars: shuffledBars, notKnown: shuffledNotKnown });

      expect(fromShuffled.elapsedMs).toBe(canonical.elapsedMs);
      expect(fromShuffled.originMs).toBe(canonical.originMs);
      expect(fromShuffled.whole).toBe(canonical.whole);
      expect(fromShuffled.stays).toEqual(canonical.stays);
      expect(fromShuffled.bars).toEqual(canonical.bars);
    }
  });

  it('Property 4: a missing place is out of the median and min/max', () => {
    const rng = makeRng(404);
    for (let trial = 0; trial < 60; trial++) {
      const presentCount = randInt(rng, 2, 10);
      const missingCount = randInt(rng, 1, 6);
      const present = Array.from({ length: presentCount }, (_, i) =>
        buildCompareRow({
          visitId: `P${i}`,
          lotId: 'LOT-1',
          enteredAt: i * 100,
          enteredState: 'known',
          leftAt: i * 100 + 50,
          leftState: 'known',
          bars: [{ id: `p-${i}`, start: i * 100, end: i * 100 + randInt(rng, 5, 500), moduleId: 'PM1', motion: 'Process', fromId: null, toId: null }],
          notKnown: [],
          holes: [],
        }),
      );
      const missing = Array.from({ length: missingCount }, (_, i) =>
        buildCompareRow({
          visitId: `M${i}`,
          lotId: 'LOT-1',
          enteredAt: (presentCount + i) * 100,
          enteredState: 'known',
          leftAt: (presentCount + i) * 100 + 50,
          leftState: 'known',
          bars: [{ id: `m-${i}`, start: i * 100, end: i * 100 + 20, moduleId: 'PM1', motion: 'Purge', fromId: null, toId: null }],
          notKnown: i % 2 === 0 ? [] : [{ kind: 'gap', from: i * 100, to: i * 100 + 20, moduleId: 'PM1' }],
          holes: [],
        }),
      );

      const place = { moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 };
      const onlyPresent = summarizeCompare(present, place, 'same-place');
      const mixed = summarizeCompare(shuffle(rng, [...present, ...missing]), place, 'same-place');

      expect(mixed.lotMedians[0]).toMatchObject({
        medianMs: onlyPresent.lotMedians[0]?.medianMs,
        valueCount: onlyPresent.lotMedians[0]?.valueCount,
      });
      expect(mixed.minMs).toBe(onlyPresent.minMs);
      expect(mixed.maxMs).toBe(onlyPresent.maxMs);
    }
  });

  it('Property 5: not known is always told apart from skipped', () => {
    const rng = makeRng(505);
    const missingPlace = { moduleType: 'PM', visit: 1, motion: 'NeverRan', occurrence: 1 };
    for (let trial = 0; trial < 50; trial++) {
      const baseInput = generateValidWafer(rng, `V${trial}`, 'L1', 1000, { stepCount: 3 });
      const cleanRow = buildCompareRow(baseInput);
      const pm1Stay = cleanRow.stays.find(s => s.moduleType === 'PM' && s.visit === 1);
      if (!pm1Stay || pm1Stay.from === null || pm1Stay.to === null || pm1Stay.to <= pm1Stay.from) continue;

      const mid = Math.floor((pm1Stay.from + pm1Stay.to) / 2);
      const gapRow = buildCompareRow({
        ...baseInput,
        notKnown: [{ kind: 'gap', from: mid, to: mid + 1, moduleId: pm1Stay.moduleId }],
      });

      expect(compareValueOfRow(cleanRow, missingPlace, 'same-place')).toEqual({ kind: 'none' });
      expect(compareValueOfRow(gapRow, missingPlace, 'same-place')).toEqual({ kind: 'unknown' });
    }
  });

  it('Property 7: aligned bars of one lane start together, and lanes keep every row order when rows agree', () => {
    const rng = makeRng(707);
    for (let trial = 0; trial < 50; trial++) {
      // Build rows that share a common template of places (subsets in agreeing order)
      const templateMotions = ['Pumping', 'Process', 'Purge', 'Dechuck', 'Vent'] as const;
      const rows = buildCompareRows(
        Array.from({ length: randInt(rng, 2, 10) }, (_, r) => {
          const bars: CompareBarInput[] = [];
          let t = r * 1000;
          for (let m = 0; m < templateMotions.length; m++) {
            if (rng() < 0.75) {
              const dur = randInt(rng, 5, 50);
              bars.push({
                id: `r${r}-m${m}`,
                start: t,
                end: t + dur,
                moduleId: 'PM1',
                motion: templateMotions[m]!,
                fromId: null,
                toId: null,
              });
              t += dur + randInt(rng, 0, 20);
            }
          }
          return {
            visitId: `W${r}`,
            lotId: 'LOT-A',
            enteredAt: bars[0]?.start ?? null,
            enteredState: bars.length > 0 ? 'known' : 'unknown',
            leftAt: bars[bars.length - 1]?.end ?? null,
            leftState: bars.length > 0 ? 'known' : 'unknown',
            bars,
            notKnown: [],
            holes: [],
          };
        }),
      );

      const aligned = alignCompareRows(rows);
      expect(aligned.outOfOrderVisitIds).toEqual([]);
      for (const order of ['entry', 'route', 'total', 'value'] as const) {
        expect(alignCompareRows(sortCompareRows(rows, order))).toEqual(aligned);
      }
      expect(alignCompareRows(shuffle(rng, rows))).toEqual(aligned);
      const laneIndexByKey = new Map(aligned.lanes.map((l, idx) => [l.key, idx]));

      // Every bar in lane L starts at L.startMs and fits inside L.widthMs
      for (const aRow of aligned.rows) {
        for (const aBar of aRow.bars) {
          const lane = aligned.lanes[aBar.laneIndex]!;
          expect(aBar.startMs).toBe(lane.startMs);
          expect(aBar.endMs).toBeLessThanOrEqual(lane.startMs + lane.widthMs);
        }
      }

      // Lanes preserve each row's own order
      for (const row of rows) {
        let prevLane = -1;
        for (const b of row.bars) {
          if (!b.place) continue;
          const idx = laneIndexByKey.get(placeKey(b.place))!;
          expect(idx).toBeGreaterThan(prevLane);
          prevLane = idx;
        }
      }
    }
  });

  it('Property 8: every bar of a valid row has exactly one place and every place has at most one bar', () => {
    const rng = makeRng(808);
    for (let trial = 0; trial < 80; trial++) {
      const row = buildCompareRow(generateValidWafer(rng, `V${trial}`, 'L1', 0, { allowOverlap: true, extraRepeats: true }));
      expect(row.whole).toBe(true);
      const seenPlaces = new Set<string>();
      for (const b of row.bars) {
        expect(b.place).not.toBeNull();
        const key = placeKey(b.place!);
        expect(seenPlaces.has(key)).toBe(false);
        seenPlaces.add(key);
        expect(readComparePlace(row, b.place!)).toEqual({ kind: 'value', bar: b });
      }
      expect(seenPlaces.size).toBe(row.bars.length);
    }
  });

  it('hiding a random bar preserves a value or makes it unknown in either mode', () => {
    const rng = makeRng(909);
    for (let trial = 0; trial < 110; trial++) {
      const input = generateValidWafer(rng, `V${trial}`, 'L1', 0, { extraRepeats: true });
      const row = buildCompareRow(input);
      const removed = row.bars[randInt(rng, 0, row.bars.length - 1)]!;
      const { start: from, end: to, moduleId, motion, fromId, toId } = removed;
      const hidden = buildCompareRow({
        ...input, bars: input.bars.filter(bar => bar.id !== removed.id),
        notKnown: [{ kind: 'unlinked', from, to, moduleId, motion, fromId, toId }],
      });
      for (const bar of row.bars) {
        expect(bar.place).not.toBeNull();
        for (const mode of ['same-place', 'all-occurrences'] as const) {
          const after = compareValueOfRow(hidden, bar.place!, mode);
          if (mode === 'all-occurrences' && bar.motion === removed.motion || bar.id === removed.id) {
            expect(after, `${trial}: hiding ${removed.id}, reading ${bar.id} in ${mode}`).toEqual({ kind: 'unknown' });
          } else if (after.kind !== 'unknown') {
            expect(after, `${trial}: hiding ${removed.id}, reading ${bar.id} in ${mode}`)
              .toEqual(compareValueOfRow(row, bar.place!, mode));
          }
        }
        if (bar.id === removed.id || bar.start <= from || bar.place?.motion !== removed.place?.motion ||
            bar.place?.moduleType !== removed.place?.moduleType || bar.place?.visit !== removed.place?.visit) continue;
        expect(hidden.bars.find(b => b.id === bar.id)?.place).toBeNull();
      }
    }
  });

  it.each(['outside', 'unknown'] as const)('keeps every prefix total unknown when the exit is %s', leftState => {
    const rng = makeRng(1001);
    const place = { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence: 1 };
    const closed = [20, 40].map(ms => buildCompareRow({
      visitId: `closed-${ms}`, lotId: 'L1', enteredState: 'known', enteredAt: 0,
      bars: [{ id: 'purge', start: 0, end: ms, moduleId: 'PM1', motion: 'Purge', fromId: null, toId: null }],
      leftState: 'known', leftAt: ms, notKnown: [], holes: [],
    }));
    const prefixes: ReturnType<typeof buildCompareRow>[] = [];
    for (let trial = 0; trial < 30; trial++) {
      const input = generateValidWafer(rng, `V${trial}`, 'L1', 0, { extraRepeats: true });
      const motions = new Set([...input.bars.map(bar => bar.motion), 'NeverRan']);
      // The observed prefix changes only when a bar finishes, even if bars overlap.
      for (const cut of [-1, ...new Set(input.bars.map(bar => bar.end))]) {
        const prefix = buildCompareRow({
          ...input, visitId: `${input.visitId}/${cut}`, leftState, leftAt: null,
          bars: input.bars.filter(bar => bar.end <= cut),
        });
        prefixes.push(prefix);
        for (const motion of motions) {
          expect(compareValueOfRow(prefix, { ...place, motion }, 'all-occurrences'), `${prefix.input.visitId} ${motion}`)
            .toEqual({ kind: 'unknown' });
        }
      }
    }
    const stats = summarizeCompare([...closed, ...prefixes], place, 'all-occurrences');
    expect(stats.lotMedians).toEqual([{ lotId: 'L1', rowCount: closed.length + prefixes.length, valueCount: 2, medianMs: 30 }]);
    expect([stats.minMs, stats.maxMs]).toEqual([20, 40]);
    expect([stats.minVisitIds, stats.maxVisitIds]).toEqual([['closed-20'], ['closed-40']]);
  });
});

it('renaming any subset of bar IDs keeps the places, values and holes on a hand-written route', () => {
  const rng = makeRng(4922);
  const bars = [
    { start: 10, end: 20, moduleId: 'LL1', motion: 'Pumping', fromId: null, toId: null },
    { start: 30, end: 30, moduleId: 'VTM1', motion: 'Get', fromId: 'LL1', toId: 'PM1' },
    { start: 30, end: 30, moduleId: 'VTM1', motion: 'Get', fromId: 'PM1', toId: 'LL1' },
    { start: 30, end: 30, moduleId: 'VTM1', motion: 'Get', fromId: 'LL1', toId: 'PM2' },
    { start: 40, end: 45, moduleId: 'PM2', motion: 'Purge', fromId: null, toId: null },
    { start: 40, end: 43, moduleId: 'PM2', motion: 'Purge', fromId: null, toId: null },
    { start: 50, end: 50, moduleId: 'VTM1', motion: 'Get', fromId: 'PM2', toId: 'LL1' },
    { start: 60, end: 65, moduleId: 'LL1', motion: 'Vent', fromId: null, toId: null },
    { start: 70, end: 75, moduleId: 'LL2', motion: 'Vent', fromId: null, toId: null },
    { start: 75, end: 80, moduleId: 'VTM1', motion: 'Get', fromId: 'LL2', toId: 'LL1' },
  ];
  const positions = [
    ['LL', 1, 'Pumping', 1], ['VTM', 1, 'Get', 1], ['VTM', 2, 'Get', 1], ['VTM', 3, 'Get', 1],
    ['PM', 2, 'Purge', 2], ['PM', 2, 'Purge', 1], ['VTM', 4, 'Get', 1], ['LL', 3, 'Vent', 1], null, null,
  ];
  const visit = { visitId: 'route', waferName: null, lotId: null, enteredAt: 0, enteredState: 'known',
    leftAt: 80, leftState: 'known' } as const;
  for (let run = 0; run < 64; run++) {
    const ids = shuffle(rng, bars.map((_, i) => `rename-${i}`));
    const named = bars.map((fact, i) => ({ ...fact, id: rng() < 0.5 ? ids[i]! : `base-${i}`, type: 'bar' as const }));
    const published = publishVisitMotions([{ row: visit, lock: 'LL1', bars: shuffle(rng, named) }], () => []);
    const holes = published.flatMap(fact => fact.type === 'unknown' ? [{ from: fact.start, to: fact.end }] : []);
    expect(holes).toEqual([{ from: 65, to: 70 }]);
    const row = buildRow({ ...visit, bars: shuffle(rng, named), holes }, [], MODULE_TYPES);
    const placeOf = new Map(row.bars.map(bar => [bar.id, bar.place]));
    expect(named.map(({ id }) => {
      const place = placeOf.get(id);
      return place ? [place.moduleType, place.visit, place.motion, place.occurrence] : null;
    })).toEqual(positions);
    expect([1, 2, 3].map(occurrence =>
      compareValueOfRow(row, { moduleType: 'PM', visit: 2, motion: 'Purge', occurrence }, 'same-place')))
      .toEqual([{ kind: 'value', ms: 3, count: 1 }, { kind: 'value', ms: 5, count: 1 }, { kind: 'none' }]);
  }
});

it('keeps the value of identical simultaneous occurrences without assigning either opaque ID a place', () => {
  const first = { id: 'a', start: 10, end: 20, moduleId: 'PM1', motion: 'Purge', fromId: null, toId: null };
  const second = { ...first, id: 'z' };
  const compare = (bars: readonly CompareBarInput[]) => buildRow({
    visitId: 'repeat', lotId: null, enteredAt: 0, enteredState: 'known', leftAt: 30, leftState: 'known', bars, holes: [],
  }, [], MODULE_TYPES);
  for (const row of [compare([first, second]), compare([{ ...first, id: 'zz' }, second])]) {
    expect(row.bars.map(bar => bar.place)).toEqual([null, null]);
    expect([1, 2].map(occurrence =>
      compareValueOfRow(row, { moduleType: 'PM', visit: 1, motion: 'Purge', occurrence }, 'same-place')))
      .toEqual([{ kind: 'value', ms: 10, count: 1 }, { kind: 'value', ms: 10, count: 1 }]);
  }
});

describe('route search budget', () => {
  const visit = { visitId: 'bounded', waferName: null, lotId: null, enteredAt: 0, enteredState: 'known',
    leftAt: 500, leftState: 'known' } as const;
  const pumping = { id: 'prefix', start: 10, end: 20, moduleId: 'LL1', motion: 'Pumping',
    fromId: null, toId: null, type: 'bar' as const };
  const motion = { id: 'suffix', start: 480, end: 490, moduleId: 'LL1', motion: 'Vent',
    fromId: null, toId: null, type: 'bar' as const };
  const legs = [['LL1', 'PM1'], ['PM1', 'LL1'], ['LL1', 'PM2'], ['PM2', 'LL1']] as const;
  function cycles(count: number) {
    return [pumping, ...Array.from({ length: count }, (_, i) => legs.map(([fromId, toId], j) => ({
      id: `leg-${i}-${j}`, start: 30 + i, end: 30 + i, moduleId: 'VTM1', motion: 'Get',
      fromId, toId, type: 'bar' as const,
    }))).flat(), motion];
  }
  const pumpingPlace = { moduleType: 'LL', visit: 1, motion: 'Pumping', occurrence: 1 };
  function check(count: number, cutoff: number | null) {
    const facts = cycles(count);
    for (const records of [facts, facts.map((fact, i) => ({ ...fact, id: `reverse-${facts.length - i}` })).reverse()]) {
      const published = publishVisitMotions([{ row: visit, lock: 'LL1', bars: records }], () => []);
      const holes = published.flatMap(fact => fact.type === 'unknown' ? [{ from: fact.start, to: fact.end }] : []);
      expect(holes).toEqual(cutoff === null ? [] : [{ from: cutoff, to: 500 }]);
      for (const row of [buildRow({ ...visit, bars: records, holes: [] }, [], MODULE_TYPES),
        buildRow({ ...visit, bars: records, holes }, [], MODULE_TYPES)]) {
        expect(row.bars.find(bar => bar.start === 10)?.place).toEqual(pumpingPlace);
        expect(compareValueOfRow(row, pumpingPlace, 'same-place')).toEqual({ kind: 'value', ms: 10, count: 1 });
        if (cutoff !== null) expect(row.bars.filter(bar => bar.start >= cutoff).every(bar => bar.place === null)).toBe(true);
        expect(compareValueOfRow(row, { ...pumpingPlace, visit: 3, motion: 'Vent' }, 'same-place'))
          .toEqual(cutoff === null ? { kind: 'value', ms: 10, count: 1 } : { kind: 'unknown' });
      }
    }
  }
  it('keeps the facts agreed by two complete routes', () => check(1, null));
  it('keeps the known prefix and publishes uncertainty from the first ambiguous moment when route choices multiply', () => check(11, 30));
});

it('bounds candidate scans when 200 simultaneous transfers cannot form a complete route', () => {
  let reads = 0;
  const bars = Array.from({ length: 200 }, (_, i) => ({
    id: `dead-end-${i}`, start: 30, end: 31, moduleId: 'VTM1', motion: 'Get',
    get fromId() { reads++; return 'LL1'; },
    toId: `PM${i}`,
  }));
  const row = buildRow({ visitId: 'dead-ends', lotId: null, enteredAt: 0, enteredState: 'known',
    leftAt: 40, leftState: 'known', bars, holes: [] }, [], MODULE_TYPES);
  expect(reads).toBeLessThan(10_000);
  expect(row.gaps).toEqual([{ from: 30, to: 40 }]);
  expect(row.bars.every(bar => bar.place === null)).toBe(true);
});
