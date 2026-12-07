/** UI copy for @ap/menu-log-cross (로그 검증 결함 큐, #3427). */
import type { Text } from '@ap/kernel';
import type { VfApplyState, VfDefectsOrder, VfDefectsPeriod } from './endpoints';

export const copy = {
  /** The screen name; the menu label reads this too, so the two cannot drift (#3690). */
  title: { ko: '로그 검증 결함 큐', en: 'Log validation defects' } satisfies Text,
  scope: '로그 검증에서 사람이 결함으로 확인한 항목을 조회합니다. 근거가 바뀐 결정은 다시 확인될 때까지 빠집니다.',
  loading: '불러오는 중…',
  denied: '읽기 권한이 없습니다. 관리자에게 요청해 주세요.',
  loadError: '데이터를 불러오지 못했습니다.',
  retry: '다시 시도',
  cursorReset: '목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.',
  emptyDefects: '확인된 결함이 없습니다.',
  resetFilters: '필터 초기화',
  unknownActor: '이름 확인 불가',
  noneValue: '—',
  round: '모델 · Round',
  item: '로그 검증 항목',
  reason: '사유',
  software: 'SW',
  applied: '적용',
  confirmedBy: '확인한 사람',
  confirmedAt: '확인 시각',
  issue: '사람 등록 항목',
  viewIssue: '사람 등록 항목 열기',
  openItem: (itemId: string) => `${itemId} Round 항목 열기`,
  applyState: {
    applied: '적용됨',
    changed: '적용 뒤 변경',
    unapplied: '미적용',
  } satisfies Record<VfApplyState, string>,
  model: '모델',
  allModels: '모든 모델',
  modelOption: (code: string, count: number) => `${code} · ${count}건`,
  /** The selected model is absent from the current response; no code from an earlier response is shown (#3427 F2). */
  selectedModelEmpty: '선택한 모델 · 0건',
  period: '확인 기간',
  periodOption: {
    all: '전체 기간',
    '7d': '최근 7일',
    '30d': '최근 30일',
  } satisfies Record<VfDefectsPeriod, string>,
  sort: '정렬',
  orderOption: {
    newest: '확인 시각 최신순',
    oldest: '확인 시각 오래된 순',
  } satisfies Record<VfDefectsOrder, string>,
  pageSummary: (total: number, page: number) => `${total}건 · ${page}페이지`,
  previous: '이전',
  next: '다음',
  reconfirmHeading: (total: number) => `근거 변경으로 재확인 대기 ${total}건`,
  reconfirmClosedCount: (closedTotal: number) => `닫힌 Round ${closedTotal}건`,
  reconfirmStatus: '상태',
  reconfirmPending: '재확인 대기',
  reconfirmReadOnly: '읽기 전용',
  previousConfirmedBy: '이전 확인',
  previousConfirmedAt: '이전 확인 시각',
} as const;
