/** Labels the manifest and panel declarations name before any screen mounts. The message tables in `messages.ts` spread these, so each label is written once (#4380). */
import type { Text } from '@ap/kernel';

export const HW_TIME_NEW_PANEL_LABELS = {
  donut: { ko: '판정 비율 도넛', en: 'Verdict share' },
  equipmentDays: { ko: '설비 × 날짜 히트맵', en: 'Equipment × day heatmap' },
  boundHistory: { ko: 'HTM 기준 변경 이력', en: 'HTM bound history' },
  date: { ko: '날짜', en: 'Date' },
  pareto: { ko: '상한 초과 파레토', en: 'Upper-limit exceedance Pareto' },
  dayBasis: { ko: '일별', en: 'By day' },
  verdict: { ko: '판정', en: 'Verdict' },
  normal: { ko: '정상', en: 'Normal' },
  over: { ko: '상한 초과', en: 'Over upper limit' },
  under: { ko: '하한 미달', en: 'Under lower limit' },
  unjudgeable: { ko: '판정 불가', en: 'Unjudgeable' },
} as const;

/** The other views of a step (`drill.viewKeys`). */
export const HW_TIME_VIEW_LABELS = {
  runs: { ko: '회차 원본', en: 'Source runs' },
} as const;

export const HW_TIME_OVERVIEW_LABELS = {
  moduleType: { ko: 'Module 타입', en: 'Module type' },
  modules: { ko: 'Module', en: 'Module' },
  motions: { ko: 'Motion', en: 'Motion' },
  equipment: { ko: '설비', en: 'Equipment' },
} satisfies Record<string, Text>;

export const HW_TIME_STEPPED_LABELS = {
  heatmap: { ko: '설비 × Module 히트맵', en: 'Equipment × Module heatmap' },
  trend: { ko: 'HTM 추세', en: 'HTM trend' },
  scatter: { ko: '분포', en: 'Distribution' },
  distributionCatalog: { ko: '분포 · 히스토그램', en: 'Distribution · Histogram' },
  motionTable: { ko: 'HTM 판정 표', en: 'HTM judgement table' },
  moduleMotions: { ko: '{module} · Motion별', en: '{module} · By Motion' },
  table: { ko: '원본 표', en: 'Source table' },
  needsType: { ko: 'Module 타입 선택 시 표시', en: 'Choose a Module type to view' },
  needsModule: { ko: 'Module 선택 시 표시', en: 'Choose a Module to view' },
  needsPoint: { ko: 'Module과 Motion 또는 막대 지점 선택 시 표시', en: 'Choose Module and Motion, or a bar point to view' },
  needsStep4: { ko: 'Module 단계에서 볼 수 있음', en: 'Available at the Module step' },
} as const;

/** The three answers of the linked trend layout. */
export const HW_TIME_ANSWER_LABELS = {
  breakdown: { ko: '설비별 평균', en: 'Mean by equipment' },
  linkedDistribution: { ko: '구간 분포', en: 'Range distribution' },
  equipmentList: { ko: '설비 목록', en: 'Equipment list' },
} as const;

export const HW_TIME_CHART_LABELS = {
  moduleSeconds: { ko: 'Module 평균 동작시간', en: 'Module mean operation time' },
  motionSeconds: { ko: 'Motion 평균 동작시간', en: 'Motion mean operation time' },
} as const;

export const HW_TIME_LABELS = {
  endpointHwTimeUnit: { ko: "초", en: "s" },
  filterModule: { ko: "선택한 Module", en: "Selected Module" },
  filterMotion: { ko: "선택한 Motion", en: "Selected Motion" },
  filterNoneSelected: { ko: "선택한 항목 없음", en: "Nothing selected" },
  filterSplit: { ko: "Recipe/PPID 구분", en: "Recipe/PPID split" },
} satisfies Record<string, Text>;
