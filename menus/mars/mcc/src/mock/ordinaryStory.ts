/**
 * Deterministic physical wafer story generator for ordinary MCC equipment (#4922).
 * Each Lot slot of 45 minutes on one of the 4 independent (LL, VTM, 2×PM) lanes runs 25 wafers
 * in one- or two-wafer lock cycles through 1–3 chamber stays (Process, Purge, Stabilize).
 * Every bar knows its wafer link when created, and every timing/route draw uses absolute slot numbers
 * so any window read alone produces the exact same bars, links, and visits as inside a longer period.
 */
import {
  MCC_CHUNK_MAX_MINUTES,
  type MccBarRow,
  type MccVisitMotionRow,
  type MccWaferLinkRow,
  type MccWaferVisitRow,
} from '../endpoints';
import { mccSeed } from './version';
import {
  allMccObservations, compareBars, compareVisits, indexVisitBars, publishLinks, publishLot, publishVisit, publishVisitMotions, visibleMotion,
  type MccObservationAccess, type MotionObservation, type VisitObservation,
} from './observations';

const MINUTE = 60_000;
/** Fixed non-overlapping Lot slot duration per lane (45 min). Even a slow-Purge Lot finishes with >5 min margin. */
export const ORDINARY_LOT_SLOT_MS = 45 * MINUTE;
const WAFERS_PER_LOT = 25;
const LANE_STAGGER_MS = 11 * MINUTE;
const CYCLE_START_SPACING_MS = 185_000;
const LOCK_PUMPING_MS = 17_000;
const LOCK_VENTING_MS = 16_000;
// The fixture ends with one wafer still in LL1. No later Lot or Motion is observed.
export const ORDINARY_OBSERVED_THROUGH = Date.UTC(2026, 8, 26, 9);
const OBSERVATION_START = -62_135_596_800_000; // 0001-01-01, the first calendar year the source can address.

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

type PhysicalBar = MccBarRow & { readonly type: 'bar'; readonly id: string; readonly moduleId: string; readonly motion: string };
type Membership = { readonly waferIndex: number; readonly waferCount: number; readonly masked: boolean };

type SimVisit = {
  readonly visitId: string;
  readonly waferName: string | null;
  readonly lotId: string | null;
  readonly enteredAt: number;
  /** `null` when the wafer is still inside at the end of the data (`leftState: 'outside'`). */
  readonly leftAt: number | null;
  readonly enteredUnknown: boolean;
  readonly leftUnknown: boolean;
};

type SimulatedSlot = {
  readonly slot: number;
  readonly slotStart: number;
  readonly slotEnd: number;
  readonly bars: readonly PhysicalBar[];
  readonly memberships: readonly Membership[];
  readonly visits: readonly SimVisit[];
};

const NO_WAFER = -1;
// Adjacent summary/bar chunks overlap in their Lot slots. Keep only raw, public synthetic facts.
const recentBarSlots = new Map<string, SimulatedSlot>();
const RECENT_BAR_SLOTS = 16;

function draw(seed: number, n: number, modulus: number): number {
  let hash = Math.imul(n + 0x9e3779b9, 0x85ebca6b) ^ seed;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) % modulus;
}

function hex(seed: number, width: number): string {
  return (seed >>> 0).toString(16).padStart(width, '0').toUpperCase();
}

