import { missingRequiredContext, normalizeSet } from '@ap/contracts';
import { isHierarchyId } from '../../shared/hierarchy';
import type { LentPanelProps } from '@ap/kernel';
import { HW_TIME_LENT_EQUIPMENT_LIMIT, HW_TIME_TARGET_KEYS, type HwTimeRunQueryParams } from '../../endpoints';

export function readLentTrendInputs({ page, context }: LentPanelProps['inputs']): { params: HwTimeRunQueryParams } | { missing: string } {
  const { moduleType, drillModule, drillMotion } = page;
  let equipmentIds: string[] | null = null;
  if (context.selection !== null) {
    if (!context.selection.length || context.selection.length > HW_TIME_LENT_EQUIPMENT_LIMIT) return { missing: 'selection' };
    try {
      equipmentIds = normalizeSet(context.selection, 'selection');
    } catch {
      return { missing: 'selection' };
    }
    if (equipmentIds.length !== context.selection.length) return { missing: 'selection' };
  } else if (missingRequiredContext(HW_TIME_TARGET_KEYS, context).length === HW_TIME_TARGET_KEYS.length) {
    return { missing: 'selection' };
  }
  if (typeof moduleType !== 'string' || !isHierarchyId(moduleType)) return { missing: 'moduleType' };
  if (typeof drillModule !== 'string' || !isHierarchyId(drillModule)) return { missing: 'drillModule' };
  if (typeof drillMotion !== 'string' || !isHierarchyId(drillMotion)) return { missing: 'drillMotion' };
  const drill = { moduleType, drillModule, drillMotion };
  if (equipmentIds === null) return { params: drill };
  const [equipmentId] = equipmentIds;
  return equipmentIds.length === 1 && equipmentId !== undefined ? { params: { ...drill, equipmentId } } : { params: { ...drill, equipmentIds } };
}
