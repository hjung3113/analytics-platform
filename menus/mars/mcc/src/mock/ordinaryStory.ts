/**
 * Deterministic physical wafer story generator for ordinary MCC equipment (#4922).
 * Each Lot slot of 36 minutes on one of the 4 independent (LL, VTM, 2×PM) lanes runs 25 wafers
 * from lock Pumping through 1–3 chamber stays (Process, Purge, Stabilize) and back to lock Vent.
 * Every bar knows its wafer link when created, and every timing/route draw uses absolute slot numbers
 * so any window read alone produces the exact same bars, links, and visits as inside a longer period.
 */
import type {
  MccBarRow,
  MccVisitMotionRow,
  MccWaferLinkRow,
  MccWaferVisitRow,
  MccWaferVisitState,
} from '../endpoints';
import { mccSeed } from './version';

const MINUTE = 60_000;
/** Fixed non-overlapping Lot slot duration per lane (45 min). Even a slow-Purge Lot finishes with >5 min margin. */
export const ORDINARY_LOT_SLOT_MS = 45 * MINUTE;
const WAFERS_PER_LOT = 25;
const LANE_STAGGER_MS = 11 * MINUTE;
const LOCK_PUMPING_MS = 22_000;
const LOCK_VENTING_MS = 30_000;

export type OrdinaryGap = { readonly start: number; readonly end: number; readonly moduleId: string | null };
export type MissingTimesOf = (from: number, to: number) => readonly OrdinaryGap[];

type Lane = {
  readonly index: number;
  readonly lock: string;
  readonly robot: string;
  readonly pmA: string;
  readonly pmB: string;
  readonly offsetMs: number;
};

const LANES: readonly Lane[] = [
  { index: 0, lock: 'LL1', robot: 'VTM1', pmA: 'PM1', pmB: 'PM2', offsetMs: 0 },
  { index: 1, lock: 'LL2', robot: 'VTM2', pmA: 'PM3', pmB: 'PM4', offsetMs: LANE_STAGGER_MS },
  { index: 2, lock: 'LL3', robot: 'VTM3', pmA: 'PM5', pmB: 'PM6', offsetMs: 2 * LANE_STAGGER_MS },
  { index: 3, lock: 'LL4', robot: 'VTM4', pmA: 'PM7', pmB: 'PM8', offsetMs: 3 * LANE_STAGGER_MS },
];

const LANE_BY_LOCK = new Map<string, Lane>(LANES.map(lane => [lane.lock, lane]));

type SimBar = {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly moduleId: string;
  readonly motion: string;
  readonly fromId: string | null;
  readonly toId: string | null;
  readonly state: 'wafer' | 'none' | 'unknown';
  /** Wafer indices `0..24` linked when `state === 'wafer'`; `-1` means all 25 wafers of the Lot except bits in `excludeMask`. */
  readonly waferIndex: number;
  /** Bitmask of wafer indices excluded when `waferIndex === ALL_WAFERS`. */
  readonly excludeMask?: number;
};

type SimVisit = {
  readonly index: number;
  readonly visitId: string;
  readonly waferName: string | null;
  readonly lotId: string | null;
  readonly enteredAt: number;
  /** `null` when the wafer is still inside at the end of the data (`leftState: 'outside'`). */
  readonly leftAt: number | null;
  readonly enteredUnknown: boolean;
  readonly leftUnknown: boolean;
  readonly stillInside: boolean;
};

type SimulatedSlot = {
  readonly slot: number;
  readonly lane: Lane;
  readonly slotStart: number;
  readonly slotEnd: number;
  readonly bars: readonly SimBar[];
  readonly visits: readonly SimVisit[];
};

const ALL_WAFERS = -1;
const NO_WAFER = -2;

function draw(seed: number, n: number, modulus: number): number {
  let hash = Math.imul(n + 0x9e3779b9, 0x85ebca6b) ^ seed;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) % modulus;
}

