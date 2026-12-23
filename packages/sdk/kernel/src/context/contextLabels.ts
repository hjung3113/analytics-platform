import type { ContextKey, Text } from '@ap/contracts';

/** Display name of each Context key: one source for the Registry, query, platform and component copies. */
export const CONTEXT_LABELS: Record<ContextKey, Text> = {
  time: { ko: '기간', en: 'Period' },
  roomNames: { ko: '공정', en: 'Process' },
  line: { ko: 'Line', en: 'Line' },
  prcGroup: { ko: 'PRC 그룹', en: 'PRC group' },
  condition: { ko: '설비 그룹 조건', en: 'Group condition' },
  selection: { ko: '설비 선택', en: 'Equipment selection' },
  lot: { ko: 'Lot', en: 'Lot' },
  ppid: { ko: 'PPID', en: 'PPID' },
  recipe: { ko: 'Recipe', en: 'Recipe' },
  metric: { ko: '지표·버전', en: 'Metric & version' },
};
