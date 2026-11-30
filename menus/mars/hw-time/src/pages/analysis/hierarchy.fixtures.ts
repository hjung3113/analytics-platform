import type { HwTimeModuleType } from '../../endpoints';

export const fixtureTypes = [
  { id: 'PM', modules: ['PM1', 'PM2'], motions: ['Chuck', 'Dechuck', 'Pump', 'Vent', 'Transfer'] },
  { id: 'TR', modules: ['TR1', 'TR2'], motions: ['Pick', 'Place', 'Rotate', 'Extend'] },
  { id: 'LK', modules: ['LK1', 'LK2'], motions: ['Pump', 'Vent', 'DoorOpen', 'DoorClose'] },
  { id: 'AL', modules: ['AL1'], motions: ['Equalize'] },
] as const;
export const fixtureHierarchy: readonly HwTimeModuleType[] = fixtureTypes
  .filter(type => type.id !== 'AL').map(type => {
    const modules = [...type.modules];
    return { ...type, modules, modulesByMotion: Object.fromEntries(type.motions.map(motion => [motion, modules])) };
  });
