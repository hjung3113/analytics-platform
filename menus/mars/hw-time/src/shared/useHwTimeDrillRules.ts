import { usePlatform } from '@ap/kernel';
import { usePageKeyRules, type PageKeyRule } from '@ap/components';
import type { HwTimeModuleType } from '../endpoints';
import { HW_TIME_DRILL } from './historySummary';
import { isHierarchyId, modulesForMotion } from './hierarchy';

/** Validate URL shape first, and membership after the applied equipment query has answered. */
export function useHwTimeDrillRules(types: readonly HwTimeModuleType[] | undefined, extra: readonly PageKeyRule[] = []) {
  const { pageParam } = usePlatform();
  const type = pageParam('moduleType');
  const motion = pageParam('drillMotion');
  const activeType = types?.find(item => item.id === type);
  const belongs = (key: string, raw: string) => {
    if (key === 'moduleType') return activeType !== undefined;
    if (key === 'drillMotion') return activeType?.motions.includes(raw) === true;
    return motion !== null && modulesForMotion(activeType, motion).includes(raw);
  };
  return usePageKeyRules([...extra, ...HW_TIME_DRILL.levels.map(({ key, label }, index) => ({
    key, label, valid: (raw: string) => isHierarchyId(raw) &&
      HW_TIME_DRILL.levels.slice(0, index).every(parent => pageParam(parent.key) !== null) &&
      (types === undefined || belongs(key, raw)),
  }))]);
}
