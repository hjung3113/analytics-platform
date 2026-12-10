export const TASK_LINK_MISSING_MESSAGE =
  '요청한 Task를 찾을 수 없습니다. 삭제되었거나 현재 권한·범위 밖일 수 있습니다.';

export const MILESTONE_LABEL = '마일스톤';

export const MILESTONE_COPY = {
  listTitle: `${MILESTONE_LABEL} 목록`,
  listError: `${MILESTONE_LABEL} 목록을 불러오지 못했습니다`,
  listDenied: `${MILESTONE_LABEL} 목록을 볼 권한이 없습니다.`,
  emptyTitle: `표시할 ${MILESTONE_LABEL}이 없습니다.`,
  emptyBody: `생성된 ${MILESTONE_LABEL}이 여기에 표시됩니다.`,
  filteredEmpty: `현재 조건에 맞는 ${MILESTONE_LABEL}이 없습니다`,
  detailTitle: `${MILESTONE_LABEL} 상세`,
  detailLoading: `${MILESTONE_LABEL}을 불러오는 중…`,
  detailDenied: `이 ${MILESTONE_LABEL}을 볼 권한이 없습니다.`,
  detailError: `${MILESTONE_LABEL} 상세를 불러오지 못했습니다.`,
  childTasksDenied: `이 ${MILESTONE_LABEL}의 Task를 볼 권한이 없습니다.`,
  sourceUnlinked: `근거 Finding이 연결되어 있지 않습니다. 단독 ${MILESTONE_LABEL}으로 운영 중입니다.`,
} as const;

export const MILESTONE_CREATE_COPY = {
  titleRequired: '제목을 입력해 주세요.',
  whyRequired: '사유를 입력해 주세요.',
  systemRequired: '시스템을 선택해 주세요.',
  systemUnavailable: '선택한 시스템을 사용할 수 없습니다. 다시 선택해 주세요.',
  startDateRequired: '시작일을 선택해 주세요.',
  targetDateRequired: '목표일을 선택해 주세요.',
  submitting: `${MILESTONE_LABEL}을 만드는 중입니다.`,
} as const;

const invalidMilestoneDate = '올바른 날짜를 입력해 주세요.';
const milestoneDateRejections = { custom: invalidMilestoneDate, invalid_format: invalidMilestoneDate };

export const MILESTONE_CREATE_SERVER_FIELD_COPY: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  title: { too_small: MILESTONE_CREATE_COPY.titleRequired },
  why: { too_small: MILESTONE_CREATE_COPY.whyRequired },
  primary_managed_system_id: { parent_archived: MILESTONE_CREATE_COPY.systemUnavailable },
  analytics_area_id: {
    out_of_scope: '선택한 시스템의 분석 영역을 선택해 주세요.',
    parent_archived: '선택한 분석 영역이 보관되었습니다. 다른 분석 영역을 선택하거나 비워 두세요.',
  },
  owner_actor_id: { out_of_scope: '선택한 시스템의 마일스톤을 맡을 수 있는 담당자를 선택해 주세요.' },
  start_date: milestoneDateRejections,
  target_date: milestoneDateRejections,
};

export const RESPONSIBILITY_COPY = {
  modes: { automatic: '자동 배정', unassigned: '미배정', actor: '사용자 지정', team: '팀 지정' },
  edit: '배정 수정',
  mode: '배정 방식',
  actor: '담당 사용자',
  selectActor: '사용자 선택',
  selectTeam: '팀 선택',
  noTeams: '선택할 수 있는 팀이 없습니다',
  reviewer: '배정된 검토자',
  save: '배정 저장',
  saved: '배정을 저장했습니다.',
  allReviewers: '모든 검토자',
  mine: '내 검토 요청',
  // Assigned reviewer vs actual decision Actor (FO ADR-0067 56-F) and team identity.
  assignedShort: '검토 담당',
  decider: '결정자',
  decidedShort: '결정',
  undecided: '미결정',
  teamMark: '팀',
  ineligible: '지정할 수 없음',
  ineligibleForSystem:
    '선택한 사용자는 이 시스템의 담당자로 지정할 수 없습니다. Finding 관리 권한이 필요합니다. 다른 사용자를 고르거나 자동 배정을 선택하세요.',
};

// #1181 Task detail Milestone row: inline assign/move/clear editor.
export const TASK_MILESTONE_COPY = {
  edit: '수정',
  editAriaLabel: `${MILESTONE_LABEL} 수정`,
  select: `${MILESTONE_LABEL} 선택`,
  present: `${MILESTONE_LABEL} 있음`,
  none: `${MILESTONE_LABEL} 없음`,
  save: '저장',
  saved: `${MILESTONE_LABEL}을 저장했습니다.`,
  // Choices read barrier (mirrors the Task Request conversion picker): a
  // settled read error hides retained options; a held pick stays identity-free.
  choicesUnavailable: `${MILESTONE_LABEL} 목록을 불러올 수 없습니다.`,
  choiceUnavailable: '확인할 수 없음',
  current: (label: string | null) =>
    label === null ? `현재: ${TASK_MILESTONE_COPY.none}` : `현재: ${label}`,
} as const;

export const TASK_STATUS_CONTROL_COPY = {
  select: '상태',
  permissionRequired: 'Task 상태를 바꾸려면 Admin 또는 이 시스템의 Finding 관리 권한이 필요합니다.',
  updating: '상태를 저장하는 중…',
} as const;

export const TASK_REPORT_FILTER_COPY = {
  status: (label: string) => `상태: ${label}`,
  inFlight: '상태: 할 일·진행 중·검토',
  inFlightOption: '할 일·진행 중·검토',
  overdue: '기한 지남',
  publicUpdate: '담당자 답변 없음',
  reporterUpdate: '보고자 업데이트 필요',
  empty: '현재 조건에 맞는 Task가 없습니다',
} as const;
