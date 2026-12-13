import { periodFromDates, type EquipmentSummary, type GlobalContext } from '@ap/contracts';
import { customGroupMembers } from '@ap/kernel';
import { COHORTS, STRUCTURES, type Cohort, type Structure } from './comparisonCatalog';

export { COHORTS, STRUCTURES, type Cohort, type Step, type Structure } from './comparisonCatalog';

// The fixture stands in for the upstream daily and period read models.
type Period = 14 | 7 | 1 | readonly string[];

const DAY_COUNT = 14;
// Cover the fortnight ending on the mock shell's default calendar day (September 25).
const FIRST_DAY = 12;
const TYPE_A_COUNT = 9;
const WAFERS_PER_DAY_MIN = 3;
const WAFER_COUNT_VARIATION = 3;
const SLOW_STEP_DELAY = 5.4;
const SLOW_L1_DELAY = 18;
const STEP_VARIATION = [-0.08, -0.055, -0.035, -0.015, 0.015, 0.035, 0.055, 0.075, 0.085];

const dayAt = (index: number) => `2026-09-${FIRST_DAY + index}`;
export const DAYS = Array.from({ length: DAY_COUNT }, (_, i) => dayAt(i));
export const DAY_COVERAGE = { start: dayAt(0), end: dayAt(DAY_COUNT - 1) };
const dayRanges = DAYS.map(day => {
  const range = periodFromDates({ start: day, end: day });
  if (range === null) throw new Error(`Invalid RCC fixture day: ${day}`);
  return { day, ...range };
});

export function daysInPeriod(from: string | null, to: string | null): string[] {
  if (!from || !to) return [];
  return dayRanges.filter(range => from <= range.from && range.to <= to).map(range => range.day);
}

// Stable aliases for the mock shell's MEM equipment. Facts still determine grant and target membership.
const TARGET_IDS = [
  'PHOTO0103', 'PHOTO0105', 'PHOTO0106', 'PHOTO0107',
  'PHOTO0108', 'PHOTO0111', 'PHOTO0114', 'PHOTO0116',
  'PHOTO0119', 'PHOTO0120', 'ETCH0122', 'ETCH0123',
];
export const EQUIPMENT = TARGET_IDS.map((targetId, i) => ({
  id: `EQ${String(i + 1).padStart(3, '0')}`,
  structure: i < TYPE_A_COUNT ? 'A' as const : 'B' as const,
  targetId,
}));

export function equipmentForTarget(
  facts: readonly EquipmentSummary[],
  { roomNames, prcGroups, condition, selection }: Pick<GlobalContext, 'roomNames' | 'prcGroups' | 'condition' | 'selection'>,
) {
  const rule = {
    ...condition,
    ...(roomNames ? { roomNames } : {}),
    ...(prcGroups ? { prcGroups } : {}),
  };
  const fixed = selection === null ? facts : facts.filter(item => selection.includes(item.equipmentId));
  const members = new Set(customGroupMembers({ rule }, fixed));
  return { equipment: EQUIPMENT.filter(item => members.has(item.targetId)), targetCount: members.size };
}
export const STRUCTURE_TYPES = ['A', 'B'] as const;

type DailyValue = { value: number; count?: number };
type SampledValue = { value: number; count: number };
type Daily = { day: string; total: SampledValue; layer: SampledValue; steps: Record<string, SampledValue> };

const round = (value: number) => Math.round(value * 100) / 100;
const dailyForCohort = (cohortIndex: number) => new Map(EQUIPMENT.map((equipment, equipmentIndex) => {
  const isSlow = equipment.id === 'EQ008' || equipment.id === 'EQ009';
  const dailyRows: Daily[] = DAYS.map((day, dayIndex) => {
    const count = WAFERS_PER_DAY_MIN + (equipmentIndex + dayIndex) % WAFER_COUNT_VARIATION;
    const values = STRUCTURES[equipment.structure].map(step => {
      const base = (4.2 + (step.seq % 5) * 0.66) * (1 + cohortIndex * 0.1);
      // Rotate the offsets by Step so the equipment order varies across rows after rollup.
      const variationIndex = (equipmentIndex * 4 + step.seq * 5 + cohortIndex * 2) % STEP_VARIATION.length;
      const variation = STEP_VARIATION[variationIndex];
      if (variation === undefined) throw new Error(`Missing RCC fixture variation at index ${variationIndex}`);
      const shift = ((equipmentIndex + dayIndex * 2 + step.seq) % 9 - 4) * 0.06;
      const delay = isSlow && [3, 8, 13].includes(step.seq) ? SLOW_STEP_DELAY : 0;
      return [step.id, { value: round(base * (1 + variation) + shift + delay), count }] as const;
    });
    // L1 measures its own interval and has its own daily value.
    const total = round(134 + cohortIndex * 14 + equipmentIndex * 1.2 + ((dayIndex + equipmentIndex) % 5) * 0.6 + (isSlow ? SLOW_L1_DELAY : 0));
    const layer = round(116 + cohortIndex * 9 + equipmentIndex * 0.95 + dayIndex * 0.15 + (isSlow ? SLOW_L1_DELAY : 0));
    return { day, total: { value: total, count }, layer: { value: layer, count }, steps: Object.fromEntries(values) };
  });
  return [equipment.id, new Map(dailyRows.map(row => [row.day, row]))] as const;
}));
const daily = new Map<string, ReturnType<typeof dailyForCohort>>(COHORTS.map((cohort, index) => [cohort.id, dailyForCohort(index)]));