function processDuration(seed: number, key: number): number {
  return 17_000 + draw(seed, key, 9_001);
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
  needMemberships: boolean,
): SimulatedSlot {
  const slotStart = slot * ORDINARY_LOT_SLOT_MS + lane.offsetMs;
  const slotSeed = seed ^ Math.imul(slot + 17, 0x27d4eb2d) ^ Math.imul(lane.index + 1, 0x165667b1);
  const slowLot = ((slot % 5) + 5) % 5 === 2;
  const maskCycle = ((slot % 9) + 9) % 9;
  const entryHole = maskCycle === 3;
  const exitHole = maskCycle === 4;
  const transferHole = maskCycle === 5;
  const finalLockLot = lane.index === 0 && slotStart + ORDINARY_LOT_SLOT_MS === ORDINARY_OBSERVED_THROUGH;
  const nameSlot = ((slot % 11) + 11) % 11 === 5 ? slot - 4 : slot;
  const lotId = needVisits ? `LOT-${hex(mccSeed(`${equipment}|${lane.lock}|${nameSlot}`), 8)}` : null;
  const bars: PhysicalBar[] = [];
  const memberships: Membership[] = [];
  const record = (bar: PhysicalBar, waferIndex: number, masked = false, waferCount = 1) => {
    bars.push(bar);
    if (needMemberships) memberships.push({ waferIndex, masked, waferCount });
  };
  const visits: SimVisit[] = [];
  let moveSeq = 0;
  let lockFreeAt = slotStart;

  const stayCount = (wafer: number) => {
    const route = draw(slotSeed, wafer * 7 + 1, 25);
    return route < 3 ? 1 : route < 5 ? 3 : 2;
  };
  const scheduleChamber = (chamber: string, wafer: number, stay: number, arrival: number): number => {
    const key = wafer * 31 + stay * 11;
    const procStart = arrival + 1_500;
    const procEnd = procStart + processDuration(slotSeed, key + 1);
    record({
      type: 'bar', id: `${equipment}:${chamber}:Process:${slot}:${wafer}:${stay}`,
      start: procStart, end: procEnd, moduleId: chamber, motion: 'Process', fromId: null, toId: null,
    }, wafer, needMemberships && draw(slotSeed, key + 2, 100) < 2);

    const purgeStart = procEnd + 1_500;
    const purgeMs = (slowLot && stay === 1 ? 6_000 : 2_000) + draw(slotSeed, 30_000 + key, 2_001);
    let purgeEnd = purgeStart + purgeMs;
    record({
      type: 'bar', id: `${equipment}:${chamber}:Purge:${slot}:${wafer}:${stay}:0`,
      start: purgeStart, end: purgeEnd, moduleId: chamber, motion: 'Purge', fromId: null, toId: null,
    }, wafer, needMemberships && draw(slotSeed, key + 3, 100) < 2);
    if (stay === 0 && draw(slotSeed, wafer * 7 + 2, 8) === 0) {
      const start = purgeEnd + 1_500;
      purgeEnd = start + 2_000 + draw(slotSeed, 31_000 + key, 2_001);
      record({
        type: 'bar', id: `${equipment}:${chamber}:Purge:${slot}:${wafer}:${stay}:1`,
        start, end: purgeEnd, moduleId: chamber, motion: 'Purge', fromId: null, toId: null,
      }, wafer, needMemberships && draw(slotSeed, key + 4, 100) < 2);
    }
    const stabStart = purgeEnd + 1_500;
    const stabEnd = stabStart + 2_000;
    record({
      type: 'bar', id: `${equipment}:${chamber}:Stabilize:${slot}:${wafer}:${stay}`,
      start: stabStart, end: stabEnd, moduleId: chamber, motion: 'Stabilize', fromId: null, toId: null,
    }, wafer, needMemberships && draw(slotSeed, key + 5, 100) < 2);
    return stabEnd + 1_000;
  };

  type Resident = { wafer: number; remaining: number; stay: number; readyAt: number };
  for (let first = 0; first < WAFERS_PER_LOT; first += 2) {
    const count = Math.min(2, WAFERS_PER_LOT - first);
    const finalCycle = finalLockLot && first === WAFERS_PER_LOT - 1;
    const planned = finalCycle ? ORDINARY_OBSERVED_THROUGH - 140_000 : slotStart + (first / 2) * CYCLE_START_SPACING_MS;
    const enteredAt = Math.max(planned, lockFreeAt);
    const pumpingEnd = enteredAt + LOCK_PUMPING_MS;
    const longerWait = draw(slotSeed, 32_000 + first, 23) === 0;
    const loadAt = pumpingEnd + (longerWait ? 55_000 + draw(slotSeed, 33_000 + first, 15_001) : 1_500);
    const firstRoute = transferHole && first === 0 ? 2 : stayCount(first);
    const secondRoute = count === 2 ? stayCount(first + 1) : 0;
    // Pair a three-stay route with a short route to limit the other wafer's wait for Vent.
    const firstStays = secondRoute === 3 && firstRoute !== 3 && !(transferHole && first === 0) ? 1 : firstRoute;
    const secondStays = firstRoute === 3 ? 1 : secondRoute;
    record({
      type: 'bar', id: `${equipment}:${lane.lock}:Pumping:${slot}:${first}`,
      start: enteredAt, end: pumpingEnd, moduleId: lane.lock, motion: 'Pumping', fromId: null, toId: null,
    }, first, entryHole && first === 0, count);

    let next = first;
    let robotFreeAt = pumpingEnd;
    let a: Resident | null = null;
    let b: Resident | null = null;
    while (next < first + count || a || b) {
      const aReady: number = a && (a.remaining === 0 || b === null) ? a.readyAt : Infinity;
      const bReady: number = b && (b.remaining === 0 || a === null) ? b.readyAt : Infinity;
      // A wafer in B that still needs A takes precedence over a fresh load into A.
      const mayLoad: number = next < first + count && a === null && (!b || b.remaining === 0) ? loadAt : Infinity;
      const ready = Math.min(aReady, bReady, mayLoad);
      if (!Number.isFinite(ready)) throw new Error('MCC ordinary fixture has no legal transfer');
      const seq = moveSeq++;
      const start = Math.max(ready, robotFreeAt + 4_000 + draw(slotSeed, 10_000 + seq * 2 + 1, 501));
      const end = start + 4_000 + draw(slotSeed, 10_000 + seq * 2, 1_201);
      let wafer: number, fromId: string, toId: string;
      if (a && aReady === ready) {
        const resident: Resident = a;
        wafer = resident.wafer;
        fromId = lane.pmA;
        toId = resident.remaining === 0 ? lane.lock : lane.pmB;
        a = null;
        if (toId === lane.pmB) {
          const stay = resident.stay + 1;
          b = { wafer, stay, remaining: resident.remaining - 1, readyAt: scheduleChamber(lane.pmB, wafer, stay, end) };
        }
      } else if (b && bReady === ready) {
        const resident: Resident = b;
        wafer = resident.wafer;
        fromId = lane.pmB;
        toId = resident.remaining === 0 ? lane.lock : lane.pmA;
        b = null;
        if (toId === lane.pmA) {
          const stay = resident.stay + 1;
          a = { wafer, stay, remaining: resident.remaining - 1, readyAt: scheduleChamber(lane.pmA, wafer, stay, end) };
        }
      } else {
        wafer = next++;
        fromId = lane.lock;
        toId = lane.pmA;
        a = { wafer, stay: 0, remaining: (wafer === first ? firstStays : secondStays) - 1, readyAt: scheduleChamber(lane.pmA, wafer, 0, end) };
      }
      record({
        type: 'bar', id: `${equipment}:${lane.robot}:Get:${slot}:${seq}`,
        start, end, moduleId: lane.robot, motion: 'Get', fromId, toId,
      }, wafer, needMemberships && ((entryHole && wafer === 0 && fromId === lane.lock) ||
          (exitHole && wafer === 1 && toId === lane.lock) ||
          (transferHole && wafer === 0 && fromId === lane.pmA && toId === lane.pmB) ||
          draw(slotSeed, 20_000 + seq, 200) < 3));
      robotFreeAt = end;
    }

    const ventStart = robotFreeAt + 2_000;
    const ventEnd = ventStart + LOCK_VENTING_MS;
    lockFreeAt = ventEnd + 1_000;
    record({
      type: 'bar', id: `${equipment}:${lane.lock}:Vent:${slot}:${first}`,
      start: ventStart, end: ventEnd, moduleId: lane.lock, motion: 'Vent', fromId: null, toId: null,
    }, first, exitHole && first === 0, count);

    if (first === WAFERS_PER_LOT - 1) {
      // The chamber is empty during the last Vent.
      record({
        type: 'bar', id: `${equipment}:${lane.pmA}:Purge:${slot}:clean`,
        start: ventStart + 5_000, end: ventStart + 7_500, moduleId: lane.pmA, motion: 'Purge',
        fromId: null, toId: null,
      }, NO_WAFER);
    }
    if (!needVisits) continue;
    for (let w = first; w < first + count; w++) {
      const keySeed = mccSeed(`${equipment}|${lane.lock}|${slot}|${w}`);
      visits.push({
        visitId: ordinaryVisitId(equipment, lane, slot, w),
        waferName: draw(keySeed, 1, 37) === 0 ? null : `WF-${hex(mccSeed(`${equipment}|${lane.lock}|${nameSlot}|${w}`), 6)}`,
        lotId: draw(keySeed, 2, 37) === 0 ? null : lotId,
        enteredAt,
        leftAt: finalCycle ? null : ventEnd,
        enteredUnknown: !(entryHole && w === 0) && draw(keySeed, 3, 29) === 0,
        leftUnknown: !(exitHole && w === 1) && draw(keySeed, 4, 31) === 0,
      });
    }
  }
  const slotEnd = finalLockLot ? Math.max(ORDINARY_OBSERVED_THROUGH, lockFreeAt) : lockFreeAt;
  return { slot, slotStart, slotEnd, bars, memberships, visits };
}

