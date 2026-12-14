export const TASK_REQUEST_REVIEW_DECISION_LABEL = '검토 결정';

export const TASK_REQUEST_LINK_MISSING_MESSAGE =
  '요청한 Task 요청을 찾을 수 없습니다. 삭제되었거나 현재 권한·범위 밖일 수 있습니다.';

export const TASK_REQUEST_COPY = {
  queueTitle: 'Task 요청 목록',
  pendingForSource: '이 소스에 검토 중인 Task 요청이 있습니다.',
  pendingQueueEmpty: '검토 중인 Task 요청이 없습니다',
  decisions: {
    approve: '승인했습니다. Task로 전환할 수 있습니다.',
    reject: '반려했습니다.',
    'request-more-evidence': '추가 근거를 요청했습니다.',
  },
  rejectReasonRequired: '반려 사유를 입력해 주세요.',
  selfApprovalReasonRequired: '본인 승인 사유를 입력해 주세요.',
  evidenceNoteRequired: '근거 메모를 입력해 주세요.',
  submittingDecision: '결정을 처리하는 중입니다.',
  decisionComplete: '결정 처리가 완료되었습니다.',
  unassigned: '담당자 없음',
  unknownTeam: '이름 확인 불가',
  assigneesLoading: '담당자 후보를 불러오는 중…',
  assigneesLoadFailed: '담당자 후보를 불러오지 못했습니다.',
  retry: '다시 시도',
  automaticNote: '자동 배정은 설정된 기본값을 사용합니다.',
  automaticTargetActor: (name: string) => `예상 배정: ${name} (시스템 기본 담당자)`,
  automaticTargetSystemTeam: (name: string) => `예상 배정: 팀 · ${name} (시스템 기본 담당 팀)`,
  automaticTargetAreaTeam: (name: string) => `예상 배정: 팀 · ${name} (분석 영역 기본 담당 팀)`,
  automaticTargetUnassigned: '기본 담당자가 설정되지 않아 담당자 없음으로 전환됩니다.',
  converted: (displayId: string, assignee: string) =>
    `Task ${displayId}${/[036]$/.test(displayId) ? '으로' : '로'} 전환했습니다. 담당자: ${assignee}`,
  convertToTask: 'Task로 전환',
  createTask: 'Task 만들기',
  openTask: 'Task 열기',
  created: 'Task 요청이 생성되었습니다.',
  openRequest: 'Task 요청 열기',
  selfApproved: '본인이 승인함',
  peerApproved: '다른 검토자가 승인함',
  notApproved: '아직 승인되지 않음',
};

export const TASK_REQUEST_NEXT_COPY = {
  label: '다음 요청',
  noNext: '이 목록에 다른 요청이 없습니다.',
} as const;

/** #2530: the open request is not a row of the shown list, so its decisions are not offered here. */
export const TASK_REQUEST_OUTSIDE_LIST_MESSAGE = (statusLabel: string): string =>
  `이 요청은 지금 목록에 없습니다. 결정하려면 「${statusLabel}」 목록에서 요청을 여세요.`;
