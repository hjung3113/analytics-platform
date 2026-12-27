import { HW_TIME_EQUIPMENT_ID_PATTERN, isHwTimeHierarchyId, type HwTimeRunParams } from '../endpoints';
import type { HwTimeFilter } from './useHwTimeFilter';

export const COMPARE_SOURCE_KEY = 'compareSource';
export const COMPARE_ACTIVE_KEY = 'compareActive';
export const DISTRIBUTION_LINK_KEY = 'distributionLink';
export const DISTRIBUTION_DETACHED = 'detached';
/** Which rows the raw table shows. Absent = its own rows. A view of the step (`drill.viewKeys`), so the source runs are a screen Back and «최근 본 화면» return to. */
export const TABLE_VIEW_KEY = 'tableView';
export const TABLE_VIEW_RUNS = 'runs';
export const WORKBENCH_PAGE_KEYS = [COMPARE_SOURCE_KEY, COMPARE_ACTIVE_KEY, DISTRIBUTION_LINK_KEY] as const;

/** Whether `raw` names a Module and a Motion, as the address of a trend does. Whether they exist needs the hierarchy. */
export function isTrendTarget(raw: string): boolean {
  const parts = raw.split('/');
  return parts.length === 2 && parts.every(isHwTimeHierarchyId);
}

export type EquipmentComparisonTarget = { equipmentId: string; params: HwTimeRunParams };

export function comparisonSubjectId({ equipmentId, params }: EquipmentComparisonTarget): string {
  return [equipmentId, params.moduleType, params.drillModule, params.drillMotion].join('/');
}

/** The name of a comparison, on its tab and in a row of «최근 본 화면». */
export const comparisonLabel = ({ equipmentId, params }: EquipmentComparisonTarget) =>
  `${equipmentId} · ${params.drillModule} · ${params.drillMotion}`;

export function readComparisonTarget(raw: string): EquipmentComparisonTarget | undefined {
  const parts = raw.split('/');
  const [equipmentId, moduleType, drillModule, drillMotion] = parts;
  if (parts.length !== 4 || !equipmentId || !moduleType || !drillModule || !drillMotion
    || !HW_TIME_EQUIPMENT_ID_PATTERN.test(equipmentId) || ![moduleType, drillModule, drillMotion].every(isHwTimeHierarchyId)) return;
  return { equipmentId, params: { moduleType, drillModule, drillMotion } };
}

/** The comparisons an address opens under its checks, in order. Whether one was measured needs a read. */
export function admittedComparisons(raws: readonly string[], selectionFor: HwTimeFilter['selectionFor']): EquipmentComparisonTarget[] {
  return [...new Set(raws)].flatMap(raw => {
    const target = readComparisonTarget(raw);
    if (!target) return [];
    const { moduleType, drillModule, drillMotion } = target.params;
    return selectionFor(moduleType).motionsByModule.get(drillModule)?.includes(drillMotion) ? [target] : [];
  });
}