function ordinaryVisitId(equipment: string, lane: Lane, slot: number, wafer: number): string {
  return `${equipment}:${lane.lock}:S${slot}:W${wafer}`;
}

function readBarSlot(equipment: string, seed: number, lane: Lane, slot: number): SimulatedSlot {
  const key = `${equipment}:${lane.lock}:${slot}`;
  const cached = recentBarSlots.get(key);
  if (cached) return cached;
  const sim = simulateSlot(equipment, seed, lane, slot, false, false);
  if (recentBarSlots.size === RECENT_BAR_SLOTS) {
    const oldest = recentBarSlots.keys().next().value!;
    recentBarSlots.delete(oldest);
  }
  recentBarSlots.set(key, sim);
  return sim;
}

function usesBarSlotCache(from: number, to: number): boolean {
  return to - from <= MCC_CHUNK_MAX_MINUTES * MINUTE;
}

function* slotsTouching(equipment: string, from: number, to: number, needVisits: boolean, needMemberships: boolean, modules?: ReadonlySet<string>) {
  const start = Math.max(from, OBSERVATION_START);
  const end = Math.min(to, ORDINARY_OBSERVED_THROUGH);
  if (start >= end) return;
  const seed = mccSeed(equipment);
  const reuseBarSlots = !needVisits && !needMemberships && usesBarSlotCache(from, to);
  for (const lane of LANES) {
    if (modules && ![lane.lock, lane.robot, lane.pmA, lane.pmB].some(id => modules.has(id))) continue;
    const first = Math.floor((start - lane.offsetMs) / ORDINARY_LOT_SLOT_MS) - 1;
    const last = Math.floor((end - 1 - lane.offsetMs) / ORDINARY_LOT_SLOT_MS);
    for (let slot = first; slot <= last; slot++) {
      const sim = reuseBarSlots ? readBarSlot(equipment, seed, lane, slot) : simulateSlot(equipment, seed, lane, slot, needVisits, needMemberships);
      if (sim.slotEnd >= start && sim.slotStart < end) yield { lane, sim };
    }
  }
}

