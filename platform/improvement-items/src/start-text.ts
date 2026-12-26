import { useI18n } from '@ap/kernel';
import type { Text } from '@ap/contracts';

/**
 * The words every page loads at its start (#4648): what the home card (`HomeAssignments`), the analysis menu item (`analysis-actions`) and
 * `model.ts` read. All other words live in `messages.ts` and load with the screens; it builds on this table, so never import it here.
 */
export const START_MESSAGES = {

  // HomeAssignments
  homeAssignmentsOpenImprovementItemsAssignedToMe: { ko: '{homeTitle} {total}건', en: '{total} open improvement items assigned to me' },
  homeAssignmentsItems: { ko: '{total}건', en: '{total} items' },
  homeAssignmentsDoneAwaitingEffectCheck: { ko: '조치 완료 · 효과 확인 대기 {waiting}건', en: 'Done · Awaiting effect check: {waiting}' },

  // model
  modelUnknownStart: { ko: '시작 미상', en: 'Unknown start' },
  modelUnknownEnd: { ko: '종료 미상', en: 'Unknown end' },
} satisfies Record<string, Text>;

export const START_COPY = {
  ko: {
    homeTitle: '내 담당 개선 아이템', homeZero: '담당 건수 없음', homeOpen: '내 담당 목록 열기', homeDenied: '담당 건수를 볼 권한이 없습니다.', homeFailed: '담당 건수를 불러오지 못했습니다.',
    create: '개선 아이템 남기기', entryDenied: '개선 아이템을 열 권한이 없습니다.', entryNoManage: '개선 아이템을 만들 권한이 없습니다.', retry: '다시 시도', loading: '불러오는 중…',
  },
  en: {
    homeTitle: 'My improvement items', homeZero: 'No assigned items', homeOpen: 'Open assigned items', homeDenied: 'You do not have permission to view assignment counts.', homeFailed: 'Could not load assignment counts.',
    create: 'Record improvement item', entryDenied: 'You do not have permission to open improvement items.', entryNoManage: 'You do not have permission to create improvement items.', retry: 'Retry', loading: 'Loading…',
  },
};
export function useStartCopy() { return START_COPY[useI18n().lang]; }
