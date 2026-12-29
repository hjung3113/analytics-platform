import { VOC_SEARCH_EMPTY_LABEL } from './voc';

export const SURVEY_BUILDER_COPY = {
  addOption: '옵션 추가',
  addQuestionBeforeLaunch: '시작하려면 질문을 하나 이상 추가하세요.',
  branchParentLabel: (number: number, prompt: string) =>
    prompt.trim() ? `Q${number} · ${prompt}` : `Q${number}`,
  branchOptionResetNotice:
    '분기 조건으로 사용 중인 옵션을 삭제하면 첫 번째 남은 옵션으로 변경됩니다.',
  branchParentKindChange: '분기 질문이 있으면 복수 선택으로 바꿀 수 없습니다.',
  deleteParentTitle: '질문 삭제',
  deleteParentWithBranches: (count: number) =>
    `이 질문을 삭제하면 ${count}개 질문의 분기 조건이 해제됩니다. 계속할까요?`,
  deleteQuestion: '삭제',
  deleteQuestionLabel: (number: number) => `Q${number} 질문 삭제`,
  cancelDeleteQuestion: '취소',
  emptyPrompt: '질문을 입력하세요.',
  emptyOptionLabel: '옵션을 입력하세요.',
  firstQuestionHelp: {
    single_choice: '하나의 답변을 고릅니다.',
    multiple_choice: '여러 개의 답변을 고릅니다.',
    rating: '점수 범위로 평가합니다.',
    text: '직접 답변을 작성합니다.',
  },
  launchSaveFailed: '저장하지 못해 시작하지 않았습니다.',
  launchOptionValidationFailed: '빈 옵션을 채운 후 다시 시작하세요.',
  permissionCheckFailed: '설문 관리 권한을 확인하지 못했습니다.',
  optionDeleteLabel: (number: number) => `옵션 ${number} 삭제`,
  optionLabel: (number: number) => `옵션 ${number}`,
  promptPlaceholder: '질문을 입력하세요',
  questionTitleMissing: '제목 없는 질문',
  ratingMax: '최대 점수',
  ratingMin: '최소 점수',
  ratingRange: '점수 범위는 0~10 사이의 정수이며, 최소 점수는 최대 점수보다 작아야 합니다.',
  titleRequired: '설문 제목을 입력하세요.',
  checking: '확인하는 중',
} as const;

export const SURVEY_BUILDER_CONFLICT_COPY = {
  ko: {
    title: (value: string) =>
      `다른 창에서 제목이 '${value}'(으)로 바뀌었습니다. 저장하면 지금 입력한 값으로 바뀝니다.`,
    description: (value: string) =>
      value.trim()
        ? `다른 창에서 설명이 '${value}'(으)로 바뀌었습니다. 저장하면 지금 입력한 값으로 바뀝니다.`
        : '다른 창에서 설명이 비워졌습니다. 저장하면 지금 입력한 값으로 바뀝니다.',
    outcomeTaskLinked: (label: string) =>
      `다른 창에서 연결된 Task가 '${label}'(으)로 바뀌었습니다. 저장하면 지금 선택한 값으로 바뀝니다.`,
    outcomeTaskHidden:
      '다른 창에서 연결된 Task가 바뀌었습니다. 저장하면 지금 선택한 값으로 바뀝니다.',
    outcomeTaskCleared:
      '다른 창에서 Task 연결이 해제되었습니다. 저장하면 지금 선택한 값으로 바뀝니다.',
    questionChanged: (prompt: string) =>
      `다른 창에서 질문이 '${prompt}'(으)로 바뀌었습니다. 저장하면 지금 입력한 값으로 바뀝니다.`,
    questionDeleted: (prompt: string) =>
      `다른 창에서 '${prompt}' 질문이 삭제되었습니다. 저장하면 지금 입력한 질문이 유지됩니다.`,
    orderChanged:
      '다른 창에서 질문 순서가 바뀌었습니다. 저장하면 지금 순서로 바뀝니다.',
  },
  en: {
    title: (value: string) =>
      `The title was changed to '${value}' in another tab. Saving will replace it with your current value.`,
    description: (value: string) =>
      value.trim()
        ? `The description was changed to '${value}' in another tab. Saving will replace it with your current value.`
        : 'The description was cleared in another tab. Saving will replace it with your current value.',
    outcomeTaskLinked: (label: string) =>
      `The linked Task was changed to '${label}' in another tab. Saving will replace it with your current selection.`,
    outcomeTaskHidden:
      'The linked Task was changed in another tab. Saving will replace it with your current selection.',
    outcomeTaskCleared:
      'The Task link was cleared in another tab. Saving will replace it with your current selection.',
    questionChanged: (prompt: string) =>
      `A question was changed to '${prompt}' in another tab. Saving will replace it with your current value.`,
    questionDeleted: (prompt: string) =>
      `The question '${prompt}' was deleted in another tab. Saving will keep your current question.`,
    orderChanged:
      'The question order was changed in another tab. Saving will replace it with your current order.',
  },
} as const;

