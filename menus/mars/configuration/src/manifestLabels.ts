/** Labels the manifest and panel declarations name before any screen mounts. The message tables in `messages.ts` spread these, so each label is written once (#4380). */
import type { Text } from '@ap/contracts';

export const CONFIGURATION_LABELS = {
  hwDays: { ko: 'HW Time 날짜', en: 'HW Time days' },
  title: { ko: 'Configuration', en: 'Configuration' },
  trend: { ko: '설정값 추세', en: 'Configuration trend' },
  trendItem: { ko: '추세 항목', en: 'Trend item' },
} satisfies Record<string, Text>;
