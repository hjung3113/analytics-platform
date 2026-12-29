import { wallClockEpochMs } from '@ap/contracts';
import { MockRequestError, defineMockEndpoint, type AnyMockEndpoint } from '@ap/mock-server';
import { mcc, type MccBarRow, type MccSummaryRow } from '../endpoints';
import { summarizeMccBars, type MockModule } from './summary';
import { baseChunkVersion, mccSeed } from './version';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const makeModules = (type: string, count: number): MockModule[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${type}${i + 1}`, name: `${type}${i + 1}`, type }));
const locks = makeModules('LL', 4);
const robots = makeModules('VTM', 4);
const chambers = makeModules('PM', 8);
const modules = new Map([...locks, ...robots, ...chambers].map(module => [module.id, module]));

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

/** Visits only cycles that can touch this window, using absolute cycle numbers for identity and jitter. */
export function generateMccBars(equipment: string, from: number, to: number): MccBarRow[] {
  if (from >= to) return [];
  const seed = mccSeed(equipment);
  // Up to roughly 350,000 starts per day. Slower machines keep the same Module structure.
  const transferCycle = 1_050 + seed % 560;
  const gaps = missingTimes(from - 2 * MINUTE, to + 2 * MINUTE);
  const rows: MccBarRow[] = gaps.filter(gap => gap.start < to && gap.end >= from).map(gap => ({
    ...gap, type: 'gap', id: null, motion: null, fromId: null, toId: null,
  }));
  const add = (moduleId: string, motion: string, cycle: number, start: number, duration: number, fromId: string | null = null, toId: string | null = null) => {
    const end = start + duration;
    if (start >= to || end < from || gaps.some(gap =>
      (gap.moduleId === null || gap.moduleId === moduleId || gap.moduleId === fromId || gap.moduleId === toId) && start < gap.end && end > gap.start)) return;
    rows.push({ type: 'bar', id: `${equipment}:${moduleId}:${motion}:${cycle}`, start, end, moduleId, motion, fromId, toId });
  };
  for (const [index, lock] of locks.entries()) {
    const cycleMs = 205_000;
    const offset = index * 51_000;
    for (let cycle = Math.floor((from - offset) / cycleMs) - 1; cycle * cycleMs + offset < to; cycle++) {
      const start = cycle * cycleMs + offset;
      add(lock.id, 'Pumping', cycle, start, 22_000);
      add(lock.id, 'Vent', cycle, start + 158_000, 30_000);
    }
  }
  for (const [index, robot] of robots.entries()) {
    const offset = index * 157;
    for (let cycle = Math.floor((from - offset) / transferCycle) - 1; cycle * transferCycle + offset < to; cycle++) {
      const cycleStart = cycle * transferCycle + offset;
      const jitter = ((cycle * 127 + seed) % 149 + 149) % 149;
      const load = ((cycle % 8) + 8) % 8;
      const chamber = chambers[(index * 2 + Math.floor(load / 2)) % chambers.length]!;
      const lock = locks[index]!;
      add(robot.id, 'Get', cycle, cycleStart + jitter, 400 + jitter, load % 2 ? chamber.id : lock.id, load % 2 ? lock.id : chamber.id);
    }
  }
  for (const [index, chamber] of chambers.entries()) {
    const cycleMs = 55_000 + (seed + index * 211) % 12_000;
    const offset = index * 6_500;
    for (let cycle = Math.floor((from - offset) / cycleMs) - 1; cycle * cycleMs + offset < to; cycle++) {
      const start = cycle * cycleMs + offset;
      const duration = 20_000 + (((cycle * 317 + seed) % 14_000 + 14_000) % 14_000);
      add(chamber.id, 'Process', cycle, start, duration);
      add(chamber.id, 'Purge', cycle, start + duration + 2_500, 2_500);
      add(chamber.id, 'Stabilize', cycle, start + duration + 7_000, 2_000);
    }
  }
  return rows.sort((a, b) => a.start - b.start || ((a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0));
}

export const mccMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(mcc.summary, {
    handle: ({ equipment, context }): readonly MccSummaryRow[] => {
      const target = equipment[0];
      if (!target || !context.from || !context.to) return [];
      return summarizeMccBars(target.equipmentId, context.from, context.to, baseChunkVersion, generateMccBars, modules);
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
];
