import { sharedText } from './messages';
import type { VfBlock, VfOverview } from './VfReview.types';
import type { HostText } from '../../lib/host/host-text';

const noSnapshot = { ko: '이 시도의 로그 검증 항목이 없습니다.', en: 'No log validation items for this attempt.' };
const apply = { ko: '검토 묶음 적용', en: 'Apply review set' };
const title = { ko: '로그 검증 항목', en: 'Log validation items' };
const filters = {
  all: sharedText.all,
  pending: { ko: '결정 필요', en: 'Decision needed' },
  stale: { ko: '근거 변경', en: 'Evidence changed' },
  hold: { ko: '보류', en: 'On hold' },
  missing: { ko: '빠진 항목', en: 'Missing' },
} as const;
const applyUpdate = { ko: '적용 갱신 필요', en: 'Apply update needed' };
const reasonRequired = { ko: '결정 사유를 입력해 주세요.', en: 'Enter a decision reason.' };
const reasonReentryRequired = { ko: '사유 다시 입력 필요', en: 'Re-enter decision reason' };
const cancelReasonRequired = { ko: reasonRequired.ko, en: 'Enter a cancellation reason.' };

export const vfText = {
  title,
  noSnapshot,
  notFound: { ko: '로그 검증 항목을 찾을 수 없거나 읽을 수 없습니다.', en: 'Log validation item not found or unreadable.' },
  item: { ko: '로그 검증 항목', en: 'Log validation item' },
  kind: { ko: '종류', en: 'Kind' },
  decision: { ko: '현재 결정', en: 'Current decision' },
  decidedBy: { ko: '결정자', en: 'Decided by' },
  decidedAt: { ko: '결정 시각', en: 'Decided at' },
  filters,
  reasonReentryRequired,
  missing: { ko: '빠진 항목 · 이전 결정', en: 'Missing · Previous decision' },
  staleItem: { ko: '근거 변경 · 다시 결정', en: 'Evidence changed · Re-decide' },
  gone: {
    ko: '이번 로그 검증 결과에서 빠진 항목입니다. 이전 결정과 근거를 확인할 수 있습니다.',
    en: 'This item is missing from the current log validation results. You can review its previous decision and evidence.',
  },
  kindLabel: {
    defect_candidate: { ko: '결함 후보', en: 'Defect candidate' },
    review_candidate: { ko: '검토 후보', en: 'Review candidate' },
    single: { ko: '단일', en: 'Single' },
    group: { ko: '그룹', en: 'Group' },
  },
  choice: {
    confirm: { ko: '확인', en: 'Confirm' },
    reject: { ko: '거절', en: 'Reject' },
    close_unverified: { ko: '미확인 종료', en: 'Close unverified' },
  },
  choiceHelp: {
    confirm: { ko: '결함이 맞음(로그 검증 결함 큐에 표시)', en: 'Confirmed defect (shown in Log validation defects)' },
    reject: { ko: '결함 아님', en: 'Not a defect' },
    close_unverified: { ko: '판단하지 않고 닫음', en: 'Close without judging' },
  },
  decisionLegend: { ko: '결정', en: 'Decision' },
  selectDecision: { ko: '결정을 선택해 주세요.', en: 'Select a decision.' },
  reasonOneLine: { ko: '사유 (한 줄)', en: 'Reason (one line)' },
  reasonRequired,
  reasonMalformed: { ko: '사유는 한 줄 일반 텍스트로 입력해 주세요.', en: 'Enter the reason as single-line plain text.' },
  reasonTooLong: (max: number): HostText => ({
    ko: `사유는 ${max}자 이하로 입력해 주세요.`,
    en: `Use ${max} characters or fewer.`,
  }),
  save: { ko: '결정 기록', en: 'Record decision' },
  saving: { ko: '기록 중…', en: 'Recording…' },
  edit: { ko: '결정 바꾸기', en: 'Change decision' },
  saved: { ko: '결정을 기록했습니다.', en: 'Decision recorded.' },
  nextItem: { ko: '결정을 기록했습니다. 다음 항목입니다.', en: 'Decision recorded. Showing the next item.' },
  resultSaved: {
    ko: '결정을 기록했습니다. 이 시도에서 결정할 항목을 모두 처리했습니다.',
    en: 'Decision recorded. All decidable items in this attempt are complete.',
  },
  scanFailed: { ko: '다음 결정 필요 항목을 찾지 못했습니다.', en: 'Could not find the next item needing a decision.' },
  scanRetry: { ko: '다음 항목 다시 찾기', en: 'Find next item again' },
  none: { ko: '없음', en: 'None' },
  conflictSuperseded: (actor: string, choice: string): HostText => ({
    ko: `${actor}가 먼저 ‘${choice}’로 결정했습니다.`,
    en: `${actor} already recorded ‘${choice}’.`,
  }),
  conflictAlreadyRecorded: (choice: string): HostText => ({
    ko: `내 ‘${choice}’ 결정이 이미 기록되어 있습니다.`,
    en: `Your decision ‘${choice}’ is already recorded.`,
  }),
  conflictSupersededGeneric: {
    ko: '다른 결정이 먼저 기록되어 버전이 바뀌었습니다. 최신 결정을 확인한 뒤 다시 기록해 주세요.',
    en: 'Another decision was recorded first and the version changed. Review the latest decision and try again.',
  },
  conflictBindingStale: {
    ko: '항목 근거가 바뀌어 이전 기준으로 기록할 수 없습니다. 최신 근거를 확인한 뒤 다시 기록해 주세요.',
    en: 'Item evidence changed, so the previous baseline cannot be recorded. Review the latest evidence and try again.',
  },
  conflictNotDecidable: {
    ko: '현재 상태에서는 이 항목을 결정할 수 없습니다.',
    en: 'This item cannot be decided in its current state.',
  },
  conflictIdReused: {
    ko: '같은 요청 식별자가 다른 결정에 이미 사용되었습니다. 최신 상태를 확인한 뒤 다시 기록해 주세요.',
    en: 'This request identifier was already used for another decision. Check the latest state and try again.',
  },
  conflictLatest: (choice: string, actor: string, reason: string | null): HostText => ({
    ko: reason ? `최신 결정 ${choice} · ${actor} · ${reason}` : `최신 결정 ${choice} · ${actor}`,
    en: reason ? `Latest decision: ${choice} · ${actor} · ${reason}` : `Latest decision: ${choice} · ${actor}`,
  }),
  conflictDraft: (choice: string, reason: string): HostText => ({
    ko: `내가 고른 결정 ${choice} · 사유 ${reason}`,
    en: `Your selection: ${choice} · Reason: ${reason}`,
  }),
  reRecord: { ko: '내 결정으로 다시 기록', en: 'Re-record my decision' },
  dismiss: { ko: '취소', en: 'Cancel' },
  otherUser: { ko: '다른 사용자', en: 'Another user' },
  roundClosed: { ko: '종료된 차수의 항목은 결정할 수 없습니다.', en: 'Items in a closed Round cannot be decided.' },
  recheckRefused: {
    ko: '기록 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.',
    en: 'Once recording permission is restored, you can re-check the result with the same request.',
  },
  drawerTitle: { ko: '로그 검증 항목 상세', en: 'Item detail' },
  drawerSubtitle: (round: number, attempt?: number): HostText => ({
    ko: attempt === undefined ? `${round}차` : `${round}차 · 시도 #${attempt}`,
    en: attempt === undefined ? `Round ${round}` : `Round ${round} · attempt #${attempt}`,
  }),
  evidence: { ko: '로그 검증 근거', en: 'Log validation evidence' },
  evidenceRef: { ko: '산출물 위치', en: 'Evidence location' },
  ruleResult: { ko: '연결 규칙 결과', en: 'Linked rule result' },
  openRule: (label: string): HostText => ({ ko: `${label} 열기`, en: `Open ${label}` }),
  holdReason: { ko: '보류 사유', en: 'Hold reason' },
  holdNext: {
    ko: '지금은 결정할 수 없습니다. 로그 검증 재병합 뒤 다시 판단할 수 있습니다.',
    en: 'Cannot decide now. You can review again after log validation remerge.',
  },
  previousDecision: { ko: '이전 결정', en: 'Previous decision' },
  previousMark: { ko: '(이전)', en: ' (prev)' },
  retry: sharedText.retry,
  queueStatus: { ko: '대기 사유', en: 'Waiting reason' },
  previous: sharedText.previous,
  next: sharedText.next,
  page: (n: number): HostText => ({ ko: `${n}페이지`, en: `Page ${n}` }),
  /** A withdrawn target's short reason for the summary line when the host gave no outcome name. */
  withdrawnShort: { denied: { ko: '권한 없음', en: 'no access' }, hidden: { ko: '볼 수 없음', en: 'not available' } } satisfies Record<VfBlock, HostText>,
  /** The summary line's name when its read did not answer, before the outcome's short name: «로그 검증 · 권한 없음». */
  summaryName: { ko: '로그 검증', en: 'Log validation' },
  summary: ({ counts, updateNeeded }: VfOverview): HostText => ({
    ko: [
      `로그 검증 ${filters.pending.ko} ${counts.pending}`, `${filters.stale.ko} ${counts.stale}`, ...(updateNeeded ? [applyUpdate.ko] : []),
    ].join(' · '),
    en: [
      'Log validation', `${filters.pending.en} ${counts.pending}`, `${filters.stale.en} ${counts.stale}`, ...(updateNeeded ? [applyUpdate.en] : []),
    ].join(' · '),
  }),
  gateSummary: ({ counts, updateNeeded }: VfOverview): HostText => ({
    ko: [
      title.ko, `${filters.pending.ko} ${counts.pending}`, `${filters.hold.ko} ${counts.hold}`, ...(updateNeeded ? [applyUpdate.ko] : []), 'Gate 결정과 별개',
    ].join(' · '),
    en: [
      title.en, `${filters.pending.en} ${counts.pending}`, `${filters.hold.en} ${counts.hold}`, ...(updateNeeded ? [applyUpdate.en] : []), 'Separate from Gate decision',
    ].join(' · '),
  }),
  followup: { ko: '로그 검증 후속 처리 요청', en: 'Log validation follow-up requests' },
  apply,
  remerge: { ko: '재병합 요청', en: 'Request remerge' },
  cancel: { ko: '요청 취소', en: 'Cancel request' },
  followupInfo: {
    ko: '결정을 보고서에 반영하거나 로그 검증 결과를 다시 만듭니다.',
    en: 'Apply decisions to the report or rebuild log validation results.',
  },
  requestKind: {
    apply,
    remerge: { ko: '재병합', en: 'Remerge' },
  },
  requestState: {
    queued: { ko: '대기 중', en: 'Queued' },
    claimed: { ko: '작업 중', en: 'In progress' },
    succeeded: { ko: '완료', en: 'Completed' },
    failed: { ko: '실패', en: 'Failed' },
    expired: { ko: '만료', en: 'Expired' },
    cancelled: { ko: '취소됨', en: 'Cancelled' },
    reason_reentry_required: reasonReentryRequired,
  },
  unchanged: { ko: '변경 없음', en: 'Unchanged' },
  late: { ko: '지연 반영', en: 'Applied late' },
  history: { ko: '처리 이력', en: 'Request history' },
  noHistory: { ko: '처리 이력 없음', en: 'No request history' },
  moreFollowupHistory: { ko: '이전 후속 처리 이력이 더 있습니다.', en: 'More earlier follow-up history exists.' },
  noApplied: { ko: '아직 적용한 검토 묶음이 없습니다.', en: 'No review set applied yet.' },
  lastApply: { ko: '마지막 적용', en: 'Last apply' },
  blockedOpen: {
    ko: '열린 요청이 끝나거나 취소되면 새 요청을 만들 수 있습니다.',
    en: 'You can create a new request after the open request finishes or is cancelled.',
  },
  blockedNoDecisions: { ko: '적용할 유효한 결정이 없습니다.', en: 'No valid decisions to apply.' },
  blockedClosed: {
    ko: '종료된 차수에서는 새 후속 처리 요청을 만들 수 없습니다.',
    en: 'Cannot create a follow-up request on a closed Round.',
  },
  appliedStale: { ko: '적용 뒤 결정 변경 · 다시 적용 필요', en: 'Decisions changed after apply · Re-apply needed' },
  appliedCurrent: { ko: '적용 결과 최신', en: 'Applied results current' },
  included: (n: number): HostText => ({ ko: `포함 결정 ${n}건`, en: `${n} included ${n === 1 ? 'decision' : 'decisions'}` }),
  excluded: (n: number): HostText => ({ ko: `제외 항목 ${n}건`, en: `${n} excluded ${n === 1 ? 'item' : 'items'}` }),
  missingExcludedCount: (n: number): HostText => ({ ko: `빠진 항목 ${n}건`, en: `${n} missing ${n === 1 ? 'item' : 'items'}` }),
  missingLoading: { ko: '빠진 항목을 불러오는 중…', en: 'Loading missing items…' },
  missingFailed: { ko: '빠진 항목을 불러오지 못했습니다.', en: 'Could not load missing items.' },
  applyConfirm: { ko: '아래 결정을 보고서에 반영하도록 요청합니다.', en: 'Request to apply the decisions below to the report.' },
  remergeWarning: {
    ko: '새 로그 검증 결과가 오면 기존 결정 일부가 ‘근거 변경’이 될 수 있습니다.',
    en: 'New log validation results may mark some existing decisions as ‘Evidence changed’.',
  },
  changedApply: {
    ko: '결정이 바뀌었습니다. 포함할 결정을 다시 확인해 주세요.',
    en: 'Decisions changed. Review the included decisions and try again.',
  },
  changedProjection: {
    ko: '로그 검증 결과가 바뀌었습니다. 최신 상태를 확인한 뒤 다시 요청해 주세요.',
    en: 'Log validation results changed. Check the latest state and request again.',
  },
  submitRequest: { ko: '요청 만들기', en: 'Create request' },
  submittingRequest: { ko: '요청 중…', en: 'Creating…' },
  cancellingRequest: { ko: '취소 중…', en: 'Cancelling…' },
  cancelTitle: { ko: '로그 검증 후속 처리 요청 취소', en: 'Cancel log validation follow-up request' },
  cancelDescription: (kind: string, state: string): HostText => ({
    ko: `${kind} (${state}) 요청을 취소합니다. 취소 사유를 입력해 주세요.`,
    en: `Cancel the ${kind} (${state}) request. ${cancelReasonRequired.en}`,
  }),
  cancelReasonOneLine: { ko: '취소 사유 (한 줄)', en: 'Cancellation reason (one line)' },
  cancelReasonRequired,
  cancelIllegalTransition: { ko: '이미 끝난 요청은 취소할 수 없습니다.', en: 'Cannot cancel a request that has already finished.' },
  followupProposalPending: noSnapshot,
  followupIdReused: {
    ko: '같은 요청 식별자가 다른 요청에 이미 사용되었습니다. 최신 상태를 확인한 뒤 다시 요청해 주세요.',
    en: 'This request identifier was already used for another request. Check the latest state and try again.',
  },
  followupRecheckRefused: {
    ko: '후속 처리 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.',
    en: 'Once follow-up permission is restored, you can re-check the result with the same request.',
  },
  failureCode: (code: string): HostText => ({ ko: `작업자 오류 코드: ${code}`, en: `Worker error code: ${code}` }),
  report: { ko: '보고서 열기', en: 'Open report' },
  reportUnavailable: { ko: '보고서 이용 불가', en: 'Report unavailable' },
  copyReportLocation: { ko: '보고서 위치 복사', en: 'Copy report location' },
  reportRefUnavailable: (locator: string): HostText => ({
    ko: `${locator} · 보고서 이용 불가`,
    en: `${locator} · Report unavailable`,
  }),
} as const;
