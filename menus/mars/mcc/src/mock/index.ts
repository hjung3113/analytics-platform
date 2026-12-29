import { wallClockEpochMs } from '@ap/contracts';
import { MockRequestError, defineMockEndpoint, type AnyMockEndpoint } from '@ap/mock-server';
import {
  mcc,
  mccVisitIdsProblem,
  type MccBarRow,
  type MccSummaryRow,
  type MccVisitMotionRow,
  type MccWaferLinkRow,
  type MccWaferVisitRow,
} from '../endpoints';
import {
  generateOrdinaryBars,
  generateOrdinaryLotVisits,
  generateOrdinaryVisitMotions,
  generateOrdinaryWaferLinks,
  generateOrdinaryWaferVisits,
} from './ordinaryStory';
import { summarizeMccBars, type MockModule } from './summary';
import { allMccObservations, type MccObservationAccess } from './observations';
import { baseChunkVersion, mccSeed } from './version';
import {
  generatePoolLotVisits,
  generatePoolVisitMotions,
  generatePoolWaferLinks,
  generatePoolWaferVisits,
  type MccWaferSource,
} from './wafers';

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

/** Measuring equipment lock cycle: Pumping for 22 s, then Vent from 158 s. */
const LOCK_CYCLE = 205_000;
const LOCK_PUMPING = 22_000;
const LOCK_VENT = 158_000;
const LOCK_VENTING = 30_000;

type AddBar = (
  moduleId: string, motion: string, cycle: number, start: number, duration: number, fromId?: string | null, toId?: string | null,
) => void;
type ChamberCycle = { chamber: MockModule; cycleMs: number; offset: number };

/** Process length of one measuring-equipment chamber cycle, 20 to 34 s. */
function processDuration(seed: number, cycle: number): number {
  return 20_000 + (((cycle * 317 + seed) % 14_000 + 14_000) % 14_000);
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

/** Measuring equipment (`PHOTO0108`) bars, preserved row-for-row. */
function generateMeasuringBars(equipment: string, from: number, to: number, maskTelemetry = true): MccBarRow[] {
  if (from >= to) return [];
  const seed = mccSeed(equipment);
  const gaps = maskTelemetry ? missingTimes(from - 2 * MINUTE, to + 2 * MINUTE) : [];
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
  addDenseTransfers(seed, from, to, add);
  return rows.sort((a, b) => a.start - b.start || ((a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0));
}

/** Visits only cycles/slots that can touch `[from, to)`, using absolute numbers for identity and timing. */
export function generateMccBars(equipment: string, from: number, to: number, access = allMccObservations): MccBarRow[] {
  if (equipment !== MCC_MEASURING_EQUIPMENT) return generateOrdinaryBars(equipment, from, to, missingTimes, access);
  const bars = generateMeasuringBars(equipment, from, to);
  return access === allMccObservations ? bars : bars.filter(access.bar);
}

export type { MccWaferSource } from './wafers';

export const mccWaferSource: MccWaferSource = {
  generateBars: generateMccBars,
  generateCompleteBars: (equipment, from, to) => generateMeasuringBars(equipment, from, to, false),
  lockCycleMs: LOCK_CYCLE,
  usesPool: equipment => equipment === MCC_MEASURING_EQUIPMENT,
};

export function generateMccWaferLinks(equipment: string, from: number, to: number, source: MccWaferSource, access = allMccObservations): MccWaferLinkRow[] {
  return source.usesPool(equipment)
    ? generatePoolWaferLinks(equipment, from, to, source, access)
    : generateOrdinaryWaferLinks(equipment, from, to, missingTimes, access);
}

export function generateMccWaferVisits(equipment: string, from: number, to: number, source: MccWaferSource, access = allMccObservations): MccWaferVisitRow[] {
  return source.usesPool(equipment)
    ? generatePoolWaferVisits(equipment, from, to, source, access)
    : generateOrdinaryWaferVisits(equipment, from, to, missingTimes, access);
}

export function generateMccLotVisits(equipment: string, visitId: string, source: MccWaferSource, access = allMccObservations): MccWaferVisitRow[] {
  return source.usesPool(equipment)
    ? generatePoolLotVisits(equipment, visitId, source, access)
    : generateOrdinaryLotVisits(equipment, visitId, access);
}

export function generateMccVisitMotions(equipment: string, visitIds: readonly string[], source: MccWaferSource, access = allMccObservations): MccVisitMotionRow[] {
  return source.usesPool(equipment)
    ? generatePoolVisitMotions(equipment, visitIds, source, access)
    : generateOrdinaryVisitMotions(equipment, visitIds, missingTimes, access);
}

/** The default fixture shares the selected equipment's grants. Tests can give its observations separate grants. */
export function createMccMock(access: MccObservationAccess = allMccObservations): readonly AnyMockEndpoint[] {
  return [
    defineMockEndpoint(mcc.summary, {
      handle: ({ equipment, context }): readonly MccSummaryRow[] => {
        const target = equipment[0];
        if (!target || !context.from || !context.to) return [];
        return summarizeMccBars(target.equipmentId, context.from, context.to, baseChunkVersion,
          (id, from, to) => generateMccBars(id, from, to, access), mccSyntheticModules);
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
        return generateMccBars(target.equipmentId, from, to, access);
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
        return generateMccWaferLinks(target.equipmentId, from, to, mccWaferSource, access);
      },
      source: 'synthetic.mcc',
    }),
    defineMockEndpoint(mcc.waferVisits, {
      handle: ({ equipment, context }): readonly MccWaferVisitRow[] => {
        const target = equipment[0];
        if (!target || !context.from || !context.to) return [];
        const from = wallClockEpochMs(context.from), to = wallClockEpochMs(context.to);
        if (from === null || to === null || from >= to) return [];
        return generateMccWaferVisits(target.equipmentId, from, to, mccWaferSource, access);
      },
      source: 'synthetic.mcc',
    }),
    defineMockEndpoint(mcc.lotVisits, {
      validate: ({ params }) => {
        if (typeof params.visitId !== 'string' || params.visitId.trim().length === 0) {
          return 'visitId must be a non-blank string';
        }
        return null;
      },
      handle: ({ equipment, params }): readonly MccWaferVisitRow[] => {
        const target = equipment[0];
        if (!target) return [];
        return generateMccLotVisits(target.equipmentId, params.visitId, mccWaferSource, access);
      },
      source: 'synthetic.mcc',
    }),
    defineMockEndpoint(mcc.visitMotions, {
      validate: ({ params }) => mccVisitIdsProblem(params.visitIds),
      handle: ({ equipment, params }): readonly MccVisitMotionRow[] => {
        const target = equipment[0];
        if (!target) return [];
        return generateMccVisitMotions(target.equipmentId, params.visitIds, mccWaferSource, access);
      },
      source: 'synthetic.mcc',
    }),
  ];
}

export const mccMock = createMccMock();
