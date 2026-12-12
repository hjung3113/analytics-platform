export const SURVEY_LIST_COPY = {
  emptyUnmanagedTitle: '관리할 수 있는 설문이 없습니다.',
  emptyUnmanagedBody: '참여할 설문은 설문 참여에서 확인하세요.',
} as const;

export const SURVEY_REPORT_FILTER_COPY = {
  status: (label: string) => `상태: ${label}`,
  followUp: '후속 조치 필요',
} as const;

export const SURVEY_BUILDER_COPY = {
  saveFailed: '저장하지 못했습니다.',
  notDraft: '설문이 더 이상 초안 상태가 아닙니다. 변경 내용을 따로 보관한 뒤 설문을 다시 불러와 주세요.',
  questionsChanged: '질문 목록이 변경되었습니다. 변경 내용을 따로 보관한 뒤 설문을 다시 불러와 주세요.',
} as const;

export const SURVEY_DETAIL_COPY = {
  resultsDraft: '설문을 시작하면 응답이 수집되고 요약과 패턴을 확인할 수 있습니다.',
  resultsAvailableOpen: '응답이 수집되었습니다. 결과 요약 보기에서 요약과 패턴을 확인하세요.',
  resultsAvailableClosed: '종료된 설문입니다. 결과 요약 보기에서 요약과 패턴을 확인하세요.',
  resultsEmptyOpen: '아직 수집된 응답이 없습니다. 응답이 수집되면 요약과 패턴을 확인할 수 있습니다.',
  resultsEmptyClosed: '종료된 설문입니다. 수집된 응답이 없습니다.',
  resultsProtectedPendingOpen: '익명 보호 기준 이상의 응답이 모이면 요약과 패턴을 확인할 수 있습니다.',
  resultsProtectedPendingClosed: '종료된 설문입니다. 익명 보호 기준 이상의 응답이 모인 경우에만 요약과 패턴을 확인할 수 있습니다.',
  resultsCheckOpen: '결과 요약 보기에서 응답 요약과 패턴을 확인할 수 있습니다.',
  resultsCheckClosed: '종료된 설문입니다. 결과 요약 보기에서 응답 요약과 패턴을 확인할 수 있습니다.',
} as const;
