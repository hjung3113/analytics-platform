import type { ViewVisibility } from '@ap/contracts';
import { formatText, type Text } from '@ap/kernel';

type Lang = 'ko' | 'en';

export const REVIEW_MESSAGES = {
  svPrivate: { ko: '나만', en: 'Only me' },
  svOfficial: { ko: '공식', en: 'Official' },
  svPeopleCount: { ko: '사람 {count}명', en: '{count} people' },
  svGroupsPlural: { ko: '그룹', en: 'Groups' },
  svPartNoChanges: { ko: '변경 내용이 전달되지 않았습니다.', en: 'No change summary was provided.' },
  svReviewChanges: { ko: '이전 승인본과 차이', en: 'Changes from the approved copy' },
  svReviewRequestDetails: { ko: '신청 내용', en: 'Request details' },
  svReviewAudience: { ko: '승인 후 공개 대상', en: 'Audience after approval' },
  svReviewMetric: { ko: '쓰인 지표 버전', en: 'Saved metric version' },
  svReviewStage: { ko: '승인 단계', en: 'Approval stage' },
  svReviewSpaceApprover: { ko: '{space} 시스템 승인자', en: '{space} system approver' },
  svReviewApprover: { ko: '시스템 승인자', en: 'System approver' },
  svReviewApproved: { ko: '승인본 화면 보기', en: 'Show approved copy' },
} as const satisfies Record<string, Text>;

/** Audience label; group names come from the caller (`groupNames`), unknown ids stay countable. */
export function visibilityText(visibility: ViewVisibility, lang: Lang, groupNames: Readonly<Record<string, string>> = {}): string {
  switch (visibility.kind) {
    case 'private': return formatText(REVIEW_MESSAGES.svPrivate, lang);
    case 'official': return formatText(REVIEW_MESSAGES.svOfficial, lang);
    case 'people': return formatText(REVIEW_MESSAGES.svPeopleCount, lang, { count: visibility.userIds.length });
    case 'groups': return visibility.groupIds.map(id => groupNames[id] ?? id).join(', ') || formatText(REVIEW_MESSAGES.svGroupsPlural, lang);
  }
}
