import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { usePreferenceController, usePreferenceState } from './platform/preferenceContext';

export type Lang = 'ko' | 'en';
import { readQueryRecovery, type QueryRecovery, type Text } from '@ap/contracts';

export type { Text };

export const QUERY_TARGET_LABEL: Text = { ko: '조회할 설비나 그룹', en: 'equipment or a group to query' };

// UI copy only (docs/06 §23): master values and identifiers are never translated.
const dict = {
  objectLinks: { ko: '다른 화면에서 열기', en: 'View in another screen' },
  /** A person's label when the people lookup has no name (`useActorLabels`): the viewer, or anyone else as unavailable. */
  personSelf: { ko: '나', en: 'Me' },
  personUnnamed: { ko: '이름 확인 불가', en: 'Name unavailable' },
  objectLinksShort: { ko: '다른 화면', en: 'Other screens' },
  objectLinksAccessible: { ko: '{id} 다른 화면에서 열기', en: 'View {id} in another screen' },
  sessionDraftRestoredTitle: { ko: '입력 복원', en: 'Input restored' },
  sessionDraftRestored: { ko: '세션이 바뀌어 화면을 다시 열었습니다. 저장하지 않은 입력을 되살렸습니다.', en: 'The session changed and the screen reopened. Your unsaved input was restored.' },
  hierarchyBack: { ko: '뒤로', en: 'Back' },
  hierarchySearch: { ko: '항목 검색…', en: 'Search items…' },
  hierarchyLoading: { ko: '불러오는 중…', en: 'Loading…' },
  hierarchyRetry: { ko: '다시 시도', en: 'Retry' },
  hierarchyError: { ko: '항목을 불러오지 못했습니다.', en: 'Could not load items.' },
  hierarchyPermission: { ko: '권한이 있는 항목만 표시합니다.', en: 'Only items you can access are shown.' },
  hierarchyForbidden: { ko: '표시할 수 있는 항목이 없습니다. 접근 권한을 확인하세요.', en: 'No items can be displayed. Check your access permissions.' },
  hierarchyDeleted: { ko: '삭제되었거나 이동된 항목입니다.', en: 'This item was deleted or moved.' },
  hierarchyEmpty: { ko: '항목이 없습니다.', en: 'No items.' },
  hierarchyMore: { ko: '더 불러오기', en: 'Load more' },
  close: { ko: '닫기', en: 'Close' },
  appName: { ko: 'Analytics Platform', en: 'Analytics Platform' },
  appTagline: { ko: '설비 로그 분석 플랫폼', en: 'Equipment log analytics' },
  searchPlaceholder: { ko: '메뉴 검색…', en: 'Search menus…' },
  collapse: { ko: '사이드바 접기', en: 'Collapse sidebar' },
  detailBody: { ko: '본문', en: 'Body' },
  detailProperties: { ko: '속성', en: 'Properties' },
  detailActivity: { ko: '대화', en: 'Activity' },
  detailBodyActivity: { ko: '본문 및 대화', en: 'Body and activity' },
  detailExpand: { ko: '크게 보기', en: 'Expand details' },
  detailCollapse: { ko: '원래 크기로', en: 'Restore size' },
  expand: { ko: '사이드바 펼치기', en: 'Expand sidebar' },
  filters: { ko: '필터', en: 'Filters' },
  collapsedSections: { ko: '접힌 항목', en: 'Collapsed' },
  collapseSection: { ko: '{title} 접기', en: 'Collapse {title}' },
  expandSection: { ko: '{title} 펼치기', en: 'Expand {title}' },
  collapsePageFilter: { ko: '{label} 접기', en: 'Collapse {label}' },
  expandPageFilter: { ko: '{label} 펼치기', en: 'Expand {label}' },
  collapseShort: { ko: '접기', en: 'Collapse' },
  expandShort: { ko: '펼치기', en: 'Expand' },
  pageHeadExpand: { ko: '페이지 머리 펼치기', en: 'Expand page head' },
  pageHeadCollapse: { ko: '페이지 머리 접기', en: 'Collapse page head' },
  pageNotesCount: { ko: '안내 {count}', en: 'Notes {count}' },
  pageIssuesCount: { ko: '확인 필요 {count}', en: 'Needs attention {count}' },
  outcomeDetails: { ko: '자세히', en: 'Details' },
  pageFilterPendingChanges: { ko: '미적용 변경 있음', en: 'Unapplied changes' },
  pageFilterPendingApplyHint: { ko: '미적용 변경 · 상단 적용으로 한 번에 조회', en: 'Unapplied changes · Apply above to query once' },
  tableQuickSearchEnterHint: { ko: 'Enter로 검색', en: 'Press Enter to search' },
  favorites: { ko: '즐겨찾기', en: 'Favorites' },
  recent: { ko: '최근 방문', en: 'Recent' },
  noFavorites: { ko: '즐겨찾기가 없습니다. 화면 제목 옆 ☆로 추가하세요.', en: 'No favorites yet. Use ☆ next to a page title.' },
  noRecent: { ko: '최근 방문한 화면이 없습니다.', en: 'No recently visited pages.' },
  addFavorite: { ko: '즐겨찾기에 추가', en: 'Add to favorites' },
  removeFavorite: { ko: '즐겨찾기에서 제거', en: 'Remove from favorites' },
  scope: { ko: 'Scope', en: 'Scope' },
  scopeNone: { ko: 'Scope 선택', en: 'Select scope' },
  scopeValidating: { ko: '검증 중…', en: 'Validating…' },
  scopeValid: { ko: '서버 검증됨', en: 'Server validated' },
  scopeForbidden: { ko: '접근 불가', en: 'No access' },
  scopeUnknown: { ko: '알 수 없는 Scope', en: 'Unknown scope' },
  scopeCheckFailed: { ko: '확인 실패', en: 'Check failed' },
  scopeRetryCheck: { ko: 'Scope 다시 확인', en: 'Re-check scope' },
  scopeErrorTitle: { ko: 'Scope를 확인하지 못했습니다', en: "Couldn't verify the scope" },
  scopeErrorBody: { ko: '서버에 닿지 못했습니다. 잠시 뒤 다시 시도하세요.', en: 'The server could not be reached. Try again in a moment.' },
  scopeUnknownTitle: { ko: '등록되지 않은 Scope입니다', en: 'This scope is not registered' },
  scopeUnknownBody: { ko: '등록된 Scope를 목록에서 다시 고르세요.', en: 'This scope is not registered. Pick another from the list.' },
  profile: { ko: '사용자 메뉴', en: 'User menu' },
  role: { ko: '역할(데모 전환)', en: 'Role (demo switch)' },
  language: { ko: '언어', en: 'Language' },
  signOut: { ko: '로그아웃', en: 'Sign out' },
  signOutUnavailable: { ko: '준비 중', en: 'Not available yet' },
  scenario: { ko: '응답 시나리오', en: 'Response scenario' },
  scenarioHint: { ko: '프로토타입 전용: 모의 서버 응답을 강제합니다.', en: 'Prototype only: forces mock server outcomes.' },
  period: { ko: '기간', en: 'Period' },
  preset1d: { ko: '1일', en: '1 day' },
  preset7d: { ko: '7일', en: '7 days' },
  presetCustom: { ko: '사용자 지정', en: 'Custom' },
  apply: { ko: '적용', en: 'Apply' },
  cancel: { ko: '취소', en: 'Cancel' },
  reset: { ko: '초기화', en: 'Reset' },
  clear: { ko: '지우기', en: 'Clear' },
  pageFilter: { ko: '페이지 조건', en: 'Page conditions' },
  clearFilters: { ko: '필터 초기화', en: 'Clear filters' },
  clearConditions: { ko: '조건 초기화', en: 'Reset conditions' },
  skipToContent: { ko: '본문으로 건너뛰기', en: 'Skip to content' },
  skipToMenu: { ko: '메뉴로 건너뛰기', en: 'Skip to menu' },
  breadcrumb: { ko: '이동 경로', en: 'Breadcrumb' },
  roomNames: { ko: '공정', en: 'Process' },
  membershipAsOf: { ko: '그 시점 소속', en: 'Membership as of period' },
  line: { ko: 'Line', en: 'Line' },
  requiredMark: { ko: '· 필수', en: '· Required' },
  lineError: { ko: '{line}행: {message}', en: 'Line {line}: {message}' },
  lineErrorMore: { ko: '외 {count}건', en: '{count} more' },
  lineLimitExceeded: { ko: '최대 {count}행까지 입력할 수 있습니다.', en: 'Enter no more than {count} lines.' },
  prcGroup: { ko: 'PRC 그룹', en: 'PRC group' },
  condition: { ko: '설비 그룹 조건', en: 'Group condition' },
  selection: { ko: '설비 선택', en: 'Equipment selection' },
  all: { ko: '전체', en: 'All' },
  none: { ko: '없음', en: 'None' },
  explicitEmpty: { ko: '빈 선택', en: 'Empty selection' },
  notUsed: { ko: '이 화면에서 미사용', en: 'Not used on this screen' },
  referenceOnly: { ko: '참조만', en: 'Reference only' },
  applied: { ko: '적용', en: 'Applied' },
  inherited: { ko: '전달된 Context', en: 'Carried-over context' },
  globalContext: { ko: '전역 Context', en: 'Global context' },
  home: { ko: '홈', en: 'Home' },
  goToHome: { ko: '홈으로', en: 'Go to Home' },
  linkEquipmentSelectionChanged: { ko: '설비 선택이 바뀝니다.', en: 'Changes equipment selection.' },
  linkEquipmentSelectionCleared: { ko: '설비 선택이 해제됩니다.', en: 'Clears equipment selection.' },
  linkEquipmentSelectionChangedShort: { ko: '선택 바뀜', en: 'Changes' },
  linkEquipmentSelectionClearedShort: { ko: '선택 해제', en: 'Clears' },
  shareArrivalNotice: { ko: '공유된 조건입니다 · {issuedAt} 기준 · 내 권한으로 다시 조회했습니다.', en: 'Shared conditions · As of {issuedAt} · Queried using your access.' },
  back: { ko: '뒤로', en: 'Back' },
  returnContextReverted: { ko: '출발 화면의 Context로 돌아왔습니다. 상세에서 바꾼 항목을 되돌렸습니다: {items}', en: 'Returned to the starting context. Reverted: {items}.' },
  returnRowBack: { ko: '← {menu:direction} 돌아가기', en: '← Back to {menu}' },
  returnRowPrevious: { ko: '← 이전 화면으로 돌아가기', en: '← Back to previous screen' },
  returnLinkPrevious: { ko: '← 이전 화면', en: '← Previous screen' },
  returnRowFrom: { ko: '{system}에서 왔습니다', en: 'From {system}' },
  retry: { ko: '다시 시도', en: 'Retry' },
  loading: { ko: '불러오는 중…', en: 'Loading…' },
  refreshing: { ko: '같은 조건으로 갱신 중', en: 'Refreshing same context' },
  refreshingPrevious: { ko: '이전 선택의 결과 · 갱신 중', en: 'Previous selection · updating' },
  correlationId: { ko: '추적 번호', en: 'Trace ID' },
  serverDetail: { ko: '서버 세부', en: 'Server detail' },
  technicalInfo: { ko: '기술 정보', en: 'Technical info' },
  askAccessOwner: { ko: '관리자에게 요청하세요.', en: 'Ask the person who grants access.' },
  askAdministratorToChangeRole: { ko: '이 화면은 권한 요청으로 열 수 없습니다. 역할 변경은 관리자에게 문의하세요.', en: 'This screen cannot be opened with an access request. Ask an administrator to change your role.' },
  sharedOutcomeRegion: { ko: '위젯 상태 요약', en: 'Widget state summary' },
  sharedOutcomeSummary: { ko: '위젯 {count}개가 같은 이유로 열리지 않았습니다.', en: '{count} widgets could not open for the same reason.' },
  sharedOutcomeNotice: { ko: '위 안내 참고', en: 'See the notice above' },
  sharedOutcomeNoticeFor: { ko: '위 안내 참고({status})', en: 'See the notice above ({status})' },
  sharedOutcomeNoticeFailed: { ko: '불러오지 못함', en: 'Could not load' },
  sharedOutcomeNoticeFailedFor: { ko: '불러오지 못함({status})', en: 'Could not load ({status})' },
  sharedOutcomeError: { ko: '서버 오류', en: 'server error' },
  sharedOutcomeCannotAggregate: { ko: '집계 불가', en: 'cannot aggregate' },
  sharedOutcomeBlocked: { ko: '조회 안 함', en: 'not queried' },
  sharedOutcomeTimeout: { ko: '시간 초과', en: 'timeout' },
  sharedOutcomeEmpty: { ko: '0건', en: 'zero rows' },
  sharedOutcomeTooLarge: { ko: '조회 과대', en: 'query too large' },
  sharedOutcomeForbidden: { ko: '권한 없음', en: 'no access' },
  stateTimeoutBody: { ko: '조회가 제한 시간 안에 끝나지 않았습니다. 기간을 줄이거나 집계 단위를 키워 다시 시도하세요.', en: 'The query did not finish in time. Shorten the period or coarsen the granularity and retry.' },
  stateIdle: { ko: '아직 조회하지 않았습니다', en: 'No query has run yet' },
  statePeriodAwaitingApply: { ko: '선택한 기간이 아직 적용되지 않았습니다.', en: 'The selected period has not been applied yet.' },
  stateIdleSeeQueryBar: { ko: '위 조회 조건의 안내를 확인하세요.', en: 'See the notes in the query conditions above.' },
  queryMissing: { ko: '{label}{particle} 필요합니다', en: '{label} is required' },
  lentPanelPermission: { ko: '{menu}의 {panel} 패널을 볼 권한이 없습니다.', en: 'You don’t have permission to view the {panel} panel of {menu}.' },
  lentPanelMissingInput: { ko: '패널에 필요한 입력을 확인하세요.', en: 'Check the panel’s required input.' },
  lentPanelRejectedHeldTime: { ko: '유지하던 기간을 적용할 수 없습니다.', en: 'The held period could not be applied.' },
  lentPanelMissingNamedInput: { ko: '패널에 필요한 입력을 확인하세요 ({label}).', en: 'Check the panel’s required input ({label}).' },
  lentPanelMissingSelection: { ko: '패널에 필요한 설비 선택이 없습니다.', en: 'No equipment is selected for this panel.' },
  lentPanelMissingScope: { ko: '패널의 Scope를 확인하세요.', en: 'Check the scope for this panel.' },
  lentPanelUnsupportedContext: { ko: '이 패널이 현재 적용 조건을 지원하지 않습니다.', en: 'This panel does not support the current applied filters.' },
  lentPanelUnavailable: { ko: '이 화면에서 패널을 사용할 수 없습니다.', en: 'This panel is unavailable on this screen.' },
  stateEmpty: { ko: '조건에 맞는 결과가 없습니다', en: 'No matching result' },
  stateEmptyBody: { ko: '조회는 성공했고 결과가 0건입니다.', en: 'The query succeeded with zero rows.' },
  stateEmptyCauseCollection: { ko: '아직 수집되지 않았습니다', en: 'Not collected yet' },
  stateEmptyCauseProcessingDelay: { ko: '처리가 지연되고 있습니다', en: 'Processing is delayed' },
  stateEmptyCauseCoverage: { ko: '일부 대상이 응답하지 않았습니다', en: 'Some sources did not answer' },
  stateEmptyCauseTimeDomain: { ko: '조회 기간이 데이터 범위 밖입니다', en: 'The period is outside the data range' },
  stateEmptyCauseRespondentHistory: { ko: '응답 이력이 없습니다', en: 'No response history' },
  stateEmptyCauseBody: { ko: '원천이 0건의 원인을 확인했습니다: {cause}.', en: 'The source confirmed why there are zero rows: {cause}.' },
  stateForbidden: { ko: '이 Scope에 접근 권한이 없습니다', en: 'You do not have access to this scope' },
  stateForbiddenBody: { ko: '현재 권한으로는 이 Scope를 볼 수 없습니다. 관리자에게 요청하세요.', en: 'Your current permissions cannot view this range. Ask the person who grants access.' },
  scopeAccessDeniedBody: { ko: '현재 권한으로는 이 Scope를 볼 수 없습니다.', en: 'Your current permissions do not let you view this scope.' },
  accessRequest: { ko: '권한 요청', en: 'Request access' },
  accessRequestBody: { ko: '운영자에게 권한을 요청하세요.', en: 'Send an access request to an operator.' },
  accessRequestMine: { ko: '내 권한 요청', en: 'My permission requests' },
  accessRequestViewMine: { ko: '내 권한 요청 보기', en: 'View my access requests' },
  accessRequestRemaining: { ko: '남은 권한 요청', en: 'Request remaining access' },
  accessRequestPending: { ko: '검토 중', en: 'Under review' },
  accessRequestPendingBody: { ko: '운영자의 검토를 기다리고 있습니다.', en: 'Your request is waiting for an operator to review it.' },
  accessRequestStatus: { ko: '요청 상태', en: 'Request status' },
  accessRequestDirectGrant: { ko: '운영 콘솔에서 직접 부여', en: 'Grant in the admin console' },
  accessRequestChecking: { ko: '요청 상태를 확인하는 중입니다.', en: 'Checking the state of your request.' },
  accessRequestReadError: { ko: '요청 상태를 확인하지 못했습니다.', en: 'Could not check the state of your request.' },
  accessRequestReadErrorDup: { ko: '요청 상태를 확인하지 못했습니다. 이미 요청했다면 중복으로 접수되지 않습니다.', en: 'Could not check the state of your request. A request you already sent is not filed twice.' },
  accessRequestReadErrorShort: { ko: '요청 상태 확인 실패', en: 'Request state unknown' },
  accessRequestSiteChecking: { ko: '{site} · 요청 상태 확인 중', en: '{site} · checking request state' },
  accessRequestRecheck: { ko: '요청 상태 다시 확인', en: 'Check request state again' },
  accessRequestField: { ko: '{name} 권한 요청', en: 'Request access to {name}' },
  accessRequestSiteRooms: { ko: '{site} · 공정 {count}개 권한 없음', en: '{site} · no access to {count} rooms' },
  accessRequestSitePending: { ko: '{site} · 검토 중', en: '{site} · Under review' },
  accessRequestSiteDirectGrant: { ko: '{site} · 운영 콘솔에서 직접 부여', en: '{site} · Grant in the admin console' },
  stateTooLarge: { ko: '조회 범위가 너무 큽니다', en: 'Query too large' },
  stateTooLargeBody: { ko: '한 번에 가져오기에는 범위가 큽니다. 조회 조건을 좁혀 다시 시도하세요.', en: 'The range is too large to load at once. Narrow the conditions and retry.' },
  stateTimeout: { ko: '조회 시간이 초과되었습니다', en: 'Query timed out' },
  chartUnavailable: { ko: '이 환경에서는 차트를 그릴 수 없습니다', en: 'Charts cannot be drawn in this environment' },
  stateError: { ko: '데이터를 불러오지 못했습니다', en: 'Unable to load data' },
  stateQueryBlocked: { ko: '조회 조건 때문에 조회하지 않았습니다', en: 'Not queried because of the query conditions' },
  stateErrorCause: { ko: '서버가 데이터를 보내지 못했습니다.', en: 'The server could not return the data.' },
  stateErrorAction: { ko: '다시 시도하세요. 문제가 계속되면 관리자에게 아래 추적 번호를 전달하세요.', en: 'Retry. If the problem persists, share the Trace ID below with your system administrator.' },
  stateErrorReportAction: { ko: '관리자에게 아래 추적 번호를 전달하세요.', en: 'Share the Trace ID below with your system administrator.' },
  stateErrorFinalAction: { ko: '다시 시도해도 결과가 같습니다. 관리자에게 아래 추적 번호를 전달하세요.', en: 'Retrying will not help. Share the Trace ID below with your system administrator.' },
  contractViolationCause: { ko: '받은 데이터의 형식을 확인할 수 없습니다.', en: 'The format of the received data could not be verified.' },
  contractViolationAction: { ko: '조회 조건이 있으면 확인하세요. 문제가 계속되면 관리자에게 추적 번호를 전달하세요.', en: 'If this query has conditions, check them. If the problem persists, share the Trace ID with your system administrator.' },
  declarationsStaleCause: { ko: '화면과 서버의 버전이 다릅니다.', en: 'This page and the server are different versions.' },
  declarationsStaleAction: { ko: '새로고침하세요. 문제가 계속되면 관리자에게 추적 번호를 전달하세요.', en: 'Reload the page. If the problem persists, share the Trace ID with your system administrator.' },
  timeDomainUnverifiedCause: { ko: '시간 기준이 확인되지 않아 함께 집계할 수 없습니다.', en: 'The time reference is unconfirmed, so these cannot be aggregated together.' },
  timeDomainUnverifiedAction: { ko: '설비를 좁히거나 기간을 줄이세요.', en: 'Narrow the equipment or shorten the period.' },
  timeDomainMismatchCause: { ko: '시간 기준이 서로 달라 함께 집계할 수 없습니다.', en: 'The time references differ, so these cannot be aggregated together.' },
  timeDomainMismatchAction: { ko: '같은 시간 기준의 설비를 고르거나 나눠 조회하세요.', en: 'Choose equipment that share a time reference, or query them separately.' },
  customGroupBlockedCause: { ko: '고른 커스텀 조회 그룹을 쓸 수 없어 조회하지 않았습니다.', en: 'A chosen custom query group cannot be used, so no query ran.' },
  customGroupBlockedAction: { ko: '대상에서 그 그룹을 빼거나 다른 그룹을 고르세요.', en: 'Remove that group from the target or pick another group.' },
  customGroupExpansionCause: { ko: '커스텀 조회 그룹을 적용하는 데 필요한 정보를 불러오지 못했습니다.', en: 'The information needed to apply the custom query group could not load.' },
  customGroupExpansionAction: { ko: '선택한 조회 그룹과 조건을 확인하세요.', en: 'Check the selected query group and conditions.' },
  stateUnknown: { ko: '상태를 확인할 수 없습니다', en: 'Status could not be confirmed' },
  stateUnknownBody: { ko: '왜 이런 상태인지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.', en: 'The cause could not be confirmed. Try again in a moment.' },
  selectScope: { ko: 'Scope를 선택하세요', en: 'Select a scope' },
  selectScopeBody: { ko: 'Scope를 고르면 그 Scope의 데이터를 조회합니다.', en: 'Pick a scope to load its data.' },
  applySuggested: { ko: '최근 Scope 적용', en: 'Apply recent scope' },
  selectPeriod: { ko: '기간을 선택하세요', en: 'Select a period' },
  contractError: { ko: '주소에 쓸 수 없는 값이 있습니다', en: 'The address has a value this page cannot use' },
  contractErrorBody: { ko: '주소의 값이 올바르지 않아 조회하지 않았습니다. 주소를 고치거나 조건을 초기화하세요.', en: 'The address has a value this page cannot use. Fix the address or reset the conditions.' },
  contractErrorAction: { ko: '주소를 고치거나 조건을 초기화하세요.', en: 'Fix the address or reset the conditions.' },
  contractCauseMembershipPair: { ko: '소속 기준에는 설비 그룹 조건 또는 PRC 그룹이 필요합니다.', en: 'Membership basis requires a condition or PRC group.' },
  contractCauseMembershipUnsupported: { ko: '소속 이력을 지원하지 않는 조건입니다.', en: 'A condition axis does not support membership history.' },
  contractCausePartialPeriod: { ko: '기간의 시작과 끝 중 하나만 있습니다.', en: 'Only one end of the period is in the address.' },
  contractCauseInvalidPeriod: { ko: '기간의 시작이 끝보다 늦습니다.', en: 'The period starts after it ends.' },
  contractCauseDuplicateKey: { ko: '같은 키가 주소에 두 번 있습니다.', en: 'The same key is written twice in the address.' },
  contractCauseAliasConflict: { ko: '설비 선택을 두 이름으로 같이 적었습니다.', en: 'The equipment selection is written under both names.' },
  contractCauseMetricPair: { ko: '지표 버전만 있고 어느 지표인지 없습니다.', en: 'A metric version is present without the metric.' },
  contractCauseMetricPairIncomplete: { ko: '지표만 있고 버전이 없습니다.', en: 'A metric is present without its version.' },
  contractCauseEmptySetWithList: { ko: '빈 선택 표시와 목록을 주소에 같이 적었습니다.', en: 'An empty-selection mark and a list are both written in the address.' },
  resetContext: { ko: '조건 초기화', en: 'Reset conditions' },
  notFoundTitle: { ko: '없는 화면', en: 'Page not found' },
  notFound: { ko: '등록되지 않은 경로입니다', en: 'Unregistered route' },
  spaceDenied: { ko: '이 업무 시스템에 들어갈 수 없습니다', en: 'You cannot enter this business system' },
  menuDenied: { ko: '이 메뉴에 대한 권한이 없습니다', en: 'You do not have access to this menu' },
  menuUnavailable: { ko: '이 서버에서는 아직 열 수 없는 메뉴입니다', en: 'This menu cannot be opened on this server yet' },
  menuUnavailableBody: { ko: '이 메뉴의 권한은 아직 부여되지 않아 요청해도 받을 수 없습니다.', en: 'The permission for this menu is not given yet, so a request cannot be granted.' },
  plannedTitle: { ko: '레지스트리에 선언된 메뉴 (화면 미구현)', en: 'Registered menu (screen not built)' },
  plannedBody: { ko: '이 메뉴는 등록만 되어 있고 화면은 아직 없습니다. 이동, 조건 전달, 권한 확인은 화면 없이도 동작합니다.', en: 'This menu is registered but its screen is not built yet. Navigation, carried conditions and access checks already work.' },
  dataTrust: { ko: '데이터 신뢰', en: 'Data trust' },
  updated: { ko: '갱신', en: 'Updated' },
  dataThrough: { ko: '데이터 기준', en: 'Data through' },
  coverage: { ko: '커버리지', en: 'Coverage' },
  metricVersion: { ko: '지표 버전', en: 'Metric version' },
  currentPeriod: { ko: '현재 기간', en: 'Current period' },
  previousPeriod: { ko: '이전 기간', en: 'Previous period' },
  status: { ko: '상태', en: 'Status' },
  provisional: { ko: '잠정', en: 'Provisional' },
  final: { ko: '확정', en: 'Final' },
  source: { ko: '원천', en: 'Source' },
  export: { ko: '내보내기', en: 'Export' },
  palettePlaceholder: { ko: '이동할 메뉴를 입력하세요…', en: 'Type a menu to go to…' },
  paletteName: { ko: '메뉴 검색', en: 'Search menus' },
  palettePlatform: { ko: '플랫폼', en: 'Platform' },
  paletteEmpty: { ko: '일치하는 메뉴가 없습니다.', en: 'No matching menus.' },
  paletteDidYouMean: { ko: '이 메뉴를 찾으셨나요', en: 'Did you mean this menu?' },
  paletteHint: { ko: '메뉴 이동 전용', en: 'Menu navigation only.' },
  goTo: { ko: '이동', en: 'Go to' },
  planned: { ko: '예정', en: 'Planned' },
  undeclaredMenu: { ko: '권한 미선언', en: 'Permission not declared' },
  undeclaredMenuNamed: { ko: '{label} · 권한 미선언 ({permission})', en: '{label} · permission not declared ({permission})' },
  switcherTitle: { ko: '시스템 및 플랫폼 메뉴', en: 'Systems and platform menu' },
  switcherCurrent: { ko: '시스템 및 플랫폼 메뉴 · 현재: {space}', en: 'Systems and platform menu · current: {space}' },
  platformMenu: { ko: '플랫폼 메뉴', en: 'Platform menu' },
  platformMenuShared: { ko: '모든 시스템에서 공통', en: 'Shared by every system' },
  unreadNamed: { ko: '{label}, 읽지 않음 {count}건', en: '{label}, {count} unread' },
  countNamed: { ko: '{label}, {count}건', en: '{label}, {count}' },
  unreadCount: { ko: '읽지 않음 {count}', en: '{count} unread' },
  viewAll: { ko: '모두 보기', en: 'View all' },
  switcherSystemsHeading: { ko: '업무 시스템', en: 'Business systems' },
  platformName: { ko: '분석 플랫폼', en: 'Analytics platform' },
  switcherCurrentBadge: { ko: '현재', en: 'Current' },
  switcherResume: { ko: '이어서: {menu}', en: 'Resume: {menu}' },
  switcherStart: { ko: '시작: {menu}', en: 'Start: {menu}' },
  switcherPlannedHeading: { ko: '준비 중', en: 'Coming soon' },
  switcherPlannedBody: { ko: '아직 사용할 수 없습니다', en: 'Not available yet' },
  switcherEmpty: { ko: '접근 가능한 업무 시스템이 없습니다', en: 'No business system is available to you' },
  railSections: { ko: '시스템 섹션', en: 'System sections' },
  restricted: { ko: '권한 필요', en: 'Restricted' },
  capability: { ko: 'Context 지원 방식', en: 'Context capability' },
  pageType: { ko: '페이지 유형', en: 'Page type' },
  selectedRange: { ko: '선택 구간', en: 'Selected range' },
  invalidUrlValue: { ko: '{field} 값 “{raw}”: 이 화면에서 쓸 수 없는 값입니다. 조건을 초기화하세요.', en: '{field} “{raw}” is not a value this page can use. Reset the conditions.' },
  invalidUrlFilter: { ko: '{field} 조건 “{raw}”: 이 화면에서 쓸 수 없는 필터입니다. 조건을 초기화하세요.', en: '{field} “{raw}” is not available on this screen. Reset the filters.' },
  invalidUrlDrillGap: { ko: '{field} 값 “{raw}”: 앞 단계 없이 쓸 수 없습니다.', en: '{field} “{raw}” cannot be used without the earlier steps.' },
  invalidUrlPlain: { ko: '{field} 값 “{raw}”: 이 화면에서 쓸 수 없습니다.', en: '{field} “{raw}” cannot be used on this page.' },
  invalidTableTitle: { ko: '정렬·페이지 값이 올바르지 않습니다', en: 'The sort or page value cannot be used' },
  invalidFilterTitle: { ko: '필터 값이 올바르지 않습니다', en: 'A filter value cannot be used' },
  invalidTableFilterTitle: { ko: '정렬·페이지·필터 값이 올바르지 않습니다', en: 'The sort, page or filter value cannot be used' },
  invalidTableSort: { ko: '정렬', en: 'Sort' },
  invalidTablePage: { ko: '페이지', en: 'Page' },
  scopeChangedSiteReset: { ko: 'Scope 변경: 공정·Line·PRC 그룹·설비 조건·선택·Lot·Recipe·PPID를 초기화했습니다 (Site 경계).', en: 'Scope changed: Process, Line, PRC groups, condition, selection, Lot, Recipe and PPID were cleared (site boundary).' },
  defaultViewTimeoutWithPeriod: { ko: '개인 기본 뷰를 불러오지 못해 기본 기간을 적용했습니다.', en: 'Your personal default view could not be loaded, so the standard period was used.' },
  defaultViewTimeoutWithoutPeriod: { ko: '개인 기본 뷰를 불러오지 못했습니다. 조회 조건을 입력할 수 있습니다.', en: 'Your personal default view could not be loaded. You can enter conditions now.' },
  scopeChangedSiteKept: { ko: ' 이번 변경에 함께 준 값은 유지했습니다.', en: ' Values passed in this change were kept.' },
  preferencesPartialImport: { ko: '일부 설정은 옮기지 못했습니다. 원본은 이 브라우저에 남아 있습니다.', en: 'Some settings could not be migrated. The originals remain in this browser.' },
  preferenceReverted: { ko: '설정을 저장하지 못해 이전 값으로 되돌렸습니다.', en: 'Your change could not be saved, so the previous setting is back.' },
  preferencesUnsaved: { ko: '설정을 저장하거나 불러오지 못했습니다. 다시 연결되거나 설정을 또 바꾸면 다시 시도합니다. 그 전에 새로고침하면 저장하지 않은 변경은 사라집니다.', en: 'Settings could not be saved or loaded. Reconnecting or changing a setting tries again. Reloading before that loses unsaved changes.' },
  preferencesOther: { ko: '다른 설정', en: 'Other settings' },
} satisfies Record<string, Text>;

