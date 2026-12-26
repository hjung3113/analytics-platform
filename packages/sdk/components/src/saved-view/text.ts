import { formatPeriod, periodSpan, type SavedView, type SavedViewContext, type ViewApproval, type ViewVisibility } from '@ap/contracts';
import { formatText, type DiagnoseReason, type Text } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
export { failureText } from './failureText';
import { visibilityText } from './reviewText';
export { visibilityText };

/** Saved-view copy loaded with the lazy saved-view chunk rather than the start bundle (#4523, #4761). */
export const SAVED_VIEW_MESSAGES = {
  svTrigger: { ko: '저장된 뷰', en: 'Saved views' },
  svNoView: { ko: '뷰 선택', en: 'Select a view' },
  svUnsavedCondition: { ko: '저장하지 않은 조건', en: 'Unsaved conditions' },
  svModified: { ko: '수정됨', en: 'Modified' },
  svUnapplied: { ko: '적용 안 된 변경', en: 'Unapplied changes' },
  svStale: { ko: '낡음', en: 'Out of date' },
  svSearch: { ko: '뷰 이름 검색', en: 'Search view names' },
  svFilterGroup: { ko: '공개 대상 필터', en: 'Filter by audience' },
  svFilterMine: { ko: '내 뷰', en: 'My views' },
  svFilterOfficial: { ko: '공식', en: 'Official' },
  svList: { ko: '뷰 목록', en: 'Views' },
  svLoading: { ko: '뷰 목록을 불러오는 중', en: 'Loading views' },
  svError: { ko: '뷰 목록을 불러오지 못했습니다.', en: 'Could not load views.' },
  svEmpty: { ko: '저장된 뷰가 없습니다. 현재 조건을 저장해 보세요.', en: 'No saved views yet. Save the current conditions.' },
  svNoResult: { ko: '조건에 맞는 뷰가 없습니다.', en: 'No views match.' },
  svMyDefault: { ko: '내 기본', en: 'My default' },
  svRowActions: { ko: '동작', en: 'Actions' },
  svDetails: { ko: '자세히 보기', en: 'Details' },
  svBackToList: { ko: '목록으로', en: 'Back to list' },
  svMakeDefault: { ko: '내 기본으로 지정', en: 'Set as my default' },
  svClearDefault: { ko: '내 기본 해제', en: 'Clear my default' },
  svRemove: { ko: '삭제', en: 'Delete' },
  svManage: { ko: '뷰 관리', en: 'Manage views' },
  svDenied: { ko: '볼 수 없는 뷰', en: 'View not accessible' },
  svSave: { ko: '저장', en: 'Save' },
  svAddToMyMenus: { ko: '내 메뉴에 올리기', en: 'Add to My Menus' },
  svRemoveFromMyMenus: { ko: '내 메뉴에서 내리기', en: 'Remove from My Menus' },
  svMyMenusHint: { ko: '사이드바 «내 메뉴»에서 바로 엽니다. 공유하면 받는 사람의 «내 메뉴»에도 뜹니다.', en: 'Open it directly from My Menus in the sidebar. Sharing also lists it in the recipient’s My Menus.' },
  svSaveCurrent: { ko: '현재 뷰에 저장', en: 'Save to this view' },
  svSaveNew: { ko: '새 뷰로 저장', en: 'Save as new view' },
  svSaveCopy: { ko: '내 복사본으로 저장', en: 'Save as my copy' },
  svRevert: { ko: '저장본으로 되돌리기', en: 'Revert to saved' },
  svDiscardTitle: { ko: '변경한 내용을 어떻게 할까요?', en: 'What about your changes?' },
  svDiscardBody: { ko: '현재 뷰의 수정 내용이 저장되지 않았습니다.', en: 'Changes to the current view are not saved.' },
  svDiscardSave: { ko: '저장하고 이동', en: 'Save and switch' },
  svDiscardSaveCopy: { ko: '내 복사본으로 저장하고 이동', en: 'Save my copy and switch' },
  svDiscardSaveNew: { ko: '새 뷰로 저장하고 이동', en: 'Save as new view and switch' },
  svDiscardDrop: { ko: '버리고 이동', en: 'Discard and switch' },
  svDetailName: { ko: '이름', en: 'Name' },
  svDetailKind: { ko: '종류', en: 'Type' },
  svDetailOwner: { ko: '소유자', en: 'Owner' },
  svDetailAudience: { ko: '공개 대상', en: 'Shared with' },
  svDetailApproval: { ko: '공식 승인', en: 'Official approval' },
  svDetailContent: { ko: '저장 내용', en: 'Saved content' },
  svKindConditionSet: { ko: '조건 세트', en: 'Condition set' },
  svKindMenuView: { ko: '메뉴 뷰', en: 'Menu view' },
  svPrivate: { ko: '나만', en: 'Only me' },
  svOfficial: { ko: '공식', en: 'Official' },
  svApprovalPending: { ko: '승인 대기', en: 'Approval pending' },
  svApprovalApproved: { ko: '승인됨', en: 'Approved' },
  svApprovalRejected: { ko: '반려됨', en: 'Rejected' },
  svApprovalNone: { ko: '신청 안 함', en: 'Not requested' },
  svNoContent: { ko: '저장된 조건이 없습니다.', en: 'No saved conditions.' },
  svDialogTitle: { ko: '뷰 저장', en: 'Save view' },
  svDialogUpdateTitle: { ko: '현재 뷰에 저장', en: 'Save to current view' },
  svUnit: { ko: '저장 단위', en: 'Save as' },
  svUnitConditionSet: { ko: '조건 세트 · 조회 조건만, 다른 메뉴에서도 사용', en: 'Condition set · conditions only, usable in other menus' },
  svUnitMenuView: { ko: '메뉴 뷰 · 이 메뉴의 조건·표·차트·배치', en: 'Menu view · this menu: conditions, table, chart, layout' },
  svMode: { ko: '저장 방식', en: 'Save mode' },
  svModeNew: { ko: '새 뷰로 저장', en: 'Save as new view' },
  svModeUpdate: { ko: '현재 뷰 갱신', en: 'Update current view' },
  svName: { ko: '뷰 이름', en: 'View name' },
  svNameRequired: { ko: '이름을 입력하세요.', en: 'Enter a name.' },
  svDraftNotice: {
    ko: '적용 뒤 저장: 아직 적용하지 않은 변경은 저장되지 않습니다. 저장되는 것은 지금 적용된 조건입니다.',
    en: 'Apply, then save: unapplied changes are not saved. The applied conditions are what gets saved.',
  },
  svIncludes: { ko: '포함 내용', en: 'Included' },
  svPanelsHeading: { ko: '포함 패널', en: 'Included panels' },
  svExcludedHeading: { ko: '제외값', en: 'Excluded values' },
  svVisibility: { ko: '공개 대상', en: 'Audience' },
  svVisibilityHint: { ko: '저장 버튼을 눌러야 정해집니다.', en: 'Decided only when you press Save.' },
  svSubmit: { ko: '저장', en: 'Save' },
  svSaving: { ko: '저장 중', en: 'Saving' },
  svPanelBadge: { ko: '패널 조건 {count}', en: 'Panel conditions {count}' },
  svPeopleCount: { ko: '사람 {count}명', en: '{count} people' },
  svGroupsPlural: { ko: '그룹', en: 'Groups' },
  svGroupSingular: { ko: '그룹', en: 'Group' },
  svGroupsShortMore: { ko: '{name} 외 {rest}', en: '{name} +{rest}' },
  svRelativePeriod: { ko: '최근 {span} (상대 기간)', en: 'Last {span} (relative)' },
  svFixedPeriod: { ko: '고정 기간 {period}', en: 'Fixed period {period}' },
  svContextRooms: { ko: '공정 {count}', en: 'Rooms {count}' },
  svContextLines: { ko: 'Line {count}', en: 'Lines {count}' },
  svContextPrcGroups: { ko: 'PRC 그룹 {count}', en: 'PRC groups {count}' },
  svContextEquipmentSelected: { ko: '설비 {count}대 선택', en: '{count} equipment selected' },
  svContextConditionAxes: { ko: '설비 조건 축 {count}', en: 'Equipment condition axes {count}' },
  svContextAsOf: { ko: '그 시점 소속 기준', en: 'Membership as of then' },
  svReasonDenied: { ko: '이 뷰를 볼 권한이 없습니다.', en: 'You cannot view this.' },
  svReasonMenuMismatch: { ko: '다른 메뉴({key})에서 저장한 뷰입니다.', en: 'Saved in another menu ({key}).' },
  svReasonStaleContextKey: { ko: '더 이상 지원하지 않는 조건이 저장되어 있습니다: {key}', en: 'A condition that is no longer supported was saved: {key}' },
  svReasonStalePageKey: COMPONENTS_MESSAGES.svReasonStalePageKey,
  svReasonMenuSchemaVersion: { ko: '메뉴 화면 버전이 올라갔습니다.', en: 'The menu view version has moved on.' },
  svReasonMetricVersion: { ko: '지표 버전이 올라갔습니다.', en: 'The metric version has moved on.' },
  svReasonUnknownAxis: { ko: '없어진 조건 축이 저장되어 있습니다: {key}', en: 'A condition axis that no longer exists was saved: {key}' },
  svReasonInvalidSelection: COMPONENTS_MESSAGES.svReasonInvalidSelection,
  svReasonMigrationUnavailable: { ko: '자동으로 옮길 방법이 없습니다.', en: 'There is no automatic way to move it.' },
  svContentQueryCondition: { ko: '조회 조건', en: 'Query condition' },
  svContentPageSettingsCount: { ko: '화면 설정 {count}개', en: '{count} page settings' },
  svFailureConflict: {
    ko: '다른 곳에서 먼저 바뀌었습니다. 바뀐 저장본을 불러왔습니다. 내용을 확인하고 다시 저장하세요.',
    en: 'Changed elsewhere first. The latest saved version was loaded. Review it and save again.',
  },
  svFailureOverwriteConflict: {
    ko: '이 화면을 연 뒤 저장본이 바뀌어 저장하지 않았습니다. 다시 저장하면 바뀐 저장본을 먼저 확인합니다.',
    en: 'The stored view changed after this screen opened, so it was not saved. Saving again checks the changed copy first.',
  },
  svFailureForbidden: { ko: '저장할 권한이 없습니다. 입력은 그대로입니다.', en: 'You cannot save this. Your input is kept.' },
  svFailureUnavailable: {
    ko: '지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.',
    en: 'Saving is unavailable now. Your input is kept; try again.',
  },
  svFailureInvalid: { ko: '저장할 수 없는 내용입니다. 입력은 그대로입니다.', en: 'This content cannot be saved. Your input is kept.' },
  svPartUpdated: { ko: '갱신 시각', en: 'Updated' },
  svPartApprovalState: { ko: '승인 상태', en: 'Approval' },
  svPartContents: { ko: '저장 내용', en: 'Saved contents' },
  svPartPeople: { ko: '사람', en: 'People' },
  svPartTargetVersion: { ko: '승인 대상 버전', en: 'Version to approve' },
  svPartRequester: { ko: '신청자', en: 'Requested by' },
  svPartRequestedAt: { ko: '신청 시각', en: 'Requested' },
  svPartChanges: { ko: '변경 내용', en: 'Changes' },
  svPartRejectReason: { ko: '반려 이유', en: 'Rejection reason' },
  svPartNoChanges: { ko: '변경 내용이 전달되지 않았습니다.', en: 'No change summary was provided.' },
  svPartShowReason: { ko: '이유 보기', en: 'Show reason' },
  svPartHideReason: { ko: '이유 닫기', en: 'Hide reason' },
  svPartDenied: { ko: '열 수 없음', en: 'Cannot open' },
  svPartNoMigration: {
    ko: '자동으로 옮길 수 없습니다. 저장된 조건은 그대로 두었으니 메뉴에서 조건을 다시 선택하세요.',
    en: 'This cannot be moved automatically. The stored condition is kept; pick the condition again in the menu.',
  },
  svPartPreview: { ko: '이행하면 바뀌는 값', en: 'Values that change on update' },
  svPartMigrate: { ko: '미리 본 내용으로 갱신', en: 'Update with this preview' },
  svReviewOpen: { ko: '검토 열기', en: 'Open review' },
  svReviewChanges: { ko: '이전 승인본과 차이', en: 'Changes from the approved copy' },
  svReviewRequestDetails: { ko: '신청 내용', en: 'Request details' },
  svReviewAudience: { ko: '승인 후 공개 대상', en: 'Audience after approval' },
  svReviewMetric: { ko: '쓰인 지표 버전', en: 'Saved metric version' },
  svReviewStage: { ko: '승인 단계', en: 'Approval stage' },
  svReviewSpaceApprover: { ko: '{space} 시스템 승인자', en: '{space} system approver' },
  svReviewApprover: { ko: '시스템 승인자', en: 'System approver' },
  svReviewApproved: { ko: '승인본 화면 보기', en: 'Show approved copy' },
  svPartRejectNote: { ko: '반려 이유(반려할 때 필요)', en: 'Reason (required to reject)' },
  svPartApprove: { ko: '승인', en: 'Approve' },
  svPartReject: { ko: '반려', en: 'Reject' },
  svPartRevoke: { ko: '승인 회수', en: 'Revoke approval' },
  svPartNoRight: { ko: '이 뷰를 승인할 권한이 없습니다.', en: 'You cannot approve this view.' },
  svManageDescription: { ko: '저장한 뷰의 상태를 확인하고 승인 요청을 처리합니다.', en: 'Check saved views and handle approval requests.' },
  svManageFilterLabel: { ko: '보기', en: 'Show' },
  svManagePending: { ko: '승인 대기', en: 'Awaiting approval' },
  svManageAttention: { ko: '낡음·권한 부족', en: 'Out of date or no access' },
  svManageSearch: { ko: '뷰 이름·소유자 검색', en: 'Search view name or owner' },
  svManageList: { ko: '저장한 뷰', en: 'Saved views' },
  svManageCount: { ko: '{count}건', en: '{count} items' },
  svManageOutcomeApprove: { ko: '{name}: 승인했습니다.', en: '{name}: approved.' },
  svManageOutcomeReject: { ko: '{name}: 반려했습니다.', en: '{name}: rejected.' },
  svManageOutcomeRevoke: { ko: '{name}: 회수했습니다.', en: '{name}: revoked.' },
  svQueueSearch: { ko: '이름·소유자·신청자 검색', en: 'Search name, owner or requester' },
  svQueueStatus: { ko: '승인 상태', en: 'Approval status' },
  svQueuePending: { ko: '대기', en: 'Waiting' },
  svQueueAllStatus: { ko: '모든 상태', en: 'Any status' },
  svQueueEmpty: { ko: '조건에 맞는 요청이 없습니다.', en: 'No requests match.' },
  svQueueList: { ko: '승인 요청 목록', en: 'Approval requests' },
  svDeleteTitle: { ko: '뷰 삭제', en: 'Delete view' },
  svRename: { ko: '이름 바꾸기', en: 'Rename' },
  svRenameTitle: { ko: '뷰 이름 바꾸기', en: 'Rename view' },
  svRenameBody: { ko: '저장한 조건과 공유 대상은 그대로입니다.', en: 'The saved conditions and audience stay the same.' },
  svRenameRereading: { ko: '다른 곳에서 먼저 바뀌었습니다. 저장본을 다시 읽는 중입니다. 입력한 이름은 그대로입니다.', en: 'Changed elsewhere first. Reading the saved version again. Your name is kept.' },
  svRenameStored: { ko: '다른 곳에서 먼저 바뀌었습니다. 저장된 이름: {name}. 입력한 이름으로 바꾸려면 다시 누르세요.', en: 'Changed elsewhere first. Saved name: {name}. Press Rename again to use yours.' },
  svRenameGone: { ko: '이 뷰를 더 이상 찾을 수 없습니다. 입력한 이름은 그대로입니다.', en: 'This view can no longer be found. Your name is kept.' },
  svDeleteBody: { ko: '삭제하면 공유 대상도 이 뷰를 볼 수 없습니다.', en: 'People it is shared with will also lose access.' },
  svPeopleMode: { ko: '사람 지정', en: 'Specific people' },
  svGroupsMode: { ko: '그룹', en: 'Groups' },
  svOfficialMode: { ko: '공식 신청', en: 'Request official status' },
  svShareTitle: { ko: '공유 대상', en: 'Share targets' },
  svShareBody: { ko: '이 뷰를 볼 수 있는 사람을 고릅니다. 저장하기 전에는 바뀌지 않습니다.', en: 'Choose who can view this. Nothing changes until you save.' },
  svShareMode: { ko: '공유 대상 종류', en: 'Share target type' },
  svPrivateSummary: { ko: '나만 볼 수 있습니다.', en: 'Only you can view this.' },
  svOfficialSummary: { ko: '공식 등록을 신청합니다. 신청해도 지금 보는 사람은 바뀌지 않습니다.', en: 'Request official status. The current audience stays unchanged.' },
  svMembersLocked: { ko: '멤버 편집 불가', en: 'Members cannot be edited' },
  svEdit: { ko: '편집', en: 'Edit' },
  svSelectedPeople: { ko: '선택한 사람', en: 'Selected people' },
  svRemovePerson: { ko: '제거', en: 'Remove' },
  svPeopleSearch: { ko: '사람 검색', en: 'Search people' },
  svPeoplePlaceholder: { ko: '이름 또는 소속(공정·팀)으로 검색', en: 'Search by name or affiliation (room or team)' },
  svSearching: COMPONENTS_MESSAGES.svSearching,
  svSearchFailed: COMPONENTS_MESSAGES.svSearchFailed,
  svSearchEmpty: COMPONENTS_MESSAGES.svSearchEmpty,
  svSearchResults: COMPONENTS_MESSAGES.svSearchResults,
  personNameUnavailable: COMPONENTS_MESSAGES.personNameUnavailable,
  svSavePeopleGroup: { ko: '사람 목록을 그룹으로 저장', en: 'Save people as a group' },
  svGroupSearch: { ko: '그룹 검색', en: 'Search groups' },
  svGroupPlaceholder: { ko: '그룹 이름으로 검색', en: 'Search by group name' },
  svGroupsLoading: { ko: '그룹을 불러오는 중…', en: 'Loading groups…' },
  svGroupsFailed: { ko: '그룹을 불러오지 못했습니다.', en: 'Could not load groups.' },
  svGroupsEmpty: { ko: '그룹이 없습니다.', en: 'No groups.' },
  svOrgTeams: { ko: '조직 팀', en: 'Organization teams' },
  svCustomGroups: { ko: '공유 그룹', en: 'Share groups' },
  svOrgTeamsEmpty: { ko: '해당하는 조직 팀이 없습니다.', en: 'No matching organization teams.' },
  svCustomGroupsEmpty: { ko: '해당하는 공유 그룹이 없습니다.', en: 'No matching share groups.' },
  svCreateGroup: { ko: '새 그룹 만들기', en: 'New group' },
  svOfficialNotice: { ko: '공식 신청은 승인 대기 상태만 만듭니다. 승인 전에는 공개 대상이 그대로입니다.', en: 'A request waits for approval. The audience stays unchanged until approval.' },
  svSelectionSummary: { ko: '선택 요약', en: 'Selection summary' },
  svSaveTargets: { ko: '공유 대상 저장', en: 'Save share targets' },
  svGroupConflict: { ko: '다른 곳에서 먼저 바뀌었습니다. 다시 열어 확인하세요.', en: 'Changed elsewhere. Reopen and review it.' },
  svGroupForbidden: { ko: '이 그룹을 바꿀 권한이 없습니다.', en: 'You cannot change this group.' },
  svGroupUnavailable: { ko: '저장하지 못했습니다. 잠시 뒤 다시 시도하세요.', en: 'Could not save. Try again shortly.' },
  svGroupInvalid: { ko: '이름이나 멤버를 확인하세요.', en: 'Check the name and members.' },
  svGroupNameRequired: { ko: '그룹 이름을 입력하세요.', en: 'Enter a group name.' },
  svEditGroup: { ko: '그룹 편집', en: 'Edit group' },
  svEditGroupBody: { ko: '이름과 멤버를 바꿉니다.', en: 'Change the name and members.' },
  svCreateGroupBody: { ko: '멤버는 직접 고른 사람만 들어갑니다. 만들어도 뷰는 아직 공유되지 않습니다.', en: 'Only people you select become members. Creating a group does not share the view.' },
  svGroupName: { ko: '그룹 이름', en: 'Group name' },
  svManagerYes: { ko: '관리 권한: 있음', en: 'Manager: yes' },
  svManagerNo: { ko: '관리 권한: 없음', en: 'Manager: no' },
  svMemberYes: { ko: '멤버: 포함', en: 'Member: yes' },
  svMemberNo: { ko: '멤버: 포함 안 됨', en: 'Member: no' },
  svCreatorRole: { ko: ' (만든 사람은 관리자이며, 멤버에는 직접 추가해야 들어갑니다)', en: ' (The creator is a manager; add yourself explicitly to become a member)' },
  svOrgMembersLocked: { ko: '조직 팀은 멤버를 편집할 수 없습니다.', en: 'Organization team members cannot be edited.' },
  svSelectedMembers: { ko: '선택한 멤버', en: 'Selected members' },
  svMembersEmpty: { ko: '아직 고른 멤버가 없습니다.', en: 'No members selected yet.' },
  svMemberSearch: { ko: '멤버 검색', en: 'Search members' },
  svSaveChanges: { ko: '변경 저장', en: 'Save changes' },
  svSubmitGroup: { ko: '그룹 만들기', en: 'Create group' },
  svCancel: { ko: '취소', en: 'Cancel' },
  svClose: { ko: '닫기', en: 'Close' },
  svRetry: { ko: '다시 시도', en: 'Retry' },
  svMemberCount: { ko: '{count}명', en: '{count} members' },
  svGroupCreated: { ko: '그룹 "{name}"을 만들었습니다. 취소해도 그룹은 남습니다. 공유는 "공유 대상 저장"을 눌러야 적용됩니다.', en: 'Group "{name}" created. It remains if you cancel. Sharing applies only after Save share targets.' },
  svSharePeopleSelected: { ko: '사람 {count}명 선택', en: '{count} people selected' },
  svShareGroupsSelected: { ko: '그룹 {count}개 선택', en: '{count} groups selected' },
} satisfies Record<string, Text>;

