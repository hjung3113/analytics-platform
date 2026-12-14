import { HW_TIME_MOTION_COLORS, type HwTimeModuleType, type HwTimeMotionColors } from '../endpoints';

type MockModuleType = Pick<HwTimeModuleType, 'id' | 'modules' | 'motions'>;

/**
 * Synthetic Module types (#2329). `LK` is the mock's demo of the future Recipe-split state: the mock judges it against HTM bounds, every other type
 * answers `unjudgeable` / `recipe-unsplit` (advisor decision, PR Decisions). Screens never branch on a type id.
 */
const alternateType = { id: 'AL', modules: ['AL1'], motions: ['Equalize'] } as const satisfies MockModuleType;

const standardTypes = [
  { id: 'PM', modules: ['PM1', 'PM2', 'PM3', 'PM4'], motions: ['Chuck', 'Dechuck', 'Pump', 'Vent', 'Transfer'] },
  { id: 'TR', modules: ['TR1', 'TR2'], motions: ['Pick', 'Place', 'Rotate', 'Extend'] },
  { id: 'LK', modules: ['LK1', 'LK2'], motions: ['Pump', 'Vent', 'DoorOpen', 'DoorClose'] },
] as const satisfies readonly MockModuleType[];

const alternateTypeEquipment = 'CVD0150';
export const MOCK_MODULE_TYPES = [...standardTypes, alternateType] as const;

/**
 * Module–Motion pairs absent from the synthetic hardware topology (not applicable, never unmeasured).
 * Hierarchy, matrix, runs, Motion stats and raw table all read this one table.
 */
const ABSENT_MODULE_MOTIONS: readonly (readonly [moduleType: string, moduleId: string, motion: string])[] = [
  ['PM', 'PM4', 'Vent'],
];

export function hasModuleMotion(moduleType: string, moduleId: string, motion: string): boolean {
  const type = MOCK_MODULE_TYPES.find(item => item.id === moduleType);
  if (!type) return false;
  if (!(type.modules as readonly string[]).includes(moduleId)) return false;
  if (!(type.motions as readonly string[]).includes(motion)) return false;
  return !ABSENT_MODULE_MOTIONS.some(([t, mod, mot]) => t === moduleType && mod === moduleId && mot === motion);
}

export function applicableModulesFor(type: MockModuleType, motion: string): string[] {
  return type.modules.filter(moduleId => hasModuleMotion(type.id, moduleId, motion));
}

export function applicableMotionsFor(type: MockModuleType, moduleId: string): string[] {
  return type.motions.filter(motion => hasModuleMotion(type.id, moduleId, motion));
}

export function moduleTypesOf(equipmentId: string): readonly MockModuleType[] {
  return equipmentId === alternateTypeEquipment ? [alternateType] : standardTypes;
}

export function equipmentWithType(ids: readonly string[], moduleType: string): string[] {
  return ids.filter(id => hasModuleType(id, moduleType));
}

export function hasModuleType(equipmentId: string, moduleType: string): boolean {
  return moduleTypesOf(equipmentId).some(type => type.id === moduleType);
}

export const MOCK_MOTION_COLORS: HwTimeMotionColors = Object.fromEntries(
  [...new Set(MOCK_MODULE_TYPES.flatMap(type => [...type.motions]))].map((id, index) => [id, HW_TIME_MOTION_COLORS[index % HW_TIME_MOTION_COLORS.length]!]),
);