export type Key = keyof typeof dict;
/** Static copy for a message raised where no I18nProvider value is read (the Provider's own toast). */
export function textFor(key: Key, lang: Lang): string {
  return dict[key][lang];
}
type I18n = { lang: Lang; setLang: (lang: Lang) => void; t: (key: Key, params?: Record<string, string | number>) => string; tx: (text: Text) => string; text: (key: Key) => Text };
const I18nContext = createContext<I18n | null>(null);
/** Lets a nested language override report the language it makes visible, so the outer provider stays the document's only writer. */
const EffectiveLangContext = createContext<((lang: Lang | null) => void) | null>(null);
const STORAGE = 'platform:lang';

function initialLang(): Lang {
  try { return localStorage.getItem(STORAGE) === 'en' ? 'en' : 'ko'; } catch { return 'ko'; }
}

export type TextParams = Record<string, string | number>;

/** Fill `{name}` from `params` and append the Korean directional particle for `{name:direction}`. Unknown names stay as written. */
export function formatText(text: Text, lang: Lang, params?: TextParams): string {
  return text[lang].replace(/\{(\w+)(:direction)?\}/g, (token, name: string, direction: string | undefined) => {
    const param = params?.[name];
    if (param === undefined) return token;
    const value = String(param);
    return direction && lang === 'ko' ? value + directionParticle(value) : value;
  });
}