export const SURVEY_START_COPY = {
  mode: '시작 방법',
  intro: '빈 설문으로 시작하거나 템플릿·기존 설문 문항을 재사용하세요.',
  blank: '빈 설문',
  builtin: '기본 템플릿',
  existing: '기존 설문 문항 사용',
  chooseSystem: '시스템을 먼저 선택하세요.',
  search: '기존 설문 검색',
  more: '더 보기',
  loading: '문항을 불러오는 중입니다.',
  loadFailed: '시작 문항을 불러오지 못했습니다.',
  previewFailed: '미리보기를 불러오지 못했습니다. 다시 선택하세요.',
  empty: '사용할 수 있는 설문이 없습니다.',
  searchEmpty: VOC_SEARCH_EMPTY_LABEL,
  sourceSetsType: '설문 유형은 선택한 설문을 따릅니다.',
  titleRequired: '설문 제목을 입력해 주세요.',
  typeRequired: '설문 유형을 선택해 주세요.',
  systemRequired: '시스템을 선택해 주세요.',
  systemUnavailable: '선택한 시스템을 사용할 수 없습니다. 다시 선택해 주세요.',
  systemsLoading: '시스템 목록을 불러오는 중입니다.',
  systemsLoadFailed: '시스템 목록을 불러오지 못했습니다.',
  systemsRetry: '다시 시도',
  startingPointRequired: '시작 문항을 선택해 주세요.',
  startingPointUnavailable: '시작 문항을 확인할 수 없습니다. 다시 선택해 주세요.',
  identityProtectionRequired: '응답 익명 보호 여부를 선택해 주세요.',
  startingPoint: '시작 문항',
  creating: '설문을 만드는 중입니다.',
  permissionUnavailable: '설문 생성 권한이 없습니다.',
  retry: '새로고침',
  preview: '문항 미리보기',
  required: '필수',
  optional: '선택',
  createFailed: '설문을 만들지 못했습니다. 입력을 확인하고 다시 시도하세요.',
  reselect: '문항이 변경되었거나 접근 권한이 없습니다. 새로고침 후 다시 선택하세요.',
  pending: '설문을 만드는 중입니다. 완료될 때까지 기다려 주세요.',
  questions: (count: number) => `문항 ${count}개`,
  branch: (parent: string, option: string) => `분기: ${parent} · ${option}`,
} as const;

export const SURVEY_OUTCOME_LINK_COPY = {
  typeExplanation: {
    discovery: '문제와 사용 맥락을 탐색합니다.',
    validation: '가설이나 해결안이 맞는지 확인합니다.',
    outcome: 'Task 조치 후 결과 변화를 확인합니다.',
  },
  chooseTypeExplanation: '설문 목적에 맞는 유형을 선택하세요.',
  taskPickerLabel: '효과를 확인할 Task (선택)',
  taskPickerPlaceholder: 'Task 연결 선택 안 함',
  taskSearchPlaceholder: 'Task 검색…',
  taskHelp: '설문 결과와 연결할 Task를 선택합니다. 연결하지 않아도 됩니다.',
  taskRejected: '선택한 Task를 연결할 수 없습니다. 권한 또는 시스템을 확인하세요.',
  systemRequired: '시스템을 먼저 선택하세요',
  clearTask: 'Task 연결 해제',
  taskHeading: '효과를 확인할 Task',
  taskLoading: 'Task 연결 정보를 불러오는 중…',
  taskLoadError: 'Task 연결 정보를 불러오지 못했습니다.',
  taskHidden: '연결된 Task가 있습니다. Task 상세 권한이 없습니다.',
  taskUnlinked: '연결된 Task가 없습니다.',
  surveysHeading: '효과를 확인하는 설문',
  surveysLoading: '효과를 확인하는 설문을 불러오는 중…',
  surveysLoadError: '효과를 확인하는 설문을 불러오지 못했습니다.',
} as const;