type Lang = 'ko' | 'en';

const fill = (template: string, vars: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (token, name: string) => (vars[name] === undefined ? token : String(vars[name])));

const WORD_KEYS = {
  deleteTitle: 'svDeleteTitle',
  deleteBody: 'svDeleteBody',
  peopleMode: 'svPeopleMode',
  groupsMode: 'svGroupsMode',
  officialMode: 'svOfficialMode',
  shareTitle: 'svShareTitle',
  shareBody: 'svShareBody',
  shareMode: 'svShareMode',
  privateSummary: 'svPrivateSummary',
  officialSummary: 'svOfficialSummary',
  membersLocked: 'svMembersLocked',
  edit: 'svEdit',
  selectedPeople: 'svSelectedPeople',
  removePerson: 'svRemovePerson',
  peopleSearch: 'svPeopleSearch',
  peoplePlaceholder: 'svPeoplePlaceholder',
  searching: 'svSearching',
  searchFailed: 'svSearchFailed',
  searchEmpty: 'svSearchEmpty',
  searchResults: 'svSearchResults',
  savePeopleGroup: 'svSavePeopleGroup',
  groupSearch: 'svGroupSearch',
  groupPlaceholder: 'svGroupPlaceholder',
  groupsLoading: 'svGroupsLoading',
  groupsFailed: 'svGroupsFailed',
  groupsEmpty: 'svGroupsEmpty',
  orgTeams: 'svOrgTeams',
  customGroups: 'svCustomGroups',
  orgTeamsEmpty: 'svOrgTeamsEmpty',
  customGroupsEmpty: 'svCustomGroupsEmpty',
  createGroup: 'svCreateGroup',
  officialNotice: 'svOfficialNotice',
  selectionSummary: 'svSelectionSummary',
  saveTargets: 'svSaveTargets',
  groupConflict: 'svGroupConflict',
  groupForbidden: 'svGroupForbidden',
  groupUnavailable: 'svGroupUnavailable',
  groupInvalid: 'svGroupInvalid',
  groupNameRequired: 'svGroupNameRequired',
  editGroup: 'svEditGroup',
  editGroupBody: 'svEditGroupBody',
  createGroupBody: 'svCreateGroupBody',
  groupName: 'svGroupName',
  managerYes: 'svManagerYes',
  managerNo: 'svManagerNo',
  memberYes: 'svMemberYes',
  memberNo: 'svMemberNo',
  creatorRole: 'svCreatorRole',
  orgMembersLocked: 'svOrgMembersLocked',
  selectedMembers: 'svSelectedMembers',
  membersEmpty: 'svMembersEmpty',
  memberSearch: 'svMemberSearch',
  saveChanges: 'svSaveChanges',
  submitGroup: 'svSubmitGroup',
  cancel: 'svCancel',
  close: 'svClose',
  retry: 'svRetry',
  remove: 'svRemove',
  private: 'svPrivate',
  personNameUnavailable: 'personNameUnavailable',
} as const satisfies Record<string, keyof typeof SAVED_VIEW_MESSAGES>;
export type WordKey = keyof typeof WORD_KEYS;
/** Share-target and group dialog copy for components that take `lang` as a prop. */
export const word = (key: WordKey, lang: Lang): string => formatText(SAVED_VIEW_MESSAGES[WORD_KEYS[key]], lang);