/** A verdict carries both languages without needing an active I18nProvider. */
export function messageText(key: Key, params?: TextParams): Text {
  const text = dict[key];
  return params ? { ko: formatText(text, 'ko', params), en: formatText(text, 'en', params) } : text;
}

const makeI18n = (lang: Lang, setLang: (lang: Lang) => void): I18n => ({ lang, setLang, t: (key, params) => formatText(dict[key], lang, params), tx: text => text[lang], text: key => dict[key] });

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try { localStorage.setItem(STORAGE, next); } catch { /* preference stays in memory */ }
  }, []);
  const value = useMemo<I18n>(() => makeI18n(lang, setLang), [lang, setLang]);
  // The document language follows the language that is visible, also on a reload where no setLang runs (#1139).
  // This is the only writer: a nested override (ServerLanguage) reports its language instead of writing it itself.
  const [override, setOverride] = useState<Lang | null>(null);
  const visible = override ?? lang;
  useLayoutEffect(() => { document.documentElement.lang = visible; }, [visible]);
  return <EffectiveLangContext.Provider value={setOverride}><I18nContext.Provider value={value}>{children}</I18nContext.Provider></EffectiveLangContext.Provider>;
}

const asLang = (value: unknown): Lang | undefined => (value === 'ko' || value === 'en' ? value : undefined);

