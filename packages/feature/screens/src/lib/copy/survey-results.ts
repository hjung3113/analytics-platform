import type { SurveyResponseState } from '@ap/feature-shared';

const CLOSED_WITHOUT_RESPONSES = '응답 없이 종료된 설문입니다.';

export const SURVEY_RESULTS_COPY = {
  retry: '다시 시도',
  permissionCheckFailed: '설문 결과 권한을 확인하지 못했습니다.',
  writeKeyExpired: '요청 키가 만료되었습니다. 다시 시도해 주세요.',
  followUpFindingHandled: {
    ko: '이미 처리된 응답입니다.',
    en: 'This response has already been handled.',
  },
  followUpFindingUnavailable: {
    ko: '이 응답은 더 이상 후속 조치 대상이 아닙니다.',
    en: 'This response no longer needs follow-up.',
  },
  followUpFindingUnknown: {
    ko: 'Finding이 생성되었는지 확인하지 못했습니다. 목록의 처리 상태를 확인해 주세요.',
    en: 'We could not confirm whether a Finding was created. Check its status in the list.',
  },
  unprotectedEmpty: {
    open: '응답이 들어오면 결과가 표시됩니다.',
    closed: CLOSED_WITHOUT_RESPONSES,
  },
  responseTotal: (count: number) => `전체 응답 ${count}건`,
  excerptsSuppressed: '개인정보 보호 기준에 따라 발췌를 표시하지 않습니다.',
  findingExcerptsSuppressed: 'Finding 생성에 사용할 발췌를 표시하지 않습니다.',
  approvedExcerptsOnly: '서술형 결과는 승인된 발췌만 표시됩니다.',
  personalResponseAccessNotice:
    '개별 응답 열람은 관리자도 별도의 개인 응답 조회 권한이 필요합니다.',
  requestAccess: {
    'survey.read_personal_responses': {
      ko: '개인 응답 조회 권한 요청',
      en: 'Request permission to view individual responses',
    },
    'finding.manage': {
      ko: 'Finding 관리 권한 요청',
      en: 'Request permission to manage Findings',
    },
  },
  copyRespondLink: '응답 링크 복사',
  respondLinkCopied: '응답 링크가 복사되었습니다.',
  respondLinkCopyFailed: '응답 링크를 복사하지 못했습니다.',
  availabilityDraft: '응답이 수집되면 요약과 패턴이 여기에 표시됩니다.',
  availabilityUnknown: '결과 공개 상태를 확인할 수 없습니다.',
  personalAccessUnconfirmedTitle: '개인 응답 권한 상태를 확인하지 못했습니다.',
  personalAccessUnconfirmedBody:
    '설문 결과와 후속 검토의 권한 판정이 일치하지 않아 개인 응답과 관련 작업을 숨겼습니다. 다시 시도해 주세요.',
  personalAccessUnknownBody:
    '개인 응답 권한 상태를 확인할 수 없어 개인 응답과 관련 작업을 숨겼습니다. 다시 시도해 주세요.',
  followUpStatusUnavailableNotice:
    '후속 검토 상태를 불러오지 못해 집계만 표시합니다. 발췌와 후속 작업은 다시 시도 후 확인할 수 있습니다.',
  availability: {
    open: {
      none: '아직 응답이 없습니다.',
      below_threshold: '응답이 더 모이면 결과를 볼 수 있습니다.',
      visible: '지금까지 모인 응답의 결과를 볼 수 있습니다.',
    },
    closed: {
      none: CLOSED_WITHOUT_RESPONSES,
      below_threshold: '응답 수가 공개 기준에 미치지 않아 결과가 숨겨져 있습니다.',
      visible: '수집이 끝난 설문의 결과를 볼 수 있습니다.',
    },
  } satisfies Record<'open' | 'closed', Record<SurveyResponseState, string>>,
};
