import { applicableModulesFor, applicableMotionsFor, equipmentWithType, hasModuleMotion, moduleTypesOf, MOCK_MODULE_TYPES, MOCK_MOTION_COLORS } from './moduleTypes';
/** Deterministic server-side synthetic averages and runs, never real equipment names or observations. */
import { formatDateTime, isEquipmentId, normalizeSet, parseDateTime, type GlobalContext, type PageSort } from '@ap/contracts';
import { defineMockEndpoint, type AnyMockEndpoint, type Equipment } from '@ap/mock-server';
import {
  HW_TIME_EQUIPMENT_ID_PATTERN, HW_TIME_LENT_EQUIPMENT_LIMIT, MOTION_EQUIPMENT_KEY, hwTimeOverview, validPanelDate, validRunDayRange, verdictCodec,
  type HwTimeModuleType, type HwTimeDistribution, type HwTimeRunCount, type HwTimeRunRow, type HwTimeRunSelection, type HwTimeMatrix, type HwTimeMatrixParams, type HwTimeMotionParams, type HwTimeMotionStats, type HwTimeRunParams, type HwTimeRuns, type HwTimeRunObservation,
} from '../endpoints';
import { fixturePeriod } from './fixturePeriod';
import { htmBounds, judge, rollUp } from './htm';
import { aggregateMotionDays, countRunBin, distributionBins } from './motionDays';
import { equipmentNumber as numberOfEquipment, OVERVIEW_EQUIPMENT_LIMIT, overviewEquipmentIds, syntheticUpperTail } from './syntheticEquipment';

/** The synthetic values repeat after this many cycles: one standard week. */
const CYCLE_PATTERN_LENGTH = 24;
const SAMPLE_LIMIT = 400;
const CYCLE_INTERVAL_MS = 7 * 3_600_000;
/** Anchor for cycle 0 so the standard week [2026-09-19T09:00:00, 2026-09-26T09:00:00) holds cycles 0..23 at their existing times. */
const CYCLE_ANCHOR_MS = parseDateTime('2026-09-19T12:30:00', 'from').getTime();
/** Fixed server bin width in seconds, anchored at multiples of a quarter second. */
const DISTRIBUTION_BIN_WIDTH = 0.25;
/** Six seeded uniforms give the central population a bell-like spread inside the HTM band. */
const SPREAD_SAMPLES = 6;
const BAND_CENTRE = 0.48;
const BAND_SPREAD = 0.24;
const UNDER_EQUIPMENT = 6;
const UNDER_WARMUP_RUNS = 2;
/** Stable row/column offsets in HTM-band fractions; ordinary observations stay inside the bounds. */
const EQUIPMENT_OFFSET_STEP = 0.07;
const EQUIPMENT_OFFSET_PERIOD = 5;
const MODULE_OFFSET_STEP = 0.06;
const NEAR_LIMIT_EQUIPMENT = [5, 18];
const NEAR_LIMIT_CENTRE = 0.88;
const MIN_BAND_POSITION = 0.04;
const MAX_BAND_POSITION = 0.96;
/** Two isolated observations per full population, beyond the ordinary near-bound tail. */
const RARE_TAIL_EQUIPMENT_INTERVAL = 12;