/**
 * Inside a PlatformProvider that carries the server preference seam: the account's `lang` replaces the browser-wide choice
 * (which shows until the server value is known) and a language change is written to the account, not to browser storage.
 */
export function ServerLanguage({ children }: { children: ReactNode }) {
  const base = useContext(I18nContext);
  const preferences = usePreferenceController();
  usePreferenceState(preferences);
  const serverLang = preferences ? asLang(preferences.get('lang')) : undefined;
  const lang = serverLang ?? base?.lang ?? 'ko';
  const setLang = useCallback((next: Lang) => { preferences?.set('lang', next); }, [preferences]);
  const value = useMemo<I18n | null>(() => (base && preferences ? makeI18n(lang, setLang) : base), [base, preferences, lang, setLang]);
  const reportLang = useContext(EffectiveLangContext);
  const overriding = base !== null && preferences !== null;
  useLayoutEffect(() => {
    if (!reportLang || !overriding) return undefined;
    reportLang(lang);
    return () => reportLang(null);
  }, [reportLang, overriding, lang]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n outside I18nProvider');
  return value;
}

/**
 * Any message table whose values are `Text`, read in the current language (#2174): words several SDK screens share stay in the
 * Kernel dictionary (`t`); copy only one package uses lives in that package's own tables.
 */
export function useMessages<K extends string>(messages: Readonly<Record<K, Text>>): (key: K, params?: TextParams) => string {
  const { lang } = useI18n();
  return useCallback((key: K, params?: TextParams) => formatText(messages[key], lang, params), [messages, lang]);
}

const ERROR_GUIDANCE = {
  time_domain_unverified: { cause: 'timeDomainUnverifiedCause', action: 'timeDomainUnverifiedAction', label: 'sharedOutcomeCannotAggregate', blocked: false },
  time_domain_mismatch: { cause: 'timeDomainMismatchCause', action: 'timeDomainMismatchAction', label: 'sharedOutcomeCannotAggregate', blocked: false },
  // The Kernel's own pre-send block (ADR-0164 decision 8): the ID and code stay in the technical detail.
  // `blocked`: the query was refused by its own conditions, so the screen says so as a notice and offers no retry (#2440).
  // A failed expansion stays an error. A transient reply may separately advertise retry.
  'customGroup blocked': { cause: 'customGroupBlockedCause', action: 'customGroupBlockedAction', label: 'sharedOutcomeBlocked', blocked: true },
  'customGroup expansion blocked': { cause: 'customGroupExpansionCause', action: 'customGroupExpansionAction', label: 'sharedOutcomeError', blocked: false },
} as const satisfies Record<string, { cause: Key; action: Key; label: Key; blocked: boolean }>;

/**
 * General failures whose cause is still known. They stay the general error (`code` null, so a grouped banner keeps its shared summary
 * and nothing else about the presentation moves); only the cause and the action say what happened (#3640).
 * A reply whose shape could not be verified: the server answered, so «the server could not return the data» would be wrong.
 * `contract_violation` (the Kernel's assessment check in `query.ts`, a menu's response guard), and the HTTP adapter's `invalid_response`
 * (a body that is not JSON) and `invalid_envelope` (JSON that is not a response envelope), `docs/integration/http-adapter-contract.md`.
 * The action names no place for the trace number: a widget shows it in its details and a grouped banner in each widget.
 */
const UNVERIFIED_REPLY = { cause: 'contractViolationCause', action: 'contractViolationAction' } as const;
const GENERAL_ERROR_CAUSES = {
  contract_violation: UNVERIFIED_REPLY,
  invalid_response: UNVERIFIED_REPLY,
  invalid_envelope: UNVERIFIED_REPLY,
  // The server holds another version of the menu declarations than this page was built with (`http-adapter-contract.md` §8).
  declarations_stale: { cause: 'declarationsStaleCause', action: 'declarationsStaleAction' },
} as const satisfies Record<string, { cause: Key; action: Key }>;

function guidanceByCode(code: string) {
  return Object.hasOwn(ERROR_GUIDANCE, code) ? ERROR_GUIDANCE[code as keyof typeof ERROR_GUIDANCE] : undefined;
}

/**
 * `blocked`: refused before sending by the query's own conditions — a notice the user fixes in the conditions, not a failure to retry.
 * `label`: the short outcome name a shared banner and its widgets show (#2509), `sharedOutcomeError` when the code is unmapped.
 */
export type ErrorGuidance = { code: string | null; cause: Key; action: Key; label: Key; blocked: boolean };

/**
 * Classify a server `message` by its leading code, before a colon or a middle-dot segment. With the reply's `recovery`, a general error
 * asks to retry only when `retryable: true` without equipment/period recovery overrides, says retrying will not help when `retryable: false` (#4702),
 * and otherwise reports the Trace ID without asking to retry; every other sentence follows the message alone.
 */
export function errorGuidance(message: string | undefined, recovery?: QueryRecovery): ErrorGuidance {
  const code = message?.split(' · ', 1)[0]?.split(':', 1)[0]?.trim() ?? '';
  const guide = guidanceByCode(code);
  if (guide) {
    return { code, cause: guide.cause, action: guide.action, label: guide.label, blocked: guide.blocked };
  }
  const general = Object.hasOwn(GENERAL_ERROR_CAUSES, code) ? GENERAL_ERROR_CAUSES[code as keyof typeof GENERAL_ERROR_CAUSES] : undefined;
  const reply = readQueryRecovery(recovery);
  const generalAction = reply?.retryable === true && !reply.affectedEquipmentIds && !reply.authorizedEquipmentIds && reply.maxHours === undefined
    ? 'stateErrorAction'
    : reply?.retryable === false ? 'stateErrorFinalAction' : 'stateErrorReportAction';
  return { code: null, cause: general?.cause ?? 'stateErrorCause', action: general?.action ?? generalAction, label: 'sharedOutcomeError', blocked: false };
}

/** Read the fixed-equipment overage from a standalone code or a time-domain refusal. */
export function parseFixedEquipmentLimit(message: string | undefined): { kind: 'selected' | 'remaining'; count: number; limit: number } | undefined {
  const match = /^(?:(\w+) · )?fixed_equipment_limit: ([1-9]\d*)\/([1-9]\d*)$/.exec(message ?? '');
  if (!match) return undefined;
  const [, refusalCode, rawCount, rawLimit] = match;
  if (refusalCode && guidanceByCode(refusalCode)?.label !== 'sharedOutcomeCannotAggregate') return undefined;
  const count = Number(rawCount);
  const limit = Number(rawLimit);
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(limit) || count <= limit) return undefined;
  return { kind: refusalCode ? 'remaining' : 'selected', count, limit };
}