function hex(seed: number, width: number): string {
  return (seed >>> 0).toString(16).padStart(width, '0').toUpperCase();
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNullableId(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return compareCodeUnits(a, b);
}

function processDuration(seed: number, key: number): number {
  return 20_000 + draw(seed, key, 14_000);
}

function suppressedByGap(
  gaps: readonly OrdinaryGap[],
  start: number,
  end: number,
  moduleId: string,
  fromId: string | null,
  toId: string | null,
): boolean {
  for (let i = 0; i < gaps.length; i++) {
    const gap = gaps[i]!;
    if (
      (gap.moduleId === null || gap.moduleId === moduleId || gap.moduleId === fromId || gap.moduleId === toId) &&
      start < gap.end &&
      end > gap.start
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Simulates one 25-wafer Lot slot on one lane from absolute slot numbers.
 * When `needVisits` is false, skips building visit names/stays so `generateMccBars` stays fast.
 */
function simulateSlot(
  equipment: string,
  seed: number,
  lane: Lane,
  slot: number,
  needVisits: boolean,
): SimulatedSlot {
  const slotStart = slot * ORDINARY_LOT_SLOT_MS + lane.offsetMs;
  const slotSeed = seed ^ Math.imul(slot + 17, 0x27d4eb2d) ^ Math.imul(lane.index + 1, 0x165667b1);
  // One Lot out of every 5 has a clearly longer Purge in its second stay in pmB.
  const isSlowPurgeLot = ((slot % 5) + 5) % 5 === 2;
  // Deterministic synthetic edge cases: entry-to-first-bar hole, last-bar-to-exit hole, and a wafer still inside.
  const slotMod9 = ((slot % 9) + 9) % 9;
  const entryHoleWafer = slotMod9 === 3 ? 0 : -1;
  const exitHoleWafer = slotMod9 === 4 ? 1 : -1;
  const stillInsideWafer = ((slot % 7) + 7) % 7 === 0 ? WAFERS_PER_LOT - 1 : -1;
  const bars: SimBar[] = [];

  const pumpingEnd = slotStart + LOCK_PUMPING_MS;
  bars.push({
    id: `${equipment}:${lane.lock}:Pumping:${slot}`,
    start: slotStart,
    end: pumpingEnd,
    moduleId: lane.lock,
    motion: 'Pumping',
    fromId: null,
    toId: null,
    state: 'wafer',
    waferIndex: ALL_WAFERS,
    excludeMask: entryHoleWafer >= 0 ? 1 << entryHoleWafer : 0,
  });

  // Plan each wafer's route: most take 2 stays (pmA -> pmB), ~3 take 1 stay (pmA), ~2 take 3 stays (pmA -> pmB -> pmA).
  const routes: (readonly string[])[] = new Array(WAFERS_PER_LOT);
  const extraPurgeStay: number[] = new Array(WAFERS_PER_LOT);
  for (let w = 0; w < WAFERS_PER_LOT; w++) {
    const r = draw(slotSeed, w * 7 + 1, 25);
    if (r < 3) routes[w] = [lane.pmA];
    else if (r < 5) routes[w] = [lane.pmA, lane.pmB, lane.pmA];
    else routes[w] = [lane.pmA, lane.pmB];
    extraPurgeStay[w] = draw(slotSeed, w * 7 + 2, 8) === 0 ? 0 : -1;
  }

  type Resident = { wafer: number; stayIdx: number; readyAt: number };
  let resA: Resident | null = null;
  let resB: Resident | null = null;
  let nextLoad = 0;
  let robotFreeAt = pumpingEnd;
  let moveSeq = 0;
  let maxReturnEnd = pumpingEnd;

  const scheduleChamberMotions = (chamber: string, wafer: number, stayIdx: number, arriveAt: number): number => {
    const baseKey = wafer * 31 + stayIdx * 11;
    const procStart = arriveAt + 1_500;
    const procDur = processDuration(slotSeed, baseKey + 1);
    const procEnd = procStart + procDur;
    const procId = `${equipment}:${chamber}:Process:${slot}:${wafer}:${stayIdx}`;
    const procUnknown = draw(slotSeed, baseKey + 2, 100) < 2;
    bars.push({
      id: procId,
      start: procStart,
      end: procEnd,
      moduleId: chamber,
      motion: 'Process',
      fromId: null,
      toId: null,
      state: procUnknown ? 'unknown' : 'wafer',
      waferIndex: procUnknown ? NO_WAFER : wafer,
    });

    const purgeStart = procEnd + 2_500;
    const purgeDur = isSlowPurgeLot && stayIdx === 1 && chamber === lane.pmB ? 16_500 : 2_500;
    const purgeEnd = purgeStart + purgeDur;
    const purgeUnknown = draw(slotSeed, baseKey + 3, 100) < 2;
    bars.push({
      id: `${equipment}:${chamber}:Purge:${slot}:${wafer}:${stayIdx}:0`,
      start: purgeStart,
      end: purgeEnd,
      moduleId: chamber,
      motion: 'Purge',
      fromId: null,
      toId: null,
      state: purgeUnknown ? 'unknown' : 'wafer',
      waferIndex: purgeUnknown ? NO_WAFER : wafer,
    });

    let afterPurge = purgeEnd;
    if (extraPurgeStay[wafer] === stayIdx) {
      const p2Start = purgeEnd + 1_500;
      const p2End = p2Start + 2_500;
      const p2Unknown = draw(slotSeed, baseKey + 4, 100) < 2;
      bars.push({
        id: `${equipment}:${chamber}:Purge:${slot}:${wafer}:${stayIdx}:1`,
        start: p2Start,
        end: p2End,
        moduleId: chamber,
        motion: 'Purge',
        fromId: null,
        toId: null,
        state: p2Unknown ? 'unknown' : 'wafer',
        waferIndex: p2Unknown ? NO_WAFER : wafer,
      });
      afterPurge = p2End;
    }

    const stabStart = afterPurge + 2_000;
    const stabEnd = stabStart + 2_000;
    const stabUnknown = draw(slotSeed, baseKey + 5, 100) < 2;
    bars.push({
      id: `${equipment}:${chamber}:Stabilize:${slot}:${wafer}:${stayIdx}`,
      start: stabStart,
      end: stabEnd,
      moduleId: chamber,
      motion: 'Stabilize',
      fromId: null,
      toId: null,
      state: stabUnknown ? 'unknown' : 'wafer',
      waferIndex: stabUnknown ? NO_WAFER : wafer,
    });

    return stabEnd + 1_000;
  };

  while (nextLoad < WAFERS_PER_LOT || resA !== null || resB !== null) {
    // Candidate legal moves: priority 0 = unload to LL, 1 = inter-chamber, 2 = load from LL.
    // Deadlock guard: never load into pmA while resB still needs pmA as its next stay.
    const bNeedsA = resB !== null && resB.stayIdx + 1 < routes[resB.wafer]!.length && routes[resB.wafer]![resB.stayIdx + 1] === lane.pmA;

    let chosenKind = -1; // 0: unload A, 1: unload B, 2: A->B, 3: B->A, 4: load LL->A
    let chosenAvail = Infinity;
    let chosenPrio = 9;

    const consider = (kind: number, avail: number, prio: number) => {
      if (avail < chosenAvail || (avail === chosenAvail && prio < chosenPrio)) {
        chosenKind = kind;
        chosenAvail = avail;
        chosenPrio = prio;
      }
    };

    if (resA !== null) {
      const route = routes[resA.wafer]!;
      if (resA.stayIdx === route.length - 1) consider(0, resA.readyAt, 0);
      else if (resB === null) consider(2, resA.readyAt, 1);
    }
    if (resB !== null) {
      const route = routes[resB.wafer]!;
      if (resB.stayIdx === route.length - 1) consider(1, resB.readyAt, 0);
      else if (resA === null) consider(3, resB.readyAt, 1);
    }
    if (nextLoad < WAFERS_PER_LOT && resA === null && !bNeedsA) {
      consider(4, pumpingEnd, 2);
    }

    const duration = 6_000 + draw(slotSeed, 10_000 + moveSeq * 2, 7_000);
    const pause = 5_000 + draw(slotSeed, 10_000 + moveSeq * 2 + 1, 3_000);
    const start = Math.max(chosenAvail, robotFreeAt + pause);
    const end = start + duration;
    const seq = moveSeq++;
    robotFreeAt = end;
    const randomTransferUnknown = draw(slotSeed, 20_000 + seq, 200) < 3;

    if (chosenKind === 0 && resA !== null) {
      const w = resA.wafer;
      const unlinked = w === exitHoleWafer || randomTransferUnknown;
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.pmA, toId: lane.lock,
        state: unlinked ? 'unknown' : 'wafer', waferIndex: unlinked ? NO_WAFER : w,
      });
      resA = null;
      if (end > maxReturnEnd) maxReturnEnd = end;
    } else if (chosenKind === 1 && resB !== null) {
      const w = resB.wafer;
      const unlinked = w === exitHoleWafer || randomTransferUnknown;
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.pmB, toId: lane.lock,
        state: unlinked ? 'unknown' : 'wafer', waferIndex: unlinked ? NO_WAFER : w,
      });
      resB = null;
      if (end > maxReturnEnd) maxReturnEnd = end;
    } else if (chosenKind === 2 && resA !== null) {
      const w: number = resA.wafer;
      const nextStay: number = resA.stayIdx + 1;
      const unlinked = randomTransferUnknown;
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.pmA, toId: lane.pmB,
        state: unlinked ? 'unknown' : 'wafer', waferIndex: unlinked ? NO_WAFER : w,
      });
      resA = null;
      resB = { wafer: w, stayIdx: nextStay, readyAt: scheduleChamberMotions(lane.pmB, w, nextStay, end) };
    } else if (chosenKind === 3 && resB !== null) {
      const w: number = resB.wafer;
      const nextStay: number = resB.stayIdx + 1;
      const unlinked = randomTransferUnknown;
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.pmB, toId: lane.pmA,
        state: unlinked ? 'unknown' : 'wafer', waferIndex: unlinked ? NO_WAFER : w,
      });
      resB = null;
      resA = { wafer: w, stayIdx: nextStay, readyAt: scheduleChamberMotions(lane.pmA, w, nextStay, end) };
    } else {
      const w = nextLoad++;
      const unlinked = w === entryHoleWafer || randomTransferUnknown;
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.lock, toId: lane.pmA,
        state: unlinked ? 'unknown' : 'wafer', waferIndex: unlinked ? NO_WAFER : w,
      });
      resA = { wafer: w, stayIdx: 0, readyAt: scheduleChamberMotions(lane.pmA, w, 0, end) };
    }
  }

  const ventStart = maxReturnEnd + 2_000;
  const ventEnd = ventStart + LOCK_VENTING_MS;
  const ventExcludeMask = (exitHoleWafer >= 0 ? 1 << exitHoleWafer : 0) | (stillInsideWafer >= 0 ? 1 << stillInsideWafer : 0);
  bars.push({
    id: `${equipment}:${lane.lock}:Vent:${slot}`,
    start: ventStart,
    end: ventEnd,
    moduleId: lane.lock,
    motion: 'Vent',
    fromId: null,
    toId: null,
    state: 'wafer',
    waferIndex: ALL_WAFERS,
    excludeMask: ventExcludeMask,
  });

  // Confirmed empty-chamber Purge after all wafers returned to the lock (`state: 'none'`).
  bars.push({
    id: `${equipment}:${lane.pmA}:Purge:${slot}:clean`,
    start: ventStart + 5_000,
    end: ventStart + 7_500,
    moduleId: lane.pmA,
    motion: 'Purge',
    fromId: null,
    toId: null,
    state: 'none',
    waferIndex: NO_WAFER,
  });

  const visits: SimVisit[] = [];
  if (needVisits) {
    // Every eleventh slot brings back the Lot of four slots before: same Lot & wafer names, new visitIds.
    const nameSlot = ((slot % 11) + 11) % 11 === 5 ? slot - 4 : slot;
    const lotHex = `LOT-${hex(mccSeed(`${equipment}|${lane.lock}|${nameSlot}`), 8)}`;
    for (let w = 0; w < WAFERS_PER_LOT; w++) {
      const keySeed = mccSeed(`${equipment}|${lane.lock}|${slot}|${w}`);
      const stillInside = w === stillInsideWafer;
      visits.push({
        index: w,
        visitId: `${equipment}:${lane.lock}:S${slot}:W${w}`,
        waferName: draw(keySeed, 1, 37) === 0 ? null : `WF-${hex(mccSeed(`${equipment}|${lane.lock}|${nameSlot}|${w}`), 6)}`,
        lotId: draw(keySeed, 2, 37) === 0 ? null : lotHex,
        enteredAt: slotStart,
        leftAt: stillInside ? null : ventEnd,
        enteredUnknown: w !== entryHoleWafer && draw(keySeed, 3, 29) === 0,
        leftUnknown: !stillInside && w !== exitHoleWafer && draw(keySeed, 4, 31) === 0,
        stillInside,
      });
    }
  }

  return { slot, lane, slotStart, slotEnd: ventEnd, bars, visits };
}