const APPROVAL_KEYS: Record<ViewApproval, keyof typeof SAVED_VIEW_MESSAGES> = {
  none: 'svApprovalNone',
  pending: 'svApprovalPending',
  approved: 'svApprovalApproved',
  rejected: 'svApprovalRejected',
};

export const panelBadgeText = (n: number, lang: Lang): string =>
  formatText(SAVED_VIEW_MESSAGES.svPanelBadge, lang, { count: n });

export const kindText = (kind: SavedView['kind'], lang: Lang): string =>
  formatText(kind === 'menu-view' ? SAVED_VIEW_MESSAGES.svKindMenuView : SAVED_VIEW_MESSAGES.svKindConditionSet, lang);

export function approvalText(approval: ViewApproval, lang: Lang): string {
  return formatText(SAVED_VIEW_MESSAGES[APPROVAL_KEYS[approval]], lang);
}

/** Short audience for a row badge: a long group list collapses to a count; the details view lists every name. */
export function visibilityShort(visibility: ViewVisibility, lang: Lang, groupNames: Readonly<Record<string, string>> = {}): string {
  if (visibility.kind !== 'groups') return visibilityText(visibility, lang, groupNames);
  const [first] = visibility.groupIds;
  const name = first === undefined ? '' : (groupNames[first] ?? first);
  if (visibility.groupIds.length <= 1) return name || formatText(SAVED_VIEW_MESSAGES.svGroupSingular, lang);
  const rest = visibility.groupIds.length - 1;
  return formatText(SAVED_VIEW_MESSAGES.svGroupsShortMore, lang, { name, rest });
}