export function userFacingEntries(): readonly { key: string; ko: string; en: string }[] {
  return Object.entries(dict).map(([key, text]) => ({ key, ko: text.ko, en: text.en }));
}

const INVALID_URL_KEY = { value: 'invalidUrlValue', filter: 'invalidUrlFilter', plain: 'invalidUrlPlain', drillGap: 'invalidUrlDrillGap' } as const satisfies Record<string, Key>;

/** Hangul syllables encode the final consonant as the last of three indices. Zero has no final consonant. */
function hangulFinalIndex(name: string): number {
  const code = name.charCodeAt(name.length - 1);
  const syllable = code >= 0xac00 && code <= 0xd7a3;
  return syllable ? (code - 0xac00) % 28 : 0;
}

/** Korean topic particle by the final-consonant of the last character; anything that is not a Hangul syllable takes 는. */
export function topicParticle(name: string): '은' | '는' {
  return hangulFinalIndex(name) !== 0 ? '은' : '는';
}

/** Korean object particle by the final-consonant of the last character; anything that is not a Hangul syllable takes 를. */
export function objectParticle(name: string): '을' | '를' {
  return hangulFinalIndex(name) !== 0 ? '을' : '를';
}

/** Korean subject particle by the final-consonant of the last character; anything that is not a Hangul syllable takes 가. */
export function subjectParticle(name: string): '이' | '가' {
  return hangulFinalIndex(name) !== 0 ? '이' : '가';
}