/** Complete, unmasked Lots starting in the requested period, for property checks. */
export function* completeOrdinaryLots(equipment: string, from: number, to: number) {
  for (const { lane, sim } of slotsTouching(equipment, from, to, true, true)) {
    if (sim.slotStart >= from) {
      const bars = sim.bars.map((bar, i) => ({ ...bar, ...sim.memberships[i]! }));
      yield { ...sim, bars, lock: lane.lock };
    }
  }
}

function isObserved(bar: PhysicalBar, from: number, to: number, gaps: readonly OrdinaryGap[]): boolean {
  return bar.start < to && bar.end >= from && bar.end <= ORDINARY_OBSERVED_THROUGH &&
    !suppressedByGap(gaps, bar.start, bar.end, bar.moduleId, bar.fromId, bar.toId);
}

function slotMotion(equipment: string, lane: Lane, slot: number, bar: PhysicalBar, membership: Membership): MotionObservation {
  const visitId = (w: number) => ordinaryVisitId(equipment, lane, slot, w);
  const { waferIndex, waferCount, masked } = membership;
  const visitIds = masked ? null : waferIndex === NO_WAFER ? [] :
    waferCount === 2 ? [visitId(waferIndex), visitId(waferIndex + 1)] : [visitId(waferIndex)];
  return { bar, visitIds };
}