/** A fixed period reads by the common rule; a stored value that is not a valid wall-clock time is shown as written. */
function fixedPeriod(from: string | null | undefined, to: string | null | undefined, lang: Lang): string {
  try { return formatPeriod(from ?? null, to ?? null, lang); } catch { return `${from ?? '—'} → ${to ?? '—'}`; }
}

/**
 * What a saved context holds, as user wording. A relative period (hours back from the server anchor) and a fixed
 * period are told apart; the room axis is shown as `공정` (GLOSSARY).
 */
export function summarizeContext(context: SavedViewContext, lang: Lang): string[] {
  const out: string[] = [];
  if (context.relativePeriod) out.push(formatText(SAVED_VIEW_MESSAGES.svRelativePeriod, lang, { span: periodSpan(context.relativePeriod.hours, lang) }));
  else if (context.from != null || context.to != null) out.push(formatText(SAVED_VIEW_MESSAGES.svFixedPeriod, lang, { period: fixedPeriod(context.from, context.to, lang) }));
  if (context.roomNames?.length) out.push(formatText(SAVED_VIEW_MESSAGES.svContextRooms, lang, { count: context.roomNames.length }));
  if (context.lineNames?.length) out.push(formatText(SAVED_VIEW_MESSAGES.svContextLines, lang, { count: context.lineNames.length }));
  if (context.prcGroups?.length) out.push(formatText(SAVED_VIEW_MESSAGES.svContextPrcGroups, lang, { count: context.prcGroups.length }));
  if (context.selection?.length) out.push(formatText(SAVED_VIEW_MESSAGES.svContextEquipmentSelected, lang, { count: context.selection.length }));
  if (context.condition) out.push(formatText(SAVED_VIEW_MESSAGES.svContextConditionAxes, lang, { count: Object.keys(context.condition).length }));
  if (context.membershipBasis === 'asOf') out.push(formatText(SAVED_VIEW_MESSAGES.svContextAsOf, lang));
  return out;
}

