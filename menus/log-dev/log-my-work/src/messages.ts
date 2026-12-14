/** UI messages for @ap/menu-log-my-work (내 로그 검증 대기, #3428). */
import type { Text } from '@ap/kernel';
import type { VfMyQueueOrder, VfReviewKind, VfWaitingReason } from './endpoints';

export const messages = {
  /** The screen name; the menu label reads this too, so the two cannot drift (#3690). */
  title: { ko: '검수 대기', en: 'Review queue' },
  scope: { ko: '내가 결정할 수 있는 로그 검증 항목', en: 'Log validation items you can decide on' },
  deniedTitle: { ko: '로그 검증 항목 결정 권한이 없습니다.', en: 'You do not have permission to decide log validation items.' },
  /** The permission refresh and the menu reopen are the two ways back: a read that was refused stays refused until one of them (no retry button, #3728). */
  deniedBody: {
    ko: '이 화면은 내가 결정할 수 있는 로그 검증 항목을 보여 줍니다. 로그 검증 항목에 확인, 거절 또는 미확인 종료를 기록하려면 관리자에게 ‘로그 검증 항목 결정’ 권한을 요청해 주세요. 권한을 받은 뒤에는 권한 정보가 갱신될 때까지 기다리거나 메뉴를 다시 열어 주세요.',
    en: 'This screen shows the log validation items you can decide. To record a confirmation, rejection or unresolved close on a log validation item, ask an administrator for the ‘Decide log validation items’ permission. After the permission is granted, wait for the permission refresh or reopen this menu.',
  },
  /** The denial body when the card offers the request form itself (L-03, #3764). */
  deniedRequestBody: {
    ko: '이 화면은 내가 결정할 수 있는 로그 검증 항목을 보여 줍니다. 로그 검증 항목에 확인, 거절 또는 미확인 종료를 기록하려면 ‘로그 검증 항목 결정’ 권한을 요청하세요.',
    en: 'This screen shows the log validation items you can decide. To record a confirmation, rejection or unresolved close on a log validation item, request the ‘Decide log validation items’ permission.',
  },
  cursorReset: { ko: '목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.', en: 'List criteria changed; reloaded from the first page.' },
  emptyTitle: { ko: '결정할 로그 검증 항목이 없습니다.', en: 'No log validation items to decide.' },
  emptyBody: { ko: '보류 중인 항목은 결정할 수 없어 여기 나오지 않습니다.', en: 'Items on hold cannot be decided and are not shown here.' },
  round: { ko: '모델 · 차수', en: 'Model · Round' },
  roundNumber: { ko: '{seq}차', en: 'Round {seq}' },
  roundCount: { ko: '{count}건', en: '{count} items' },
  item: { ko: '로그 검증 항목', en: 'Log validation item' },
  openItem: { ko: '로그 검증 항목 {itemId} 열기', en: 'Open log validation item {itemId}' },
  kind: { ko: '종류', en: 'Kind' },
  reviewKindDefect: { ko: '결함 후보', en: 'Defect candidate' },
  reviewKindReview: { ko: '검토 후보', en: 'Review candidate' },
  waitingReason: { ko: '대기 사유', en: 'Waiting reason' },
  waitingReasonUndecided: { ko: '결정 필요', en: 'Decision needed' },
  waitingReasonBindingChanged: { ko: '근거 변경 · 다시 결정', en: 'Evidence changed · Re-decide' },
  waitingSince: { ko: '대기 시작', en: 'Waiting since' },
  requestDiscriminator: { ko: '요청 {prefix}', en: 'request {prefix}' },
  sort: { ko: '정렬', en: 'Sort' },
  orderOldest: { ko: '대기 시작 오래된 순', en: 'Waiting since (oldest)' },
  orderNewest: { ko: '대기 시작 최신순', en: 'Waiting since (newest)' },
  pageSummary: { ko: '{total}건 · {page}페이지', en: '{total} items · page {page}' },
  previous: { ko: '이전', en: 'Previous' },
  next: { ko: '다음', en: 'Next' },
} as const satisfies Record<string, Text>;

export type MyQueueMessageKey = keyof typeof messages;

export const REVIEW_KIND_KEY: Record<VfReviewKind, MyQueueMessageKey> = {
  defect_candidate: 'reviewKindDefect',
  review_candidate: 'reviewKindReview',
};

export const WAITING_REASON_KEY: Record<VfWaitingReason, MyQueueMessageKey> = {
  undecided: 'waitingReasonUndecided',
  binding_changed: 'waitingReasonBindingChanged',
};

export const ORDER_OPTION_KEY: Record<VfMyQueueOrder, MyQueueMessageKey> = {
  oldest: 'orderOldest',
  newest: 'orderNewest',
};