function* slotFacts(
  equipment: string, lane: Lane, sim: SimulatedSlot, from: number, to: number, gaps: readonly OrdinaryGap[],
  access: MccObservationAccess, sharedOnly = false,
): Iterable<MotionObservation> {
  for (let i = 0; i < sim.bars.length; i++) {
    const membership = sim.memberships[i]!;
    if (sharedOnly && !membership.masked && access === allMccObservations) continue;
    const bar = sim.bars[i]!;
    if (!isObserved(bar, from, to, gaps)) continue;
    const fact = slotMotion(equipment, lane, sim.slot, bar, membership);
    if (!access.bar(fact.bar)) continue;
    const visible = visibleMotion(fact, access);
    if (!sharedOnly || visible.visitIds === null) yield visible;
  }
}

function* gapsTouching(from: number, to: number, missingTimes: MissingTimesOf): Iterable<MccBarRow> {
  if (from >= to) return;
  for (const gap of missingTimes(from, to)) {
    yield { ...gap, type: 'gap', id: null, motion: null, fromId: null, toId: null };
  }
}

function* ordinaryFacts(
  equipment: string, from: number, to: number, missingTimes: MissingTimesOf, access: MccObservationAccess,
  modules?: ReadonlySet<string>,
): Iterable<MotionObservation> {
  if (from >= to || from >= ORDINARY_OBSERVED_THROUGH || to <= OBSERVATION_START) return;
  const start = Math.max(from, OBSERVATION_START);
  const end = Math.min(to, ORDINARY_OBSERVED_THROUGH);
  const gaps = missingTimes(start - 2 * MINUTE, end + 2 * MINUTE);
  for (const bar of gapsTouching(start, end, missingTimes)) {
    if (access.bar(bar)) yield { bar, visitIds: null };
  }
  for (const { lane, sim } of slotsTouching(equipment, from, to, false, true, modules)) {
    yield* slotFacts(equipment, lane, sim, from, to, gaps, access, modules !== undefined);
  }
}

export function generateOrdinaryBars(
  equipment: string, from: number, to: number, missingTimes: MissingTimesOf, access = allMccObservations,
): MccBarRow[] {
  const start = Math.max(from, OBSERVATION_START);
  const end = Math.min(to, ORDINARY_OBSERVED_THROUGH);
  if (start >= end) return [];
  const rows = [...gapsTouching(start, end, missingTimes)].filter(access.bar);
  const gaps = missingTimes(start - 2 * MINUTE, end + 2 * MINUTE);
  const cached = usesBarSlotCache(from, to);
  for (const { sim } of slotsTouching(equipment, from, to, false, false)) {
    for (const bar of sim.bars) {
      if (!isObserved(bar, from, to, gaps)) continue;
      const row = cached ? { ...bar } : bar;
      if (access === allMccObservations || access.bar(row)) rows.push(row);
    }
  }
  return rows.sort(compareBars);
}

export function generateOrdinaryWaferLinks(
  equipment: string, from: number, to: number, missingTimes: MissingTimesOf, access = allMccObservations,
): MccWaferLinkRow[] {
  return publishLinks(ordinaryFacts(equipment, from, to, missingTimes, access));
}

function visitRow(visit: SimVisit, access: MccObservationAccess): MccWaferVisitRow {
  return publishVisit(visit, access, ORDINARY_OBSERVED_THROUGH);
}