/** The user-facing sentence for one Kernel reason; `denied` carries the store's own wording, and a key is data shown as is. */
export function reasonText(reason: DiagnoseReason | string, tx: (text: Text) => string): string {
  if (typeof reason === 'string') return reason;
  const key = reason.key ?? '';
  switch (reason.code) {
    case 'denied': return reason.message ?? tx(SAVED_VIEW_MESSAGES.svReasonDenied);
    case 'menu-mismatch': return fill(tx(SAVED_VIEW_MESSAGES.svReasonMenuMismatch), { key });
    case 'stale-context-key': return fill(tx(SAVED_VIEW_MESSAGES.svReasonStaleContextKey), { key });
    case 'stale-page-key': return fill(tx(SAVED_VIEW_MESSAGES.svReasonStalePageKey), { key });
    case 'menu-schema-version': return tx(SAVED_VIEW_MESSAGES.svReasonMenuSchemaVersion);
    case 'metric-version': return tx(SAVED_VIEW_MESSAGES.svReasonMetricVersion);
    case 'unknown-axis': return fill(tx(SAVED_VIEW_MESSAGES.svReasonUnknownAxis), { key });
    case 'invalid-selection': return fill(tx(SAVED_VIEW_MESSAGES.svReasonInvalidSelection), { key });
    case 'migration-unavailable': return tx(SAVED_VIEW_MESSAGES.svReasonMigrationUnavailable);
  }
}

