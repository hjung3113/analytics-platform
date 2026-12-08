// #679 — shared Korean UI chrome glossary (issue #679 policy; FO ADR-0057 A2 amendment).
// Domain nouns (VOC, Finding, Task, Task Request) stay English.
// Screens use the menu name 마일스톤 (#1287). Code and APIs use Milestone.
// Survey, Cluster, Managed System, Analytics Area, Evidence and Triage use the Korean names (ADR-0110 decision 6).

import { MILESTONE_LABEL } from './tasks';

export const GLOSSARY = {
  filter: '필터',
  sort: '정렬',
  refresh: '새로고침',
  save: '저장',
  cancel: '취소',
  edit: '편집',
  editTitle: '제목 편집',
  all: '전체',
  inbox: 'VOC 처리함',
  myVocs: '내 VOC',
  finding: 'Finding',
  allFindings: '전체 Finding',
  findingList: 'Finding 목록',
  backToFindingList: 'Finding 목록으로',
  task: 'Task',
  myTasks: '내 Task',
  allTasks: '전체 Task',
  allSurveys: '전체 설문',
  actionDashboard: '액션 대시보드',
  entityLinks: '연결 관계',
  permissionRequests: '권한 요청',
  coverage: '커버리지',
  untriaged: '미분류',
  high: '높음',
  unassigned: '미배정',
  noLink: '연결 없음',
  highNoLink: '높음 · 연결 없음',
  noTask: 'Task 없음',
  linkedVoc: '연결된 VOC',
  linkedCluster: '연결된 반복 VOC',
  linkedFinding: '연결된 Finding',
  linkedTask: '연결된 Task',
  requestedBy: '요청자',
  fromFinding: 'Finding에서',
  fromTaskRequest: 'Task 요청에서',
  reporterFacingStatus: '공개 상태',
  dismiss: '기각',
  dismissReason: '기각 사유',
  applyPublicUpdate: '담당자 답변 적용',
  owner: '담당자',
  start: '시작일',
  target: '목표일',
  tasksInFlight: '진행 중 Task',
  milestoneCreate: `${MILESTONE_LABEL} 생성`,
  milestoneSearch: `${MILESTONE_LABEL} 검색`,
  milestoneSearchPlaceholder: `${MILESTONE_LABEL} 검색…`,
  milestoneListLoading: `${MILESTONE_LABEL} 불러오는 중…`,
  whyThisMilestoneExists: `이 ${MILESTONE_LABEL}의 목적`,
  milestoneStatusPlanning: '계획 중',
  milestoneStatusInProgress: '진행 중',
  milestoneStatusReleased: '릴리스됨',
  board: '보드',
  triageQueue: '분류 대기열',
  console: '콘솔',
  managedSystem: '시스템',
  unknownUser: '알 수 없는 사용자',
  evidenceHighlight: '근거 하이라이트',
  addEvidence: '근거 추가',
} as const;

/** "Open X" — opens the entity X. */
export function openLabel(name: string): string {
  return `${name} 열기`;
}

/** "New X" / "Create X" — creates entity X. */
export function createLabel(name: string): string {
  return `${name} 생성`;
}

export const CREATE_OR_LINK_FINDING_LABEL = 'Finding 생성';

export const ORIGINAL_LABEL = { ko: '원본', en: 'Original' } as const;