/** Korean directional particle. Vowels, final ㄹ and non-Hangul endings take 로. */
function directionParticle(name: string): '으로' | '로' {
  const rieulIndex = 8;
  const final = hangulFinalIndex(name.normalize('NFC'));
  return final === 0 || final === rieulIndex ? '로' : '으로';
}

/** Missing-condition sentence shared by the query bar, the result area and the page-conditions footer (#5059), so each names the field and particles it the same way. */
export function queryMissingSentence(lang: Lang, label: Text): string {
  return dict.queryMissing[lang].replace(/\{(label|particle)\}/g, (_token, name: string) => {
    if (name === 'label') return label[lang];
    // eslint-disable-next-line ap/no-lang-copy-ternary -- grammar, not copy: only Korean takes a particle after the label
    return lang === 'ko' ? subjectParticle(label.ko) : '';
  });
}

/**
 * ADR-0034 sentence for an invalid URL value: the field's user name + the raw value as entered (quoted, untruncated) + cause/action.
 * The Korean form names the value with `값`/`조건` and a colon, so no particle follows a raw value whose last character decides nothing (#3640).
 * Placeholders fill in one pass, so the raw value is never re-read.
 */
export function invalidValueSentence(lang: Lang, kind: 'value' | 'filter' | 'plain' | 'drillGap', field: Text, raw: string): string {
  const fill: Record<string, string> = { field: field[lang], raw };
  return dict[INVALID_URL_KEY[kind]][lang].replace(/\{(field|raw)\}/g, (_token, name: string) => fill[name] ?? '');
}

