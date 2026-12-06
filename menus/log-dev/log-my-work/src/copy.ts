/** UI copy for @ap/menu-log-my-work (내 로그 검증 대기, #3428). */
import type { Text } from '@ap/kernel';
import type { VfMyQueueOrder, VfReviewKind, VfWaitingReason } from './endpoints';

export const copy = {
  /** The screen name; the menu label reads this too, so the two cannot drift (#3690). */
  title: { ko: '내 로그 검증 대기', en: 'My log validation queue' } satisfies Text,
  scope: '내가 결정할 수 있는 로그 검증 항목',
  loading: '불러오는 중…',
  deniedTitle: '로그 검증 항목 결정 권한이 없습니다.',
  deniedBody: '이 화면은 내가 결정할 수 있는 로그 검증 항목을 보여 줍니다. 로그 검증 항목에 확인, 거절 또는 미확인 종료를 기록하려면 관리자에게 ‘VF 검토 항목 결정’ 권한을 요청해 주세요.',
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