/** MurmurHash3's 32-bit finalizer, scaled to [0, 1); no ambient random state. */
function seededUnit(seed: number): number {
  let hash = Math.imul(seed ^ (seed >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0x100000000;
}

function hierarchy(ids: readonly string[]): HwTimeModuleType[] {
  const types = new Map<string, HwTimeModuleType>();
  for (const equipmentId of ids) {
    for (const type of moduleTypesOf(equipmentId)) {
      if (types.has(type.id)) continue;
      const modules = [...new Set(type.modules)];
      const motions = [...new Set(type.motions)];
      types.set(type.id, {
        id: type.id,
        modules,
        motions,
        modulesByMotion: Object.fromEntries(motions.map(motion => [motion, applicableModulesFor(type, motion)])),
      });
    }
  }
  return [...types.values()];
}

/** Same refusal as the raw table's `motionEquipment` filter (`hwTime.ts`). */
function validateSelection(params: Partial<HwTimeRunSelection>, context?: GlobalContext): string | null {
  const { [MOTION_EQUIPMENT_KEY]: equipment, fromDate, toDate } = params;
  if (equipment !== undefined && (!Array.isArray(equipment)
    || equipment.some(id => typeof id !== 'string' || !HW_TIME_EQUIPMENT_ID_PATTERN.test(id)))) return `${MOTION_EQUIPMENT_KEY} must be a set of equipment IDs`;
  if (!validRunDayRange(fromDate, toDate, context?.from, context?.to)) return 'Invalid fromDate/toDate';
  return null;
}

/** The applied population narrowed to the selection set; an ID outside it matches nothing. */
function selectedEquipment(equipment: readonly Equipment[], params: HwTimeRunSelection, moduleType: string): string[] {
  const population = overviewEquipmentIds(equipment);
  const selected = params[MOTION_EQUIPMENT_KEY];
  return equipmentWithType(selected === undefined ? population : population.filter(id => selected.includes(id)), moduleType);
}

/** First sort key only, with a stable run-id tie-break so pages neither repeat nor skip a row. */
function sortRunRows(rows: HwTimeRunRow[], sorting: PageSort[]): HwTimeRunRow[] {
  const s = sorting[0];
  return [...rows].sort((a, b) => {
    if (s) {
      const key = s.id as keyof HwTimeRunRow;
      const av = a[key]; const bv = b[key];
      if (typeof av === 'number' && typeof bv === 'number' && av !== bv) return (av < bv ? -1 : 1) * (s.desc ? -1 : 1);
      if (typeof av === 'string' && typeof bv === 'string' && av !== bv) return (av < bv ? -1 : 1) * (s.desc ? -1 : 1);
    }
    if (a.at !== b.at) return a.at < b.at ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function validate(params: HwTimeMatrixParams & Partial<HwTimeRunParams> & Partial<HwTimeRunSelection>, drill: 'none' | 'module' | 'motion', context?: GlobalContext): string | null {
  const type = MOCK_MODULE_TYPES.find(t => t.id === params.moduleType);
  if (!type) return 'moduleType must name a supported Module type';
  if (params.runCounts !== undefined && params.runCounts !== true) return 'runCounts must be true';
  if (drill === 'motion' && !(type.motions as readonly unknown[]).includes(params.drillMotion)) return 'drillMotion must belong to moduleType';
  if (drill !== 'none' && !(type.modules as readonly unknown[]).includes(params.drillModule)) return 'drillModule must belong to moduleType';
  if (params.verdict !== undefined && !verdictCodec.decode(params.verdict)) return 'Invalid verdict';
  if (params.date !== undefined && !validPanelDate(params.date, context?.from, context?.to)) return 'Invalid date';
  return validateSelection(params, context);
}

interface MotionCycle {
  readonly index: number;
  readonly at: string;
  readonly seconds: number;
}

function cycleIndexRange(context: Pick<GlobalContext, 'from' | 'to'>): { first: number; end: number } {
  const overlap = fixturePeriod(context);
  if (!overlap) return { first: 0, end: 0 };
  const firstAtOrAfter = (ms: number) => Math.ceil((ms - CYCLE_ANCHOR_MS) / CYCLE_INTERVAL_MS);
  return {
    first: firstAtOrAfter(parseDateTime(overlap.from, 'from').getTime()),
    end: firstAtOrAfter(parseDateTime(overlap.to, 'to').getTime()),
  };
}

const cycleAtCache = new Map<number, string>();
function cycleAt(index: number): string {
  let at = cycleAtCache.get(index);
  if (at === undefined) {
    at = formatDateTime(new Date(CYCLE_ANCHOR_MS + index * CYCLE_INTERVAL_MS));
    cycleAtCache.set(index, at);
  }
  return at;
}

/** Caption: LK demonstrates future Recipe-split HTM judgement (over and weaker under); other types remain Recipe-unsplit. */
function phaseValues(equipmentId: string, params: HwTimeRunParams): number[] {
  if (!hasModuleMotion(params.moduleType, params.drillModule, params.drillMotion)) return [];
  const type = MOCK_MODULE_TYPES.find(t => t.id === params.moduleType)!;
  const motionIndex = (type.motions as readonly string[]).indexOf(params.drillMotion);
  const moduleIndex = (type.modules as readonly string[]).indexOf(params.drillModule);
  const equipmentNumber = numberOfEquipment(equipmentId);
  const bounds = htmBounds(params.moduleType, params.drillMotion);
  return Array.from({ length: CYCLE_PATTERN_LENGTH }, (_, run) => {
    const jitter = ((equipmentNumber * 7 + moduleIndex * 11 + motionIndex * 3 + run * 5) % 17) / 100;
    if (!bounds) return 2 + moduleIndex * 0.7 + motionIndex * 0.5 + equipmentNumber * 0.08 + jitter;
    if (run === CYCLE_PATTERN_LENGTH - 1 && equipmentNumber % RARE_TAIL_EQUIPMENT_INTERVAL === 0) return bounds.upper + 2 + jitter;
    // Deterministic Module-Motion tail: means, runs, daily means and distribution use the same observations.
    if (syntheticUpperTail(equipmentNumber, moduleIndex, motionIndex)) return bounds.upper + 0.25 + jitter;
    if (equipmentNumber === UNDER_EQUIPMENT) return run < UNDER_WARMUP_RUNS ? bounds.lower + 0.1 + jitter : bounds.lower - 0.25 - jitter;
    if (run === 0 && equipmentNumber % 2 === 0) return bounds.upper + 0.5 + jitter;
    if (run === 1 && equipmentNumber % 2 === 0) return bounds.lower - 0.5 - jitter;
    const seed = ((equipmentNumber * type.modules.length + moduleIndex) * type.motions.length + motionIndex) * CYCLE_PATTERN_LENGTH + run;
    let spread = 0;
    for (let i = 0; i < SPREAD_SAMPLES; i++) spread += seededUnit(seed * SPREAD_SAMPLES + i);
    const equipmentOffset = ((equipmentNumber - 1) % EQUIPMENT_OFFSET_PERIOD - (EQUIPMENT_OFFSET_PERIOD - 1) / 2) * EQUIPMENT_OFFSET_STEP;
    const moduleOffset = (moduleIndex - (type.modules.length - 1) / 2) * MODULE_OFFSET_STEP;
    const centre = NEAR_LIMIT_EQUIPMENT.includes(equipmentNumber) ? NEAR_LIMIT_CENTRE : BAND_CENTRE;
    const position = centre + equipmentOffset + moduleOffset + (spread - SPREAD_SAMPLES / 2) * BAND_SPREAD;
    return bounds.lower + (bounds.upper - bounds.lower) * Math.max(MIN_BAND_POSITION, Math.min(MAX_BAND_POSITION, position));
  });
}

/** Single source of synthetic cycles for one equipment, Module and Motion in the asked period (`from <= at < to`). */
function motionCycles(
  equipmentId: string,
  params: HwTimeRunParams,
  context: Pick<GlobalContext, 'from' | 'to'>,
): MotionCycle[] {
  if (!hasModuleMotion(params.moduleType, params.drillModule, params.drillMotion)) return [];
  const { first, end } = cycleIndexRange(context);
  if (first >= end) return [];
  const table = phaseValues(equipmentId, params);
  const cycles: MotionCycle[] = new Array(end - first);
  for (let n = first; n < end; n++) {
    const phase = ((n % CYCLE_PATTERN_LENGTH) + CYCLE_PATTERN_LENGTH) % CYCLE_PATTERN_LENGTH;
    cycles[n - first] = { index: n, at: cycleAt(n), seconds: table[phase]! };
  }
  return cycles;
}

export function motionAverage(ids: readonly string[], params: HwTimeRunParams, context: Pick<GlobalContext, 'from' | 'to'>) {
  let sum = 0;
  let count = 0;
  for (const id of ids) {
    for (const cycle of motionCycles(id, params, context)) {
      sum += cycle.seconds;
      count++;
    }
  }
  return judge(params.moduleType, params.drillMotion, count > 0 ? sum / count : null);
}

function motionRunCount(equipmentId: string, params: HwTimeRunParams, context: Pick<GlobalContext, 'from' | 'to'>): HwTimeRunCount {
  const cycles = motionCycles(equipmentId, params, context);
  const total = cycles.length;
  let sumSeconds = 0;
  const bounds = htmBounds(params.moduleType, params.drillMotion);
  if (!bounds) {
    for (const cycle of cycles) sumSeconds += cycle.seconds;
    return { total, sumSeconds };
  }
  let over = 0;
  let under = 0;
  for (const cycle of cycles) {
    sumSeconds += cycle.seconds;
    if (cycle.seconds > bounds.upper) over++;
    else if (cycle.seconds < bounds.lower) under++;
  }
  return { total, sumSeconds, over, under };
}

function matrix(ids: string[], params: HwTimeMatrixParams, context: GlobalContext): HwTimeMatrix {
  const type = MOCK_MODULE_TYPES.find(t => t.id === params.moduleType)!;
  const measuredEquipment = fixturePeriod(context) ? ids : [];
  return {
    equipment: ids, modules: [...type.modules],
    motions: type.motions.map(id => ({ id, color: MOCK_MOTION_COLORS[id]! })),
    cells: measuredEquipment.flatMap(equipmentId => type.modules.map(moduleId => {
      const applicable = applicableMotionsFor(type, moduleId);
      const motions = Object.fromEntries(applicable
        .map(motion => [motion, motionAverage([equipmentId], { ...params, drillModule: moduleId, drillMotion: motion }, context)]));
      const values = Object.values(motions);
      const total = values.some(j => j.value === null) ? null : values.reduce((sum, j) => sum + j.value!, 0);
      const runCounts = params.runCounts === true
        ? Object.fromEntries(applicable.map(motion => [motion, motionRunCount(equipmentId, { ...params, drillModule: moduleId, drillMotion: motion }, context)]))
        : undefined;
      return { equipmentId, moduleId, motions, module: rollUp(total, values), ...(runCounts ? { runCounts } : {}) };
    })),
    limits: { maxRows: OVERVIEW_EQUIPMENT_LIMIT * type.modules.length },
  };
}

function motionStats(ids: string[], params: HwTimeMotionParams, context: GlobalContext): HwTimeMotionStats {
  const type = MOCK_MODULE_TYPES.find(t => t.id === params.moduleType)!;
  return { rows: ids.length ? applicableMotionsFor(type, params.drillModule).map(motion => ({ motion, judgement: motionAverage(ids, { ...params, drillMotion: motion }, context) })) : [] };
}

/** Daily means come from all observations, never the biased outlier-preserving scatter sample. */
function dailyMeans(points: readonly HwTimeRunObservation[], params: HwTimeRunParams): HwTimeRunObservation[] {
  const days = new Map<string, HwTimeRunObservation[]>();
  for (const point of points) {
    const key = `${point.equipmentId}.${point.at.slice(0, 10)}`;
    const group = days.get(key) ?? [];
    group.push(point); days.set(key, group);
  }
  return [...days.entries()].map(([id, group]) => {
    const first = group[0]!;
    const motions = Object.fromEntries(Object.keys(first.motions).map(motion => {
      const hasNull = group.some(point => point.motions[motion]?.value === null);
      const mean = hasNull ? null : group.reduce((sum, point) => sum + point.motions[motion]!.value!, 0) / group.length;
      return [motion, judge(params.moduleType, motion, mean)];
    }));
    const judgement = motions[params.drillMotion]!;
    const values = Object.values(motions);
    const total = values.some(j => j.value === null) ? null : values.reduce((sum, j) => sum + j.value!, 0);
    return { id, equipmentId: first.equipmentId, moduleId: first.moduleId, motion: params.drillMotion,
      at: `${first.at.slice(0, 10)}T00:00:00`, seconds: judgement.value!, judgement, motions,
      module: rollUp(total, values) };
  });
}

function runPopulation(ids: readonly string[], params: HwTimeRunParams, context: GlobalContext): HwTimeRunObservation[] {
  if (!hasModuleMotion(params.moduleType, params.drillModule, params.drillMotion)) return [];
  const type = MOCK_MODULE_TYPES.find(t => t.id === params.moduleType)!;
  const observed = applicableMotionsFor(type, params.drillModule);
  const source: HwTimeRunObservation[] = ids.flatMap(equipmentId => {
    const vectors = observed.map(motion => ({ motion, cycles: motionCycles(equipmentId, { ...params, drillMotion: motion }, context) }));
    const primary = vectors[0]?.cycles ?? [];
    return primary.map((base, offset) => {
      const motions = Object.fromEntries(vectors.map(({ motion, cycles }) => [motion, judge(params.moduleType, motion, cycles[offset]!.seconds)]));
      const judgement = motions[params.drillMotion]!;
      const values = Object.values(motions);
      const total = values.some(j => j.value === null) ? null : values.reduce((sum, j) => sum + j.value!, 0);
      return {
        id: `${equipmentId}.${params.drillModule}.${params.drillMotion}.${base.index}`, equipmentId, moduleId: params.drillModule,
        motion: params.drillMotion, seconds: judgement.value!, judgement, motions,
        module: rollUp(total, values),
        at: base.at,
      };
    });
  });
  return source.filter(point => (!params.verdict || point.judgement.status === params.verdict) && (!params.date || point.at.slice(0, 10) === params.date));
}

/** Server sample retains outliers of every aligned Motion while they fit the budget, and samples them evenly when they exceed it. */
export function overviewRuns(ids: readonly string[], params: HwTimeRunParams, context: GlobalContext, { sample }: { sample: boolean }): HwTimeRuns {
  const bounds = htmBounds(params.moduleType, params.drillMotion);
  const points = runPopulation(ids, params, context);
  const outside = (point: HwTimeRunObservation) => Object.values(point.motions).some(j => j.status === 'over' || j.status === 'under');
  let shown = points;
  if (sample && points.length > SAMPLE_LIMIT) {
    const mandatory = points.filter(outside);
    const picked = new Set<string>();
    if (mandatory.length > SAMPLE_LIMIT) {
      for (let i = 0; i < SAMPLE_LIMIT; i++) picked.add(mandatory[Math.floor(i * mandatory.length / SAMPLE_LIMIT)]!.id);
    } else {
      const normal = points.filter(point => !outside(point));
      const slots = SAMPLE_LIMIT - mandatory.length;
      for (const point of mandatory) picked.add(point.id);
      for (let i = 0; i < slots; i++) picked.add(normal[Math.floor(i * normal.length / slots)]!.id);
    }
    shown = points.filter(point => picked.has(point.id));
  }
  return { points: shown, daily: dailyMeans(points, params), shown: shown.length, total: points.length,
    bounds: ids.map(equipmentId => ({ equipmentId, moduleId: params.drillModule, motion: params.drillMotion, lower: bounds?.lower ?? null, upper: bounds?.upper ?? null })) };
}

function distributionBounds(params: HwTimeRunParams): HwTimeDistribution['bounds'] {
  // Same server Motion criteria as motionStats/judge; synthetic bounds do not vary by equipment.
  const criteria = htmBounds(params.moduleType, params.drillMotion);
  return { lower: criteria?.lower ?? null, upper: criteria?.upper ?? null };
}

function distribution(ids: readonly string[], params: HwTimeRunParams, context: GlobalContext): HwTimeDistribution {
  const points = runPopulation(ids, params, context);
  const counts = new Map<number, number>();
  for (const point of points) countRunBin(counts, point.seconds, DISTRIBUTION_BIN_WIDTH);
  return { bins: distributionBins(counts, DISTRIBUTION_BIN_WIDTH), total: points.length, equipment: ids.length,
    bounds: distributionBounds(params) };
}

export const hwTimeOverviewMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(hwTimeOverview.hierarchy, {
    handle: ({ equipment }) => hierarchy(equipment.map(item => item.equipmentId)),
    isEmpty: data => data.length === 0,
  }),
  defineMockEndpoint(hwTimeOverview.matrix, {
    validate: ({ params }) => validate(params, 'none'),
    handle: ({ params, equipment, context }) => matrix(equipmentWithType(overviewEquipmentIds(equipment), params.moduleType), params, context),
    isEmpty: data => data.cells.length === 0,
  }),
  defineMockEndpoint(hwTimeOverview.motionStats, {
    validate: ({ params }) => validate(params, 'module'),
    handle: ({ params, equipment, context }) => motionStats(fixturePeriod(context) ? equipmentWithType(overviewEquipmentIds(equipment), params.moduleType) : [], params, context),
    isEmpty: data => data.rows.length === 0,
  }),
  defineMockEndpoint(hwTimeOverview.runs, {
    validate: ({ params, context }) => {
      const { equipmentId, equipmentIds } = params;
      if (equipmentIds !== undefined) {
        if (equipmentId !== undefined || !Array.isArray(equipmentIds) || !equipmentIds.length || equipmentIds.length > HW_TIME_LENT_EQUIPMENT_LIMIT
          || equipmentIds.some(id => !isEquipmentId(id))) return 'Invalid equipmentIds';
        let ids: string[];
        try {
          ids = normalizeSet(equipmentIds, 'equipmentIds');
        } catch {
          return 'Invalid equipmentIds';
        }
        if (ids.length !== equipmentIds.length) return 'Invalid equipmentIds';
        if (context.selection?.length !== 0 && (context.selection?.length !== ids.length || ids.some(id => !context.selection?.includes(id)))) {
          return 'equipmentIds must match the selected equipment';
        }
      }
      if (equipmentId !== undefined) {
        if (!isEquipmentId(equipmentId)) return 'Invalid equipmentId';
        try {
          normalizeSet([equipmentId], 'equipmentId');
        } catch {
          return 'Invalid equipmentId';
        }
        // The shared server checks access and answers explicit empty intersections before reading data.
        if (context.selection?.length !== 0 && (context.selection?.length !== 1 || context.selection[0] !== equipmentId)) {
          return 'equipmentId must match the single selected equipment';
        }
      }
      return validate(params, 'motion', context);
    },
    handle: ({ params, context, equipment }) => {
      const exact = params.equipmentIds ?? (params.equipmentId === undefined ? undefined : [params.equipmentId]);
      const population = overviewEquipmentIds(equipment);
      const ids = exact === undefined ? population : population.filter(id => exact.includes(id));
      return overviewRuns(equipmentWithType(ids, params.moduleType), params, context, { sample: true });
    },
    isEmpty: data => data.points.length === 0,
  }),
  defineMockEndpoint(hwTimeOverview.distribution, {
    validate: ({ params, context }) => validate(params, 'motion', context),
    handle: ({ params, context, equipment }) => distribution(equipmentWithType(overviewEquipmentIds(equipment), params.moduleType), params, context),
    isEmpty: data => data.total === 0,
  }),
  defineMockEndpoint(hwTimeOverview.motionDays, {
    validate: ({ params, context }) => validate(params, 'motion', context),
    handle: ({ params, context, equipment }) => ({
      ...aggregateMotionDays(runPopulation(selectedEquipment(equipment, params, params.moduleType), params, context), DISTRIBUTION_BIN_WIDTH),
      bounds: distributionBounds(params),
    }),
    isEmpty: data => data.days.length === 0,
  }),
  defineMockEndpoint(hwTimeOverview.runRows, {
    validate: ({ params, context }) => {
      if (params.runId !== undefined && (typeof params.runId !== 'string' || params.runId.trim().length === 0)) {
        return 'runId must be a non-empty string';
      }
      return validate(params, 'motion', context);
    },
    handle: ({ params, context, equipment }) => {
      const { [MOTION_EQUIPMENT_KEY]: _equipment, fromDate, toDate, runId, ...run } = params;
      const inDay = (at: string) => (fromDate === undefined || at.slice(0, 10) >= fromDate) && (toDate === undefined || at.slice(0, 10) <= toDate);
      const sorted = sortRunRows(runPopulation(selectedEquipment(equipment, params, params.moduleType), run, context)
        .filter(point => inDay(point.at) && (runId === undefined || point.id === runId)), params.sorting);
      const rows = sorted.slice(params.page * params.pageSize, (params.page + 1) * params.pageSize)
        .map(({ id, equipmentId, moduleId, motion, at, seconds, judgement }) => ({ id, equipmentId, moduleId, motion, at, seconds, judgement }));
      return { rows, total: sorted.length };
    },
    isEmpty: data => data.rows.length === 0,
  }),
];
