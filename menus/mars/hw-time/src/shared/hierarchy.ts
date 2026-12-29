import { isRecord } from '@ap/contracts';
import { isHwTimeHierarchyId, type HwTimeModuleType } from '../endpoints';

export const NO_TYPES: readonly HwTimeModuleType[] = [];

/** The declared hierarchy ID rule (`endpoints.ts`), shared by the mock and every client check. */
export const isHierarchyId = isHwTimeHierarchyId;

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
    if (Object.keys(modulesByMotion).length !== motions.length) return false;
    seen.add(type.id);
    return motions.every(motion => {
      const branch = Object.hasOwn(modulesByMotion, motion) ? modulesByMotion[motion] : undefined;
      return isIdList(branch) && branch.every(id => modules.includes(id));
    });
  });
}

export function modulesForMotion(type: HwTimeModuleType | undefined, motion: string): readonly string[] {
  return type && Object.hasOwn(type.modulesByMotion, motion) ? type.modulesByMotion[motion] ?? [] : [];
}

export type CheckedAxes = { modules: readonly string[]; motions: readonly string[] };

/** The checkbox of a type in the hierarchy. It stands for the type's Motions; its Modules are checked one by one. */
export function typeCheck(type: HwTimeModuleType, { motions }: Pick<CheckedAxes, 'motions'>): boolean | 'mixed' {
  if (motions.length === type.motions.length) return true;
  return motions.length === 0 ? false : 'mixed';
}

/** The applicable checked Motions of each checked Module, in hierarchy order. */
export function checkedMotionsByModule(type: HwTimeModuleType, checks: CheckedAxes): ReadonlyMap<string, readonly string[]> {
  const byModule = new Map<string, string[]>(checks.modules.map(id => [id, []]));
  for (const motion of checks.motions) {
    for (const module of modulesForMotion(type, motion)) byModule.get(module)?.push(motion);
  }
  return new Map([...byModule].filter(([, motions]) => motions.length > 0));
}

export function resolveTrendTarget(types: readonly HwTimeModuleType[], target: string, preferred?: string | null) {
  const [moduleId, motionId, extra] = target.split('/');
  if (extra !== undefined || !moduleId || !motionId || !isHierarchyId(moduleId) || !isHierarchyId(motionId)) return;
  const candidates = types.filter(type => modulesForMotion(type, motionId).includes(moduleId));
  const type = candidates.find(type => type.id === preferred) ?? candidates[0];
  return type && { type, moduleId, motionId };
}

export function typeForTrend(types: readonly HwTimeModuleType[], target: string, preferred?: string | null): HwTimeModuleType | undefined {
  return resolveTrendTarget(types, target, preferred)?.type;
}