export function generateOrdinaryWaferVisits(
  equipment: string, from: number, to: number, missingTimes: MissingTimesOf, access = allMccObservations,
): MccWaferVisitRow[] {
  const rows: MccWaferVisitRow[] = [];
  const links = access === allMccObservations ? null : new Set(
    generateOrdinaryWaferLinks(equipment, from, to, missingTimes, access).map(link => link.visitId),
  );
  for (const { sim } of slotsTouching(equipment, from, to, true, false)) {
    for (const visit of sim.visits) {
      if (!access.visit(visit.visitId)) continue;
      if (!access.boundary(visit.visitId, 'entry') || !access.boundary(visit.visitId, 'exit')) {
        if (links?.has(visit.visitId)) rows.push(visitRow(visit, access));
      } else if (visit.enteredAt < to && (visit.leftAt ?? ORDINARY_OBSERVED_THROUGH) >= from) {
        rows.push(visitRow(visit, access));
      }
    }
  }
  return rows.sort(compareVisits);
}

const ORDINARY_VISIT_PATTERN = /^([^:]+):(LL[1-4]):S(-?\d+):W(\d+)$/;

function parseOrdinaryVisitId(equipment: string, visitId: string) {
  const match = ORDINARY_VISIT_PATTERN.exec(visitId);
  if (!match || match[1] !== equipment) return null;
  const lane = LANE_BY_LOCK.get(match[2]!)!;
  const slot = Number(match[3]);
  const wafer = Number(match[4]);
  const entered = slot * ORDINARY_LOT_SLOT_MS + lane.offsetMs;
  if (!Number.isSafeInteger(slot) || wafer >= WAFERS_PER_LOT ||
      entered < OBSERVATION_START - ORDINARY_LOT_SLOT_MS || entered >= ORDINARY_OBSERVED_THROUGH ||
      ordinaryVisitId(equipment, lane, slot, wafer) !== visitId) return null;
  return { lane, slot, wafer };
}

export function generateOrdinaryLotVisits(
  equipment: string, visitId: string, access = allMccObservations,
): MccWaferVisitRow[] {
  const parsed = parseOrdinaryVisitId(equipment, visitId);
  if (!parsed || !access.visit(visitId)) return [];
  const sim = simulateSlot(equipment, mccSeed(equipment), parsed.lane, parsed.slot, true, false);
  // A wafer that enters after the end of observation has no recorded visit yet.
  const recorded = sim.visits.filter(visit => visit.enteredAt < ORDINARY_OBSERVED_THROUGH && access.visit(visit.visitId));
  return publishLot(recorded.map(visit => visitRow(visit, access)), visitId);
}

export function generateOrdinaryVisitMotions(
  equipment: string, visitIds: readonly string[], missingTimes: MissingTimesOf, access = allMccObservations,
): MccVisitMotionRow[] {
  const seed = mccSeed(equipment);
  const visits: VisitObservation[] = [];
  const slots = new Map<string, { sim: SimulatedSlot; bars: Map<string, MccBarRow[]> }>();
  for (const id of visitIds) {
    const parsed = parseOrdinaryVisitId(equipment, id);
    if (!parsed || !access.visit(id)) continue;
    const { lane, slot, wafer } = parsed;
    const key = `${lane.lock}:${slot}`;
    let observed = slots.get(key);
    if (!observed) {
      const sim = simulateSlot(equipment, seed, lane, slot, true, true);
      const gaps = missingTimes(sim.slotStart - 2 * MINUTE, sim.slotEnd + 2 * MINUTE);
      const bars = indexVisitBars(slotFacts(equipment, lane, sim, sim.slotStart, sim.slotEnd, gaps, access));
      observed = { sim, bars };
      slots.set(key, observed);
    }
    visits.push({ row: visitRow(observed.sim.visits[wafer]!, access), lock: lane.lock, bars: observed.bars.get(id) ?? [] });
  }
  return publishVisitMotions(visits, (from, to, modules) => ordinaryFacts(equipment, from, to, missingTimes, access, modules));
}
