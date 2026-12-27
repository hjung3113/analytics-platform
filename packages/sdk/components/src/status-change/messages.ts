import type { Text } from '@ap/contracts';

/** Words only the status change control reads. Apart from `COMPONENTS_MESSAGES`, so they load with the control and not with every screen (#4900). */
export const STATUS_CHANGE_MESSAGES = {
  statusChangeTrigger: { ko: '상태 변경', en: 'Change status' },
  statusChangeTarget: { ko: '변경할 상태', en: 'New status' },
  statusChangeReason: { ko: '결정 사유 (한 줄)', en: 'Reason (one line)' },
  statusChangeReasonRequired: { ko: '결정 사유를 입력해 주세요.', en: 'Enter a reason.' },
  statusChangeConflict: {
    ko: '다른 사람이 먼저 상태를 바꿨습니다. 새로 고친 뒤 다시 시도하세요.',
    en: 'Someone else changed the status. Refresh and try again.',
  },
  statusChangeError: { ko: '상태를 변경하지 못했습니다. 다시 시도하세요.', en: 'Could not change the status. Try again.' },
} satisfies Record<string, Text>;
