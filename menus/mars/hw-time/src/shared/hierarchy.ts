import { isRecord } from '@ap/contracts';
import type { HwTimeModuleType } from '../endpoints';

export const NO_TYPES: readonly HwTimeModuleType[] = [];

/** Slash delimits hierarchy and trend paths. The row label uses the middle-dot separator. */
export const isHierarchyId = (value: string): boolean =>
  value.trim().length > 0 && !value.startsWith('~') && !value.includes('\0') && !value.includes('/') && !value.includes(' · ');

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === 'string' && isHierarchyId(id)) &&
    new Set(value).size === value.length;
}

export function isHwTimeHierarchy(value: unknown): value is readonly HwTimeModuleType[] {
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  return value.every(type => {
    if (!isRecord(type) || typeof type.id !== 'string' || !isHierarchyId(type.id) || seen.has(type.id)) return false;
    const { modules, motions, modulesByMotion } = type;
    if (!isIdList(modules) || !isIdList(motions) || !isRecord(modulesByMotion)) return false;
    seen.add(type.id);
    return motions.every(motion => {
      const branch = Object.hasOwn(modulesByMotion, motion) ? modulesByMotion[motion] : undefined;
      return isIdList(branch) && branch.every(id => modules.includes(id));
    });
  });
}

export function modulesForMotion(type: HwTimeModuleType | undefined, motion: string): readonly string[] {
  return type && Object.hasOwn(type.modulesByMotion, motion) ? type.modulesByMotion[motion]! : [];
}

export function typeForTrend(types: readonly HwTimeModuleType[], target: string, preferred?: string | null): HwTimeModuleType | undefined {
  const [module, motion, extra] = target.split('/');
  if (extra !== undefined || !module || !motion || !isHierarchyId(module) || !isHierarchyId(motion)) return;
  const candidates = types.filter(type => modulesForMotion(type, motion).includes(module));
  return candidates.find(type => type.id === preferred) ?? candidates[0];
}