function slotRange(from: number, to: number, offsetMs: number): [number, number] {
  return [
    Math.floor((from - offsetMs) / ORDINARY_LOT_SLOT_MS) - 1,
    Math.floor((to - 1 - offsetMs) / ORDINARY_LOT_SLOT_MS),
  ];
}

/** Generates `mcc.bars` rows for ordinary equipment over `[from, to)`. */
export function generateOrdinaryBars(
  equipment: string,
  from: number,
  to: number,
  missingTimes: MissingTimesOf,
): MccBarRow[] {
  if (from >= to) return [];
  const seed = mccSeed(equipment);
  const gaps = missingTimes(from - 2 * MINUTE, to + 2 * MINUTE);
  const rows: MccBarRow[] = [];
  for (const gap of gaps) {
    if (gap.start < to && gap.end >= from) {
      rows.push({
        type: 'gap', id: null, start: gap.start, end: gap.end,
        moduleId: gap.moduleId, motion: null, fromId: null, toId: null,
      });
    }
  }
  for (const lane of LANES) {
    const [firstSlot, lastSlot] = slotRange(from, to, lane.offsetMs);
    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const sim = simulateSlot(equipment, seed, lane, slot, false);
      if (sim.slotEnd < from || sim.slotStart >= to) continue;
      for (let i = 0; i < sim.bars.length; i++) {
        const bar = sim.bars[i]!;
        if (bar.start >= to || bar.end < from) continue;
        if (suppressedByGap(gaps, bar.start, bar.end, bar.moduleId, bar.fromId, bar.toId)) continue;
        rows.push({
          type: 'bar',
          id: bar.id,
          start: bar.start,
          end: bar.end,
          moduleId: bar.moduleId,
          motion: bar.motion,
          fromId: bar.fromId,
          toId: bar.toId,
        });
      }
    }
  }
  return rows.sort((a, b) => a.start - b.start || compareNullableId(a.id, b.id));
}

