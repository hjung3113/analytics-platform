import { wallClockEpochMs } from '@ap/contracts';
import { MockRequestError, defineMockEndpoint, type AnyMockEndpoint } from '@ap/mock-server';
import { mcc, type MccBarRow, type MccSummaryRow, type MccWaferLinkRow, type MccWaferVisitRow } from '../endpoints';
import { summarizeMccBars, type MockModule } from './summary';
import { baseChunkVersion, mccSeed } from './version';
import { generateMccWaferLinks, generateMccWaferVisits, type MccWaferSource } from './wafers';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const makeModules = (type: string, count: number): MockModule[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${type}${i + 1}`, name: `${type}${i + 1}`, type }));
const locks = makeModules('LL', 4);
const robots = makeModules('VTM', 4);
const chambers = makeModules('PM', 8);
/** Module order of every synthetic equipment: LL, VTM, PM. */
export const mccSyntheticModules: ReadonlyMap<string, MockModule> = new Map(
  [...locks, ...robots, ...chambers].map(module => [module.id, module]),
);
/** The one equipment that keeps a dense day for measuring. Every other equipment shows one transfer at a time per robot. */
export const MCC_MEASURING_EQUIPMENT = 'PHOTO0108';

type Gap = { start: number; end: number; moduleId: string | null };
function missingTimes(from: number, to: number): Gap[] {
  const gaps: Gap[] = [];
  for (let day = Math.floor(from / DAY) * DAY; day < to; day += DAY) {
    const plant = day + 444 * MINUTE;
    const chamber = day + 60 * MINUTE;
    if (plant < to && plant + 12 * MINUTE >= from) gaps.push({ moduleId: null, start: plant, end: plant + 12 * MINUTE });
    if (chamber < to && chamber + 6 * MINUTE >= from) gaps.push({ moduleId: 'PM5', start: chamber, end: chamber + 6 * MINUTE });
  }
  return gaps;
}

/** Lock cycle: Pumping for the first 22 s, then Vent from 158 s. Its robot serves the lock in between. */
const LOCK_CYCLE = 205_000;
const LOCK_PUMPING = 22_000;
const LOCK_VENT = 158_000;
const LOCK_VENTING = 30_000;

type AddBar = (
  moduleId: string, motion: string, cycle: number, start: number, duration: number, fromId?: string | null, toId?: string | null,
) => void;
type ChamberCycle = { chamber: MockModule; cycleMs: number; offset: number };

/** Process length of one chamber cycle, 20 to 34 s. */
function processDuration(seed: number, cycle: number): number {
  return 20_000 + (((cycle * 317 + seed) % 14_000 + 14_000) % 14_000);
}

/** Draw from absolute numbers only, so a window read alone takes the same draws as inside a longer period. */
function draw(seed: number, n: number, modulus: number): number {
  let hash = Math.imul(n + 0x9e3779b9, 0x85ebca6b) ^ seed;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) % modulus;
}

/** Transfer start that lands a wafer at the first Process start of the chamber no earlier than `earliest + duration`. */
function deliveryStart(chamber: ChamberCycle, earliest: number, duration: number): number {
  const cycle = Math.ceil((earliest + duration - chamber.offset) / chamber.cycleMs);
  return cycle * chamber.cycleMs + chamber.offset - duration;
}

/** First time the chamber's Stabilize ends at or after `earliest`: a finished wafer is ready to leave. */
function returnStart(seed: number, chamber: ChamberCycle, earliest: number): number {
  let cycle = Math.floor((earliest - chamber.offset - 43_000) / chamber.cycleMs);
  let ready = cycle * chamber.cycleMs + chamber.offset + processDuration(seed, cycle) + 9_000;
  while (ready < earliest) {
    cycle += 1;
    ready = cycle * chamber.cycleMs + chamber.offset + processDuration(seed, cycle) + 9_000;
  }
  return ready;
}

/**
 * Measuring equipment: both blades of a robot take a wafer in one move, so two Get bars of one row overlap.
 * A pair every `2 × transferCycle` keeps 300 to 400 thousand bars a day on the eight routes of each robot.
 */
function addDenseTransfers(seed: number, from: number, to: number, add: AddBar): void {
  const pairCycle = 2 * (1_050 + seed % 560);
  for (const [index, robot] of robots.entries()) {
    const offset = index * 157;
    for (let cycle = Math.floor((from - offset) / pairCycle) - 1; cycle * pairCycle + offset < to; cycle++) {
      const start = cycle * pairCycle + offset;
      const stagger = ((cycle * 127 + seed) % 149 + 149) % 149;
      for (let blade = 0; blade < 2; blade++) {
        const load = (((cycle * 2 + blade) % 8) + 8) % 8;
        const chamber = chambers[(index * 2 + Math.floor(load / 2)) % chambers.length]!;
        const lock = locks[index]!;
        add(robot.id, 'Get', cycle * 2 + blade, start + stagger + blade * 120, 400 + stagger - blade * 100,
          load % 2 ? chamber.id : lock.id, load % 2 ? lock.id : chamber.id);
      }
    }
  }
}

/**
 * Ordinary equipment: between a lock's Pumping and Vent its robot serves the lock one transfer at a time.
 * A delivery lands a wafer at a Process start of one of the two served chambers; a return leaves when a Stabilize ends.
 * The robot takes the earliest of those four times. Transfers take 6 to 14 s and pause at least 5 s,
 * so at 20 minutes single bars and the gaps between them show.
 */
function addWindowTransfers(seed: number, from: number, to: number, cycles: readonly ChamberCycle[], add: AddBar): void {
  for (const [index, robot] of robots.entries()) {
    const lock = locks[index]!;
    const served = [cycles[index * 2]!, cycles[index * 2 + 1]!];
    const offset = index * 51_000;
    for (let cycle = Math.floor((from - offset - LOCK_VENT) / LOCK_CYCLE); cycle * LOCK_CYCLE + offset + LOCK_PUMPING < to; cycle++) {
      const opens = cycle * LOCK_CYCLE + offset + LOCK_PUMPING;
      const closes = cycle * LOCK_CYCLE + offset + LOCK_VENT;
      let free = opens;
      for (let step = 0; step < 32; step++) {
        const id = cycle * 32 + step;
        const duration = 6_000 + draw(seed, id * 2, 9_000);
        const earliest = free + 5_000 + draw(seed, id * 2 + 1, 11_000);
        let chosen: { start: number; chamber: ChamberCycle; toChamber: boolean } | null = null;
        for (const chamber of served) {
          const delivery = deliveryStart(chamber, earliest, duration);
          const retrieval = returnStart(seed, chamber, earliest);
          if (chosen === null || delivery < chosen.start) chosen = { start: delivery, chamber, toChamber: true };
          if (retrieval < chosen.start) chosen = { start: retrieval, chamber, toChamber: false };
        }
        if (chosen === null || chosen.start + duration > closes) break;
        add(robot.id, 'Get', id, chosen.start, duration,
          chosen.toChamber ? lock.id : chosen.chamber.chamber.id, chosen.toChamber ? chosen.chamber.chamber.id : lock.id);
        free = chosen.start + duration;
      }
    }
  }
}

/** Visits only cycles that can touch this window, using absolute cycle numbers for identity and jitter. */
export function generateMccBars(equipment: string, from: number, to: number): MccBarRow[] {
  if (from >= to) return [];
  const seed = mccSeed(equipment);
  const gaps = missingTimes(from - 2 * MINUTE, to + 2 * MINUTE);
  const rows: MccBarRow[] = gaps.filter(gap => gap.start < to && gap.end >= from).map(gap => ({
    ...gap, type: 'gap', id: null, motion: null, fromId: null, toId: null,
  }));
  const add: AddBar = (moduleId, motion, cycle, start, duration, fromId = null, toId = null) => {
    const end = start + duration;
    if (start >= to || end < from || gaps.some(gap =>
      (gap.moduleId === null || gap.moduleId === moduleId || gap.moduleId === fromId || gap.moduleId === toId) && start < gap.end && end > gap.start)) return;
    rows.push({ type: 'bar', id: `${equipment}:${moduleId}:${motion}:${cycle}`, start, end, moduleId, motion, fromId, toId });
  };
  for (const [index, lock] of locks.entries()) {
    const offset = index * 51_000;
    for (let cycle = Math.floor((from - offset) / LOCK_CYCLE) - 1; cycle * LOCK_CYCLE + offset < to; cycle++) {
      const start = cycle * LOCK_CYCLE + offset;
      add(lock.id, 'Pumping', cycle, start, LOCK_PUMPING);
      add(lock.id, 'Vent', cycle, start + LOCK_VENT, LOCK_VENTING);
    }
  }
  const cycles: ChamberCycle[] = chambers.map((chamber, index) => ({
    chamber, cycleMs: 55_000 + (seed + index * 211) % 12_000, offset: index * 6_500,
  }));
  for (const { chamber, cycleMs, offset } of cycles) {
    for (let cycle = Math.floor((from - offset) / cycleMs) - 1; cycle * cycleMs + offset < to; cycle++) {
      const start = cycle * cycleMs + offset;
      const duration = processDuration(seed, cycle);
      add(chamber.id, 'Process', cycle, start, duration);
      add(chamber.id, 'Purge', cycle, start + duration + 2_500, 2_500);
      add(chamber.id, 'Stabilize', cycle, start + duration + 7_000, 2_000);
    }
  }
  if (equipment === MCC_MEASURING_EQUIPMENT) addDenseTransfers(seed, from, to, add);
  else addWindowTransfers(seed, from, to, cycles, add);
  return rows.sort((a, b) => a.start - b.start || ((a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0));
}

export { generateMccWaferLinks, generateMccWaferVisits, type MccWaferSource } from './wafers';

export const mccWaferSource: MccWaferSource = {
  generateBars: generateMccBars,
  lockCycleMs: LOCK_CYCLE,
  usesPool: equipment => equipment === MCC_MEASURING_EQUIPMENT,
};

export const mccMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(mcc.summary, {
    handle: ({ equipment, context }): readonly MccSummaryRow[] => {
      const target = equipment[0];
      if (!target || !context.from || !context.to) return [];
      return summarizeMccBars(target.equipmentId, context.from, context.to, baseChunkVersion, generateMccBars, mccSyntheticModules);
    },
    source: 'synthetic.mcc',
  }),
  defineMockEndpoint(mcc.bars, {
    handle: ({ equipment, params }): readonly MccBarRow[] => {
      const target = equipment[0];
      if (!target) return [];
      if (params.version !== baseChunkVersion(target.equipmentId, params.from, params.to)) {
        throw new MockRequestError('chunk_version_changed');
      }
      const from = wallClockEpochMs(params.from), to = wallClockEpochMs(params.to);
      if (from === null || to === null || from >= to) {
        throw new MockRequestError('chunk params from and to must be calendar times YYYY-MM-DDTHH:mm:ss');
      }
      return generateMccBars(target.equipmentId, from, to);
    },
    source: 'synthetic.mcc',
  }),
  defineMockEndpoint(mcc.waferLinks, {
    handle: ({ equipment, params }): readonly MccWaferLinkRow[] => {
      const target = equipment[0];
      if (!target) return [];
      if (params.version !== baseChunkVersion(target.equipmentId, params.from, params.to)) {
        throw new MockRequestError('chunk_version_changed');
      }
      const from = wallClockEpochMs(params.from), to = wallClockEpochMs(params.to);
      if (from === null || to === null || from >= to) {
        throw new MockRequestError('chunk params from and to must be calendar times YYYY-MM-DDTHH:mm:ss');
      }
      return generateMccWaferLinks(target.equipmentId, from, to, mccWaferSource);
    },
    source: 'synthetic.mcc',
  }),
  defineMockEndpoint(mcc.waferVisits, {
    handle: ({ equipment, context }): readonly MccWaferVisitRow[] => {
      const target = equipment[0];
      if (!target || !context.from || !context.to) return [];
      const from = wallClockEpochMs(context.from), to = wallClockEpochMs(context.to);
      if (from === null || to === null || from >= to) return [];
      return generateMccWaferVisits(target.equipmentId, from, to, mccWaferSource);
    },
    source: 'synthetic.mcc',
  }),
];
