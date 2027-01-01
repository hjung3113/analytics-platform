import { isAnswered, sameGlobal, type ApiResponse, type GlobalContext } from '@ap/contracts';
import { emptyCauses } from '@ap/components';

export interface EquipmentClearOpening {
  readonly userId: string;
  readonly revision: number;
  readonly global: GlobalContext;
  readonly typeId: string | null;
  readonly motionId: string | null;
  readonly moduleId: string | null;
}

export interface EquipmentClearCurrent extends EquipmentClearOpening {
  readonly selectedEquipment: readonly string[];
}

/**
 * Whether the equipment-cleared notice from an accepted saved-view opening still holds.
 * Compares GlobalContext using the platform's own URL-codec equality (`sameGlobal`), never serialized text.
 */
export function equipmentClearHolds(
  opened: EquipmentClearOpening | null,
  current: EquipmentClearCurrent,
): boolean {
  if (opened === null) return false;
  return opened.userId === current.userId
    && opened.revision === current.revision
    && opened.typeId === current.typeId
    && opened.motionId === current.motionId
    && opened.moduleId === current.moduleId
    && current.selectedEquipment.length === 0
    && sameGlobal(opened.global, current.global);
}

/**
 * Only a conclusive population answer (not a confirmed empty cause such as missing collection/coverage)
 * may explain that selected equipment does not match the current conditions (06 §19, COM-05).
 */
export function isConclusivePopulation(
  response: Pick<ApiResponse<unknown>, 'outcome' | 'assessments'> | null | undefined,
): boolean {
  if (!response || !isAnswered(response.outcome)) return false;
  return response.outcome !== 'empty' || emptyCauses(response).length === 0;
}