/** Generates `mcc.waferLinks` rows for ordinary equipment over `[from, to)`. */
export function generateOrdinaryWaferLinks(
  equipment: string,
  from: number,
  to: number,
  missingTimes: MissingTimesOf,
): MccWaferLinkRow[] {
  if (from >= to) return [];
  const seed = mccSeed(equipment);
  const gaps = missingTimes(from - 2 * MINUTE, to + 2 * MINUTE);
  const rows: MccWaferLinkRow[] = [];
  for (const lane of LANES) {
    const [firstSlot, lastSlot] = slotRange(from, to, lane.offsetMs);
    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const sim = simulateSlot(equipment, seed, lane, slot, false);
      if (sim.slotEnd < from || sim.slotStart >= to) continue;
      const prefix = `${equipment}:${lane.lock}:S${slot}:W`;
      for (let i = 0; i < sim.bars.length; i++) {
        const bar = sim.bars[i]!;
        if (bar.start >= to || bar.end < from) continue;
        if (suppressedByGap(gaps, bar.start, bar.end, bar.moduleId, bar.fromId, bar.toId)) continue;
        if (bar.state !== 'wafer') {
          rows.push({ barId: bar.id, state: bar.state, visitId: null });
        } else if (bar.waferIndex === ALL_WAFERS) {
          const mask = bar.excludeMask ?? 0;
          for (let w = 0; w < WAFERS_PER_LOT; w++) {
            if ((mask & (1 << w)) !== 0) continue;
            rows.push({ barId: bar.id, state: 'wafer', visitId: `${prefix}${w}` });
          }
        } else {
          rows.push({ barId: bar.id, state: 'wafer', visitId: `${prefix}${bar.waferIndex}` });
        }
      }
    }
  }
  return rows.sort((a, b) => compareCodeUnits(a.barId, b.barId) || compareCodeUnits(a.visitId ?? '', b.visitId ?? ''));
}