export function periodValue(values: readonly DailyValue[]): number {
  const [first] = values;
  if (values.length === 1 && first !== undefined) return first.value;
  if (values.every((row): row is SampledValue => row.count !== undefined && row.count > 0)) {
    const count = values.reduce((sum, row) => sum + row.count, 0);
    return values.reduce((sum, row) => sum + row.value * row.count, 0) / count;
  }
  return values.reduce((sum, row) => sum + row.value, 0) / values.length;
}

function median(values: number[]): number {
  const sorted = values.sort((left, right) => left - right);
  const low = sorted[Math.floor((sorted.length - 1) / 2)];
  const high = sorted[Math.floor(sorted.length / 2)];
  // A selected Structure can have no eligible equipment. Its empty median was NaN.
  return low === undefined || high === undefined ? NaN : (low + high) / 2;
}

const periodDays = (period: Period) => typeof period === 'number' ? DAYS.slice(-period) : period;
function dailyRow(cohort: Cohort, id: string, day: string): Daily {
  const row = daily.get(cohort.id)?.get(id)?.get(day);
  if (row === undefined) throw new Error(`Missing RCC fixture row for ${cohort.id}/${id}/${day}`);
  return row;
}

export function stepValue<T>(steps: Readonly<Record<string, T>>, id: string): T {
  const value = steps[id];
  if (value === undefined) throw new Error(`Missing RCC fixture value for Step ${id}`);
  return value;
}

export function comparisonFor(period: Period, structure: Structure, baselineId: string | null, cohort: Cohort = COHORTS[0], targets: readonly typeof EQUIPMENT[number][] = EQUIPMENT) {
  const days = periodDays(period);
  const equipment = targets.map(item => {
    const rows = days.map(day => dailyRow(cohort, item.id, day));
    const held = item.structure !== structure;
    const steps = held ? [] : STRUCTURES[structure].map(step =>
      [step.id, periodValue(rows.map(row => stepValue(row.steps, step.id)))] as const);
    return { ...item, held, total: periodValue(rows.map(row => row.total)), steps: Object.fromEntries(steps) };
  });
  const eligible = equipment.filter(item => !item.held);
  const baseline = eligible.find(item => item.id === baselineId);
  const totalBaseline = baseline?.total ?? median(eligible.map(item => item.total));
  const stepBaseline = Object.fromEntries(STRUCTURES[structure].map(step =>
    [step.id, baseline?.steps[step.id] ?? median(eligible.map(item => stepValue(item.steps, step.id)))]));
  return { equipment, totalBaseline, stepBaseline };
}

export function layerTimes(period: Period, usages: readonly Cohort[], targets: readonly typeof EQUIPMENT[number][]) {
  const days = periodDays(period);
  return usages.map(usage => ({
    ...usage,
    points: targets.map(({ id }): [string, number] => [id, periodValue(days.map(day => dailyRow(usage, id, day).layer))]),
  }));
}

export function totalTimes(period: Period, usages: readonly Cohort[], structure: Structure, baselineId: string | null, targets: readonly typeof EQUIPMENT[number][]) {
  const days = periodDays(period);
  const rows = targets.map(item => ({
    ...item, held: item.structure !== structure,
    total: periodValue(usages.flatMap(usage => days.map(day => dailyRow(usage, item.id, day).total))),
  }));
  const eligible = rows.filter(item => !item.held);
  const chosen = eligible.find(item => item.id === baselineId);
  const baseline = eligible.length ? chosen?.total ?? median(eligible.map(item => item.total)) : null;
  return { rows, baseline };
}

export type Run = { id: string; equipment: string; lot: string; wafer: string; startedAt: string; seconds: number };

export function evidenceFor(period: Period, structure: Structure, step: string, focus: string | null, baseline: string | null = null, cohort: Cohort = COHORTS[0], targets: readonly typeof EQUIPMENT[number][] = EQUIPMENT) {
  const days = periodDays(period);
  const eligible = targets.filter(item => item.structure === structure);
  const selected = eligible.find(item => item.id === focus);
  const selectedById = eligible.find(item => item.id === baseline);
  const scatterRuns = eligible.flatMap(item => days.flatMap(day => {
    const row = dailyRow(cohort, item.id, day);
    const entry = stepValue(row.steps, step);
    const { count } = entry;
    return Array.from({ length: count }, (_, i): Run => {
      const lot = `LOT-${cohort.id}-${row.day.slice(-2)}-${item.id.slice(-3)}`;
      const wafer = `W-${String(i + 1).padStart(2, '0')}`;
      const offset = (i - (count - 1) / 2) * 0.38;
      return {
        id: `${lot}/${wafer}/${step}`, equipment: item.id, lot, wafer,
        startedAt: `${row.day} ${String(8 + i).padStart(2, '0')}:00`,
        seconds: round(entry.value + offset),
      };
    });
  })).sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  const seriesIds = new Set([selectedById?.id ?? 'median']);
  if (selected) seriesIds.add(selected.id);
  const trends = [...seriesIds].map(id => {
    const values = days.map((day): [string, number] => {
      if (id !== 'median') return [day, stepValue(dailyRow(cohort, id, day).steps, step).value];
      return [day, median(eligible.map(item => stepValue(dailyRow(cohort, item.id, day).steps, step).value))];
    });
    return { id, values };
  });
  const runs = selected ? scatterRuns.filter(run => run.equipment === selected.id) : scatterRuns;
  return { runs, scatterRuns, trends, equipment: eligible.map(item => item.id) };
}