/** One short line per saved part; uses the same context wording as the view picker. Never lists master values. */
export function contentLines(view: SavedView, tx: (text: Text) => string, lang: Lang): string[] {
  const lines = [tx(view.kind === 'menu-view' ? SAVED_VIEW_MESSAGES.svKindMenuView : SAVED_VIEW_MESSAGES.svContentQueryCondition), ...summarizeContext('context' in view ? view.context : {}, lang)];
  if (view.kind === 'menu-view') {
    const pageKeys = Array.isArray(view.page) ? new Set(view.page.map(([key]) => key)).size : Object.keys(view.page).length;
    if (pageKeys > 0) lines.push(fill(tx(SAVED_VIEW_MESSAGES.svContentPageSettingsCount), { count: pageKeys }));
  }
  return lines;
}

export const memberCountText = (n: number, lang: Lang): string => formatText(SAVED_VIEW_MESSAGES.svMemberCount, lang, { count: n });
export const groupCreatedText = (name: string, lang: Lang): string => formatText(SAVED_VIEW_MESSAGES.svGroupCreated, lang, { name });
export function shareSummaryText(mode: 'private' | 'official' | 'people' | 'groups', people: number, groups: number, names: string[], lang: Lang): string {
  if (mode === 'private') return word('privateSummary', lang);
  if (mode === 'official') return word('officialSummary', lang);
  if (mode === 'people') return formatText(SAVED_VIEW_MESSAGES.svSharePeopleSelected, lang, { count: people });
  return formatText(SAVED_VIEW_MESSAGES.svShareGroupsSelected, lang, { count: groups }) + (names.length ? `: ${names.join(', ')}` : '');
}