function toVisitRow(
  visit: SimVisit,
  period: { from: number; to: number } | null,
): MccWaferVisitRow {
  const keySeed = mccSeed(visit.visitId);
  const enteredState: MccWaferVisitState = visit.enteredUnknown
    ? 'unknown'
    : period !== null && visit.enteredAt < period.from && draw(keySeed, 11, 2) === 0
      ? 'outside'
      : 'known';
  const leftState: MccWaferVisitState = visit.stillInside
    ? 'outside'
    : visit.leftUnknown
      ? 'unknown'
      : period !== null && visit.leftAt !== null && visit.leftAt > period.to && draw(keySeed, 12, 2) === 0
        ? 'outside'
        : 'known';
  return {
    visitId: visit.visitId,
    waferName: visit.waferName,
    lotId: visit.lotId,
    enteredAt: enteredState === 'known' ? visit.enteredAt : null,
    enteredState,
    leftAt: leftState === 'known' ? visit.leftAt : null,
    leftState,
  };
}

/** Generates `mcc.waferVisits` rows for ordinary equipment over `[from, to)`. */
export function generateOrdinaryWaferVisits(
  equipment: string,
  from: number,
  to: number,
): MccWaferVisitRow[] {
  if (from >= to) return [];
  const seed = mccSeed(equipment);
  const rows: MccWaferVisitRow[] = [];
  for (const lane of LANES) {
    const [firstSlot, lastSlot] = slotRange(from, to, lane.offsetMs);
    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const sim = simulateSlot(equipment, seed, lane, slot, true);
      if (sim.slotEnd < from || sim.slotStart >= to) continue;
      for (const visit of sim.visits) {
        if (visit.enteredAt < to && (visit.leftAt ?? sim.slotEnd) >= from) {
          rows.push(toVisitRow(visit, { from, to }));
        }
      }
    }
  }
  return rows.sort((a, b) => (a.enteredAt ?? 0) - (b.enteredAt ?? 0) || compareCodeUnits(a.visitId, b.visitId));
}

