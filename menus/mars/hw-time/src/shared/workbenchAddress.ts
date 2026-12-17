import { HW_TIME_EQUIPMENT_ID_PATTERN, isHwTimeHierarchyId, type HwTimeRunParams } from '../endpoints';

export const COMPARE_SOURCE_KEY = 'compareSource';
export const COMPARE_ACTIVE_KEY = 'compareActive';
export const DISTRIBUTION_LINK_KEY = 'distributionLink';
export const DISTRIBUTION_DETACHED = 'detached';
export const WORKBENCH_PAGE_KEYS = [COMPARE_SOURCE_KEY, COMPARE_ACTIVE_KEY, DISTRIBUTION_LINK_KEY] as const;

export type EquipmentComparisonTarget = { equipmentId: string; params: HwTimeRunParams };

export function comparisonSubjectId({ equipmentId, params }: EquipmentComparisonTarget): string {
  return [equipmentId, params.moduleType, params.drillModule, params.drillMotion].join('/');
}

export function readComparisonTarget(raw: string): EquipmentComparisonTarget | undefined {
  const parts = raw.split('/');
  const [equipmentId, moduleType, drillModule, drillMotion] = parts;
  if (parts.length !== 4 || !equipmentId || !moduleType || !drillModule || !drillMotion
    || !HW_TIME_EQUIPMENT_ID_PATTERN.test(equipmentId) || ![moduleType, drillModule, drillMotion].every(isHwTimeHierarchyId)) return;
  return { equipmentId, params: { moduleType, drillModule, drillMotion } };
}
