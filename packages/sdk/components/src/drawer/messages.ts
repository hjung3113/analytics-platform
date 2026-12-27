import type { Text } from '@ap/contracts';

/** Words only the detail drawer and its audit list read. Apart from `COMPONENTS_MESSAGES`, so they load with the drawer and not with every screen (#4900). */
export const DRAWER_MESSAGES = {
  // Drawer / Audit
  drawerCloseDetails: { ko: '상세 닫기', en: 'Close details' },
  drawerCopyLink: { ko: '링크 복사', en: 'Copy link' },
  drawerLinkCopied: { ko: '링크가 복사되었습니다.', en: 'Link copied.' },
  drawerListClosed: { ko: '열린 항목이 목록에서 빠져 닫았습니다', en: 'Details closed because the item left the list' },
  detailPlaceNotRestored: { ko: '읽던 위치로 돌아가지 못했습니다. 내용이 아직 다 오지 않았습니다.', en: 'Could not return to where you were reading: the content has not all arrived yet.' },
  drawerMissingItem: { ko: '이 항목을 찾을 수 없습니다 — 삭제되었거나 볼 권한이 없습니다', en: 'This item could not be found — it may have been deleted or you do not have permission to view it' },
  drawerClearSelection: { ko: '선택 해제', en: 'Clear selection' },
  drawerDetailTabs: { ko: '상세 탭', en: 'Detail tabs' },
  drawerDetailTabField: { ko: '상세 탭', en: 'Detail tab' },
  drawerClearTabValue: { ko: '값 지우기', en: 'Clear value' },
  auditActionCreate: { ko: '생성', en: 'Created' },
  auditActionUpdate: { ko: '변경', en: 'Updated' },
  auditActionRetire: { ko: '사용중지', en: 'Retired' },
  auditActionSync: { ko: '동기화', en: 'Synced' },
  auditActionDelete: { ko: '삭제', en: 'Deleted' },
  auditSourceUser: { ko: '사용자', en: 'User' },
  auditSourceSystem: { ko: '연동', en: 'System' },
  auditEmpty: { ko: '변경 이력이 없습니다.', en: 'No changes recorded.' },
  auditNoOlder: { ko: '더 이전 변경 이력이 없습니다.', en: 'No older changes.' },
  auditLoadedMoreOne: { ko: '변경 이력 {count}건을 더 불러왔습니다.', en: 'Loaded {count} more change.' },
  auditLoadedMoreMany: { ko: '변경 이력 {count}건을 더 불러왔습니다.', en: 'Loaded {count} more changes.' },
  auditForbidden: { ko: '변경 이력을 볼 권한이 없습니다.', en: 'You do not have permission to view the change history.' },
  auditForbiddenBody: { ko: '권한이 필요하면 관리자에게 요청하세요.', en: 'Ask the person who grants access if you need it.' },
  auditRetry: { ko: '다시 시도', en: 'Try again' },
  auditLoadOlder: { ko: '이전 변경 이력 더 보기', en: 'Load older changes' },
  auditLoadError: { ko: '이전 변경 이력을 불러오지 못했습니다.', en: 'Could not load older changes.' },
  drawerShareTooLong: { ko: '조건 링크가 너무 길어 복사하지 못했습니다. 조건을 줄인 뒤 다시 시도하세요.', en: 'The conditions link is too long to copy. Reduce the conditions and try again.' },
  drawerShareInvalid: { ko: '조건 링크를 만들지 못했습니다. 적용된 조건을 확인한 뒤 다시 시도하세요.', en: 'Could not build the conditions link. Check the applied conditions and try again.' },
} satisfies Record<string, Text>;
