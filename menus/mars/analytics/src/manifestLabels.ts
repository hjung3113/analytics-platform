/** Labels the manifest and panel declarations name before any screen mounts. The message tables in `messages.ts` spread these, so each label is written once (#4380). */
import type { Text } from '@ap/kernel';

export const CYCLE_PANEL_LABELS = {
  cycleTimeDrilldownCycleTimeSummary: { ko: "사이클타임 요약", en: "Cycle time summary" },
  cycleTimeDrilldownCycleTimeTrend: { ko: "사이클타임 추세", en: "Cycle time trend" },
  cycleTimeDrilldownCycleTimeDistribution: { ko: "사이클타임 분포", en: "Cycle time distribution" },
  cycleTimeDrilldownSlowExecutions2: { ko: "느린 실행", en: "Slow executions" },
} satisfies Record<string, Text>;

/** Local copy of the host mock-server definitions; mock tests keep both languages aligned. */
export const CYCLE_VERSION_TEXT = {
  '3': { ko: 'PRC 구간만, 큐 대기 제외', en: 'Process interval only, queue wait excluded' },
  '4': { ko: 'PRC 구간과 큐 대기 포함', en: 'Process interval plus queue wait included' },
} as const;

/** The cycle version note of the cycle time endpoint declarations; the message table names it as `endpointCycleVersionNote`. */
export const cycleVersionNote = {
  ko: `완료 Job 건수는 버전과 무관하고, 적용된 조건(Context)이 같을 때 두 화면에서 같습니다. Lot은 사이클타임 상세에만 적용되므로 Lot이 걸려 있으면 건수가 다를 수 있습니다. 생산성 개요는 cycle_time v4 (${CYCLE_VERSION_TEXT['4'].ko}), 사이클타임 상세 기본값은 v3 (${CYCLE_VERSION_TEXT['3'].ko})입니다. 그래서 P50·P95는 다를 수 있습니다.`,
  en: `Completed-job counts ignore version and match across the two screens only when the applied Context is the same; Lot applies on cycle-time detail only, so a Lot filter makes the counts differ. Productivity uses cycle_time v4 (${CYCLE_VERSION_TEXT['4'].en}); cycle-time detail defaults to v3 (${CYCLE_VERSION_TEXT['3'].en}), so P50/P95 can differ.`,
};