const ORDINARY_VISIT_PATTERN = /^([^:]+):(LL[1-4]):S(-?\d+):W(\d+)$/;

function parseOrdinaryVisitId(
  equipment: string,
  visitId: string,
): { lane: Lane; slot: number; waferIndex: number } | null {
  const match = ORDINARY_VISIT_PATTERN.exec(visitId);
  if (!match) return null;
  const [, eq, lock, slotStr, waferStr] = match;
  if (eq !== equipment) return null;
  const lane = LANE_BY_LOCK.get(lock!);
  if (!lane) return null;
  const slot = Number(slotStr);
  const waferIndex = Number(waferStr);
  if (!Number.isSafeInteger(slot) || !Number.isInteger(waferIndex) || waferIndex < 0 || waferIndex >= WAFERS_PER_LOT) {
    return null;
  }
  return { lane, slot, waferIndex };
}

/**
 * Generates `mcc.lotVisits` for ordinary equipment: all visits of the same Lot in the same pass, not cut by the period.
 * Returns `[]` when `visitId` does not exist on `equipment` (same as hidden/unauthorized).
 */
export function generateOrdinaryLotVisits(equipment: string, visitId: string): MccWaferVisitRow[] {
  const parsed = parseOrdinaryVisitId(equipment, visitId);
  if (!parsed) return [];
  const sim = simulateSlot(equipment, mccSeed(equipment), parsed.lane, parsed.slot, true);
  const asked = sim.visits[parsed.waferIndex];
  if (!asked) return [];
  if (asked.lotId === null) return [toVisitRow(asked, null)];
  const rows = sim.visits
    .filter(v => v.lotId === asked.lotId)
    .map(v => toVisitRow(v, null));
  return rows.sort((a, b) => (a.enteredAt ?? 0) - (b.enteredAt ?? 0) || compareCodeUnits(a.visitId, b.visitId));
}

