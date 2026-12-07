/** @ap/menu-wafer-runs — Wafer run counts per equipment, then per Module of one equipment. Decisions: docs/wafer-run-count.md. */
import { defineEndpoint, menuPermission } from '@ap/contracts';

/** D7: one menu permission and Scope required; the MARS analysis read right. */
export const PERMISSION = menuPermission('analytics:view');

/** D3: the Context keys that narrow equipment, all applied. Lot, PPID, Recipe and metric are not axes of a run count. */
export const WAFER_RUNS_CONTEXT = {
  time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply',
} as const;

/** P8: the one drill step. Its value is the equipment whose Modules depth 2 shows. */
export const DRILL_EQUIPMENT_KEY = 'drillEquipment';

/** D4: rows per response. Over `equipment` the server answers `too_large`; an equipment never has more Modules than `modules`. */
export const WAFER_RUNS_MAX_ROWS = { equipment: 64, modules: 12 } as const;

/**
 * D10: a count is a whole number of completed Wafer runs started in `[from, to)`, or `null` when the equipment has no
 * collection in the period (unmeasured). Unmeasured is never folded into 0.
 */
export type RunCount = number | null;

/** D8 grain `equipment`: one row per equipment of the applied population (D11), in master order. */
export type EquipmentRunRow = { equipmentId: string; runs: RunCount };
export type EquipmentRuns = { rows: EquipmentRunRow[] };

/** D8 grain `module`: one row per Module; `share` is null for unmeasured counts and zero equipment totals (D10). */
export type ModuleRunRow = { moduleId: string; runs: RunCount; share: number | null };
/** `found: false` when the requested equipment is not in the applied population: the page says so instead of showing zeros (P2). */
export type ModuleRuns = { equipmentId: string; found: boolean; rows: ModuleRunRow[] };
export type ModuleRunParams = { drillEquipment: string };

const common = {
  menuId: 'wafer-run-count', permission: PERMISSION, requiresScope: true,
  context: WAFER_RUNS_CONTEXT,
  requiredContext: ['time'],
  kinds: ['collection', 'coverage'],
} as const;

export const waferRuns = {
  /** Depth 1 (Q2, Q4). */
  equipment: defineEndpoint<Record<never, true>, EquipmentRuns>({
    ...common, id: 'waferRuns.equipment', paramKeys: {}, mergeTimeDomain: true,
  }),
  /** Depth 2 (Q3, Q4). */
  modules: defineEndpoint<ModuleRunParams, ModuleRuns>({
    ...common, id: 'waferRuns.modules', paramKeys: { drillEquipment: true }, mergeTimeDomain: false,
  }),
} as const;
