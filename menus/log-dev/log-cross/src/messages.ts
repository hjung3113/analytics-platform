/** UI messages for @ap/menu-log-cross (로그 검증 결함 큐, #3427). */
import type { Text } from '@ap/kernel';
import { DEFECTS_LABELS } from './manifestLabels';
import type { VfApplyState, VfDefectsOrder, VfDefectsPeriod } from './endpoints';

export const messages = {
  /** The screen name; the menu label reads this too, so the two cannot drift (#3690). */
  ...DEFECTS_LABELS,
  scope: {
    ko: '로그 검증에서 사람이 결함으로 확인한 항목을 조회합니다. 근거가 바뀐 결정은 다시 확인될 때까지 빠집니다.',
    en: 'Confirmed log validation defects (excludes items needing reconfirmation).',
  },
  cursorReset: { ko: '목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.', en: 'List criteria changed; reloaded from the first page.' },
  emptyDefects: { ko: '확인된 결함이 없습니다.', en: 'No confirmed defects.' },
  loadFailedEmpty: { ko: '목록을 불러오지 못해 표시할 행이 없습니다.', en: 'No rows to show because the list could not be read.' },
  resetFilters: { ko: '필터 초기화', en: 'Reset filters' },
  unknownActor: { ko: '이름 확인 불가', en: 'Name unavailable' },
  noneValue: { ko: '—', en: '—' },
  round: { ko: '모델 · 차수', en: 'Model · Round' },
  roundNumber: { ko: '{seq}차', en: 'Round {seq}' },
  item: { ko: '로그 검증 항목', en: 'Log validation item' },
  reason: { ko: '사유', en: 'Reason' },
  software: { ko: 'SW', en: 'SW' },
  applied: { ko: '적용', en: 'Applied' },
  confirmedBy: { ko: '확인한 사람', en: 'Confirmed by' },
  confirmedAt: { ko: '확인 시각', en: 'Confirmed at' },
  issue: { ko: '사람 등록 항목', en: 'Reported item' },
  viewIssue: { ko: '사람 등록 항목 열기', en: 'Open item' },
  openItem: { ko: '로그 검증 항목 {itemId} 열기', en: 'Open log validation item {itemId}' },
  applyStateApplied: { ko: '적용됨', en: 'Applied' },
  applyStateChanged: { ko: '적용 뒤 변경', en: 'Changed post-apply' },
  applyStateUnapplied: { ko: '미적용', en: 'Not applied' },
  model: { ko: '모델', en: 'Model' },
  allModels: { ko: '모든 모델', en: 'All models' },
  modelOption: { ko: '{code} · {count}건', en: '{code} · {count}' },
  /** The selected model is absent from the current response; no code from an earlier response is shown (#3427 F2). */
  selectedModelEmpty: { ko: '선택한 모델 · 0건', en: 'Selected model · 0' },
  /** Placeholder label for the selected model while a new read is in flight. */
  selectedModel: { ko: '선택한 모델', en: 'Selected model' },
  period: { ko: '확인 기간', en: 'Confirmed period' },
  periodAll: { ko: '전체 기간', en: 'All time' },
  period7d: { ko: '최근 7일', en: 'Last 7 days' },
  period30d: { ko: '최근 30일', en: 'Last 30 days' },
  sort: { ko: '정렬', en: 'Sort' },
  orderNewest: { ko: '확인 시각 최신순', en: 'Confirmed at (newest)' },
  orderOldest: { ko: '확인 시각 오래된 순', en: 'Confirmed at (oldest)' },
  pageSummary: { ko: '{total}건 · {page}페이지', en: '{total} items · page {page}' },
  previous: { ko: '이전', en: 'Previous' },
  next: { ko: '다음', en: 'Next' },
  reconfirmHeading: { ko: '근거 변경으로 재확인 대기 {total}건', en: '{total} awaiting reconfirmation due to changed evidence' },
  reconfirmClosedCount: { ko: '종료된 차수 {closedTotal}건', en: '{closedTotal} in closed Rounds' },
  reconfirmStatus: { ko: '상태', en: 'Status' },
  reconfirmPending: { ko: '재확인 대기', en: 'Needs reconfirm' },
  reconfirmReadOnly: { ko: '읽기 전용', en: 'Read-only' },
  previousConfirmedBy: { ko: '이전 확인', en: 'Prev. confirmed by' },
  previousConfirmedAt: { ko: '이전 확인 시각', en: 'Prev. confirmed at' },
} as const satisfies Record<string, Text>;

export type DefectsMessageKey = keyof typeof messages;

export const APPLY_STATE_KEY: Record<VfApplyState, DefectsMessageKey> = {
  applied: 'applyStateApplied',
  changed: 'applyStateChanged',
  unapplied: 'applyStateUnapplied',
};

export const PERIOD_OPTION_KEY: Record<VfDefectsPeriod, DefectsMessageKey> = {
  all: 'periodAll',
  '7d': 'period7d',
  '30d': 'period30d',
};

export const ORDER_OPTION_KEY: Record<VfDefectsOrder, DefectsMessageKey> = {
  newest: 'orderNewest',
  oldest: 'orderOldest',
};