const IDENTIFIER_NAMES = {
  lineNames: dict.line, prcGroups: dict.prcGroup,
  roomNames: dict.roomNames, selectedEquipmentIds: dict.selection,
  lotIds: { ko: 'Lot', en: 'Lot' }, recipeIds: { ko: 'Recipe', en: 'Recipe' }, ppid: { ko: 'PPID', en: 'PPID' },
} as const satisfies Record<string, Text>;

/** User names of the URL keys a `ContractError` can blame (`field`); the set markers share their set's name. */
export const URL_FIELD_NAMES: Readonly<Record<string, Text>> = {
  from: { ko: '시작 시각', en: 'Start time' },
  to: { ko: '끝 시각', en: 'End time' },
  scopeId: dict.scope,
  v: { ko: '주소 버전', en: 'Address version' },
  ...IDENTIFIER_NAMES,
  roomSelection: IDENTIFIER_NAMES.roomNames, equipmentSelection: IDENTIFIER_NAMES.selectedEquipmentIds,
  lotSelection: IDENTIFIER_NAMES.lotIds, recipeSelection: IDENTIFIER_NAMES.recipeIds,
  metricId: { ko: '지표', en: 'Metric' },
  metricVersion: dict.metricVersion,
  membershipBasis: { ko: '소속 기준', en: 'Membership basis' },
  lineSelection: dict.line, prcGroupSelection: dict.prcGroup,
  equipmentGroup: dict.condition,
};

