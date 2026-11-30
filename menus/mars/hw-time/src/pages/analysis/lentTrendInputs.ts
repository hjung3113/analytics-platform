import { normalizeSet } from '@ap/contracts';
import { isHierarchyId } from '../../shared/hierarchy';
import type { LentPanelProps } from '@ap/kernel';
import { HW_TIME_LENT_EQUIPMENT_LIMIT, type HwTimeRunQueryParams } from '../../endpoints';

export function readLentTrendInputs({ page, context }: LentPanelProps['inputs']): { params: HwTimeRunQueryParams } | { missing: string } {
  const selection = context.selection;
  if (!selection?.length || selection.length > HW_TIME_LENT_EQUIPMENT_LIMIT) return { missing: 'selection' };
  let equipmentIds: string[];
  try {
    equipmentIds = normalizeSet(selection, 'selection');
  } catch {
    return { missing: 'selection' };
  }
  if (equipmentIds.length !== selection.length) return { missing: 'selection' };
  const { moduleType, drillModule, drillMotion } = page;
  if (typeof moduleType !== 'string' || !isHierarchyId(moduleType)) return { missing: 'moduleType' };
  if (typeof drillModule !== 'string' || !isHierarchyId(drillModule)) return { missing: 'drillModule' };
  if (typeof drillMotion !== 'string' || !isHierarchyId(drillMotion)) return { missing: 'drillMotion' };
  // The receiver supplies exact equipment. The scoped runs endpoint validates the target against that population.
  const drill = { moduleType, drillModule, drillMotion };
  return equipmentIds.length === 1 ? { params: { ...drill, equipmentId: equipmentIds[0]! } } : { params: { ...drill, equipmentIds } };
}
