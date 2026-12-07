/** Mock server half of the waferRuns endpoints (@ap/menu-wafer-runs). The app composition root registers this list via
 * '@ap/menu-wafer-runs/mock' → createMockAdapter({ endpoints, registry }); pages never import this module.
 * Deterministic synthetic data built from the ranges in the spec (docs/wafer-run-count.md Q5): no real IDs or values. */
import { periodHours, type ApiResponse } from '@ap/contracts';
import { MockRequestError, defineMockEndpoint, type AnyMockAction, type AnyMockEndpoint } from '@ap/mock-server';
import { WAFER_RUNS_MAX_ROWS, waferRuns, type EquipmentRunRow, type ModuleRunRow } from '../endpoints';

/** FNV-1a of the equipment ID: the seed stays the same however the population is narrowed. */
function seedOf(equipmentId: string): number {
  let hash = 2166136261;
  for (const char of equipmentId) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619) >>> 0;
  return hash;
}

/** About 5% of equipment have no collection in any period (Q5). */
const isUnmeasured = (seed: number): boolean => seed % 20 === 7;

/** Runs per day: mostly 600–1,000; one in ten 200–599, one in ten 1,001–1,500 (Q5). */
function runsPerDay(seed: number): number {
  const band = (seed >>> 8) % 10;
  if (band === 0) return 200 + (seed >>> 12) % 400;
  if (band === 1) return 1001 + (seed >>> 12) % 500;
  return 600 + (seed >>> 12) % 401;
}

/** Integer weights keep equal quota remainders equal. The top share is at least an even split plus 5 percentage points. */
function moduleWeights(seed: number): number[] {
  const count = 3 + (seed >>> 4) % 4;
  const topPercent = 25 + (seed >>> 16) % 16;
  const shareScale = 100 * count;
  const topShare = Math.max(topPercent * count, 100 + 5 * count);
  const otherWeights = Array.from({ length: count - 1 }, (_, i) => count + 2 - i);
  const otherWeightTotal = otherWeights.reduce((sum, weight) => sum + weight, 0);
  return [topShare * otherWeightTotal, ...otherWeights.map(weight => (shareScale - topShare) * weight)];
}

function equipmentCount(seed: number, hours: number): number | null {
  return isUnmeasured(seed) ? null : Math.round(runsPerDay(seed) * hours / 24);
}

/** Allocate the rounded equipment total by largest remainder. Stable sort breaks ties in Module order. */
export function moduleRows(equipmentId: string, hours: number): ModuleRunRow[] {
  const seed = seedOf(equipmentId);
  const weights = moduleWeights(seed);
  const ids = weights.map((_, i) => `PM${i + 1}`);
  const total = equipmentCount(seed, hours);
  if (total === null) return ids.map(moduleId => ({ moduleId, runs: null, share: null }));
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  const numerators = weights.map(weight => total * weight);
  const counts = numerators.map(numerator => Math.floor(numerator / weightTotal));
  const remaining = total - counts.reduce((sum, count) => sum + count, 0);
  const priority = numerators.map((numerator, i) => ({ i, remainder: numerator % weightTotal }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { i } of priority.slice(0, remaining)) counts[i] = counts[i]! + 1;
  return ids.map((moduleId, i) => ({ moduleId, runs: counts[i]!, share: total === 0 ? null : Math.round(counts[i]! / total * 1000) / 10 }));
}

/** Depth 1 rows for resolved equipment IDs (master order); more than the row cap is `too_large` (D4). */
export function equipmentRows(equipmentIds: readonly string[], hours: number): EquipmentRunRow[] {
  if (equipmentIds.length > WAFER_RUNS_MAX_ROWS.equipment) {
    throw new MockRequestError(`${equipmentIds.length} equipment, over the limit of ${WAFER_RUNS_MAX_ROWS.equipment}`, 'too_large');
  }
  return equipmentIds.map(equipmentId => ({ equipmentId, runs: equipmentCount(seedOf(equipmentId), hours) }));
}

/** `requiredContext: ['time']` guarantees both ends before a handler runs. */
const hoursOf = (context: { from: string | null; to: string | null }): number => periodHours(context) ?? 0;

type RunRows = { rows: readonly { runs: EquipmentRunRow['runs'] }[] };

function responseMetadata(kinds: typeof waferRuns.equipment.kinds, { rows }: RunRows): Pick<ApiResponse<RunRows>, 'trust' | 'assessments'> {
  return {
    trust: {
      updatedAt: new Date().toISOString(), // The synthetic result was generated for this request.
      dataThrough: null,
      coverage: rows.length ? rows.filter(row => row.runs !== null).length / rows.length : null,
      provisional: false,
      source: 'synthetic.wafer_runs',
    },
    assessments: kinds.map(kind => ({ kind, state: 'unknown', reason: 'source_unavailable' })),
  };
}

export const waferRunsMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(waferRuns.equipment, {
    handle: ({ equipment, context }) => ({ rows: equipmentRows([...new Set(equipment.map(item => item.equipmentId))], hoursOf(context)) }),
    isEmpty: data => data.rows.length === 0,
    responseMetadata: data => responseMetadata(waferRuns.equipment.kinds, data),
  }),
  defineMockEndpoint(waferRuns.modules, {
    handle: ({ equipment, context, params }) => {
      const id = params.drillEquipment;
      if (!equipment.some(item => item.equipmentId === id)) return { equipmentId: id, found: false, rows: [] };
      return { equipmentId: id, found: true, rows: moduleRows(id, hoursOf(context)) };
    },
    validate: ({ params }) => typeof params.drillEquipment === 'string' && params.drillEquipment.trim() !== '' ? null : 'drillEquipment must be a non-empty string',
    responseMetadata: data => responseMetadata(waferRuns.modules.kinds, data),
  }),
];

/** Mock write actions of this menu (ADR-0054); the app registers the list as is. Add `defineMockAction(...)` entries here. */
export const waferRunsActionsMock: readonly AnyMockAction[] = [];

/**
 * Conformance write samples: one input factory per action above, keyed by the FULL action id (`<group>.<action>`).
 * The app's server-conformance test fails by action id when an action has no sample here.
 */
export const waferRunsWriteSamples: Readonly<Record<string, () => Record<string, unknown>>> = {};
