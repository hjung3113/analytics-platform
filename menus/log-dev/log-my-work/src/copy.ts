/** UI copy for @ap/menu-log-my-work (내 로그 검증 대기, #3428). */
import { useI18n, type Lang, type Text } from '@ap/kernel';
import type { VfMyQueueOrder, VfReviewKind, VfWaitingReason } from './endpoints';

export const copy = {
  /** The screen name; the menu label reads this too, so the two cannot drift (#3690). */
  title: { ko: '내 로그 검증 대기', en: 'My log validation queue' } satisfies Text,
  scope: '내가 결정할 수 있는 로그 검증 항목',
  loading: '불러오는 중…',
  deniedTitle: '로그 검증 항목 결정 권한이 없습니다.',
  /** The permission refresh and the menu reopen are the two ways back: a read that was refused stays refused until one of them (no retry button, #3728). */
  deniedBody: { ko: '이 화면은 내가 결정할 수 있는 로그 검증 항목을 보여 줍니다. 로그 검증 항목에 확인, 거절 또는 미확인 종료를 기록하려면 관리자에게 ‘로그 검증 항목 결정’ 권한을 요청해 주세요. 권한을 받은 뒤에는 권한 정보가 갱신될 때까지 기다리거나 메뉴를 다시 열어 주세요.', en: 'This screen shows the log validation items you can decide. To record a confirmation, rejection or unresolved close on a log validation item, ask an administrator for the ‘Decide log validation items’ permission. After the permission is granted, wait for the permission refresh or reopen this menu.' } satisfies Text,
  loadError: '데이터를 불러오지 못했습니다.',
  retry: '다시 시도',
  cursorReset: '목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.',
  emptyTitle: '결정할 로그 검증 항목이 없습니다.',
  emptyBody: '보류 중인 항목은 결정할 수 없어 여기 나오지 않습니다.',
  round: '모델 · Round',
  roundCount: (count: number) => `${count}건`,
  item: '로그 검증 항목',
  openItem: (itemId: string) => `${itemId} Round 항목 열기`,
  kind: '종류',
  reviewKind: {
    defect_candidate: '결함 후보',
    review_candidate: '검토 후보',
  } satisfies Record<VfReviewKind, string>,
  waitingReason: '대기 사유',
  waitingReasonLabel: {
    undecided: '결정 필요',
    binding_changed: '근거 변경 · 다시 결정',
  } satisfies Record<VfWaitingReason, string>,
  waitingSince: '대기 시작',
  sort: '정렬',
  orderOption: {
    oldest: '대기 시작 오래된 순',
    newest: '대기 시작 최신순',
  } satisfies Record<VfMyQueueOrder, string>,
  pageSummary: (total: number, page: number) => `${total}건 · ${page}페이지`,
  previous: '이전',
  next: '다음',
} as const;

const copyEn: { [K in keyof typeof copy]: typeof copy[K] extends Text ? Text : typeof copy[K] extends (...a: infer A) => string ? (...a: A) => string : typeof copy[K] extends Record<string, string> ? Record<keyof typeof copy[K], string> : string } = {
  title: copy.title,
  scope: 'Log validation items you can decide',
  loading: 'Loading…',
  deniedTitle: 'You do not have permission to decide log validation items.',
  deniedBody: copy.deniedBody,
  loadError: 'Could not load data.',
  retry: 'Retry',
  cursorReset: 'List criteria changed; reloaded from the first page.',
  emptyTitle: 'No log validation items to decide.',
  emptyBody: 'Items on hold cannot be decided and are not shown here.',
  round: 'Model · Round',
  roundCount: count => `${count} items`,
  item: 'Log validation item',
  openItem: itemId => `Open ${itemId} Round item`,
  kind: 'Kind',
  reviewKind: { defect_candidate: 'Defect candidate', review_candidate: 'Review candidate' },
  waitingReason: 'Waiting reason',
  waitingReasonLabel: { undecided: 'Decision needed', binding_changed: 'Evidence changed · Re-decide' },
  waitingSince: 'Waiting since',
  sort: 'Sort',
  orderOption: { oldest: 'Waiting since (oldest)', newest: 'Waiting since (newest)' },
  pageSummary: (total, page) => `${total} items · page ${page}`,
  previous: 'Previous',
  next: 'Next',
};

const copyByLang: Record<Lang, typeof copyEn> = { ko: copy, en: copyEn };
export const useMyQueueCopy = () => copyByLang[useI18n().lang];
