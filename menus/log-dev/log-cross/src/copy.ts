/** UI copy for @ap/menu-log-cross (로그 검증 결함 큐, #3427). */
import { formatText, type Text } from '@ap/kernel';
import type { VfApplyState, VfDefectsOrder, VfDefectsPeriod } from './endpoints';

export const messages = {
  /** The screen name; the menu label reads this too, so the two cannot drift (#3690). */
  title: { ko: '로그 검증 결함 큐', en: 'Log validation defects' },
  scope: {
    ko: '로그 검증에서 사람이 결함으로 확인한 항목을 조회합니다. 근거가 바뀐 결정은 다시 확인될 때까지 빠집니다.',
    en: 'Confirmed log validation defects (excludes items needing reconfirmation).',
  },
  loading: { ko: '불러오는 중…', en: 'Loading…' },
  denied: { ko: '읽기 권한이 없습니다. 관리자에게 요청해 주세요.', en: 'You do not have permission to read this. Ask an administrator for access.' },
  loadError: { ko: '데이터를 불러오지 못했습니다.', en: 'Could not load data.' },
  retry: { ko: '다시 시도', en: 'Retry' },
  cursorReset: { ko: '목록 기준이 바뀌어 첫 페이지부터 다시 불러왔습니다.', en: 'List criteria changed; reloaded from the first page.' },
  emptyDefects: { ko: '확인된 결함이 없습니다.', en: 'No confirmed defects.' },
  resetFilters: { ko: '필터 초기화', en: 'Reset filters' },
  unknownActor: { ko: '이름 확인 불가', en: 'Name unavailable' },
  noneValue: { ko: '—', en: '—' },
  round: { ko: '모델 · Round', en: 'Model · Round' },
  item: { ko: '로그 검증 항목', en: 'Log validation item' },
  reason: { ko: '사유', en: 'Reason' },
  software: { ko: 'SW', en: 'SW' },
  applied: { ko: '적용', en: 'Applied' },
  confirmedBy: { ko: '확인한 사람', en: 'Confirmed by' },
  confirmedAt: { ko: '확인 시각', en: 'Confirmed at' },
  issue: { ko: '사람 등록 항목', en: 'Reported item' },
  viewIssue: { ko: '사람 등록 항목 열기', en: 'Open reported item' },
  openItem: { ko: '{itemId} Round 항목 열기', en: 'Open log validation item {itemId}' },
  applyStateApplied: { ko: '적용됨', en: 'Applied' },
  applyStateChanged: { ko: '적용 뒤 변경', en: 'Changed post-apply' },
  applyStateUnapplied: { ko: '미적용', en: 'Not applied' },
  model: { ko: '모델', en: 'Model' },
  allModels: { ko: '모든 모델', en: 'All models' },
  modelOption: { ko: '{code} · {count}건', en: '{code} · {count}' },
  /** The selected model is absent from the current response; no code from an earlier response is shown (#3427 F2). */
  selectedModelEmpty: { ko: '선택한 모델 · 0건', en: 'Selected model · 0' },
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
  reconfirmClosedCount: { ko: '닫힌 Round {closedTotal}건', en: '{closedTotal} in closed Rounds' },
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

export const copy = {
  title: messages.title,
  scope: messages.scope.ko,
  loading: messages.loading.ko,
  denied: messages.denied.ko,
  loadError: messages.loadError.ko,
  retry: messages.retry.ko,
  cursorReset: messages.cursorReset.ko,
  emptyDefects: messages.emptyDefects.ko,
  resetFilters: messages.resetFilters.ko,
  unknownActor: messages.unknownActor.ko,
  noneValue: messages.noneValue.ko,
  round: messages.round.ko,
  item: messages.item.ko,
  reason: messages.reason.ko,
  software: messages.software.ko,
  applied: messages.applied.ko,
  confirmedBy: messages.confirmedBy.ko,
  confirmedAt: messages.confirmedAt.ko,
  issue: messages.issue.ko,
  viewIssue: messages.viewIssue.ko,
  openItem: (itemId: string) => formatText(messages.openItem, 'ko', { itemId }),
  applyState: {
    applied: messages.applyStateApplied.ko,
    changed: messages.applyStateChanged.ko,
    unapplied: messages.applyStateUnapplied.ko,
  } satisfies Record<VfApplyState, string>,
  model: messages.model.ko,
  allModels: messages.allModels.ko,
  modelOption: (code: string, count: number) => formatText(messages.modelOption, 'ko', { code, count }),
  selectedModelEmpty: messages.selectedModelEmpty.ko,
  period: messages.period.ko,
  periodOption: {
    all: messages.periodAll.ko,
    '7d': messages.period7d.ko,
    '30d': messages.period30d.ko,
  } satisfies Record<VfDefectsPeriod, string>,
  sort: messages.sort.ko,
  orderOption: {
    newest: messages.orderNewest.ko,
    oldest: messages.orderOldest.ko,
  } satisfies Record<VfDefectsOrder, string>,
  pageSummary: (total: number, page: number) => formatText(messages.pageSummary, 'ko', { total, page }),
  previous: messages.previous.ko,
  next: messages.next.ko,
  reconfirmHeading: (total: number) => formatText(messages.reconfirmHeading, 'ko', { total }),
  reconfirmClosedCount: (closedTotal: number) => formatText(messages.reconfirmClosedCount, 'ko', { closedTotal }),
  reconfirmStatus: messages.reconfirmStatus.ko,
  reconfirmPending: messages.reconfirmPending.ko,
  reconfirmReadOnly: messages.reconfirmReadOnly.ko,
  previousConfirmedBy: messages.previousConfirmedBy.ko,
  previousConfirmedAt: messages.previousConfirmedAt.ko,
} as const;
