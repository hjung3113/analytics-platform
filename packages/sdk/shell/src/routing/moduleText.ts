import type { Text } from '@ap/kernel';

/** The words of the module screen frame. They load with it; what the start reads is in `../messages.ts`. */
export const MODULE_MESSAGES = {
  plannedScreen: { ko: '{menu} 준비 중', en: '{menu} is coming soon' },
  plannedLinks: { ko: '지금 쓸 수 있는 화면', en: 'Available screens' },
  moduleDetailTab: { ko: '상세', en: 'Detail' },
  moduleAuthRequired: { ko: '다시 로그인이 필요합니다', en: 'Sign-in required' },
  moduleIdentityMismatch: { ko: '로그인한 사용자가 다릅니다', en: 'Signed-in user does not match' },
  moduleUnavailable: { ko: '지금 이 화면을 열 수 없습니다', en: 'This screen is unavailable right now' },
} satisfies Record<string, Text>;
