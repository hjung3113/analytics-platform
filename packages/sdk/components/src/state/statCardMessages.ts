import type { Text } from '@ap/contracts';

/** Words only the stat card reads. Apart from `COMPONENTS_MESSAGES`, so they load with the card and not with every screen (#4900). */
export const STAT_CARD_MESSAGES = {
  // The previous value comes first (#2743 ②).
  statComparisonPrior: { ko: '이전 {value} · 전기 대비', en: 'Prior {value} · vs. prior period' },
  statComparisonNoChange: { ko: '변화 없음', en: 'No change' },
  statComparisonBand: { ko: '±{band} 이내', en: 'Within ±{band}' },
  statComparisonPriorLabel: { ko: '이전', en: 'Prior' },
  statComparisonUp: { ko: '증가', en: 'up' },
  statComparisonDown: { ko: '감소', en: 'down' },
  statComparisonImproved: { ko: '좋아짐', en: 'Improved' },
  statComparisonWorsened: { ko: '나빠짐', en: 'Worsened' },
} satisfies Record<string, Text>;
