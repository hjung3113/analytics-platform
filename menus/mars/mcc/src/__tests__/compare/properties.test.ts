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
  summarizeCompare,
  type CompareBarInput,
  type CompareNotKnownInterval,
  type CompareWaferInput,
} from '../../compare';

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

const CHAMBER_MOTIONS = ['Process', 'Purge', 'Chuck', 'Dechuck', 'Clean'] as const;
const LOCK_MOTIONS = ['Pumping', 'Vent'] as const;

function generateValidWafer(
  rng: () => number,
  visitId: string,
  lotId: string,
  baseStart: number,
  opts: { allowOverlap?: boolean; extraRepeats?: boolean; stepCount?: number } = {},
): CompareWaferInput {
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
    moduleTypeOf: MODULE_TYPES,
  };
}

describe('compare core — property tests (seeded)', () => {
  it('Property 1: overlap never adds time (busyMs <= elapsedMs and adding an overlapping bar inside [firstStart, lastEnd] never increases elapsedMs or adds overlapped ms twice)', () => {
    const rng = makeRng(101);
    for (let trial = 0; trial < 80; trial++) {
      const input = generateValidWafer(rng, `V${trial}`, 'L1', randInt(rng, 0, 10_000), { allowOverlap: true });
      const row = buildCompareRow(input);
      expect(row.busyMs).toBeLessThanOrEqual(row.elapsedMs);
      const sumOfBars = row.bars.reduce((acc, b) => acc + b.durationMs, 0);
      expect(row.busyMs).toBeLessThanOrEqual(sumOfBars);

      // Add a bar completely covered by an existing bar: neither elapsedMs nor busyMs may grow
      const existing = input.bars[randInt(rng, 0, input.bars.length - 1)]!;
      const innerStart = existing.start;
      const innerEnd = existing.end;
      const covered: CompareBarInput = {
        id: `${existing.id}-inner`,
        start: innerStart,
        end: innerEnd,
        moduleId: existing.moduleId,
        motion: 'OverlapTest',
        fromId: null,
        toId: null,
      };
      const withCovered = buildCompareRow({ ...input, bars: [...input.bars, covered] });
      expect(withCovered.elapsedMs).toBe(row.elapsedMs);
      expect(withCovered.busyMs).toBe(row.busyMs);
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
        { from: 5010, to: 5040, moduleId: 'PM1' },
        { from: 5030, to: 5060, moduleId: 'PM1' },
        { from: 5100, to: 5120, moduleId: null },
      ];
      const canonical = buildCompareRow({ ...input, notKnown });

      // Split into random chunks, duplicate some boundary bars, shuffle chunks and notKnown
      const duplicated = [...input.bars, ...input.bars.filter(() => rng() < 0.35)];
      const shuffledBars = shuffle(rng, duplicated);
      const shuffledNotKnown = shuffle(rng, [...notKnown, ...notKnown.slice(0, 1)]);
      const fromShuffled = buildCompareRow({ ...input, bars: shuffledBars, notKnown: shuffledNotKnown });

      expect(fromShuffled.elapsedMs).toBe(canonical.elapsedMs);
      expect(fromShuffled.busyMs).toBe(canonical.busyMs);
      expect(fromShuffled.originMs).toBe(canonical.originMs);
      expect(fromShuffled.hasRouteBreak).toBe(canonical.hasRouteBreak);
      expect(fromShuffled.routeSignature).toEqual(canonical.routeSignature);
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
          moduleTypeOf: MODULE_TYPES,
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
          notKnown: i % 2 === 0 ? [] : [{ from: i * 100, to: i * 100 + 20, moduleId: 'PM1' }],
          moduleTypeOf: MODULE_TYPES,
        }),
      );

      const place = { moduleType: 'PM', visit: 1, motion: 'Process', occurrence: 1 };
      const onlyPresent = summarizeCompare(present, place, 'same-place');
      const mixed = summarizeCompare(shuffle(rng, [...present, ...missing]), place, 'same-place');

      expect(mixed.valueCount).toBe(onlyPresent.valueCount);
      expect(mixed.medianMs).toBe(onlyPresent.medianMs);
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
      const pm1Stay = cleanRow.stays.find(s => !s.isTransfer && s.moduleType === 'PM' && s.visit === 1);
      if (!pm1Stay || pm1Stay.from === null || pm1Stay.to === null || pm1Stay.to <= pm1Stay.from) continue;

      const mid = Math.floor((pm1Stay.from + pm1Stay.to) / 2);
      const gapRow = buildCompareRow({
        ...baseInput,
        notKnown: [{ from: mid, to: mid + 1, moduleId: pm1Stay.moduleId }],
      });

      expect(compareValueOfRow(cleanRow, missingPlace, 'same-place')).toEqual({ kind: 'none' });
      expect(compareValueOfRow(gapRow, missingPlace, 'same-place')).toEqual({ kind: 'unknown' });
    }
  });

  it('Property 6: removing any subset of rows keeps the chosen place', () => {
    const rng = makeRng(606);
    for (let trial = 0; trial < 50; trial++) {
      const rows = buildCompareRows(
        Array.from({ length: randInt(rng, 3, 12) }, (_, i) =>
          generateValidWafer(rng, `V${i}`, i % 2 === 0 ? 'LOT-A' : 'LOT-B', i * 500),
        ),
      );
      const pickRow = rows[randInt(rng, 0, rows.length - 1)]!;
      const pickBar = pickRow.bars.find(b => b.place !== null);
      if (!pickBar) continue;
      const sel = chooseBar(rows, pickRow.visitId, pickBar.id)!;

      const toRemove = rows.filter(() => rng() < 0.5).map(r => r.visitId);
      const next = removeFromCompare(rows, sel, { visitIds: toRemove });
      expect(next.selection?.place).toEqual(sel.place);

      const remainingWithPlace = next.rows.filter(r => barIdAtPlace(r, sel.place) !== null);
      if (remainingWithPlace.length === 0) {
        expect(next.selection?.visitId).toBeNull();
        expect(next.selection?.barId).toBeNull();
      } else {
        expect(next.selection?.visitId).not.toBeNull();
        const owner = next.rows.find(r => r.visitId === next.selection!.visitId)!;
        expect(barIdAtPlace(owner, sel.place)).toBe(next.selection!.barId);
      }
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
            moduleTypeOf: MODULE_TYPES,
          };
        }),
      );

      const aligned = alignCompareRows(rows);
      const laneIndexByKey = new Map(aligned.lanes.map((l, idx) => [l.key, idx]));

      // Every bar in lane L starts at L.startMs and fits inside L.widthMs
      for (const aRow of aligned.rows) {
        for (const aBar of aRow.bars) {
          const lane = aligned.lanes[aBar.laneIndex]!;
          expect(aBar.startMs).toBe(lane.startMs);
          expect(aBar.endMs - aBar.startMs).toBeLessThanOrEqual(lane.widthMs);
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
      expect(row.hasRouteBreak).toBe(false);
      const seenPlaces = new Set<string>();
      for (const b of row.bars) {
        expect(b.place).not.toBeNull();
        const key = placeKey(b.place!);
        expect(seenPlaces.has(key)).toBe(false);
        seenPlaces.add(key);
        expect(barIdAtPlace(row, b.place!)).toBe(b.id);
      }
      expect(seenPlaces.size).toBe(row.bars.length);
    }
  });
});
