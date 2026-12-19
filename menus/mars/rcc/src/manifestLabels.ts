/** Labels the manifest and panel declarations name before any screen mounts. The message tables in `messages.ts` spread these, so each label is written once (#4380). */
import type { Text } from '@ap/contracts';

export const RCC_LABELS = {
  description: { ko: '프로세스 시간 분석', en: 'Process time analysis' },
  plannedDescription: { ko: '프로세스 시간 분석 (예정)', en: 'Process time (planned)' },
  cohort: { ko: '비교 묶음', en: 'Comparison cohort' },
  layer: { ko: 'Layer', en: 'Layer' },
  step: { ko: 'Step', en: 'Step' },
  stepLabel: { ko: 'Step {no} / Seq {seq}', en: 'Step {no} / Seq {seq}' },
} as const;
