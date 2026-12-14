import type {
  EntityLinkRelationType,
  EvidenceHighlightImportance,
  EvidenceHighlightSentiment,
  EvidenceHighlightSourceType,
  FindingConfidence,
  FindingDto,
  FindingSeverity,
  FindingStatus,
  PermissionRequestStatus,
  RatingBand,
  RoleLevel,
  SurveyQuestionKind,
  SurveyQuestionResult,
  SurveyStatus,
  SurveyType,
  TaskPriority,
  TaskRequestStatus,
  TaskStatus,
  TriageStateEnum,
} from '@ap/feature-shared';
import { SEVERITY_LABELS } from '../../ui/index';

// #613 applies the Korean-first enum-label decisions from #579/#580 over prototype raw values.
// #679 (FO ADR-0057 A2): role names are Korean chrome; this supersedes the prototype's `Role: User`.
export const ROLE_LEVEL_DISPLAY_LABELS: Record<RoleLevel, string> = {
  admin: '관리자',
  developer: '개발자',
  user: '사용자',
};
export const ROLE_LEVEL_DISPLAY_TEXT: Record<'ko' | 'en', Record<RoleLevel, string>> = {
  ko: ROLE_LEVEL_DISPLAY_LABELS,
  en: {
    admin: 'Admin',
    developer: 'Developer',
    user: 'User',
  },
};

export const TRIAGE_STATE_LABELS: Record<TriageStateEnum, string> = {
  untriaged: '미분류',
  triaged: '분류 완료',
  needs_more_information: '추가 정보 필요',
  dismissed_not_actionable: '조치 불필요',
};

export const SURVEY_TYPE_LABELS: Record<SurveyType, string> = {
  discovery: '탐색',
  validation: '검증',
  outcome: '결과',
};

export const SURVEY_STATUS_LABELS: Record<SurveyStatus, string> = {
  draft: '초안',
  open: '진행 중',
  closed: '종료됨',
};

export const SURVEY_QUESTION_KIND_LABELS: Record<SurveyQuestionKind, string> = {
  single_choice: '단일 선택',
  multiple_choice: '복수 선택',
  rating: '평점',
  text: '서술형',
};

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: '낮음',
  medium: '보통',
  high: '높음',
  urgent: '긴급',
};

export const FINDING_SEVERITY_LABELS: Record<FindingSeverity, string> = SEVERITY_LABELS;

export const FINDING_CONFIDENCE_LABELS: Record<FindingConfidence, string> = {
  low: '낮음',
  medium: '중간',
  high: '높음',
};

export const FINDING_SOURCE_TYPE_LABELS: Record<FindingDto['source_type'], string> = {
  voc: 'VOC',
  voc_cluster: '반복 VOC',
  survey: '설문',
  survey_response: '설문 응답',
  manual: '수동',
};

export const EVIDENCE_SOURCE_TYPE_LABELS: Record<EvidenceHighlightSourceType, string> = {
  voc: 'VOC',
  survey_response: '설문',
  note: '수동 메모',
};

export const EVIDENCE_SENTIMENT_LABELS: Record<EvidenceHighlightSentiment, string> = {
  negative: '부정',
  neutral: '중립',
  positive: '긍정',
};

export const EVIDENCE_IMPORTANCE_LABELS: Record<EvidenceHighlightImportance, string> = {
  low: '낮음',
  medium: '보통',
  high: '높음',
};

export const RATING_BAND_LABELS: Record<RatingBand, string> = {
  low: '낮은 점수',
  mid: '중간 점수',
  high: '높은 점수',
};

export const FINDING_STATUS_LABELS: Record<FindingStatus, string> = {
  draft: '초안',
  active: '진행 중',
  not_actionable: '조치 불필요',
  converted: 'Task 전환됨',
  archived: '보관됨',
};

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: '대기',
  todo: '할 일',
  doing: '진행 중',
  review: '검토',
  done: '완료',
  released: '배포됨',
  reopened: '다시 열림',
};

export const TASK_REQUEST_STATUS_LABELS: Record<TaskRequestStatus, string> = {
  pending_review: '검토 중',
  needs_more_evidence: '근거 추가 필요',
  approved: '승인됨',
  rejected: '반려됨',
  converted: 'Task 전환됨',
};

// Keep these Korean labels aligned with platform/improvement-items/src/messages.ts; the package boundary forbids importing menu copy here.
export const IMPROVEMENT_ITEM_STATUS_LABELS: Record<'open' | 'in_progress' | 'done' | 'verified' | 'dropped', string> = {
  open: '문제 기록',
  in_progress: '조치 중',
  done: '조치 완료',
  verified: '효과 확인됨',
  dropped: '취소',
};

export const ENTITY_LINK_RELATION_LABELS: Record<EntityLinkRelationType, string> = {
  related_to: '관련 항목',
  created_finding: '생성한 Finding',
  generated_finding: '생성된 Finding',
  evidence_of: '근거',
  requested_task: '요청한 Task',
  converted_to: '전환된 항목',
  measures_outcome_of: '효과를 확인하는 Task',
};

type SurveyResultKind = Extract<SurveyQuestionResult, { visibility: 'visible' }>['kind'];

export const SURVEY_RESULT_KIND_LABELS: Record<SurveyResultKind, string> = {
  choice: '선택형',
  rating: '평점',
  text: '서술형',
} as const;

export const permissionRequestStatusText = {
  pending: { ko: '검토 중', en: 'Under review' },
  needs_more_info: { ko: '추가 정보 필요', en: 'More information needed' },
  approved: { ko: '승인됨', en: 'Approved' },
  rejected: { ko: '거절됨', en: 'Rejected' },
  cancelled: { ko: '철회', en: 'Withdrawn' },
  expired: { ko: '만료됨', en: 'Expired' },
  revoked: { ko: '취소됨', en: 'Revoked' },
} satisfies Record<PermissionRequestStatus, { ko: string; en: string }>;

export const permissionRequestStatusLabel = Object.fromEntries(
  Object.entries(permissionRequestStatusText).map(([status, label]) => [status, label.ko]),
) as Record<PermissionRequestStatus, string>;
