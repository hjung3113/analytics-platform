import type { SurveyResponseState } from '@ap/feature-shared';

const CLOSED_WITHOUT_RESPONSES = '응답 없이 종료된 설문입니다.';

export const SURVEY_RESULTS_COPY = {
  retry: '다시 시도',
  unprotectedEmpty: {
    open: '응답이 들어오면 결과가 표시됩니다.',
    closed: CLOSED_WITHOUT_RESPONSES,
  },
  responseTotal: (count: number) => `전체 응답 ${count}건`,
  excerptsSuppressed: '개인정보 보호 기준에 따라 발췌를 표시하지 않습니다.',
  findingExcerptsSuppressed: 'Finding 생성에 사용할 발췌를 표시하지 않습니다.',
  availabilityDraft: '응답이 수집되면 요약과 패턴이 여기에 표시됩니다.',
  availabilityUnknown: '결과 공개 상태를 확인할 수 없습니다.',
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
