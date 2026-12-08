import { MILESTONE_COPY } from './tasks';

export const PERMISSION_BLOCKED_REASONS = {
  taskList: 'Task 목록을 볼 권한이 없습니다.',
  taskDetail: '이 Task를 볼 권한이 없습니다.',
  milestoneList: MILESTONE_COPY.listDenied,
  vocClusterList:
    '반복 VOC 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.',
  milestoneDetail: MILESTONE_COPY.detailDenied,
  milestoneTasks: MILESTONE_COPY.childTasksDenied,
  taskRequestQueue:
    'Task 요청 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.',
  entityLinks: '연결 관계 목록을 볼 권한이 없습니다.',
  findingsList: 'Finding 목록을 볼 권한이 없습니다.',
  archivedSystem: '보관된 시스템이라 볼 수 없습니다.',
  listRoleRequired: 'Developer 이상 역할이 필요합니다.',
  vocTriage: 'VOC 분류 권한이 없습니다.',
  vocTriageManagedSystem: '선택한 시스템의 VOC 분류 권한이 없습니다.',
  vocTriageMissingRead: 'VOC 조회 권한이 없습니다.',
  vocTriageMissingReadManagedSystem: '선택한 시스템의 VOC 조회 권한이 없습니다.',
  vocTriageMissingReadSelectSystem: '시스템을 선택한 뒤 VOC 조회 권한을 요청하세요.',
  vocInbox: 'VOC 처리함을 볼 권한이 없습니다.',
  vocInboxManagedSystem: '선택한 시스템의 VOC를 볼 권한이 없습니다.',
  findingDetail:
    '이 Finding을 볼 권한이 없습니다. 해당 시스템의 개발자 이상 권한이 필요합니다.',
  surveyResult: '설문 결과를 볼 권한이 없습니다.',
  surveyBuilder: '설문 관리 권한이 없습니다.',
  surveyManageSelectSystem: '시스템을 선택한 뒤 설문 관리 권한을 요청하세요.',
  surveyDetail: '이 설문을 볼 권한이 없습니다.',
} as const;

export const VOC_READ_PERMISSION_REASONS: Readonly<Record<string, string>> = {
  explicit_deny: '이 시스템의 VOC 조회가 제한되어 있습니다.',
  grant_expired: 'VOC 조회 권한이 만료되었습니다.',
  grant_revoked: 'VOC 조회 권한이 회수되었습니다.',
  no_grant: '이 시스템의 VOC를 볼 권한이 없습니다.',
};
