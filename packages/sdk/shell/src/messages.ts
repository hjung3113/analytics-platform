import type { Text } from '@ap/kernel';

/**
 * Shell package message table (#2174): copy owned by `@ap/shell` (shared SDK words stay in the Kernel dictionary). Every page loads this file
 * at its start, so words only a late-loading part reads live beside that part: `context/text.ts`, `saved-view/text.ts`, `routing/moduleText.ts`, `settings/text.ts`.
 */
export const SHELL_MESSAGES = {
  // Context bar
  requestedScopeLabel: { ko: '요청 Scope (단일 선택, 서버 재검증)', en: 'Requested scope (single, server re-validated)' },
  scopeBoundaryNote: { ko: '권한 축은 Site 안의 공정입니다. Scope를 바꾸면 Site 경계를 넘는 공정·설비 조건/선택은 초기화됩니다.', en: 'Grants are Process within a Site. Changing scope clears site-bound Process/equipment context.' },
  addressStateOpenWithoutConditions: { ko: '조건 없이 메뉴 열기', en: 'Open menu without conditions' },

  // Share arrival screen
  shareUnavailableTitle: { ko: '이 공유 링크는 열 수 없습니다.', en: 'This share link cannot be opened.' },
  shareUnavailableBody: { ko: '만료되었거나 폐기되었거나 권한이 없습니다.', en: 'The link expired, was revoked, or you do not have access.' },
  shareErrorTitle: { ko: '공유 링크를 불러오지 못했습니다.', en: 'Could not load the share link.' },
  shareErrorBody: { ko: '잠시 뒤 다시 시도하세요.', en: 'Try again shortly.' },
  boardRedirectStayedTitle: { ko: '이전 화면의 작업을 그대로 두었습니다', en: 'Kept your work on the previous screen' },
  boardRedirectStayedBody: { ko: '이 주소는 더 이상 쓰지 않습니다. 홈으로 이동하거나 뒤로 돌아가 작업을 이어 갈 수 있습니다.', en: 'This address is no longer used. Go to home, or go back to continue your work.' },

  // Saved views
  savedViewWrongMenu: { ko: '다른 메뉴에서 저장한 뷰입니다.', en: 'This view was saved in another menu.' },
  savedViewStaleSchema: { ko: '메뉴 화면 버전이 달라 적용하지 못했습니다. 뷰 관리에서 확인하세요.', en: 'The menu view version differs. Check it in Manage views.' },
  savedViewReview: { ko: '승인 검토', en: 'Approval review' },
  savedViewReviewCopies: { ko: '승인본 → 신청본', en: 'Approved copy → Proposal' },
  savedViewReviewPublication: { ko: '공식 등록 신청', en: 'Official publication request' },
  savedViewReviewEditRequest: { ko: '공식 뷰 변경 신청', en: 'Official view update request' },
  savedViewReviewBody: { ko: '검토 본문', en: 'Review content' },
  savedViewReviewProposal: { ko: '현재 화면: 신청본', en: 'Current screen: proposal' },
  savedViewReviewApproved: { ko: '현재 화면: 승인본', en: 'Current screen: approved copy' },
  savedViewReviewScope: { ko: '내 Scope {scope}로 그림', en: 'Shown in my Scope: {scope}' },
  savedViewCloseReview: { ko: '검토 닫기', en: 'Close review' },
  savedViewWithdraw: { ko: '신청 거두기', en: 'Withdraw request' },
  savedViewReviewApprove: { ko: '승인', en: 'Approve' },
  savedViewReviewRejectOpen: { ko: '반려…', en: 'Reject…' },
  savedViewReviewReject: { ko: '반려', en: 'Reject' },
  savedViewReviewReason: { ko: '반려 이유', en: 'Reason for rejection' },
  savedViewUnavailable: { ko: '뷰를 불러오지 못했습니다.', en: 'The view could not be loaded.' },
  savedViewDenied: { ko: '이 뷰를 볼 권한이 없습니다.', en: 'You cannot view this.' },

  // Rail
  railVoc: { ko: 'VOC 등록', en: 'File a VOC' },
  railVocDraft: { ko: 'VOC 등록 (작성 중)', en: 'File a VOC (draft)' },
  railNav: { ko: '시스템 레일', en: 'System rail' },
  tabLayouts: { ko: '탭 배치 저장 및 열기', en: 'Save and open tab layouts' },
  tabLayoutsFailed: { ko: '탭 배치를 불러오지 못했습니다. 페이지를 새로고침한 뒤 다시 시도하세요.', en: 'Tab layouts could not be loaded. Reload the page and try again.' },
  railHelp: { ko: '도움말', en: 'Help' },
  railShortcuts: { ko: '단축키', en: 'Shortcuts' },
  shortcutMenuPalette: { ko: '메뉴 이동 팔레트', en: 'Menu palette' },
  shortcutToggleSidebar: { ko: '사이드바 접기/펼치기', en: 'Toggle sidebar' },
  shortcutCloseOverlay: { ko: '상세·팝오버 닫기', en: 'Close detail/popover' },

  // Routing
  metricConfirmingTitle: { ko: '발행 버전 확인 중', en: 'Confirming the released version' },
  metricConfirmingBody: { ko: '서버가 확인한 버전을 URL에 기록한 뒤 조회합니다.', en: 'Queries begin after the server-confirmed version is written into the URL.' },
  metricUnknownWithId: { ko: '{id} 지표를 열 수 없습니다. 지우고 다시 고르세요.', en: '{id} cannot be opened. Clear it and choose again.' },
  metricUnknownGeneric: { ko: '이 지표를 열 수 없습니다. 지우고 다시 고르세요.', en: 'This metric cannot be opened. Clear it and choose again.' },
  metricNoReleasedVersionBody: { ko: '발행된 버전이 없습니다. 다른 지표를 고르세요.', en: 'There is no released version. Choose another metric.' },
  metricUnknownTitle: { ko: '지표를 확인하지 못했습니다', en: 'The metric could not be confirmed' },
  metricNoReleasedVersionTitle: { ko: '발행 버전이 없습니다', en: 'No released version' },
  metricClearPair: { ko: '이 지표 쌍 지우기', en: 'Clear this metric pair' },
  palettePlanned: { ko: '준비 중', en: 'Coming soon' },
  palettePreserveContext: { ko: '이동 시 전역 Context를 보존합니다.', en: 'Global context is preserved on navigation.' },

  // Errors
  errorRecovery: { ko: '다른 메뉴는 그대로 동작합니다. 다시 시도하거나 홈으로 이동하세요.', en: 'Other menus still work. Retry, or go home.' },
  errorManualTrace: { ko: '문의할 때 아래 추적 번호를 알려 주세요.', en: 'Quote the Trace ID below when you ask for help.' },
  errorReportReceipt: { ko: '오류 신고가 접수되었습니다. 다시 시도하거나 홈으로 이동하세요.', en: 'Your error report has been received. Retry or go home.' },
  errorBoundaryTitle: { ko: '이 화면에서 오류가 발생했습니다', en: 'Something went wrong on this screen' },
  errorReportAction: { ko: '이 오류 신고', en: 'Report this error' },
  errorReportResultLabel: { ko: '오류 신고 결과', en: 'Error report result' },

  // Frame
  mainScreen: { ko: '본 화면 {menu}', en: 'Main screen {menu}' },
  sideScreen: { ko: '옆 화면 {menu}', en: 'Side screen {menu}' },
  sideScreenClose: { ko: '옆 화면 닫기', en: 'Close side screen' },
  firstScreenClose: { ko: '첫 화면 닫기', en: 'Close first screen' },
  firstScreenCloseUnavailable: { ko: '이어 열 수 있는 옆 화면이 없습니다.', en: 'No side screen can become the first screen.' },
  menuRowActions: { ko: '{menu} 메뉴 동작', en: 'Actions for {menu}' },
  openInNewTab: { ko: '새 탭으로 열기', en: 'Open in a new tab' },
  paneMaximize: { ko: '최대화', en: 'Maximize' },
  paneRestore: { ko: '원래 크기로', en: 'Restore size' },
  sideScreenResize: { ko: '두 화면 너비 조절', en: 'Resize the two screens' },
  sideScreenUnavailable: { ko: '열 수 없는 화면입니다', en: 'This screen cannot be opened' },
  sideScreenUnavailableBody: { ko: '메뉴가 없어졌거나 옆에 열 수 없는 메뉴입니다. 옆 화면을 닫으세요.', en: 'The menu was removed or cannot be opened beside another. Close the side screen.' },
  detailPanel: { ko: '상세 패널', en: 'Detail panel' },
  toastToneInfo: { ko: '알림', en: 'Notice' },
  toastToneWarning: { ko: '경고', en: 'Warning' },
  toastToneDanger: { ko: '오류', en: 'Error' },
  dismissToast: { ko: '닫기', en: 'Dismiss' },
  toastRegion: { ko: '알림', en: 'Notifications' },
  myMenus: { ko: '내 메뉴', en: 'My Menus' },
  myMenusSelectionMayChange: { ko: '저장된 뷰를 열면 설비 선택이 바뀔 수 있습니다.', en: 'Opening the saved view may change the equipment selection.' },
  myMenusSelectionMayClear: { ko: '저장된 뷰를 열면 설비 선택이 해제될 수 있습니다.', en: 'Opening the saved view may clear the equipment selection.' },
  myMenusOwned: { ko: '내가 만든 것', en: 'Created by me' },
  myMenusShared: { ko: '공유받음', en: 'Shared with me' },
  myMenusSharedBy: { ko: '공유받음 ({owner})', en: 'Shared by {owner}' },
  primaryNav: { ko: '주 메뉴', en: 'Primary' },
  featuresLabel: { ko: '기능', en: 'Features' },
  documentTitleShare: { ko: '공유 링크', en: 'Share link' },
} satisfies Record<string, Text>;