/**
 * Generates `mcc.visitMotions` for ordinary equipment:
 * - `bar` rows per found asked visit (with `visitId`); missing/other-equipment visits are silently left out.
 * - Declared holes (`type: 'unknown'`, `moduleId: null`, `visitId`) where the source cannot say where a visit was
 *   between entry and first bar, between non-meeting transfers, or between last bar and exit.
 * - Shared not-known rows (`gap`, `unlinked`) ONCE with `visitId: null` for the time spanning earliest entry/first bar
 *   to latest exit/last bar of the found visits, on Modules named in their `bar` rows (and whole equipment for `gap`).
 */
export function generateOrdinaryVisitMotions(
  equipment: string,
  visitIds: readonly string[],
  missingTimes: MissingTimesOf,
): MccVisitMotionRow[] {
  const seed = mccSeed(equipment);
  const slotCache = new Map<string, SimulatedSlot>();
  const resolved: { visit: SimVisit; sim: SimulatedSlot }[] = [];

  for (const visitId of visitIds) {
    const parsed = parseOrdinaryVisitId(equipment, visitId);
    if (!parsed) continue;
    const key = `${parsed.lane.index}:${parsed.slot}`;
    let sim = slotCache.get(key);
    if (!sim) {
      sim = simulateSlot(equipment, seed, parsed.lane, parsed.slot, true);
      slotCache.set(key, sim);
    }
    const visit = sim.visits[parsed.waferIndex];
    if (!visit) continue;
    resolved.push({ visit, sim });
  }
  if (resolved.length === 0) return [];

  const rows: MccVisitMotionRow[] = [];
  const namedModules = new Set<string>();
  let spanFrom = Infinity;
  let spanTo = -Infinity;

  for (const { visit, sim } of resolved) {
    const visitEndApprox = visit.leftAt ?? sim.slotEnd;
    const gaps = missingTimes(visit.enteredAt - 2 * MINUTE, visitEndApprox + 2 * MINUTE);
    const visitBars: SimBar[] = [];

    for (let i = 0; i < sim.bars.length; i++) {
      const bar = sim.bars[i]!;
      if (bar.state !== 'wafer') continue;
      const belongs = bar.waferIndex === ALL_WAFERS
        ? ((bar.excludeMask ?? 0) & (1 << visit.index)) === 0
        : bar.waferIndex === visit.index;
      if (!belongs) continue;
      if (suppressedByGap(gaps, bar.start, bar.end, bar.moduleId, bar.fromId, bar.toId)) continue;
      visitBars.push(bar);
      namedModules.add(bar.moduleId);
      if (bar.fromId !== null) namedModules.add(bar.fromId);
      if (bar.toId !== null) namedModules.add(bar.toId);
      rows.push({
        visitId: visit.visitId,
        type: 'bar',
        id: bar.id,
        start: bar.start,
        end: bar.end,
        moduleId: bar.moduleId,
        motion: bar.motion,
        fromId: bar.fromId,
        toId: bar.toId,
      });
    }

    if (visitBars.length === 0) continue;
    visitBars.sort((a, b) => a.start - b.start || compareCodeUnits(a.id, b.id));
    const firstBar = visitBars[0]!;
    const lastBar = visitBars[visitBars.length - 1]!;
    const vStart = !visit.enteredUnknown ? Math.min(visit.enteredAt, firstBar.start) : firstBar.start;
    const vEnd = !visit.leftUnknown && visit.leftAt !== null ? Math.max(visit.leftAt, lastBar.end) : lastBar.end;
    if (vStart < spanFrom) spanFrom = vStart;
    if (vEnd > spanTo) spanTo = vEnd;

    // Declared holes (`type: 'unknown'`, `moduleId: null`, `visitId`):
    // 1. Entry to first bar when source has no bar at entry lock before first bar.
    if (!visit.enteredUnknown && firstBar.moduleId !== sim.lane.lock && firstBar.start > visit.enteredAt) {
      rows.push({
        visitId: visit.visitId,
        type: 'unknown',
        id: null,
        start: visit.enteredAt,
        end: firstBar.start,
        moduleId: null,
        motion: null,
        fromId: null,
        toId: null,
      });
    }
    // 2. Between two consecutive linked transfers that do not meet.
    const transfers = visitBars.filter(b => b.fromId !== null && b.toId !== null);
    for (let i = 1; i < transfers.length; i++) {
      const prev = transfers[i - 1]!;
      const curr = transfers[i]!;
      if (prev.toId !== curr.fromId && curr.start > prev.end) {
        rows.push({
          visitId: visit.visitId,
          type: 'unknown',
          id: null,
          start: prev.end,
          end: curr.start,
          moduleId: null,
          motion: null,
          fromId: null,
          toId: null,
        });
      }
    }
    // 3. Last bar to exit when source has no bar at exit lock after last bar.
    if (!visit.leftUnknown && visit.leftAt !== null && lastBar.moduleId !== sim.lane.lock && visit.leftAt > lastBar.end) {
      rows.push({
        visitId: visit.visitId,
        type: 'unknown',
        id: null,
        start: lastBar.end,
        end: visit.leftAt,
        moduleId: null,
        motion: null,
        fromId: null,
        toId: null,
      });
    }
  }

  // Emit shared not-known rows (`gap`, `unlinked`) ONCE with `visitId: null`.
  if (namedModules.size > 0 && spanFrom < spanTo) {
    const gaps = missingTimes(spanFrom - 2 * MINUTE, spanTo + 2 * MINUTE);
    for (let i = 0; i < gaps.length; i++) {
      const gap = gaps[i]!;
      if (gap.start < spanTo && gap.end > spanFrom && (gap.moduleId === null || namedModules.has(gap.moduleId))) {
        rows.push({
          visitId: null,
          type: 'gap',
          id: null,
          start: gap.start,
          end: gap.end,
          moduleId: gap.moduleId,
          motion: null,
          fromId: null,
          toId: null,
        });
      }
    }

    const seenUnlinked = new Set<string>();
    for (const lane of LANES) {
      if (
        !namedModules.has(lane.lock) &&
        !namedModules.has(lane.robot) &&
        !namedModules.has(lane.pmA) &&
        !namedModules.has(lane.pmB)
      ) {
        continue;
      }
      const [firstSlot, lastSlot] = slotRange(spanFrom, spanTo, lane.offsetMs);
      for (let slot = firstSlot; slot <= lastSlot; slot++) {
        const key = `${lane.index}:${slot}`;
        let sim = slotCache.get(key);
        if (!sim) {
          sim = simulateSlot(equipment, seed, lane, slot, false);
          slotCache.set(key, sim);
        }
        if (sim.slotEnd <= spanFrom || sim.slotStart >= spanTo) continue;
        for (let i = 0; i < sim.bars.length; i++) {
          const bar = sim.bars[i]!;
          if (bar.state !== 'unknown') continue;
          if (bar.start >= spanTo || bar.end <= spanFrom) continue;
          if (seenUnlinked.has(bar.id)) continue;
          const touchesModule =
            namedModules.has(bar.moduleId) ||
            (bar.fromId !== null && namedModules.has(bar.fromId)) ||
            (bar.toId !== null && namedModules.has(bar.toId));
          if (!touchesModule) continue;
          if (suppressedByGap(gaps, bar.start, bar.end, bar.moduleId, bar.fromId, bar.toId)) continue;
          seenUnlinked.add(bar.id);
          rows.push({
            visitId: null,
            type: 'unlinked',
            id: bar.id,
            start: bar.start,
            end: bar.end,
            moduleId: bar.moduleId,
            motion: bar.motion,
            fromId: bar.fromId,
            toId: bar.toId,
          });
        }
      }
    }
  }

  return rows.sort(
    (a, b) => a.start - b.start || compareNullableId(a.id, b.id) || compareNullableId(a.visitId, b.visitId),
  );
}
