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

type StayInterval = { readonly moduleId: string; readonly from: number; readonly to: number };

type SimBar = {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly moduleId: string;
  readonly motion: string;
  readonly fromId: string | null;
  readonly toId: string | null;
  readonly state: 'wafer' | 'none' | 'unknown';
  /** Wafer indices `0..24` linked when `state === 'wafer'`; `-1` means all 25 wafers of the Lot. */
  readonly waferIndex: number;
};

type SimVisit = {
  readonly index: number;
  readonly visitId: string;
  readonly waferName: string | null;
  readonly lotId: string | null;
  readonly enteredAt: number;
  readonly leftAt: number;
  readonly enteredUnknown: boolean;
  readonly leftUnknown: boolean;
  readonly stays: readonly StayInterval[];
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

  const staysByWafer: StayInterval[][] | null = needVisits
    ? Array.from({ length: WAFERS_PER_LOT }, () => [])
    : null;
  const chamberStayFrom: Record<string, number> = {};

  type Resident = { wafer: number; stayIdx: number; readyAt: number };
  let resA: Resident | null = null;
  let resB: Resident | null = null;
  let nextLoad = 0;
  let robotFreeAt = pumpingEnd;
  let moveSeq = 0;
  let maxReturnEnd = pumpingEnd;
  const lockReturnAt = needVisits ? new Float64Array(WAFERS_PER_LOT) : null;

  const scheduleChamberMotions = (chamber: string, wafer: number, stayIdx: number, arriveAt: number): number => {
    const baseKey = wafer * 31 + stayIdx * 11;
    const procStart = arriveAt + 1_500;
    const procDur = processDuration(slotSeed, baseKey + 1);
    const procEnd = procStart + procDur;
    const procId = `${equipment}:${chamber}:Process:${slot}:${wafer}:${stayIdx}`;
    const procUnknown = draw(slotSeed, baseKey + 2, 100) < 3;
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
    const purgeUnknown = draw(slotSeed, baseKey + 3, 100) < 3;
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
      const p2Unknown = draw(slotSeed, baseKey + 4, 100) < 3;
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
    const stabUnknown = draw(slotSeed, baseKey + 5, 100) < 3;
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

    if (chosenKind === 0 && resA !== null) {
      const w = resA.wafer;
      if (staysByWafer) staysByWafer[w]!.push({ moduleId: lane.pmA, from: chamberStayFrom[lane.pmA]!, to: start });
      if (lockReturnAt) lockReturnAt[w] = end;
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.pmA, toId: lane.lock, state: 'wafer', waferIndex: w,
      });
      resA = null;
      if (end > maxReturnEnd) maxReturnEnd = end;
    } else if (chosenKind === 1 && resB !== null) {
      const w = resB.wafer;
      if (staysByWafer) staysByWafer[w]!.push({ moduleId: lane.pmB, from: chamberStayFrom[lane.pmB]!, to: start });
      if (lockReturnAt) lockReturnAt[w] = end;
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.pmB, toId: lane.lock, state: 'wafer', waferIndex: w,
      });
      resB = null;
      if (end > maxReturnEnd) maxReturnEnd = end;
    } else if (chosenKind === 2 && resA !== null) {
      const w: number = resA.wafer;
      const nextStay: number = resA.stayIdx + 1;
      if (staysByWafer) staysByWafer[w]!.push({ moduleId: lane.pmA, from: chamberStayFrom[lane.pmA]!, to: start });
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.pmA, toId: lane.pmB, state: 'wafer', waferIndex: w,
      });
      resA = null;
      chamberStayFrom[lane.pmB] = end;
      resB = { wafer: w, stayIdx: nextStay, readyAt: scheduleChamberMotions(lane.pmB, w, nextStay, end) };
    } else if (chosenKind === 3 && resB !== null) {
      const w: number = resB.wafer;
      const nextStay: number = resB.stayIdx + 1;
      if (staysByWafer) staysByWafer[w]!.push({ moduleId: lane.pmB, from: chamberStayFrom[lane.pmB]!, to: start });
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.pmB, toId: lane.pmA, state: 'wafer', waferIndex: w,
      });
      resB = null;
      chamberStayFrom[lane.pmA] = end;
      resA = { wafer: w, stayIdx: nextStay, readyAt: scheduleChamberMotions(lane.pmA, w, nextStay, end) };
    } else {
      const w = nextLoad++;
      if (staysByWafer) staysByWafer[w]!.push({ moduleId: lane.lock, from: slotStart, to: start });
      bars.push({
        id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId: lane.lock, toId: lane.pmA, state: 'wafer', waferIndex: w,
      });
      chamberStayFrom[lane.pmA] = end;
      resA = { wafer: w, stayIdx: 0, readyAt: scheduleChamberMotions(lane.pmA, w, 0, end) };
    }
  }

  const ventStart = maxReturnEnd + 2_000;
  const ventEnd = ventStart + LOCK_VENTING_MS;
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
  if (needVisits && staysByWafer && lockReturnAt) {
    // Every eleventh slot brings back the Lot of four slots before: same Lot & wafer names, new visitIds.
    const nameSlot = ((slot % 11) + 11) % 11 === 5 ? slot - 4 : slot;
    const lotHex = `LOT-${hex(mccSeed(`${equipment}|${lane.lock}|${nameSlot}`), 8)}`;
    for (let w = 0; w < WAFERS_PER_LOT; w++) {
      staysByWafer[w]!.push({ moduleId: lane.lock, from: lockReturnAt[w]!, to: ventEnd });
      const keySeed = mccSeed(`${equipment}|${lane.lock}|${slot}|${w}`);
      visits.push({
        index: w,
        visitId: `${equipment}:${lane.lock}:S${slot}:W${w}`,
        waferName: draw(keySeed, 1, 37) === 0 ? null : `WF-${hex(mccSeed(`${equipment}|${lane.lock}|${nameSlot}|${w}`), 6)}`,
        lotId: draw(keySeed, 2, 37) === 0 ? null : lotHex,
        enteredAt: slotStart,
        leftAt: ventEnd,
        enteredUnknown: draw(keySeed, 3, 29) === 0,
        leftUnknown: draw(keySeed, 4, 31) === 0,
        stays: staysByWafer[w]!,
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
          for (let w = 0; w < WAFERS_PER_LOT; w++) {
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
  const leftState: MccWaferVisitState = visit.leftUnknown
    ? 'unknown'
    : period !== null && visit.leftAt > period.to && draw(keySeed, 12, 2) === 0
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
        if (visit.enteredAt < to && visit.leftAt >= from) {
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
 * Returns `null` when `visitId` does not exist on `equipment`.
 */
export function generateOrdinaryLotVisits(equipment: string, visitId: string): MccWaferVisitRow[] | null {
  const parsed = parseOrdinaryVisitId(equipment, visitId);
  if (!parsed) return null;
  const sim = simulateSlot(equipment, mccSeed(equipment), parsed.lane, parsed.slot, true);
  const asked = sim.visits[parsed.waferIndex];
  if (!asked) return null;
  if (asked.lotId === null) return [toVisitRow(asked, null)];
  const rows = sim.visits
    .filter(v => v.lotId === asked.lotId)
    .map(v => toVisitRow(v, null));
  return rows.sort((a, b) => (a.enteredAt ?? 0) - (b.enteredAt ?? 0) || compareCodeUnits(a.visitId, b.visitId));
}

/**
 * Generates `mcc.visitMotions` for ordinary equipment: every bar of each requested visit from entry to exit,
 * plus `gap` and `unlinked` rows during its stays. Returns `null` if any `visitId` does not exist on `equipment`.
 */
export function generateOrdinaryVisitMotions(
  equipment: string,
  visitIds: readonly string[],
  missingTimes: MissingTimesOf,
): MccVisitMotionRow[] | null {
  const seed = mccSeed(equipment);
  const slotCache = new Map<string, SimulatedSlot>();
  const resolved: { visit: SimVisit; sim: SimulatedSlot }[] = [];

  for (const visitId of visitIds) {
    const parsed = parseOrdinaryVisitId(equipment, visitId);
    if (!parsed) return null;
    const key = `${parsed.lane.index}:${parsed.slot}`;
    let sim = slotCache.get(key);
    if (!sim) {
      sim = simulateSlot(equipment, seed, parsed.lane, parsed.slot, true);
      slotCache.set(key, sim);
    }
    const visit = sim.visits[parsed.waferIndex];
    if (!visit) return null;
    resolved.push({ visit, sim });
  }

  const rows: MccVisitMotionRow[] = [];
  for (const { visit, sim } of resolved) {
    const gaps = missingTimes(visit.enteredAt - 2 * MINUTE, visit.leftAt + 2 * MINUTE);
    const stays = visit.stays;
    const overlapsStay = (moduleId: string, start: number, end: number): boolean => {
      for (let i = 0; i < stays.length; i++) {
        const s = stays[i]!;
        if (s.moduleId === moduleId && start < s.to && end > s.from) return true;
      }
      return false;
    };

    for (let i = 0; i < sim.bars.length; i++) {
      const bar = sim.bars[i]!;
      if (suppressedByGap(gaps, bar.start, bar.end, bar.moduleId, bar.fromId, bar.toId)) continue;
      if (bar.state === 'wafer' && (bar.waferIndex === ALL_WAFERS || bar.waferIndex === visit.index)) {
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
      } else if (bar.state === 'unknown') {
        const touchesStay =
          overlapsStay(bar.moduleId, bar.start, bar.end) ||
          (bar.fromId !== null && overlapsStay(bar.fromId, bar.start, bar.end)) ||
          (bar.toId !== null && overlapsStay(bar.toId, bar.start, bar.end));
        if (touchesStay) {
          rows.push({
            visitId: visit.visitId,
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

    for (let i = 0; i < gaps.length; i++) {
      const gap = gaps[i]!;
      const applies = gap.moduleId === null
        ? gap.start < visit.leftAt && gap.end > visit.enteredAt
        : overlapsStay(gap.moduleId, gap.start, gap.end);
      if (applies) {
        rows.push({
          visitId: visit.visitId,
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
  }

  return rows.sort((a, b) => a.start - b.start || compareNullableId(a.id, b.id) || compareCodeUnits(a.visitId, b.visitId));
}