const CONTRACT_CAUSE = {
  membership_basis_pair: 'contractCauseMembershipPair',
  membership_basis_unsupported: 'contractCauseMembershipUnsupported',
  partial_period: 'contractCausePartialPeriod',
  invalid_period: 'contractCauseInvalidPeriod',
  duplicate_singleton: 'contractCauseDuplicateKey',
  duplicate_page_key: 'contractCauseDuplicateKey',
  alias_conflict: 'contractCauseAliasConflict',
  metric_pair: 'contractCauseMetricPair',
  metric_pair_incomplete: 'contractCauseMetricPairIncomplete',
  invalid_set: 'contractCauseEmptySetWithList',
} as const satisfies Record<string, Key>;

/** Body copy of the URL error screen: the blamed field + quoted raw value (ADR-0034), else a per-code cause, then the action. Parser text never appears here. */
export function contractErrorSentence(lang: Lang, error: { code: string; field?: string; raw?: string }): string {
  const name = error.field === undefined ? undefined : URL_FIELD_NAMES[error.field];
  if (name && error.raw !== undefined) return `${invalidValueSentence(lang, 'plain', name, error.raw)} ${dict.contractErrorAction[lang]}`;
  if (Object.prototype.hasOwnProperty.call(CONTRACT_CAUSE, error.code)) return `${dict[CONTRACT_CAUSE[error.code as keyof typeof CONTRACT_CAUSE]][lang]} ${dict.contractErrorAction[lang]}`;
  return dict.contractErrorBody[lang];
}
